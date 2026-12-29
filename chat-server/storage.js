'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const VERSION = 1;
const {DEFAULT_FORMAT, DEFAULT_LOCATION, formatName, resolveDestination} = require('./backup-policy');
const domains = { users: 'main', invites: 'main', inviteHistory: 'main', archivedUsers: 'main', pendingAccountArchives: 'main', groups: 'chat', messages: 'chat', files: 'chat', dmRelations: 'chat' };
const arrays = new Set(['groups', 'messages']);
function assertNoSymlinks(location) {
    let current = path.parse(path.resolve(location)).root;
    for (const part of path.resolve(location).slice(current.length).split(path.sep).filter(Boolean)) {
        current = path.join(current, part);
        try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlinks are not allowed'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
}
function safePath(root, relative) {
    assertNoSymlinks(root);
    if (typeof relative !== 'string' || !relative || relative.includes('\\') || relative.includes('\0') || path.isAbsolute(relative) || relative.split('/').some(x => !x || x === '.' || x === '..')) throw new Error('Use a nonempty relative path without traversal');
    let current = root;
    if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Symlinks are not allowed');
    for (const component of relative.split('/')) {
        current = path.join(current, component);
        try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlinks are not allowed'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return current;
}
// Linux names each boot; elsewhere the lock relies on the PID alone.
function bootId() { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(); } catch { return ''; } }
function releaseLock(lock) {
    try { fs.unlinkSync(path.join(lock,'boot')); } catch {}
    try { fs.unlinkSync(path.join(lock,'pid')); fs.rmdirSync(lock); } catch {}
}
function syncFile(file) { const fd = fs.openSync(file, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
function calendarCutoff(now, months) {
    const value = new Date(now), day = value.getUTCDate();
    value.setUTCDate(1); value.setUTCMonth(value.getUTCMonth() - months);
    const last = new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth() + 1, 0)).getUTCDate();
    value.setUTCDate(Math.min(day, last)); return value.getTime();
}
function recordRows(state, root) {
    const result = new Map();
    for (const [collection, schema] of Object.entries(domains)) {
        const values = arrays.has(collection) ? state[collection].map(row => [row.id, row]) : Object.entries(state[collection]);
        for (const [key, input] of values) {
            const row = structuredClone(input);
            if (collection === 'files') for (const field of ['path', 'archivePath', 'archiveSource']) if (row[field]) {
                row[field] = path.isAbsolute(row[field]) ? path.relative(root, row[field]).split(path.sep).join('/') : row[field]; safePath(root, row[field]);
            }
            result.set(`${collection}\0${key}`, { schema, collection, key, json: JSON.stringify(row), timestamp: row.timestamp ?? null, targetType: row.targetType ?? null, targetId: row.targetId ?? null });
        }
    }
    return result;
}
class Storage {
    constructor(root, options = {}) {
        this.projectRoot = path.resolve(options.projectRoot || path.join(__dirname,'..'));
        this.root = path.resolve(root); this.backupDataRoot = path.resolve(options.backupDataRoot || this.root); root = this.root; assertNoSymlinks(root);
        fs.mkdirSync(root, { recursive: true, mode: 0o700 }); fs.chmodSync(root, 0o700);
        if (fs.lstatSync(root).isSymbolicLink()) throw new Error('Data root must not be a symlink');
        const identity = path.join(root, 'identity.sqlite'), chat = path.join(root, 'chat.sqlite');
        const present = [identity, chat].map(file => fs.existsSync(file));
        if (present[0] !== present[1]) throw new Error('Incomplete database pair; preserve originals and restore a verified backup');
        for (const file of [identity, chat]) if (fs.existsSync(file) && (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink())) throw new Error('Invalid database file');
        this.lock = path.join(root, '.writer-lock');
        try {
            try { fs.mkdirSync(this.lock, { mode: 0o700 }); }
            catch (error) {
                const pid = Number(fs.readFileSync(path.join(this.lock,'pid'),'utf8'));
                if (!Number.isSafeInteger(pid) || pid < 1) throw error;
                // After a reboot the recorded PID may belong to an unrelated process.
                let boot = ''; try { boot = fs.readFileSync(path.join(this.lock,'boot'),'utf8'); } catch {}
                if (!boot || !bootId() || boot === bootId()) {
                    try { process.kill(pid,0); throw error; } catch (probe) { if (probe.code !== 'ESRCH') throw error; }
                }
                releaseLock(this.lock); fs.mkdirSync(this.lock,{mode:0o700});
            }
            fs.writeFileSync(path.join(this.lock,'pid'),String(process.pid),{flag:'wx',mode:0o600});
            if (bootId()) fs.writeFileSync(path.join(this.lock,'boot'),bootId(),{flag:'wx',mode:0o600});
        } catch { throw new Error('Data root locked; verify no server/restore is active before removing stale .writer-lock'); }
        try {
            this.db = new Database(identity); this.db.prepare('ATTACH DATABASE ? AS chat').run(chat);
            for (const schema of ['main','chat']) { this.db.pragma(`${schema}.journal_mode = DELETE`); this.db.pragma(`${schema}.synchronous = FULL`); }
            this.db.pragma('busy_timeout = 3000'); this.db.pragma('foreign_keys = ON');
            for (const schema of ['main', 'chat']) {
                const version = this.db.pragma(`${schema}.user_version`, { simple: true });
                if (version > VERSION || (present[0] && version !== VERSION)) throw new Error('Unsupported or incomplete database schema');
                if (this.db.pragma(`${schema}.integrity_check`, { simple: true }) !== 'ok') throw new Error('Database integrity check failed');
            }
            if (!present[0]) this.db.transaction(() => {
                const pairId = crypto.randomUUID();
                for (const schema of ['main', 'chat']) {
                    this.db.exec(`CREATE TABLE ${schema}.meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE ${schema}.records (collection TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL CHECK(json_valid(json)), timestamp INTEGER, targetType TEXT, targetId TEXT, PRIMARY KEY(collection,id)); PRAGMA ${schema}.user_version = 1;`);
                    this.db.prepare(`INSERT INTO ${schema}.meta VALUES ('pairId', ?)`).run(pairId);
                    this.db.prepare(`INSERT INTO ${schema}.meta VALUES ('generation', '0')`).run();
                }
                this.db.exec('CREATE INDEX chat.message_history ON records(collection,targetType,targetId,timestamp,id); CREATE TABLE main.settings (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE main.audit (revision INTEGER PRIMARY KEY, actor TEXT NOT NULL, changedAt INTEGER NOT NULL, json TEXT NOT NULL);');
                this.db.prepare('INSERT INTO main.settings VALUES(1,?)').run(JSON.stringify({ revision: 0, backupIntervalDays: 7, backupRetentionCount: null, backupDestination: DEFAULT_LOCATION, backupLocationVersion: 2, backupNameFormat: DEFAULT_FORMAT, messageRetentionMonths: 1, cleanupIntervalDays: 7, anchor: Date.now(), status: {} }));
            })();
            const pair = this.db.prepare("SELECT value FROM main.meta WHERE key='pairId'").get()?.value;
            if (!pair || pair !== this.db.prepare("SELECT value FROM chat.meta WHERE key='pairId'").get()?.value) throw new Error('Database snapshot pair mismatch');
            const generations = ['main','chat'].map(schema => this.db.prepare(`SELECT value FROM ${schema}.meta WHERE key='generation'`).get()?.value);
            if (!generations[0] || generations[0] !== generations[1]) throw new Error('Database generation mismatch; restore a verified pair');
            for (const file of [identity, chat]) fs.chmodSync(file, 0o600);
            this.settings(); this.baseline = null;
        } catch (error) { this.close(); throw error; }
    }
    close() { this.db?.close(); this.db = null; releaseLock(this.lock); }
    load(state) {
        for (const [collection, schema] of Object.entries(domains)) {
            const rows = this.db.prepare(`SELECT id,json FROM ${schema}.records WHERE collection=? ORDER BY timestamp,id`).all(collection);
            state[collection] = arrays.has(collection) ? [] : Object.create(null);
            for (const record of rows) {
                const row = JSON.parse(record.json);
                if (collection === 'files') for (const field of ['path', 'archivePath', 'archiveSource']) if (row[field]) row[field] = safePath(this.root, row[field]);
                if (arrays.has(collection)) state[collection].push(row); else state[collection][record.id] = row;
            }
        }
        this.baseline = recordRows(state, this.root);
    }
    save(state) {
        const rows = recordRows(state, this.root), before = this.baseline || new Map();
        this.db.transaction(() => {
            for (const [key, row] of before) if (!rows.has(key)) this.db.prepare(`DELETE FROM ${row.schema}.records WHERE collection=? AND id=?`).run(row.collection,row.key);
            for (const [key, row] of rows) if (before.get(key)?.json !== row.json) this.db.prepare(`INSERT INTO ${row.schema}.records VALUES(?,?,?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET json=excluded.json,timestamp=excluded.timestamp,targetType=excluded.targetType,targetId=excluded.targetId`).run(row.collection,row.key,row.json,row.timestamp,row.targetType,row.targetId);
            for (const schema of ['main','chat']) this.db.prepare(`UPDATE ${schema}.meta SET value=CAST(value AS INTEGER)+1 WHERE key='generation'`).run();
        })(); this.baseline = rows;
    }
    // Kept by backup and restore, so it follows the data rather than the directory.
    installationId() {
        this.db.prepare("INSERT OR IGNORE INTO main.meta VALUES('installationId',?)").run(crypto.randomUUID());
        return this.db.prepare("SELECT value FROM main.meta WHERE key='installationId'").get().value;
    }
    administrator(provision) {
        let existing = this.db.prepare("SELECT value FROM main.meta WHERE key='administrator'").get();
        if (!existing && provision) { this.db.prepare("INSERT INTO main.meta VALUES('administrator',?)").run(JSON.stringify(provision)); existing = { value: JSON.stringify(provision) }; }
        return existing ? JSON.parse(existing.value) : null;
    }
    settings() { const value = JSON.parse(this.db.prepare('SELECT json FROM main.settings WHERE id=1').get().json); this.validate(value); return value; }
    validate(value) {
        for (const [field, max] of [['backupIntervalDays',365],['cleanupIntervalDays',365],['messageRetentionMonths',120]]) if (!Number.isSafeInteger(value[field]) || value[field] < 1 || value[field] > max) throw new Error(`${field} must be an integer from 1 to ${max}`);
        if (value.backupRetentionCount !== null && (!Number.isSafeInteger(value.backupRetentionCount) || value.backupRetentionCount < 1 || value.backupRetentionCount > 100)) throw new Error('Backup retention must be 1–100 snapshots or unset');
        if (value.backupDestination !== null) {
            if (typeof value.backupDestination !== 'string' || value.backupDestination.length > 128) throw new Error('Backup destination must be a relative folder, maximum 128 characters');
            resolveDestination(this,value);
        }
        formatName(value.backupNameFormat);
    }
    updateSettings(input, actor) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Settings must be an object');
        const old = this.settings();
        if (input.revision !== old.revision) throw Object.assign(new Error('Settings changed. Refresh before saving.'), { status: 409 });
        const fields = ['revision','backupIntervalDays','backupRetentionCount','backupDestination','backupNameFormat','messageRetentionMonths','cleanupIntervalDays'];
        if (Object.keys(input).some(key => !fields.includes(key))) throw new Error('Unknown settings field');
        const next = { ...old, ...input, ...(Object.hasOwn(input,'backupDestination') ? {backupLocationVersion:2} : {}), revision: old.revision + 1, changedAt: Date.now(), actor }; this.validate(next);
        this.db.transaction(() => {
            this.db.prepare('UPDATE main.settings SET json=? WHERE id=1').run(JSON.stringify(next));
            this.db.prepare('INSERT INTO main.audit VALUES(?,?,?,?)').run(next.revision,actor,next.changedAt,JSON.stringify({backupLocationVersion:next.backupLocationVersion,...Object.fromEntries(fields.filter(key => key !== 'revision').map(key => [key,next[key]]))}));
        })(); return this.view();
    }
    status(type, result) { const value = this.settings(); value.status[type] = result; this.db.prepare('UPDATE main.settings SET json=? WHERE id=1').run(JSON.stringify(value)); }
    view() {
        const settings = this.settings(), now = Date.now(), ready = settings.backupDestination !== null && settings.backupRetentionCount !== null;
        const due = (kind, days) => (settings.status[kind]?.lastSuccess || settings.anchor) + days * 86400000;
        return { settings, projectRoot: this.projectRoot, backupResolvedDestination: resolveDestination(this,settings), backupProjectRelativeLocation: resolveDestination(this,settings) ? `./${path.relative(this.projectRoot,resolveDestination(this,settings)).split(path.sep).join('/')}/` : DEFAULT_LOCATION, backupNamePreview: formatName(settings.backupNameFormat,now), backupPreviewTime: now, defaultBackupNameFormat: DEFAULT_FORMAT, logoutOnRestart: true, backupReady: ready, setupRequired: ready ? [] : ['Select backup destination and retention count'], nextBackup: ready ? due('backup',settings.backupIntervalDays) : null, nextCleanup: due('cleanup',settings.cleanupIntervalDays), schedulerPollSeconds: 60, cutoff: calendarCutoff(now,settings.messageRetentionMonths) };
    }
}
module.exports = { Storage, safePath, syncFile, calendarCutoff, assertNoSymlinks, VERSION };
