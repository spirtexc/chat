const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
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
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-authorization-'));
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
    // A cold first start on a Raspberry Pi takes longer than a few seconds.
    for (let i = 0; i < 600; i++) {
        if (server.exitCode !== null) throw new Error(`Server exited early: ${output}`);
        try {
            await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
            ready = true;
            break;
        } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    if (!ready) server.kill('SIGKILL'); // otherwise the test process never exits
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

function send(socket, session, targetId, targetType, content, fileId) {
    return new Promise((resolve, reject) => socket.timeout(2000).emit('message:send', {
        senderId: session.userId, targetId, targetType, content, fileId
    }, (error, result) => error ? reject(error) : resolve(result)));
}

async function upload(baseUrl, session, payload, filename = 'retained.bin') {
    const headers = auth(session);
    const init = await fetch(`${baseUrl}/api/upload/init`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename, size: payload.length, mime: 'application/octet-stream', hash: crypto.createHash('sha256').update(payload).digest('hex') })
    });
    assert.equal(init.status, 200);
    const { uploadId } = await init.json();
    assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
        method: 'POST', headers, body: payload
    })).status, 200);
    const complete = await fetch(`${baseUrl}/api/upload/complete`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId })
    });
    assert.equal(complete.status, 200);
    return (await complete.json()).fileId;
}


