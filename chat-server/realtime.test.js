const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { io: ioClient } = require('socket.io-client');

const ADMIN_USERNAME = 'test_admin';
const ADMIN_PASSWORD = 'test-admin-password';

async function freePort() {
    return new Promise((resolve, reject) => {
        const listener = net.createServer();
        listener.once('error', reject);
        listener.listen(0, '127.0.0.1', () => {
            const { port } = listener.address();
            listener.close(error => error ? reject(error) : resolve(port));
        });
    });
}

async function startServer(extraEnv = {}) {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-realtime-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1',
            CORS_ORIGINS: 'http://allowed.example', ADMIN_USERNAME, ADMIN_PASSWORD,
            CHAT_DATA_DIR: dataDir, ...extraEnv },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    server.stdout.on('data', chunk => { output += chunk; });
    server.stderr.on('data', chunk => { output += chunk; });
    let ready = false;
    for (let i = 0; i < 100; i++) {
        if (server.exitCode !== null) throw new Error(`Server exited early: ${output}`);
        try {
            await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
            ready = true;
            break;
        } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    assert.equal(ready, true, `Server did not start: ${output}`);
    return {
        baseUrl, dataDir, server,
        async stop() {
            server.kill('SIGTERM');
            await new Promise(resolve => server.once('exit', resolve));
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    };
}

async function adminLogin(baseUrl) {
    const response = await fetch(`${baseUrl}/api/admin/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD })
    });
    assert.equal(response.status, 200);
    return { Authorization: `Bearer ${(await response.json()).token}` };
}

async function issueAdminInvite(baseUrl, headers) {
    const response = await fetch(`${baseUrl}/api/admin/invites`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ count: 1 })
    });
    assert.equal(response.status, 200);
    return (await response.json()).invites[0].code;
}

async function signup(baseUrl, username, password, inviteCode) {
    const response = await fetch(`${baseUrl}/api/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, inviteCode })
    });
    return { response, data: await response.json() };
}

async function registered(baseUrl, adminHeaders, username, password = 'lifecycle-pass-1') {
    const code = await issueAdminInvite(baseUrl, adminHeaders);
    const result = await signup(baseUrl, username, password, code);
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    return result.data;
}

function auth(session) { return { Authorization: `Bearer ${session.token}` }; }

function socketFor(baseUrl, token) {
    const socket = ioClient(baseUrl, {
        auth: { token }, transports: ['websocket'], reconnection: false,
        extraHeaders: { Origin: 'http://allowed.example' }, timeout: 2000
    });
    return new Promise((resolve, reject) => {
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', error => { socket.disconnect(); reject(error); });
    });
}

function event(socket, name) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { socket.off(name, handler); reject(new Error(`Missing ${name}`)); }, 4000);
        const handler = value => { clearTimeout(timer); resolve(value); };
        socket.once(name, handler);
    });
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fixture(t, env) {
    const app = await startServer(env);
    t.after(() => app.stop());
    const admin = await adminLogin(app.baseUrl);
    const alice = await registered(app.baseUrl, admin, 'alice');
    const bob = await registered(app.baseUrl, admin, 'bobby');
    const sockets = [];
    t.after(() => sockets.forEach(socket => socket.disconnect()));
    const connect = async session => {
        const socket = await socketFor(app.baseUrl, session.token);
        sockets.push(socket);
        return socket;
    };
    return { ...app, admin, alice, bob, connect };
}

test('login events reach all existing account tabs only; failures/admin/reconnect/logout emit none', async t => {
    const f = await fixture(t);
    const tabs = [await f.connect(f.alice), await f.connect(f.alice)];
    const other = await f.connect(f.bob);
    const received = [];
    other.on('user:login', payload => received.push(payload));
    const notifications = tabs.map(socket => event(socket, 'user:login'));
    const login = await signup(f.baseUrl, 'alice', 'lifecycle-pass-1');
    assert.equal(login.response.status, 200);
    for (const payload of await Promise.all(notifications)) {
        assert.deepEqual(payload, { userId: f.alice.userId, loginTime: login.data.loginTime });
    }
    const unexpected = [];
    tabs.forEach(socket => {
        socket.on('user:login', payload => unexpected.push(payload));
        socket.on('user:expired', payload => unexpected.push(payload));
    });
    assert.equal((await signup(f.baseUrl, 'alice', 'wrong-password')).response.status, 401);
    assert.equal((await signup(f.baseUrl, 'new_user', 'password-123')).response.status, 400);
    await adminLogin(f.baseUrl);
    const reconnect = await f.connect(f.alice);
    reconnect.disconnect();
    const logout = await fetch(`${f.baseUrl}/api/logout`, { method: 'POST', headers: auth(login.data) });
    assert.equal(logout.status, 204);
    await delay(120);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(received, []);
    assert.equal(tabs[0].connected, true);
});

