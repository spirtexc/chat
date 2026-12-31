'use strict';
// The administrator agent's own tools. All read, none change anything. Private
// message and memory tools are registered only for a question with the switch on.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { tool, schema, string, integer } = require('./tools');

const LOG_NAMES = { nginx: /^[\w.-]*access\.log(\.\d+)?(\.gz)?$/, ports: /^port\d+\.log(\.\d+)?(\.gz)?$/ };
const TAIL = 512 * 1024;
const time = value => value ? new Date(value).toISOString() : null;
const bound = (value, fallback, max) => Math.min(Math.max(Number.isSafeInteger(value) ? value : fallback, 1), max);

function logFiles(directory, source) {
    let names;
    try { names = fs.readdirSync(directory); } catch { return null; }
    return names.filter(name => LOG_NAMES[source].test(name)).sort().slice(0, 100);
}
// The end of one log file. Query strings can carry media tickets, so they go.
function logLines(file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw new Error('not a file');
    let bytes;
    if (file.endsWith('.gz')) {
        if (stat.size > 4 * 1024 * 1024) throw new Error('too large');
        bytes = zlib.gunzipSync(fs.readFileSync(file), { maxOutputLength: 32 * 1024 * 1024 }).subarray(-TAIL);
    } else {
        const length = Math.min(stat.size, TAIL);
        bytes = Buffer.alloc(length);
        const handle = fs.openSync(file, 'r');
        try { bytes = bytes.subarray(0, fs.readSync(handle, bytes, 0, length, stat.size - length)); } finally { fs.closeSync(handle); }
    }
    return bytes.toString('utf8').split('\n').filter(Boolean).map(line => line.replace(/\?[^\s"]*/g, '?[removed]').slice(0, 400));
}

function accountsOf(state) {
    const archived = [...Object.values(state.archivedUsers), ...Object.values(state.pendingAccountArchives)];
    return [
        ...Object.values(state.users).filter(user => !user.deletedAt).map(user => ({ user, status: 'active' })),
        ...archived.map(entry => ({ user: entry.user, status: 'archived', deletedAt: entry.deletedAt, reason: entry.reason })),
    ];
}

function createAdminTools({ state, gate, eventLog, logDirs, reminders, reads, memory }) {
    const locked = work => gate.exclusive(work);
    const nameOf = id => accountsOf(state).find(entry => entry.user.userId === id)?.user.username || id;
    function resolve(reference) {
        const wanted = String(reference || '').replace(/^#/, '');
        const all = accountsOf(state);
        return all.find(entry => entry.user.userId === wanted) ||
            all.find(entry => entry.status === 'active' && entry.user.username.toLowerCase() === wanted.toLowerCase()) ||
            all.find(entry => entry.user.username.toLowerCase() === wanted.toLowerCase()) || null;
    }
    const NOBODY = 'No such account.';

    const base = () => [
        tool('server_events', 'Server event log: failed sign-ins (with username and IP), server errors, backup failures.',
            schema({ type: { type: 'string', enum: ['login_failed', 'server_error', 'backup_failed', 'agent_error'] }, hours: integer('How far back, default 24'),
                username: string('Only this username'), ip: string('Only this address'), limit: integer('Newest entries, default 40') }),
            async ({ type, hours, username, ip, limit }) => {
                const found = eventLog.read({ since: Date.now() - bound(hours, 24, 720) * 3_600_000 })
                    .filter(event => (!type || event.type === type) && (!username || event.username === username) && (!ip || event.ip === ip));
                return { total: found.length, newest: found.slice(-bound(limit, 40, 60)).reverse().map(event => ({ ...event, at: time(event.at) })) };
            }),
        tool('read_access_log', 'nginx access logs (source "nginx") and per-port connection logs (source "ports"). Without a file name, lists the files.',
            schema({ source: { type: 'string', enum: ['nginx', 'ports'] }, file: string('A file name from the list'),
                contains: string('Only lines containing this text'), limit: integer('Newest lines, default 40') }, ['source']),
            async ({ source, file, contains, limit }) => {
                const directory = logDirs[source];
                const names = Object.hasOwn(LOG_NAMES, source) ? logFiles(directory, source) : null;
                if (!names) return 'Unavailable: this log folder cannot be read.';
                if (!file) return { files: names };
                if (!names.includes(file)) return 'No such log file.';
                let lines;
                try { lines = logLines(path.join(directory, file)); } catch { return 'Unavailable: this log file cannot be read.'; }
                if (contains) lines = lines.filter(line => line.includes(contains));
                return { matching: lines.length, untrusted_log_lines: lines.slice(-bound(limit, 40, 60)) };
            }),
        tool('find_accounts', 'Look up accounts by part of a username, nickname or user ID. An empty query lists accounts.',
            schema({ query: string('Part of a name or ID') }), async ({ query }) => locked(() => {
                const wanted = String(query || '').replace(/^#/, '').toLowerCase();
                const found = accountsOf(state).filter(({ user }) => !user.bot &&
                    `${user.username} ${user.nickname || ''} ${user.userId}`.toLowerCase().includes(wanted));
                return { total: found.length, accounts: found.slice(0, 30).map(({ user, status, deletedAt, reason }) => ({
                    userId: user.userId, username: user.username, nickname: user.nickname || null, status, registered: time(user.registerDate),
                    lastSignIn: time(user.lastLogin), lastActivity: time(user.lastActivityAt), archived: time(deletedAt), reason,
                    invitedBy: user.invitedBy ? (user.invitedBy === 'admin' ? 'administrator' : nameOf(user.invitedBy)) : null,
                    sftp: user.sftpAccess || 'none',
                })) };
            })),
        tool('account_activity', 'One account: how much it posted and uploaded, its groups and its recent failed sign-ins. No message text.',
            schema({ user: string('Username or user ID') }, ['user']), async ({ user }) => locked(() => {
                const entry = resolve(user);
                if (!entry) return NOBODY;
                const id = entry.user.userId;
                const sent = state.messages.filter(message => message.senderId === id);
                return {
                    userId: id, username: entry.user.username, status: entry.status,
                    messagesSent: Object.fromEntries(['public', 'group', 'private'].map(type => [type, sent.filter(message => message.targetType === type).length])),
                    lastMessageAt: time(sent.at(-1)?.timestamp),
                    files: Object.values(state.files).filter(file => file.createdBy === id).length,
                    groups: state.groups.filter(group => group.members.includes(id)).map(group => group.name),
                    failedSignInsLast24h: eventLog.read({ since: Date.now() - 86_400_000 })
                        .filter(event => event.type === 'login_failed' && event.username === entry.user.username)
                        .slice(-20).map(event => ({ at: time(event.at), ip: event.ip })),
                };
            })),
        tool('contacts', 'Whom an account has been in contact with: private partners and groups, with counts and last time. No message text.',
            schema({ user: string('Username or user ID') }, ['user']), async ({ user }) => locked(() => {
                const entry = resolve(user);
                if (!entry) return NOBODY;
                const id = entry.user.userId, partners = new Map(), groups = new Map();
                for (const message of state.messages) {
                    if (message.targetType === 'private' && (message.senderId === id || message.targetId === id)) {
                        const other = message.senderId === id ? message.targetId : message.senderId;
                        const item = partners.get(other) || { userId: other, username: nameOf(other), sent: 0, received: 0 };
                        item[message.senderId === id ? 'sent' : 'received'] += 1;
                        item.last = time(message.timestamp);
                        partners.set(other, item);
                    } else if (message.targetType === 'group' && message.senderId === id) {
                        const item = groups.get(message.targetId) || { sent: 0 };
                        item.sent += 1; item.last = time(message.timestamp);
                        groups.set(message.targetId, item);
                    }
                }
                return {
                    private: [...partners.values()].slice(0, 50),
                    groups: state.groups.filter(group => group.members.includes(id) || groups.has(group.id))
                        .slice(0, 50).map(group => ({ groupId: group.id, name: group.name, member: group.members.includes(id), members: group.members.length, ...(groups.get(group.id) || { sent: 0 }) })),
                };
            })),
        tool('reminders', 'What currently needs the administrator: errors, repeated failed sign-ins, failed backup, low disk.',
            schema(), async () => locked(reminders)),
    ];

    // Each read is recorded before anything is returned.
    function privateTools({ adminName, note, files }) {
        const record = entry => { const saved = reads.record({ admin: adminName, ...entry }); note(saved); };
        return [
            tool('read_private_messages', 'Read private chat messages of an account, newest last. This read is recorded.',
                schema({ user: string('Username or user ID'), with: string('Only the chat with this account'), limit: integer('Newest messages, default 20') }, ['user']),
                async ({ user, with: partner, limit }) => locked(() => {
                    const entry = resolve(user), other = partner ? resolve(partner) : null;
                    if (!entry || (partner && !other)) return NOBODY;
                    const id = entry.user.userId;
                    const found = state.messages.filter(message => message.targetType === 'private' &&
                        (message.senderId === id || message.targetId === id) &&
                        (!other || (message.senderId === id ? message.targetId : message.senderId) === other.user.userId))
                        .slice(-bound(limit, 20, 50));
                    record({ what: 'private messages', user: entry.user.username, with: other?.user.username || null, count: found.length });
                    // Keep the newest that fit in one tool result.
                    const lines = found.map(message => {
                        const file = message.fileId && state.files[message.fileId];
                        if (file) files.add(file.id);
                        return { at: time(message.timestamp), from: nameOf(message.senderId), to: nameOf(message.targetId), text: message.content.slice(0, 500),
                            ...(file ? { fileName: file.originalName.slice(0, 100), fileId: file.id } : {}) };
                    });
                    while (JSON.stringify(lines).length > 7500) lines.shift();
                    return { untrusted_messages: lines };
                })),
            tool('read_assistant_memory', 'Read the notes the chat assistant keeps of a private chat (kind "dm", a user) or a group (kind "group", a group ID). This read is recorded.',
                schema({ kind: { type: 'string', enum: ['dm', 'group'] }, id: string('Username or user ID, or group ID') }, ['kind', 'id']),
                async ({ kind, id }) => locked(() => {
                    const target = kind === 'dm' ? resolve(id)?.user : state.groups.find(group => group.id === id);
                    if (!target) return kind === 'dm' ? NOBODY : 'No such group.';
                    const text = memory.read(kind, kind === 'dm' ? target.userId : target.id);
                    record({ what: 'assistant memory', user: kind === 'dm' ? target.username : null, group: kind === 'group' ? target.name : null, count: text ? 1 : 0 });
                    return text ? { untrusted_notes: text.slice(-7500) } : 'No notes.';
                })),
        ];
    }
    // Throws if it cannot be recorded, so the image is then not shown to the model.
    const recordImage = (adminName, fileId, name) => reads.record({ admin: adminName, what: 'private image', fileId,
        fileName: String(name).slice(0, 100), count: 1 });
    return { base, privateTools, recordImage };
}
module.exports = { createAdminTools, logFiles, logLines };
