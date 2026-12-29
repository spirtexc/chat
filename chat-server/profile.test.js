const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

const ADMIN = { username: 'profile_admin', password: 'profile-admin-password' };
const PASSWORD = 'profile-pass-1';
const SECRET = 'b'.repeat(64);
const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(64, 1)]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(64, 2)]);

function freePort() {
    return new Promise((resolve, reject) => {
        const listener = net.createServer();
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', () => {
            const { port } = listener.address();
            listener.close(error => error ? reject(error) : resolve(port));
        });
    });
}

async function start(t) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-profile-'));
    const dataDir = path.join(root, 'data');
    let server;
    const sockets = [];
    const stop = async () => {
        if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
    };
    const run = async () => {
        server = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: 'ignore',
            env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: dataDir,
                ADMIN_USERNAME: ADMIN.username, ADMIN_PASSWORD: ADMIN.password,
                SFTP_ROOT: path.join(root, 'personal'), SFTP_SHARED_SECRET: SECRET } });
        for (let i = 0; ; i++) {
            try { await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(500) }); return; }
            catch (error) {
                if (i === 600 || server.exitCode !== null) throw error;
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
    };
    t.after(async () => {
        sockets.forEach(socket => socket.disconnect());
        await stop();
        fs.rmSync(root, { recursive: true, force: true });
    });
    await run();
    const call = async (route, { token, body, raw, method = body || raw ? 'POST' : 'GET' } = {}) => {
        const response = await fetch(base + route, { method, signal: AbortSignal.timeout(10_000),
            headers: { ...(token && { Authorization: `Bearer ${token}` }),
                ...(body && { 'Content-Type': 'application/json' }), ...(raw && { 'Content-Type': 'application/octet-stream' }) },
            body: raw || (body && JSON.stringify(body)) });
        const bytes = Buffer.from(await response.arrayBuffer());
        let data = null;
        try { data = JSON.parse(bytes); } catch {}
        return { status: response.status, data, bytes, headers: response.headers };
    };
    let admin = (await call('/api/admin/login', { body: ADMIN })).data.token;
    const invite = async () => (await call('/api/admin/invites', { token: admin, body: { count: 1 } })).data.invites[0].code;
    const register = async username => {
        const result = await call('/api/login', { body: { username, password: PASSWORD, inviteCode: await invite() } });
        assert.equal(result.status, 200, JSON.stringify(result.data));
        return result.data;
    };
    // Each sign-in is its own client so the per-client login limit is not the subject here.
    const login = (username, password) => call('/api/login', { body: { username, password } });
    const connect = async token => {
        const socket = ioClient(base, { auth: { token }, transports: ['websocket'], reconnection: false });
        sockets.push(socket);
        await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
        return socket;
    };
    const restart = async () => {
        sockets.splice(0).forEach(socket => socket.disconnect());
        await stop();
        await run();
        admin = (await call('/api/admin/login', { body: ADMIN })).data.token;
    };
    return { call, register, login, connect, invite, restart, dataDir, admin: () => admin };
}

