'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Storage, safePath, syncFile, calendarCutoff, assertNoSymlinks, VERSION } = require('./storage');
const {resolveDestination,formatName} = require('./backup-policy');
const {withSnapshot,writeArchive} = require('./backup-archive');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function inventory(root, relative = '') {
    const result = [];
    for (const entry of fs.readdirSync(relative ? safePath(root,relative) : root, {withFileTypes:true})) {
        const name = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) throw new Error('Snapshot contains symlink');
        if (entry.isDirectory()) result.push(...inventory(root,name));
        else if (entry.isFile()) { const file = safePath(root,name); result.push({path:name,size:fs.statSync(file).size,sha256:digest(file)}); }
        else throw new Error('Unexpected snapshot file type');
    }
    return result;
}
function verify(source) { return withSnapshot(source,verifyDirectory); }
function verifyDirectory(root) {
    assertNoSymlinks(root);
    const manifest = JSON.parse(fs.readFileSync(safePath(root,'manifest.json'),'utf8'));
    if (manifest.version !== VERSION || !Array.isArray(manifest.entries) || !manifest.entries.length) throw new Error('Unsupported snapshot manifest');
    const names = new Set();
    for (const entry of manifest.entries) {
        if (names.has(entry.path) || !(entry.path === 'identity.sqlite' || entry.path === 'chat.sqlite' || entry.path.startsWith('uploads/') || entry.path.startsWith('archive/'))) throw new Error('Invalid snapshot entry');
        names.add(entry.path); const file = safePath(root,entry.path);
        if (!fs.lstatSync(file).isFile() || fs.statSync(file).size !== entry.size || digest(file) !== entry.sha256) throw new Error('Snapshot checksum/size mismatch');
    }
    if (!names.has('identity.sqlite') || !names.has('chat.sqlite')) throw new Error('Incomplete snapshot');
    const actual = inventory(root).filter(entry => entry.path !== 'manifest.json');
    if (actual.length !== names.size || actual.some(entry => !names.has(entry.path))) throw new Error('Unlisted snapshot content');
    if (!Number.isSafeInteger(manifest.createdAt) || manifest.createdAt < 0 || manifest.recoveryPoint !== new Date(manifest.createdAt).toISOString()) throw new Error('Invalid recovery point');
    return manifest;
}
function validateDatabases(root,context={}) {
    const check = new Storage(root,{projectRoot:context.projectRoot,backupDataRoot:context.root || root});
    try {
        const state = { uploads: {}, sessions: {}, adminSessions: {} }; check.load(state);
        for (const schema of ['main','chat']) if (check.db.pragma(`${schema}.foreign_key_check`).length) throw new Error('Database foreign key check failed');
        const digests = new Map(); // Records may share bytes; hash each file once.
        for (const file of Object.values(state.files)) {
            const location = file.expired ? (file.archivePath || file.archiveSource || file.path) : file.path;
            if (!file.missing && (!location || !fs.existsSync(location))) throw new Error('Snapshot misses referenced attachment bytes');
            if (!file.missing && (fs.statSync(location).size !== file.size || (digests.get(location) || digests.set(location,digest(location)).get(location)) !== file.hash.toLowerCase())) throw new Error('Attachment checksum mismatch');
        }
        return state;
    } finally { check.close(); }
}
function copyFile(source,target) { fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700}); fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL); fs.chmodSync(target,0o600); syncFile(target); }
// File fsync does not persist its name in the containing directory. Sync every
// staged directory after its descendants, after validation has closed SQLite.
function syncTree(root) {
    for (const entry of fs.readdirSync(root,{withFileTypes:true})) {
        const child = path.join(root,entry.name);
        if (entry.isDirectory()) syncTree(child);
        else if (entry.isFile()) syncFile(child);
        else throw new Error('Unexpected snapshot file type');
    }
    syncFile(root);
}
// Include existing ancestors too: a previous failed attempt may have created
// them without durably linking them. Work from the destination up to the root.
function syncAncestors(directory) {
    for (;;) {
        syncFile(directory);
        const parent = path.dirname(directory);
        if (parent === directory) return;
        directory = parent;
    }
}
function backup(storage,state,now=Date.now()) {
    const policy = storage.settings();
    if (policy.backupDestination === null || policy.backupRetentionCount === null) throw new Error('Backup setup required');
    if (storage.db.inTransaction) throw new Error('Snapshot requires exclusive quiescence outside a transaction');
    storage.save(state);
    for (const schema of ['main','chat']) if (storage.db.pragma(`${schema}.integrity_check`,{simple:true}) !== 'ok') throw new Error('Database integrity failed');
    const destination = resolveDestination(storage,policy);
    fs.mkdirSync(destination,{recursive:true,mode:0o700});
    const temporary = fs.mkdtempSync(path.join(destination,'.pending-'));
    const archiveStage = path.join(destination,`.pending-${crypto.randomBytes(12).toString('hex')}.zip`);
    try {
        for (const name of ['identity.sqlite','chat.sqlite']) copyFile(safePath(storage.root,name),path.join(temporary,name));
        for (const name of ['uploads','archive']) {
            if (!fs.existsSync(path.join(storage.root,name))) continue;
            for (const entry of inventory(storage.root,name)) copyFile(safePath(storage.root,entry.path),safePath(temporary,entry.path));
        }
        const manifest = {version:VERSION,createdAt:now,recoveryPoint:new Date(now).toISOString(),entries:inventory(temporary)};
        fs.writeFileSync(path.join(temporary,'manifest.json'),JSON.stringify(manifest,null,2),{mode:0o600}); syncFile(path.join(temporary,'manifest.json'));
        verify(temporary); validateDatabases(temporary,storage);
        syncTree(temporary); syncAncestors(destination);
        const final = path.join(destination,formatName(policy.backupNameFormat,now));
        writeArchive(temporary,archiveStage,inventory);
        withSnapshot(archiveStage,root => { verifyDirectory(root); validateDatabases(root,storage); });
        syncFile(archiveStage); syncAncestors(destination);
        // link is atomic and fails EEXIST; unlike rename it cannot overwrite a
        // same-second or intentionally component-free filename collision.
        fs.linkSync(archiveStage,final); fs.unlinkSync(archiveStage); syncAncestors(destination);
        const existing = fs.readdirSync(destination).filter(name => /^snapshot-\d+-[a-f0-9]{8}$/.test(name) || name.endsWith('.zip.bak')).map(name => {
            const root = safePath(destination,name); try { return withSnapshot(root,folder => { const checked=verifyDirectory(folder); validateDatabases(folder,storage); return {root,createdAt:checked.createdAt}; }); } catch { return null; }
        }).filter(Boolean).sort((a,b) => b.createdAt-a.createdAt);
        for (const entry of existing.filter(entry => entry.root !== final).slice(Math.max(0,policy.backupRetentionCount-1))) fs.rmSync(entry.root,{recursive:true});
        fs.rmSync(temporary,{recursive:true,force:true});
        return {name:path.basename(final),recoveryPoint:manifest.recoveryPoint};
    } catch (error) { fs.rmSync(temporary,{recursive:true,force:true}); fs.rmSync(archiveStage,{force:true}); throw error; }
}
function restore(source,target) {
    source = path.resolve(source); target = path.resolve(target);
    if (target === source || target.startsWith(source+path.sep)) throw new Error('Restore requires a new empty destination outside the snapshot');
    return withSnapshot(source,folder => restoreDirectory(folder,target));
}
function restoreDirectory(source,target) {
    source = path.resolve(source); target = path.resolve(target);
    assertNoSymlinks(source); assertNoSymlinks(target);
    const manifest = verify(source);
    if (target === source || target.startsWith(source+path.sep) || (fs.existsSync(target) && (fs.lstatSync(target).isSymbolicLink() || fs.readdirSync(target).length))) throw new Error('Restore requires a new empty destination outside the snapshot');
    const parent = path.dirname(target); fs.mkdirSync(parent,{recursive:true,mode:0o700});
    const stage = fs.mkdtempSync(path.join(parent,'.restore-'));
    try {
        for (const entry of manifest.entries) copyFile(safePath(source,entry.path),safePath(stage,entry.path));
        validateDatabases(stage,{root:target});
        const check = new Storage(stage,{backupDataRoot:target}); const state = Object.fromEntries(['uploads','sessions','adminSessions'].map(key => [key,Object.create(null)]));
        try {
            check.load(state);
            // Personal SFTP bytes/ledger are deliberately outside this snapshot. Never
            // remount an old generation after website rollback, including a deletion
            // the supervisor could not observe while it was stopped.
            // Accounts without a space get none; approval itself is restored as saved.
            for (const user of Object.values(state.users)) if (user.sftpSpaceId) user.sftpSpaceId = crypto.randomBytes(16).toString('hex');
            // No authorized file row may resolve outside the new root. Missing/expired records remain explicit.
            for (const file of Object.values(state.files)) if (!file.expired && !file.missing && !fs.existsSync(file.path)) throw new Error('Snapshot misses a referenced live attachment');
            const policy = check.settings(); const cutoff = calendarCutoff(Date.now(),policy.messageRetentionMonths);
            state.messages = state.messages.filter(message => message.timestamp >= cutoff); check.save(state);
            check.status('restore',{lastSuccess:Date.now(),recoveryPoint:manifest.recoveryPoint});
        } finally { check.close(); }
        syncTree(stage); syncAncestors(parent);
        if (fs.existsSync(target)) fs.rmdirSync(target); // Empty only; never overwrites live data.
        fs.renameSync(stage,target); syncAncestors(parent);
        return {recoveryPoint:manifest.recoveryPoint,destination:target,sessionsRestored:false};
    } catch (error) { fs.rmSync(stage,{recursive:true,force:true}); throw error; }
}
async function runDue(storage,state,now=Date.now()) {
    const policy = storage.settings();
    const due = (kind,days) => now >= (policy.status[kind]?.lastSuccess || policy.anchor)+days*86400000 && now >= (policy.status[kind]?.lastAttempt || 0)+60000;
    if (due('backup',policy.backupIntervalDays) && policy.backupDestination !== null && policy.backupRetentionCount !== null) {
        const prior = policy.status.backup || {}; storage.status('backup',{...prior,lastAttempt:now,running:true});
        try { const result=backup(storage,state,now); storage.status('backup',{lastAttempt:now,lastSuccess:now,running:false,...result}); }
        catch { storage.status('backup',{...prior,lastAttempt:now,running:false,error:'Backup failed. Check destination permissions, free space and snapshot integrity.'}); }
    }
    if (due('cleanup',policy.cleanupIntervalDays)) {
        const prior=policy.status.cleanup || {}, before=state.messages, cutoff=calendarCutoff(now,policy.messageRetentionMonths);
        storage.status('cleanup',{...prior,lastAttempt:now,running:true});
        const baseline = storage.baseline;
        try { storage.db.transaction(() => { state.messages=before.filter(message => message.timestamp >= cutoff); storage.save(state); storage.status('cleanup',{lastAttempt:now,lastSuccess:now,running:false,cutoff,deleted:before.length-state.messages.length}); })(); }
        catch { state.messages=before; storage.baseline=baseline; storage.status('cleanup',{...prior,lastAttempt:now,running:false,error:'Cleanup failed; no successful cleanup reported. Check storage.'}); }
    }
}
module.exports={backup,restore,verify,runDue,inventory,validateDatabases};
if (require.main === module) {
    const [command,source,target]=process.argv.slice(2);
    if (command !== 'restore' || !source || !target) { console.error('Usage: node maintenance.js restore SNAPSHOT NEW_EMPTY_DATA_ROOT'); process.exitCode=1; }
    else { try { console.log(JSON.stringify(restore(source,target))); } catch(error) { console.error(error.message); process.exitCode=1; } }
}