test('manual deactivation notifies every account tab before disconnect, not other accounts', async t => {
    const f = await fixture(t);
    const tabs = [await f.connect(f.alice), await f.connect(f.alice)];
    const other = await f.connect(f.bob);
    const leaked = [];
    other.on('user:expired', payload => leaked.push(payload));
    const order = tabs.map(() => []);
    tabs.forEach((socket, i) => {
        socket.on('user:expired', () => order[i].push('event'));
        socket.on('disconnect', () => order[i].push('disconnect'));
    });
    const expired = tabs.map(socket => event(socket, 'user:expired'));
    const disconnected = tabs.map(socket => event(socket, 'disconnect'));
    const response = await fetch(`${f.baseUrl}/api/account`, { method: 'DELETE', headers: auth(f.alice) });
    assert.equal(response.status, 200);
    for (const payload of await Promise.all(expired)) {
        assert.deepEqual(Object.keys(payload).sort(), ['expiredAt', 'reason', 'userId']);
        assert.equal(payload.userId, f.alice.userId);
        assert.equal(payload.reason, 'manual');
        assert.ok(Number.isSafeInteger(payload.expiredAt));
    }
    await Promise.all(disconnected);
    order.forEach(sequence => assert.deepEqual(sequence, ['event', 'disconnect']));
    assert.deepEqual(leaked, []);
    assert.equal(other.connected, true);
    assert.equal((await fetch(`${f.baseUrl}/api/chats`, { headers: auth(f.alice) })).status, 401);
    await assert.rejects(socketFor(f.baseUrl, f.alice.token), /Authentication required/);
});

test('inactivity emits one account event and archival retry never reactivates account', async t => {
    const f = await fixture(t, { ACCOUNT_INACTIVITY_MS: '1800', LIFECYCLE_INTERVAL_MS: '100' });
    const socket = await f.connect(f.alice);
    // Force the first archive rename to fail without platform-dependent permission changes.
    const archive = path.join(f.dataDir, 'archive', 'accounts', `${f.alice.userId}.json`);
    fs.mkdirSync(archive);
    const received = [];
    socket.on('user:expired', payload => received.push(payload));
    const expired = event(socket, 'user:expired');
    const disconnected = event(socket, 'disconnect');
    const payload = await expired;
    assert.equal(payload.userId, f.alice.userId);
    assert.equal(payload.reason, 'inactive');
    await disconnected;
    assert.equal(received.length, 1);
    assert.equal((await fetch(`${f.baseUrl}/api/chats`, { headers: auth(f.alice) })).status, 401);
    fs.rmSync(archive, { recursive: true });
    for (let i = 0; i < 40 && !fs.existsSync(archive); i++) await delay(50);
    assert.equal(JSON.parse(fs.readFileSync(archive, 'utf8')).reason, 'inactive');
    assert.equal(received.length, 1);
});

test('session TTL disconnects without reporting account expiry', async t => {
    const f = await fixture(t, { SESSION_TTL_MS: '1800', ACCOUNT_INACTIVITY_MS: '10000' });
    const socket = await f.connect(f.alice);
    const received = [];
    socket.on('user:expired', payload => received.push(payload));
    await event(socket, 'disconnect');
    assert.deepEqual(received, []);
    const login = await signup(f.baseUrl, 'alice', 'lifecycle-pass-1');
    assert.equal(login.response.status, 200);
    assert.equal(login.data.userId, f.alice.userId);
});