test('profile endpoints need a session; nickname is validated, shown and cleared', async t => {
    const app = await start(t);
    for (const [route, options] of [['/api/profile', {}], ['/api/profile', { body: { nickname: 'x' } }],
        ['/api/profile/username', { body: {} }], ['/api/profile/password', { body: {} }],
        ['/api/profile/avatar', { raw: PNG }], ['/api/profile/avatar/remove', { method: 'POST' }],
        ['/api/users/profiles?ids=a', {}], ['/api/users/user_1/avatar', {}]]) {
        assert.equal((await app.call(route, options)).status, 401, route);
    }
    const a = await app.register('nick_alice'); const b = await app.register('nick_bob');
    const watcher = await app.connect(b.token);
    const announced = new Promise(resolve => watcher.once('user:profile', resolve));
    const saved = await app.call('/api/profile', { token: a.token, body: { nickname: ' 愛麗絲 ' } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data, { userId: a.userId, username: 'nick_alice', nickname: '愛麗絲', avatar: null });
    assert.deepEqual(await announced, { userId: a.userId });
    const seen = (await app.call(`/api/users/profiles?ids=${a.userId},unknown`, { token: b.token })).data;
    assert.deepEqual(seen[a.userId], { username: 'nick_alice', nickname: '愛麗絲', avatar: null });
    assert.equal(seen.unknown.nickname, null);
    for (const nickname of ['x\u202Ey', 'a @nick_bob', 'a'.repeat(33), 7]) {
        assert.equal((await app.call('/api/profile', { token: a.token, body: { nickname } })).status, 400, String(nickname));
    }
    assert.equal((await app.call('/api/profile', { token: a.token, body: { nickname: '' } })).data.nickname, null);
});

test('rename keeps identity and data, refuses taken names and needs the password', async t => {
    const app = await start(t);
    const a = await app.register('old_alice'); const b = await app.register('ren_bob'); const c = await app.register('gone_carl');
    assert.equal((await app.call('/api/account', { token: c.token, method: 'DELETE' })).status, 200);
    const socket = await app.connect(a.token);
    const sent = await new Promise(resolve => socket.emit('message:send',
        { senderId: a.userId, targetId: 'public', targetType: 'public', content: 'before rename' }, resolve));
    assert.equal(sent.ok, true);
    const group = (await app.call('/api/groups', { token: a.token, body: { name: 'g' } })).data;
    const rename = (username, currentPassword = PASSWORD, token = a.token) =>
        app.call('/api/profile/username', { token, body: { username, currentPassword } });
    assert.equal((await rename('new_alice', 'wrong-password')).status, 403);
    assert.equal((await rename('new_alice', '')).status, 403);
    assert.equal((await app.call('/api/profile', { token: a.token })).status, 200, 'a wrong password does not sign out');
    for (const name of ['ab', 'has space', 'x'.repeat(33), '中文名字']) assert.equal((await rename(name)).status, 400, name);
    // Another account asks: each account has its own budget of password checks.
    for (const name of ['old_alice', 'OLD_ALICE', 'gone_carl', 'Gone_Carl', 'profile_admin']) {
        assert.equal((await rename(name, PASSWORD, b.token)).status, 409, name);
    }
    assert.equal((await rename('Old_Alice')).status, 200, 'own case change is allowed');
    assert.equal((await rename('new_alice')).data.userId, a.userId);

    assert.equal((await app.login('old_alice', PASSWORD)).status, 400, 'old name is no longer an account');
    const again = await app.login('new_alice', PASSWORD);
    assert.equal(again.data.userId, a.userId);
    const history = (await app.call('/api/messages?targetId=public&targetType=public', { token: b.token })).data;
    assert.equal(history.find(message => message.content === 'before rename').senderId, a.userId);
    assert.equal((await app.call('/api/users/resolve?identifier=new_alice', { token: b.token })).data.userId, a.userId);
    assert.equal((await app.call('/api/users/resolve?identifier=old_alice', { token: b.token })).status, 404);
    assert.ok((await app.call('/api/chats', { token: a.token })).data.groups.some(item => item.id === group.id));

    await app.restart();
    const after = await app.login('new_alice', PASSWORD);
    assert.equal(after.data.userId, a.userId, 'the rename persisted');
    const users = (await app.call('/api/admin/users', { token: app.admin() })).data.users.map(user => user.username);
    assert.ok(users.includes('new_alice') && !users.includes('old_alice'));
    assert.equal((await app.call(`/api/admin/accounts/${c.userId}/restore`, { token: app.admin(), method: 'POST' })).status, 200);
});

test('password change needs the current password, signs out other sessions and is rate limited', async t => {
    const app = await start(t);
    const a = await app.register('pass_alice');
    const other = (await app.login('pass_alice', PASSWORD)).data;
    const otherSocket = await app.connect(other.token);
    const mine = await app.connect(a.token);
    const dropped = new Promise(resolve => otherSocket.once('disconnect', resolve));
    const change = (body, token = a.token) => app.call('/api/profile/password', { token, body });
    assert.equal((await change({ currentPassword: 'wrong-password', newPassword: 'another-pass-2' })).status, 403);
    for (const newPassword of ['short', 'x'.repeat(129), 12345678]) {
        assert.equal((await change({ currentPassword: PASSWORD, newPassword })).status, 400);
    }
    assert.equal((await change({ currentPassword: PASSWORD, newPassword: 'another-pass-2' })).status, 200);
    assert.equal(await dropped, 'io server disconnect');
    assert.equal((await app.call('/api/profile', { token: other.token })).status, 401);
    assert.equal((await app.call('/api/profile', { token: a.token })).status, 200);
    assert.equal(mine.connected, true);
    assert.equal((await app.login('pass_alice', PASSWORD)).status, 401);
    assert.equal((await app.login('pass_alice', 'another-pass-2')).status, 200);
    let limited;
    for (let i = 0; i < 12; i++) limited = await change({ currentPassword: 'guess-guess', newPassword: 'another-pass-3' });
    assert.equal(limited.status, 429);
    assert.equal((await app.call('/api/profile/username', { token: a.token, body: { username: 'pass_other', currentPassword: 'another-pass-2' } })).status, 429,
        'rename shares the password-check budget');
});

test('avatars are checked by content, replaced, removed and deleted with the account', async t => {
    const app = await start(t);
    const a = await app.register('pic_alice'); const b = await app.register('pic_bob');
    const directory = path.join(app.dataDir, 'archive', 'avatars');
    const put = raw => app.call('/api/profile/avatar', { token: a.token, raw });
    for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from('<!doctype html><script></script>')]) {
        assert.equal((await put(bad)).status, 415);
    }
    assert.equal((await put(Buffer.concat([PNG, Buffer.alloc(512 * 1024)]))).status, 413);
    assert.equal((await app.call(`/api/users/${a.userId}/avatar`, { token: b.token })).status, 404);
    const first = await put(PNG);
    assert.equal(first.status, 200);
    assert.ok(first.data.avatar);
    const shown = await app.call(`/api/users/${a.userId}/avatar`, { token: b.token });
    assert.equal(shown.status, 200);
    assert.equal(shown.headers.get('content-type'), 'image/png');
    assert.equal(shown.headers.get('x-content-type-options'), 'nosniff');
    assert.match(shown.headers.get('content-security-policy'), /sandbox/);
    assert.ok(shown.bytes.equals(PNG));
    const second = await put(GIF);
    assert.notEqual(second.data.avatar, first.data.avatar);
    assert.equal(fs.readdirSync(directory).length, 1, 'the replaced file is deleted');
    await app.restart();
    const relogin = (await app.login('pic_alice', PASSWORD)).data;
    assert.ok((await app.call(`/api/users/${a.userId}/avatar`, { token: relogin.token })).bytes.equals(GIF));
    assert.equal((await app.call('/api/profile/avatar/remove', { token: relogin.token, method: 'POST' })).data.avatar, null);
    assert.equal(fs.readdirSync(directory).length, 0);
    assert.equal((await app.call('/api/profile/avatar', { token: relogin.token, raw: PNG })).status, 200);
    assert.equal((await app.call('/api/account', { token: relogin.token, method: 'DELETE' })).status, 200);
    assert.equal(fs.readdirSync(directory).length, 0, 'deleted with the account');
    assert.equal((await app.call(`/api/admin/accounts/${a.userId}/restore`, { token: app.admin(), method: 'POST' })).status, 200);
    const restored = (await app.login('pic_alice', PASSWORD)).data;
    assert.equal((await app.call('/api/profile', { token: restored.token })).data.avatar, null);
});

