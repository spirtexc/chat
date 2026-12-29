const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

const ADMIN = { username: 'stream_admin', password: 'stream-admin-password' };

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

async function start(t, extra = {}) {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-stream-'));
    const server = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: 'ignore',
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: dataDir,
            ADMIN_USERNAME: ADMIN.username, ADMIN_PASSWORD: ADMIN.password, ...extra } });
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.disconnect());
        if (server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    for (let i = 0; ; i++) {
        try { await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(500) }); break; }
        catch (error) {
            if (i === 600 || server.exitCode !== null) throw error;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }
    const call = (route, { session, body, method = body ? 'POST' : 'GET', headers = {} } = {}) => fetch(base + route, {
        method, headers: { ...headers, ...(session && { Authorization: `Bearer ${session.token}` }),
            ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body), signal: AbortSignal.timeout(10_000),
    });
    const admin = await (await call('/api/admin/login', { body: ADMIN })).json();
    const register = async username => {
        const { invites } = await (await call('/api/admin/invites', { session: admin, body: { count: 1 } })).json();
        const response = await call('/api/login', { body: { username, password: 'stream-pass-1', inviteCode: invites[0].code } });
        assert.equal(response.status, 200);
        return response.json();
    };
    const upload = async (session, payload, filename) => {
        const hash = crypto.createHash('sha256').update(payload).digest('hex');
        const { uploadId } = await (await call('/api/upload/init', { session, body: { filename, size: payload.length, hash } })).json();
        for (let i = 0; i * 1048576 < payload.length; i++) {
            const chunk = await fetch(`${base}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=${i}`, { method: 'POST',
                headers: { Authorization: `Bearer ${session.token}` }, body: payload.subarray(i * 1048576, (i + 1) * 1048576) });
            assert.equal(chunk.status, 200);
        }
        return (await (await call('/api/upload/complete', { session, body: { uploadId } })).json()).fileId;
    };
    const send = async (session, targetId, targetType, fileId) => {
        const socket = ioClient(base, { auth: { token: session.token }, transports: ['websocket'], reconnection: false });
        sockets.push(socket);
        await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
        return new Promise((resolve, reject) => socket.timeout(5000).emit('message:send',
            { senderId: session.userId, targetId, targetType, content: 'x', fileId }, (error, result) => error ? reject(error) : resolve(result)));
    };
    const ticket = (session, fileId) => call(`/api/files/${fileId}/ticket`, { session, method: 'POST' });
    return { base, call, register, upload, send, ticket };
}

test('media streams with Range support and checks access on every request', async t => {
    const app = await start(t);
    const a = await app.register('stream_alice'); const b = await app.register('stream_bob');
    const payload = crypto.randomBytes(3 * 1048576 + 123);
    const fileId = await app.upload(a, payload, 'clip.mp4');
    const textId = await app.upload(a, Buffer.from('<svg/>'), 'x.svg');

    assert.equal((await app.call(`/api/files/${fileId}/ticket`, { method: 'POST' })).status, 401);
    assert.equal((await app.ticket(b, fileId)).status, 403);
    assert.equal((await app.ticket(a, textId)).status, 415);
    const issued = await app.ticket(a, fileId);
    assert.equal(issued.status, 200);
    const { url } = await issued.json();
    assert.ok(!url.includes(a.token), 'the session token must never be in the URL');

    const get = (headers, target = url) => app.call(target, { headers });
    const full = await get({});
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(full.headers.get('cache-control'), 'private, no-store');
    assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(full.headers.get('ratelimit-limit'), '600');
    assert.ok(Buffer.from(await full.arrayBuffer()).equals(payload));
    for (const [range, first, last] of [['bytes=0-1', 0, 1], ['bytes=1048570-1048600', 1048570, 1048600],
        [`bytes=${payload.length - 10}-`, payload.length - 10, payload.length - 1], ['bytes=-5', payload.length - 5, payload.length - 1]]) {
        const part = await get({ Range: range });
        assert.equal(part.status, 206, range);
        assert.equal(part.headers.get('content-range'), `bytes ${first}-${last}/${payload.length}`);
        assert.ok(Buffer.from(await part.arrayBuffer()).equals(payload.subarray(first, last + 1)), range);
    }
    const beyond = await get({ Range: `bytes=${payload.length}-` });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get('content-range'), `bytes */${payload.length}`);

    assert.equal((await get({}, `/api/media/${fileId}`)).status, 401);
    assert.equal((await get({}, `/api/media/${fileId}?ticket=forged`)).status, 401);
    assert.equal((await get({}, url.replace(fileId, textId))).status, 401, 'a ticket names one file');

    // A reader that has not consumed the body must not hold up writes.
    const stalled = await get({});
    assert.equal((await app.send(a, 'public', 'public')).ok, true);
    await stalled.arrayBuffer();

    assert.equal((await app.call('/api/logout', { session: a, method: 'POST' })).status, 204);
    assert.equal((await get({ Range: 'bytes=0-1' })).status, 401, 'logout revokes the ticket');
});

test('DM visibility and account deletion apply to tickets', async t => {
    const app = await start(t);
    const a = await app.register('dm_alice'); const b = await app.register('dm_bob');
    const first = await app.upload(a, Buffer.from('first contact'), 'one.mp3');
    const queued = await app.upload(a, Buffer.from('queued'), 'two.mp3');
    assert.equal((await app.send(a, b.userId, 'private', first)).ok, true);
    assert.equal((await app.send(a, b.userId, 'private', queued)).pending, true);
    assert.equal((await app.ticket(b, queued)).status, 403);
    const { url } = await (await app.ticket(b, first)).json();
    assert.equal((await app.call(url)).status, 200);
    assert.equal((await app.call(`/api/dm-requests/${a.userId}/accept`, { session: b, method: 'POST' })).status, 200);
    const accepted = await (await app.ticket(b, queued)).json();
    assert.equal((await app.call(accepted.url)).status, 200);
    assert.equal((await app.call('/api/account', { session: b, method: 'DELETE' })).status, 200);
    assert.equal((await app.call(accepted.url)).status, 401);
});

test('tickets expire', async t => {
    const app = await start(t, { MEDIA_TICKET_TTL_MS: '1500' });
    const a = await app.register('ttl_alice');
    const { url } = await (await app.ticket(a, await app.upload(a, Buffer.from('sound'), 's.wav'))).json();
    assert.equal((await app.call(url)).status, 200);
    await new Promise(resolve => setTimeout(resolve, 1700));
    assert.equal((await app.call(url)).status, 401);
});
