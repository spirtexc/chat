const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ADMIN_USERNAME = 'limit_admin';
const ADMIN_PASSWORD = 'limit-admin-password';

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

async function startServer(t) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-limit-'));
    const server = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: 'ignore',
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: dataDir, ADMIN_USERNAME, ADMIN_PASSWORD } });
    t.after(async () => {
        if (server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    for (let i = 0; ; i++) {
        try { await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(500) }); break; }
        catch (error) {
            if (i === 200 || server.exitCode !== null) throw error;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
    // client is the address Tailscale Serve would report.
    return (route, { client, body, token } = {}) => fetch(`${base}${route}`, {
        method: body ? 'POST' : 'GET',
        headers: { ...(client && { 'X-Forwarded-For': client }), ...(token && { Authorization: `Bearer ${token}` }),
            ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
    });
}

test('login limits are per client, spoofing-resistant and bounded per account', async t => {
    const call = await startServer(t);
    const adminLogin = (client, password = ADMIN_PASSWORD) =>
        call('/api/admin/login', { client, body: { username: ADMIN_USERNAME, password } });
    const admin = (await (await adminLogin('100.64.0.9')).json()).token;
    const { invites } = await (await call('/api/admin/invites', { client: '100.64.0.9', token: admin, body: { count: 1 } })).json();
    const login = (client, password) => call('/api/login', { client,
        body: { username: 'limit_user', password, inviteCode: invites[0].code } });
    assert.equal((await login('100.64.0.9', 'correct-horse-1')).status, 200);

    for (let i = 0; i < 10; i++) assert.equal((await login('100.64.0.1', 'wrong-password')).status, 401);
    assert.equal((await login('100.64.0.1', 'wrong-password')).status, 429);
    assert.equal((await login('6.6.6.6, 100.64.0.1', 'wrong-password')).status, 429, 'prepended address');
    assert.equal((await login('100.64.0.2', 'correct-horse-1')).status, 200, 'another client is unaffected');
    assert.equal((await adminLogin('100.64.0.1')).status, 200, 'admin limiter is separate');

    // 30 failures for one account from any number of addresses block that account.
    for (let i = 0; i < 20; i++) assert.equal((await login(`100.64.1.${i}`, 'wrong-password')).status, 401);
    assert.equal((await login('100.64.2.1', 'correct-horse-1')).status, 429);
});

test('signed-in users have their own request budget', async t => {
    const call = await startServer(t);
    const admin = (await (await call('/api/admin/login', { body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD } })).json()).token;
    const response = await call('/api/admin/invites', { token: admin, client: '100.64.0.5' });
    assert.equal(response.headers.get('ratelimit-limit'), '900');
    const anonymous = await call('/api/chats', { client: '100.64.0.5', token: 'forged' });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get('ratelimit-limit'), '300');
    for (let i = 0; i < 299; i++) await call('/api/chats', { client: '100.64.0.5' });
    assert.equal((await call('/api/chats', { client: '100.64.0.5' })).status, 429);
    assert.equal((await call('/api/chats', { client: '100.64.0.6' })).status, 401);
    assert.equal((await call('/api/admin/invites', { token: admin, client: '100.64.0.5' })).status, 200);
});