test('SFTP keeps one account name through a rename and drops admissions after a password change', async t => {
    const app = await start(t);
    const approve = async user => assert.equal((await app.call(`/api/admin/users/${user.userId}/sftp`, { token: app.admin(), body: { access: 'approved' } })).status, 200);
    const a = await app.register('ftp_alice');
    await approve(a);
    const control = (action, body) => app.call(`/internal/sftp/${action}`, { token: SECRET, body });
    const tick = async () => {
        const listed = (await control('tick', { serviceUp: false })).data.users;
        const managed = listed.map(user => user.space);
        assert.equal((await control('tick', { serviceUp: true, managed, usage: Object.fromEntries(listed.map(user => [user.username, 7])) })).status, 200);
        return listed;
    };
    const signIn = async (username, password = PASSWORD) => control('gateway-auth', { username, password, protocol: 'SSH', ip: '127.0.0.1' });
    // The second step: SFTPGo asks about the name and one-use password the gateway got.
    const hook = result => control('auth', { username: result.data.username, password: result.data.upstreamPassword, protocol: 'SSH', ip: '127.0.0.1' });
    const before = (await tick())[0];
    assert.equal(before.username, 'ftp_alice');
    const first = await signIn('ftp_alice');
    assert.equal(first.status, 200);
    assert.equal((await app.call('/api/profile/username', { token: a.token, body: { username: 'ftp_renamed', currentPassword: PASSWORD } })).status, 200);

    const after = (await tick()).find(user => user.userId === a.userId);
    assert.equal(after.username, 'ftp_alice', 'SFTPGo name is stable');
    assert.equal(after.space, before.space, 'the personal space is not replaced');
    assert.equal((await signIn('ftp_alice')).status, 403);
    const renamed = await signIn('ftp_renamed');
    assert.equal(renamed.data.username, 'ftp_alice');
    const space = path.basename(renamed.data.home_dir);
    assert.equal(space, before.space);
    const upstream = await hook(renamed);
    assert.equal(upstream.status, 200);
    assert.equal(upstream.data.home_dir, renamed.data.home_dir);
    assert.equal((await app.call('/api/admin/users', { token: app.admin() })).data.users[0].usedBytes, 7, 'usage still found');

    // Someone else takes the freed name: a different SFTPGo account and home.
    await approve(await app.register('ftp_alice'));
    const names = (await tick()).map(user => user.username);
    assert.equal(new Set(names).size, 2);
    const newcomer = await signIn('ftp_alice');
    assert.equal(newcomer.status, 200);
    assert.notEqual(newcomer.data.username, 'ftp_alice');
    assert.notEqual(path.basename(newcomer.data.home_dir), space);
    assert.ok(newcomer.data.username.length > 32, 'falls back to the userId');
    const newcomerHook = await hook(newcomer);
    assert.equal(newcomerHook.status, 200, 'the long internal name passes the hook');
    assert.equal(newcomerHook.data.home_dir, newcomer.data.home_dir);

    const identity = { username: 'ftp_renamed', space, version: renamed.data.authVersion };
    assert.equal((await control('begin', identity)).status, 200);
    assert.equal((await app.call('/api/profile/password', { token: a.token, body: { currentPassword: PASSWORD, newPassword: 'ftp-new-pass-2' } })).status, 200);
    assert.equal((await control('begin', identity)).status, 403, 'the old SFTP connection cannot continue');
    assert.equal((await signIn('ftp_renamed')).status, 403);
    const fresh = await signIn('ftp_renamed', 'ftp-new-pass-2');
    assert.equal((await hook(fresh)).status, 200);
    assert.equal((await control('begin', { username: 'ftp_renamed', space, version: fresh.data.authVersion })).status, 200);

    // A restored account whose old name was taken meanwhile also signs in both steps.
    const c = await app.register('ftp_carol');
    await approve(c);
    assert.equal((await app.call('/api/account', { token: c.token, method: 'DELETE' })).status, 200);
    await app.register('ftp_carol');
    assert.equal((await app.call('/api/profile/username', { token: (await app.login('ftp_carol', PASSWORD)).data.token,
        body: { username: 'ftp_dora', currentPassword: PASSWORD } })).status, 200);
    assert.equal((await app.call(`/api/admin/accounts/${c.userId}/restore`, { token: app.admin(), method: 'POST' })).status, 200);
    assert.equal(new Set((await tick()).map(user => user.username)).size, (await tick()).length, 'internal names stay unique');
    const restored = await signIn('ftp_carol');
    assert.equal(restored.data.username, c.userId);
    assert.equal((await hook(restored)).status, 200);
});

test('website backup and restore carry avatar files', t => {
    const { Storage } = require('./storage');
    const { backup, restore } = require('./maintenance');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-avatar-backup-'));
    const storage = new Storage(path.join(root, 'data'), { projectRoot: root });
    const state = { sessions: {}, adminSessions: {}, uploads: {} };
    storage.load(state);
    t.after(() => { storage.close(); fs.rmSync(root, { recursive: true, force: true }); });
    fs.mkdirSync(path.join(root, 'data', 'archive', 'avatars'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'archive', 'avatars', 'a.png'), PNG);
    state.users.alice = { userId: 'user_100_0000000000000001', username: 'alice', passwordHash: 'fixture',
        registerDate: Date.now(), nickname: 'A', avatar: { file: 'a.png', version: '1', type: 'image/png' } };
    storage.save(state);
    storage.updateSettings({ revision: 0, backupRetentionCount: 1 }, 'test-admin');
    const result = backup(storage, state);
    const restored = path.join(root, 'restored');
    restore(path.join(storage.view().backupResolvedDestination, result.name), restored);
    assert.ok(fs.readFileSync(path.join(restored, 'archive', 'avatars', 'a.png')).equals(PNG));
});
