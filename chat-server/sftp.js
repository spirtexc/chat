'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { assertNoSymlinks } = require('./storage');
const DEFAULT_QUOTA = 5_000_000_000;
const MAX_QUOTA = 1_000_000_000_000_000;
const deadline = (user, inactivity) => user.neverExpires === true ? null : (user.lastActivityAt || user.lastLogin || user.registerDate) + inactivity;
// Short-lived protocol admissions arbitrate in the same writer gate as account expiry.
// They are intentionally not restored: after backend restart all old finishes fail closed.
const admissions = new Map();
function pending(user, now) {
    for (const [token, entry] of admissions) {
        if (entry.until <= now) admissions.delete(token);
        else if (entry.userId === user.userId && entry.space === space(user)) return true;
    }
    return false;
}
const expired = (user, inactivity, now = Date.now()) => !!user.deletedAt || (deadline(user, inactivity) !== null && deadline(user, inactivity) <= now && !pending(user, now));
function begin(user, inactivity, now = Date.now()) {
    for (const [token, entry] of admissions) if (entry.until <= now) admissions.delete(token);
    if (user.deletedAt || (deadline(user,inactivity) !== null && deadline(user,inactivity) <= now) || admissions.size >= 64) return null;
    const token = crypto.randomBytes(32).toString('hex');
    admissions.set(token, {userId:user.userId, space:space(user), until:now+2000});
    return token;
}
function finish(user, token, success, now = Date.now()) {
    const entry = admissions.get(token);
    admissions.delete(token);
    if (!entry || entry.userId !== user.userId || entry.until <= now || entry.space !== space(user) || user.deletedAt) return false;
    if (success) user.lastActivityAt = Math.max(user.lastActivityAt || 0, now);
    return true;
}
// Last SFTP activity per account, in its own database: committing one row does not
// touch the chat database or its writer transaction. The chat database picks the
// value up from memory with its next full commit.
function openActivity(dataDir, enabled) {
    const file = path.join(path.resolve(dataDir), 'sftp-activity.sqlite');
    if (!enabled && !fs.existsSync(file)) return null;
    assertNoSymlinks(file);
    const db = new (require('better-sqlite3'))(file);
    db.pragma('journal_mode = WAL'); db.pragma('synchronous = FULL');
    db.exec('CREATE TABLE IF NOT EXISTS activity (userId TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    fs.chmodSync(file, 0o600);
    const upsert = db.prepare('INSERT INTO activity VALUES(?,?) ON CONFLICT(userId) DO UPDATE SET at=max(at,excluded.at)');
    const read = db.prepare('SELECT at FROM activity WHERE userId=?');
    return {
        record(user) { upsert.run(user.userId, user.lastActivityAt); },
        apply(users) {
            for (const user of Object.values(users)) {
                const at = read.get(user.userId)?.at;
                if (at > (user.lastActivityAt || 0)) user.lastActivityAt = at;
            }
        },
        close() { db.close(); },
    };
}
// Loopback upstream is not a bypass: SFTPGo accepts one-use gateway tickets only.
const tickets = new Map();
function ticket(user, now = Date.now()) {
    for (const [key, value] of tickets) if(value.until<=now)tickets.delete(key);
    if(tickets.size>=128)throw new Error('SFTP authentication busy');
    const value=crypto.randomBytes(32).toString('hex');
    tickets.set(value,{userId:user.userId,space:space(user),until:now+5000});return value;
}
function redeem(user, value, now = Date.now()) {
    const entry=tickets.get(value);tickets.delete(value);
    return !!entry && entry.until>now && entry.userId===user.userId && entry.space===space(user);
}
function space(user) { if (!/^user_[0-9]+_[a-f0-9]{16}$/.test(user.userId || '') || (user.sftpSpaceId && !/^[a-f0-9]{32}$/.test(user.sftpSpaceId))) throw new Error('Invalid SFTP account identity'); if (!user.sftpSpaceId) user.sftpSpaceId = crypto.randomBytes(16).toString('hex'); return `${user.userId}_${user.sftpSpaceId}`; }
// SFTP is opened per account by the administrator. No field means 'none'.
const STATES = ['requested', 'approved', 'declined'];
const accessState = user => STATES.includes(user.sftpAccess) ? user.sftpAccess : 'none';
const approved = user => user.sftpAccess === 'approved';
const validQuota = value => Number.isSafeInteger(value) && value >= 1 && value <= MAX_QUOTA;
function validatePolicy(body) {
    if (!body || typeof body.neverExpires !== 'boolean' || !validQuota(body.quotaBytes)) throw new Error('Provide neverExpires and an integer quotaBytes between 1 and 1000000000000000');
    return { neverExpires: body.neverExpires, sftpQuotaBytes: body.quotaBytes };
}
function readConfig(env = process.env, dataDir) {
    if (!env.SFTP_ROOT && !env.SFTP_SHARED_SECRET) return null;
    if (!path.isAbsolute(env.SFTP_ROOT || '') || !/^[a-f0-9]{64}$/i.test(env.SFTP_SHARED_SECRET || '')) throw new Error('SFTP requires absolute SFTP_ROOT and a 64-hex SFTP_SHARED_SECRET');
    const root = path.resolve(env.SFTP_ROOT), project = path.resolve(__dirname, '..');
    // Personal bytes and SFTPGo state must never be reachable by website backup traversal.
    for (const excluded of [path.resolve(dataDir), project]) {
        if (root === excluded || root.startsWith(excluded + path.sep) || excluded.startsWith(root + path.sep)) throw new Error('SFTP_ROOT must be outside project and website data trees');
    }
    assertNoSymlinks(root);
    fs.mkdirSync(root, {recursive:true, mode:0o700}); fs.chmodSync(root,0o700);
    return {root, secret:env.SFTP_SHARED_SECRET};
}
function authorized(req, secret) {
    const actual = Buffer.from(req.get('authorization') || ''); const expected = Buffer.from(`Bearer ${secret}`);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected) && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
}
// The account's name inside SFTPGo, unchanged by a website rename.
const loginName = user => user.sftpName || user.username;
function descriptor(user, root, inactivity) {
    return {status:1, username:loginName(user), home_dir:path.join(root,'homes',space(user)), public_keys:[], virtual_folders:[],
        quota_size:user.sftpQuotaBytes ?? DEFAULT_QUOTA, quota_files:0, max_sessions:4, expiration_date:deadline(user,inactivity) || 0,
        permissions:{'/':['list','download','upload','overwrite','delete','rename','create_dirs']},
        filters:{denied_login_methods:['publickey','keyboard-interactive','publickey+password','publickey+keyboard-interactive'], denied_protocols:['FTP','DAV','HTTP'], user_type:''}, filesystem:{provider:0}};
}
module.exports = {openActivity, loginName, begin, finish, ticket, redeem, DEFAULT_QUOTA, MAX_QUOTA, deadline, expired, space, accessState, approved, validQuota, validatePolicy, readConfig, authorized, descriptor};
