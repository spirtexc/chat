'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { assertNoSymlinks } = require('./storage');
const DEFAULT_QUOTA = 5_000_000_000;
const MAX_QUOTA = 1_000_000_000_000_000;
const deadline = (user, inactivity) => user.neverExpires === true ? null : (user.lastActivityAt || user.lastLogin || user.registerDate) + inactivity;
const expired = (user, inactivity, now = Date.now()) => !!user.deletedAt || (deadline(user, inactivity) !== null && deadline(user, inactivity) <= now);
function space(user) { if (!/^user_[0-9]+_[a-f0-9]{16}$/.test(user.userId || '') || (user.sftpSpaceId && !/^[a-f0-9]{32}$/.test(user.sftpSpaceId))) throw new Error('Invalid SFTP account identity'); if (!user.sftpSpaceId) user.sftpSpaceId = crypto.randomBytes(16).toString('hex'); return `${user.userId}_${user.sftpSpaceId}`; }
function validatePolicy(body) {
    if (!body || typeof body.neverExpires !== 'boolean' || !Number.isSafeInteger(body.quotaBytes) || body.quotaBytes < 1 || body.quotaBytes > MAX_QUOTA) throw new Error('Provide neverExpires and an integer quotaBytes between 1 and 1000000000000000');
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
function descriptor(user, root, inactivity) {
    return {status:1, username:user.username, home_dir:path.join(root,'homes',space(user)), public_keys:[], virtual_folders:[],
        quota_size:user.sftpQuotaBytes ?? DEFAULT_QUOTA, quota_files:0, max_sessions:4, expiration_date:deadline(user,inactivity) || 0,
        permissions:{'/':['list','download','upload','overwrite','delete','rename','create_dirs']},
        filters:{denied_login_methods:['publickey','keyboard-interactive','publickey+password','publickey+keyboard-interactive'], denied_protocols:['FTP','DAV','HTTP'], user_type:''}, filesystem:{provider:0}};
}
module.exports = {DEFAULT_QUOTA, MAX_QUOTA, deadline, expired, space, validatePolicy, readConfig, authorized, descriptor};
