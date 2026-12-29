'use strict';
// SFTP on request: states, administrator decisions and what the supervisor is told.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ADMIN = { username: 'access_admin', password: 'access-admin-password' };
const PASSWORD = 'access-pass-1';
const SECRET = 'c'.repeat(64);

const freePort = () => new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => { const { port } = listener.address(); listener.close(() => resolve(port)); });
});

async function start(t, { configured = true, seed } = {}) {
    const port = await freePort(), base = `http://127.0.0.1:${port}`;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-sftp-access-')), dataDir = path.join(root, 'data');
    seed?.(dataDir);
    let server;
    const app = { dataDir };
    app.call = async (route, { token, body, method = body ? 'POST' : 'GET' } = {}) => {
        const response = await fetch(base + route, { method, signal: AbortSignal.timeout(10_000),
            headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
            body: body && JSON.stringify(body) });
        const text = await response.text();
        return { status: response.status, data: text ? JSON.parse(text) : null };
    };
    app.stop = async () => {
        if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
    };
    app.run = async () => {
        server = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: 'ignore',
            env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: dataDir,
                ADMIN_USERNAME: ADMIN.username, ADMIN_PASSWORD: ADMIN.password,
                SFTP_ROOT: configured ? path.join(root, 'personal') : '', SFTP_SHARED_SECRET: configured ? SECRET : '' } });
        for (let i = 0; ; i++) {
            try { await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(500) }); break; }
            catch (error) {
                if (i === 600 || server.exitCode !== null) throw error;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        app.admin = (await app.call('/api/admin/login', { body: ADMIN })).data.token;
    };
    t.after(async () => { await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
    await app.run();
    app.register = async username => {
        const invite = (await app.call('/api/admin/invites', { token: app.admin, body: { count: 1 } })).data.invites[0].code;
        const result = await app.call('/api/login', { body: { username, password: PASSWORD, inviteCode: invite } });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        return result.data;
    };
    app.own = async user => (await app.call('/api/profile/sftp', { token: user.token })).data;
    app.request = user => app.call('/api/profile/sftp/request', { token: user.token, method: 'POST' });
    app.decide = (user, body, token = app.admin) => app.call(`/api/admin/users/${user.userId}/sftp`, { token, body });
    app.row = async user => (await app.call('/api/admin/users', { token: app.admin })).data.users.find(row => row.userId === user.userId);
    // What the supervisor does in one sweep.
    app.control = (action, body) => app.call(`/internal/sftp/${action}`, { token: SECRET, body });
    app.tick = async (revoked = []) => {
        const listed = (await app.control('tick', { serviceUp: false, revoked })).data.users;
        const managed = listed.map(user => user.space);
        const result = await app.control('tick', { serviceUp: true, revoked, managed,
            usage: Object.fromEntries(listed.map(user => [user.username, 7])) });
        return result.data.users;
    };
    app.signIn = username => app.control('gateway-auth', { username, password: PASSWORD, protocol: 'SSH', ip: '127.0.0.1' });
    return app;
}

test('request, decline, approve, resize, turn off and approve again', async t => {
    const app = await start(t);
    const amy = await app.register('amy_user');
    assert.deepEqual(await app.own(amy), { state: 'none', serviceEnabled: true, quotaBytes: null, usedBytes: null, remainingBytes: null });
    assert.deepEqual(await app.tick(), [], 'no personal space before approval');
    assert.equal((await app.signIn('amy_user')).status, 403);

    assert.equal((await app.call('/api/profile/sftp')).status, 401);
    assert.equal((await app.call('/api/profile/sftp/request', { method: 'POST' })).status, 401);
    assert.equal((await app.decide(amy, { access: 'approved' }, amy.token)).status, 401, 'administrator only');
    assert.equal((await app.decide(amy, { access: 'off' })).status, 409);
    assert.equal((await app.decide(amy, { access: 'declined' })).status, 409, 'nothing to decline');
    for (const body of [{}, { access: 'yes' }, { access: 'approved', quotaBytes: 0 }, { access: 'approved', quotaBytes: 1.5 },
        { access: 'approved', quotaBytes: '5' }, { access: 'declined', quotaBytes: 5 }]) {
        assert.equal((await app.decide(amy, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await app.decide({ userId: 'user_1_0000000000000000' }, { access: 'approved' })).status, 404);

    assert.equal((await app.request(amy)).data.state, 'requested');
    const asked = (await app.row(amy)).sftpRequestedAt;
    assert.ok(asked);
    assert.equal((await app.request(amy)).data.state, 'requested');
    assert.equal((await app.row(amy)).sftpRequestedAt, asked, 'asking twice changes nothing');
    assert.deepEqual(await app.tick(), []);
    assert.equal((await app.decide(amy, { access: 'declined' })).status, 200);
    assert.equal((await app.own(amy)).state, 'declined');
    assert.equal((await app.request(amy)).data.state, 'requested', 'a declined user may ask again');

    // The state is stored with the account.
    await app.stop(); await app.run();
    assert.equal((await app.row(amy)).sftpAccess, 'requested');
    const token = (await app.call('/api/login', { body: { username: 'amy_user', password: PASSWORD } })).data.token;
    amy.token = token;

    assert.equal((await app.decide(amy, { access: 'approved' })).data.quotaBytes, 5_000_000_000);
    assert.equal((await app.row(amy)).sftpRequestedAt, null);
    const [first] = await app.tick();
    assert.equal(first.enabled, true);
    assert.equal(first.quotaBytes, 5_000_000_000);
    assert.deepEqual(await app.own(amy), { state: 'approved', serviceEnabled: true, quotaBytes: 5_000_000_000, usedBytes: 7, remainingBytes: 4_999_999_993 });
    assert.equal((await app.request(amy)).data.state, 'approved', 'asking does not undo an approval');
    const session = await app.signIn('amy_user');
    assert.equal(session.status, 200);
    const identity = { username: 'amy_user', space: first.space, version: session.data.authVersion };
    assert.equal((await app.control('begin', identity)).status, 200);

    assert.equal((await app.decide(amy, { access: 'approved', quotaBytes: 12_000_000_000 })).status, 200);
    assert.equal((await app.tick())[0].quotaBytes, 12_000_000_000);

    assert.equal((await app.decide(amy, { access: 'off' })).status, 200);
    const [off] = await app.tick();
    assert.equal(off.space, first.space, 'still listed, so the supervisor keeps the files');
    assert.equal(off.enabled, false);
    assert.equal((await app.signIn('amy_user')).status, 403);
    assert.equal((await app.control('begin', identity)).status, 403);
    assert.deepEqual(await app.own(amy), { state: 'none', serviceEnabled: true, quotaBytes: null, usedBytes: null, remainingBytes: null });
    // A space the supervisor revoked is not replaced while access is off.
    assert.equal((await app.tick([first.space]))[0].space, first.space);

    assert.equal((await app.decide(amy, { access: 'approved' })).status, 200);
    const [again] = await app.tick();
    assert.equal(again.space, first.space, 'the same home comes back');
    assert.equal(again.quotaBytes, 12_000_000_000);
    assert.equal((await app.control('begin', identity)).status, 403, 'a connection from before stays closed');

    // Deletion still drops the space; a restored account keeps the decision with an empty space.
    assert.equal((await app.call('/api/account', { token: amy.token, method: 'DELETE' })).status, 200);
    assert.deepEqual(await app.tick(), []);
    assert.equal((await app.call(`/api/admin/accounts/${amy.userId}/restore`, { token: app.admin, method: 'POST' })).status, 200);
    assert.equal((await app.row(amy)).sftpAccess, 'approved');
    const [restored] = await app.tick();
    assert.notEqual(restored.space, first.space);
    assert.equal(restored.enabled, true);
});

test('an account from before approval keeps its space, closed; restore gives no new space', async t => {
    const old = { userId: 'user_100_0000000000000001', username: 'old_timer', sftpSpaceId: '1'.repeat(32), sftpQuotaBytes: 9 };
    const app = await start(t, { seed: dataDir => {
        const { Storage } = require('./storage');
        const storage = new Storage(dataDir), state = { uploads: {}, sessions: {}, adminSessions: {} };
        storage.load(state);
        state.users[old.username] = { ...old, passwordHash: Buffer.from(PASSWORD).toString('base64'), registerDate: Date.now(), lastActivityAt: Date.now() };
        storage.save(state); storage.close();
    } });
    const [listed] = await app.tick();
    assert.equal(listed.space, `${old.userId}_${old.sftpSpaceId}`);
    assert.equal(listed.enabled, false);
    assert.equal((await app.row(old)).sftpAccess, 'none');
    assert.equal((await app.signIn(old.username)).status, 403);

    const zed = await app.register('zed_user');
    assert.equal((await app.call('/api/account', { token: zed.token, method: 'DELETE' })).status, 200);
    assert.equal((await app.call(`/api/admin/accounts/${zed.userId}/restore`, { token: app.admin, method: 'POST' })).status, 200);
    assert.equal((await app.row(zed)).sftpAccess, 'none');
    assert.deepEqual((await app.tick()).map(user => user.userId), [old.userId]);
});

test('without the SFTP service, requests and approvals are still recorded', async t => {
    const app = await start(t, { configured: false });
    const bea = await app.register('bea_user');
    assert.deepEqual((await app.request(bea)).data, { state: 'requested', serviceEnabled: false, quotaBytes: null, usedBytes: null, remainingBytes: null });
    assert.equal((await app.decide(bea, { access: 'approved', quotaBytes: 2_000_000_000 })).status, 200);
    assert.deepEqual(await app.own(bea), { state: 'approved', serviceEnabled: false, quotaBytes: 2_000_000_000, usedBytes: null, remainingBytes: null });
});

test('requests are rate limited per account', async t => {
    const app = await start(t, { configured: false });
    const cat = await app.register('cat_user'), dan = await app.register('dan_user');
    for (let i = 0; i < 10; i++) assert.equal((await app.request(cat)).status, 200);
    assert.equal((await app.request(cat)).status, 429);
    assert.equal((await app.request(dan)).status, 200);
});

test('remaining space is never negative or made up', async t => {
    const app = await start(t);
    const eve = await app.register('eve_user');
    await app.decide(eve, { access: 'approved', quotaBytes: 100 });
    const usage = async () => { const { quotaBytes, usedBytes, remainingBytes } = await app.own(eve); return [quotaBytes, usedBytes, remainingBytes]; };
    assert.deepEqual(await usage(), [100, null, null], 'no sample yet');
    const [space] = (await app.control('tick', { serviceUp: false })).data.users.map(user => user.space);
    const report = (extra, serviceUp = true) => app.control('tick', { serviceUp, managed: [space], ...extra });
    await report({});
    assert.deepEqual(await usage(), [100, null, null], 'healthy but unmeasured');
    await report({ empty: [space] });
    assert.deepEqual(await usage(), [100, 0, 100], 'never provisioned');
    await report({ usage: { eve_user: 30 } });
    assert.deepEqual(await usage(), [100, 30, 70]);
    await report({ usage: { eve_user: 250 } });
    assert.deepEqual(await usage(), [100, 250, 0], 'quota below usage');
    await report({ usage: { eve_user: 30 }, empty: [space] }, false);
    assert.deepEqual(await usage(), [100, null, null], 'service down');
    await report({ usage: { eve_user: 30 } });
    await new Promise(resolve => setTimeout(resolve, 2700));
    assert.deepEqual(await usage(), [100, null, null], 'stale sample');
});

test('website backup and restore keep the decision and create no spaces', t => {
    const { Storage } = require('./storage');
    const { backup, restore } = require('./maintenance');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-sftp-access-backup-'));
    const storage = new Storage(path.join(root, 'data'), { projectRoot: root });
    const state = { sessions: {}, adminSessions: {}, uploads: {} };
    storage.load(state);
    t.after(() => { storage.close(); fs.rmSync(root, { recursive: true, force: true }); });
    const user = (username, extra) => ({ userId: `user_100_000000000000000${username.length}`, username, passwordHash: 'fixture', registerDate: Date.now(), ...extra });
    state.users.ask = user('ask', { sftpAccess: 'requested', sftpRequestedAt: 5 });
    state.users.open = user('open', { sftpAccess: 'approved', sftpQuotaBytes: 77 });
    storage.save(state);
    storage.updateSettings({ revision: 0, backupRetentionCount: 1 }, 'test-admin');
    const result = backup(storage, state), restored = path.join(root, 'restored');
    restore(path.join(storage.view().backupResolvedDestination, result.name), restored);
    const reopened = new Storage(restored), copy = { sessions: {}, adminSessions: {}, uploads: {} };
    try {
        reopened.load(copy);
        assert.equal(copy.users.ask.sftpAccess, 'requested');
        assert.equal(copy.users.open.sftpAccess, 'approved');
        assert.equal(copy.users.open.sftpQuotaBytes, 77);
        assert.ok(!('sftpSpaceId' in copy.users.ask));
        assert.ok(!('sftpSpaceId' in copy.users.open));
    } finally { reopened.close(); }
});