async function request(base, route, method = 'GET', session, body) {
    return fetch(base + route, { method, headers: {
        ...(session ? auth(session) : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(3000) });
}
const userRoutes = [
    ['POST', '/api/invites'], ['GET', '/api/invites'], ['POST', '/api/logout'],
    ['DELETE', '/api/account'], ['GET', '/api/chats'], ['GET', '/api/dm-requests'],
    ['POST', '/api/dm-requests/other/accept'], ['POST', '/api/groups'],
    ['POST', '/api/groups/other/members'], ['GET', '/api/users/resolve?identifier=other'],
    ['GET', '/api/users/names?ids=other'], ['POST', '/api/upload/init'],
    ['POST', '/api/upload/chunk?uploadId=other&chunkIndex=0'], ['POST', '/api/upload/complete'],
    ['GET', '/api/files/other'], ['GET', '/api/messages?targetId=public&targetType=public']
];
const adminRoutes = [
    ['POST', '/api/admin/logout'], ['POST', '/api/admin/invites'], ['GET', '/api/admin/accounts'],
    ['GET', '/api/admin/archives'], ['POST', '/api/admin/archives/run'],
    ['GET', '/api/admin/archives/weekly/missing.tar.gz'], ['POST', '/api/admin/accounts/other/restore']
];

test('every protected HTTP route rejects missing, invalid and wrong-role tokens; revoked tokens fail', async () => {
    const app = await startServer();
    try {
        const admin = await adminLogin(app.baseUrl);
        const adminSession = { token: admin.Authorization.slice(7) };
        const alice = await registered(app.baseUrl, admin, 'matrix_alice');
        for (const [method, route] of userRoutes) {
            for (const session of [undefined, { token: 'invalid' }, adminSession]) {
                assert.equal((await request(app.baseUrl, route, method, session)).status, 401, method + ' ' + route);
            }
        }
        for (const [method, route] of adminRoutes) {
            for (const session of [undefined, { token: 'invalid' }, alice]) {
                assert.equal((await request(app.baseUrl, route, method, session)).status, 401, method + ' ' + route);
            }
        }
        assert.equal((await request(app.baseUrl, '/api/admin/login', 'POST', undefined, { username: ADMIN_USERNAME, password: 'wrong' })).status, 401);
        assert.equal((await request(app.baseUrl, '/api/login', 'POST', undefined, { username: alice.username, password: 'wrong' })).status, 401);
        assert.equal((await request(app.baseUrl, '/api/admin/accounts', 'GET', adminSession)).status, 200);
        assert.equal((await request(app.baseUrl, '/api/admin/logout', 'POST', adminSession)).status, 204);
        for (const [method, route] of adminRoutes) assert.equal((await request(app.baseUrl, route, method, adminSession)).status, 401);
        assert.equal((await request(app.baseUrl, '/api/logout', 'POST', alice)).status, 204);
        for (const [method, route] of userRoutes) assert.equal((await request(app.baseUrl, route, method, alice)).status, 401);
    } finally { await app.stop(); }
});

test('identity-scoped invites, discovery, chats, DM decisions and account deletion ignore forged identity', async () => {
    const app = await startServer(); const sockets = [];
    try {
        const admin = await adminLogin(app.baseUrl);
        const a = await registered(app.baseUrl, admin, 'scope_alice');
        const b = await registered(app.baseUrl, admin, 'scope_bob');
        const c = await registered(app.baseUrl, admin, 'scope_carol');
        const base = app.baseUrl;
        const invite = await (await request(base, '/api/invites', 'POST', a, { userId: b.userId })).json();
        assert.equal(invite.createdBy, a.userId);
        assert.equal((await (await request(base, '/api/invites?userId=' + a.userId, 'GET', b)).json()).length, 0);
        assert.equal((await (await request(base, '/api/invites', 'GET', a)).json())[0].code, invite.code);
        assert.deepEqual(await (await request(base, '/api/users/resolve?identifier=' + b.username, 'GET', a)).json(), { userId: b.userId, username: b.username });
        assert.deepEqual(await (await request(base, '/api/users/names?ids=' + b.userId, 'GET', a)).json(), { [b.userId]: b.username });
        const group = await (await request(base, '/api/groups', 'POST', a, { name: 'private group', creatorId: b.userId })).json();
        assert.deepEqual(group.members, [a.userId]);
        assert.deepEqual((await (await request(base, '/api/chats?userId=' + a.userId, 'GET', c)).json()).groups, []);
        const socket = await socketFor(base, a.token); sockets.push(socket);
        assert.equal((await send(socket, a, b.userId, 'private', 'request')).ok, true);
        assert.equal((await (await request(base, '/api/dm-requests', 'GET', b)).json()).length, 1);
        assert.deepEqual(await (await request(base, '/api/dm-requests?userId=' + b.userId, 'GET', c)).json(), []);
        for (const decision of ['accept', 'reject']) {
            assert.equal((await request(base, '/api/dm-requests/' + b.userId + '/' + decision, 'POST', a)).status, 404);
            assert.equal((await request(base, '/api/dm-requests/' + a.userId + '/' + decision, 'POST', c)).status, 404);
        }
        assert.equal((await request(base, '/api/dm-requests/' + a.userId + '/accept', 'POST', b)).status, 200);
        assert.equal((await request(base, '/api/dm-requests/' + a.userId + '/reject', 'POST', b)).status, 404);
        assert.equal((await request(base, '/api/account?userId=' + b.userId, 'DELETE', c, { userId: b.userId })).status, 200);
        assert.equal((await request(base, '/api/chats', 'GET', c)).status, 401);
        assert.equal((await request(base, '/api/chats', 'GET', b)).status, 200);
    } finally { sockets.forEach(s => s.disconnect()); await app.stop(); }
});

test('file ownership, deduplication, attachment forwarding and group/public access boundaries', async () => {
    const app = await startServer(); const sockets = [];
    try {
        const base = app.baseUrl; const admin = await adminLogin(base);
        const a = await registered(base, admin, 'files_alice');
        const b = await registered(base, admin, 'files_bob');
        const c = await registered(base, admin, 'files_carol');
        const sa = await socketFor(base, a.token); sockets.push(sa);
        const sb = await socketFor(base, b.token); sockets.push(sb);
        const payload = Buffer.from('private attachment');
        const metadata = { filename: 'secret.bin', size: payload.length, hash: crypto.createHash('sha256').update(payload).digest('hex') };
        const init = await (await request(base, '/api/upload/init', 'POST', a, metadata)).json();
        assert.equal((await request(base, '/api/upload/complete', 'POST', b, { uploadId: init.uploadId })).status, 403);
        assert.equal((await fetch(base + '/api/upload/chunk?uploadId=' + init.uploadId + '&chunkIndex=0', { method: 'POST', headers: auth(a), body: payload })).status, 200);
        const { fileId } = await (await request(base, '/api/upload/complete', 'POST', a, { uploadId: init.uploadId })).json();
        assert.equal((await request(base, '/api/files/' + fileId, 'GET', b)).status, 403);
        assert.equal((await send(sb, b, 'public', 'public', 'steal', fileId)).ok, false);
        const dedup = await (await request(base, '/api/upload/init', 'POST', b, metadata)).json();
        assert.equal(dedup.exists, false); assert.equal(dedup.fileId, undefined);
        assert.equal((await (await request(base, '/api/upload/init', 'POST', a, metadata)).json()).fileId, undefined,
            'even the owner must prove possession');
        const group = await (await request(base, '/api/groups', 'POST', a, { name: 'files' })).json();
        assert.equal((await request(base, '/api/groups/' + group.id + '/members', 'POST', a, { inputId: b.username })).status, 200);
        assert.equal((await send(sa, a, group.id, 'group', 'group attachment', fileId)).ok, true);
        assert.equal((await request(base, '/api/files/' + fileId, 'GET', b)).status, 200);
        assert.equal((await request(base, '/api/files/' + fileId, 'GET', c)).status, 403);
        assert.equal((await send(sb, b, 'public', 'public', 'forward accessible file', fileId)).ok, true);
        assert.equal((await request(base, '/api/files/' + fileId, 'GET', c)).status, 200);
        assert.equal((await request(base, '/api/files/unknown', 'GET', a)).status, 404);
        assert.equal((await send(sa, a, 'public', 'public', 'unknown attachment', 'unknown')).ok, false);
    } finally { sockets.forEach(s => s.disconnect()); await app.stop(); }
});

test('queued and rejected private attachments must remain inaccessible to recipient', async () => {
    const app = await startServer(); const sockets = [];
    try {
        const base = app.baseUrl; const admin = await adminLogin(base);
        const a = await registered(base, admin, 'pending_alice'); const b = await registered(base, admin, 'pending_bob');
        const sa = await socketFor(base, a.token); sockets.push(sa);
        assert.equal((await send(sa, a, b.userId, 'private', 'request')).ok, true);
        const fileId = await upload(base, a, Buffer.from('hidden pending data'));
        assert.equal((await send(sa, a, b.userId, 'private', 'hidden', fileId)).pending, true);
        const history = await (await request(base, '/api/messages?targetType=private&targetId=' + a.userId, 'GET', b)).json();
        assert.equal(history.length, 1);
        const pendingStatus = (await request(base, '/api/files/' + fileId, 'GET', b)).status;
        assert.equal((await request(base, '/api/dm-requests/' + a.userId + '/reject', 'POST', b)).status, 200);
        const rejectedStatus = (await request(base, '/api/files/' + fileId, 'GET', b)).status;
        assert.deepEqual([pendingStatus, rejectedStatus], [403, 403]);
    } finally { sockets.forEach(s => s.disconnect()); await app.stop(); }
});

test('inactive established socket must not revive account before lifecycle sweep', async () => {
    const app = await startServer({ ACCOUNT_INACTIVITY_MS: '500', LIFECYCLE_INTERVAL_MS: '60000' }); const sockets = [];
    try {
        const admin = await adminLogin(app.baseUrl); const a = await registered(app.baseUrl, admin, 'inactive_sender');
        const socket = await socketFor(app.baseUrl, a.token); sockets.push(socket);
        await new Promise(resolve => setTimeout(resolve, 650));
        const result = await send(socket, a, 'public', 'public', 'revive expired account');
        assert.equal(result.ok, false);
        assert.equal((await request(app.baseUrl, '/api/chats', 'GET', a)).status, 401);
        assert.equal((await signup(app.baseUrl, a.username, 'lifecycle-pass-1')).response.ok, false, 'account must stay deactivated');
    } finally { sockets.forEach(s => s.disconnect()); await app.stop(); }
});

test('DM attachment access follows history: first contact, accept, forwarding and sender deletion', async () => {
    const app = await startServer(); const sockets = [];
    try {
        const base = app.baseUrl; const admin = await adminLogin(base);
        const a = await registered(base, admin, 'dm_alice'); const b = await registered(base, admin, 'dm_bob');
        const c = await registered(base, admin, 'dm_carol');
        const sa = await socketFor(base, a.token); sockets.push(sa);
        const sb = await socketFor(base, b.token); sockets.push(sb);
        const sc = await socketFor(base, c.token); sockets.push(sc);
        const status = async (session, fileId) => (await request(base, '/api/files/' + fileId, 'GET', session)).status;
        const firstId = await upload(base, a, Buffer.from('visible first contact'));
        const queuedPayload = Buffer.from('queued until accepted');
        const queuedId = await upload(base, a, queuedPayload);
        assert.equal((await send(sa, a, b.userId, 'private', 'hello', firstId)).ok, true);
        assert.equal((await send(sa, a, b.userId, 'private', 'later', queuedId)).pending, true);
        assert.equal(await status(b, firstId), 200);
        assert.equal(await status(a, queuedId), 200);
        assert.equal(await status(b, queuedId), 403);
        assert.equal((await send(sb, b, 'public', 'public', 'forward hidden', queuedId)).ok, false);
        const dedup = await (await request(base, '/api/upload/init', 'POST', b, { filename: 'q.bin', size: queuedPayload.length,
            hash: crypto.createHash('sha256').update(queuedPayload).digest('hex') })).json();
        assert.equal(dedup.fileId, undefined);
        assert.equal(await status(b, queuedId), 403, 'failed attempts must not widen access');
        assert.equal((await request(base, '/api/dm-requests/' + a.userId + '/accept', 'POST', b)).status, 200);
        assert.equal(await status(b, queuedId), 200);

        const cFirst = await upload(base, a, Buffer.from('carol first'));
        const cQueued = await upload(base, a, Buffer.from('carol queued'));
        assert.equal((await send(sa, a, c.userId, 'private', 'hello', cFirst)).ok, true);
        assert.equal((await send(sa, a, c.userId, 'private', 'later', cQueued)).pending, true);
        assert.equal((await request(base, '/api/account', 'DELETE', a)).status, 200);
        assert.equal(await status(c, cFirst), 200);
        assert.equal(await status(c, cQueued), 403, 'deleting the sender must not reveal queued files');
        assert.equal((await send(sc, c, 'public', 'public', 'forward hidden', cQueued)).ok, false);
        const history = await (await request(base, '/api/messages?targetType=private&targetId=' + a.userId, 'GET', c)).json();
        assert.deepEqual(history.map(message => message.fileId), [cFirst]);
    } finally { sockets.forEach(s => s.disconnect()); await app.stop(); }
});

test('a redeemed invitation leaves the creator\'s outstanding list', async () => {
    const app = await startServer();
    try {
        const creator = await registered(app.baseUrl, await adminLogin(app.baseUrl), 'inviter');
        const outstanding = async () => (await (await fetch(`${app.baseUrl}/api/invites`, { headers: auth(creator) })).json()).map(invite => invite.code);
        const { code } = await (await fetch(`${app.baseUrl}/api/invites`, { method: 'POST', headers: auth(creator) })).json();
        assert.deepEqual(await outstanding(), [code]);
        assert.equal((await signup(app.baseUrl, 'invitee', 'lifecycle-pass-1', code)).response.status, 200);
        assert.deepEqual(await outstanding(), []);
    } finally { await app.stop(); }
});
