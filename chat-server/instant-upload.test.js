'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');

const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), crypto.createHash('sha256')).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message) {
    for (let i = 0; i < 300; i++) { if (await check()) return; await pause(50); }
    assert.fail(message);
}

async function startServer(t, extraEnv = {}) {
    const port = await new Promise(resolve => {
        const listener = net.createServer().listen(0, '127.0.0.1', () => { const { port } = listener.address(); listener.close(() => resolve(port)); });
    });
    const base = `http://127.0.0.1:${port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-instant-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname, stdio: 'ignore',
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: dataDir,
            ADMIN_USERNAME: 'test_admin', ADMIN_PASSWORD: 'test-admin-password', ...extraEnv },
    });
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.disconnect());
        if (server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    await until(async () => { try { return (await fetch(`${base}/healthz`)).ok; } catch { return false; } }, 'server did not start');

    const call = (session, url, body, method = body ? 'POST' : 'GET') => fetch(base + url, {
        method, body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
        headers: { ...(session && { Authorization: `Bearer ${session.token}` }), ...(body && !Buffer.isBuffer(body) && { 'Content-Type': 'application/json' }) },
    });
    const admin = await (await call(null, '/api/admin/login', { username: 'test_admin', password: 'test-admin-password' })).json();
    const app = {
        base, dataDir, call, admin,
        async user(username) {
            const { invites } = await (await call(admin, '/api/admin/invites', { count: 1 })).json();
            const response = await call(null, '/api/login', { username, password: 'instant-pass-1', inviteCode: invites[0].code });
            assert.equal(response.status, 200);
            return response.json();
        },
        async init(session, payload, filename = 'a.bin') {
            const response = await call(session, '/api/upload/init', { filename, size: payload.length, hash: sha256(payload) });
            assert.equal(response.status, 200);
            return response.json();
        },
        prove: (session, uploadId, proof) => call(session, '/api/upload/proof', { uploadId, proof }),
        async send(session, uploadId, payload) {
            assert.equal((await call(session, `/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, payload)).status, 200);
            const response = await call(session, '/api/upload/complete', { uploadId });
            assert.equal(response.status, 200);
            return (await response.json()).fileId;
        },
        async upload(session, payload, filename) { return app.send(session, (await app.init(session, payload, filename)).uploadId, payload); },
        async instant(session, payload, filename) {
            const { uploadId, proof } = await app.init(session, payload, filename);
            const response = await app.prove(session, uploadId, sha256(proof.nonce, payload));
            assert.equal(response.status, 200);
            return (await response.json()).fileId;
        },
        status: async (session, fileId) => { const response = await call(session, `/api/files/${fileId}`); await response.arrayBuffer(); return response.status; },
        stored: () => fs.readdirSync(path.join(dataDir, 'uploads')),
        async socket(session) {
            const socket = ioClient(base, { auth: { token: session.token }, transports: ['websocket'], reconnection: false });
            sockets.push(socket);
            await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
            return socket;
        },
    };
    return app;
}

test('a hash or file ID gives nothing; only a fresh proof of the whole file skips the upload', async t => {
    const app = await startServer(t);
    const alice = await app.user('alice'), bob = await app.user('bob'), carol = await app.user('carol');
    const payload = Buffer.from('the whole file content'), hash = sha256(payload);
    const original = await app.upload(alice, payload, 'alice.txt');

    const first = await app.init(bob, payload);
    assert.equal(first.exists, false);
    assert.equal(first.fileId, undefined);
    // Unknown content is answered alike, so a hash does not reveal what is stored.
    const unknown = await app.init(carol, Buffer.from('nobody uploaded this'));
    assert.deepEqual(Object.keys(unknown), Object.keys(first));
    assert.equal((await app.prove(carol, unknown.uploadId, sha256(unknown.proof.nonce, 'nobody uploaded this'))).status, 409);
    assert.equal((await app.prove(bob, first.uploadId, hash)).status, 409, 'the hash is not a proof');
    assert.equal((await app.prove(bob, first.uploadId, sha256(first.proof.nonce, payload))).status, 409, 'one try per nonce');
    assert.equal(await app.status(bob, original), 403);

    const second = await app.init(bob, payload);
    assert.notEqual(second.proof.nonce, first.proof.nonce);
    assert.equal((await app.prove(bob, second.uploadId, sha256(first.proof.nonce, payload))).status, 409, 'old proof replayed');
    const third = await app.init(bob, payload, 'bob-name.txt');
    assert.equal((await app.prove(carol, third.uploadId, sha256(third.proof.nonce, payload))).status, 403, 'another user\'s upload');
    const carols = await app.init(carol, payload);
    assert.equal((await app.prove(carol, carols.uploadId, sha256(third.proof.nonce, payload))).status, 409, 'another user\'s proof');
    const proof = sha256(third.proof.nonce, payload);
    const accepted = await app.prove(bob, third.uploadId, proof);
    assert.equal(accepted.status, 200);
    const { fileId } = await accepted.json();
    assert.notEqual(fileId, original);
    assert.equal((await app.prove(bob, third.uploadId, proof)).status, 404, 'a used upload is gone');

    const download = await app.call(bob, `/api/files/${fileId}`);
    assert.match(download.headers.get('content-disposition'), /bob-name\.txt/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), payload);
    assert.equal(await app.status(bob, original), 403, 'proof grants only the new record');
    assert.equal(await app.status(alice, fileId), 403);
    assert.equal(app.stored().length, 1);

    const own = await app.init(alice, payload);
    assert.equal(own.fileId, undefined, 'the owner proves possession too');
    const again = await app.instant(alice, payload, 'again.txt');
    assert.notEqual(again, original);
    assert.equal(app.stored().length, 1);
});

test('expired and rate-limited proofs fall back to an ordinary upload, stored once', async t => {
    const app = await startServer(t, { UPLOAD_PROOF_TTL_MS: '30' });
    const alice = await app.user('alice'), bob = await app.user('bob');
    const payload = Buffer.from('shared content');
    await app.upload(alice, payload);
    const late = await app.init(bob, payload);
    await pause(80);
    assert.equal((await app.prove(bob, late.uploadId, sha256(late.proof.nonce, payload))).status, 409);
    const fileId = await app.send(bob, late.uploadId, payload);
    assert.equal(await app.status(bob, fileId), 200);
    assert.equal(app.stored().length, 1);

    for (let i = 1; i < 30; i++) assert.equal((await app.prove(bob, 'no-such-upload', 'x')).status, 404);
    const limited = await app.init(bob, payload);
    assert.equal((await app.prove(bob, limited.uploadId, sha256(limited.proof.nonce, payload))).status, 429);
    await app.send(bob, limited.uploadId, payload);
});

test('shared bytes last until the last record expires, then one archive copy remains', async t => {
    const app = await startServer(t, { FILE_RETENTION_MS: '4000', LIFECYCLE_INTERVAL_MS: '50' });
    const alice = await app.user('alice'), bob = await app.user('bob');
    const payload = Buffer.from('content that will expire');
    const older = await app.upload(alice, payload, 'older.txt');
    const socket = await app.socket(alice);
    assert.equal((await new Promise(resolve => socket.emit('message:send',
        { senderId: alice.userId, targetId: 'public', targetType: 'public', content: '', fileId: older }, resolve))).ok, true);
    await pause(2500);
    const newer = await app.instant(bob, payload, 'newer.txt');
    assert.equal((await app.call(alice, '/api/account', null, 'DELETE')).status, 200);
    assert.equal(await app.status(bob, newer), 200, 'another owner\'s deletion keeps the bytes');

    await until(async () => await app.status(bob, older) === 410, 'first record did not expire');
    await pause(200);
    assert.equal(await app.status(bob, newer), 200);
    assert.equal(app.stored().length, 1);

    await until(() => app.stored().length === 0, 'bytes were not released');
    assert.equal(await app.status(bob, newer), 410);
    const staging = path.join(app.dataDir, 'archive', 'staging', 'files');
    const copies = () => fs.readdirSync(staging).filter(name => !name.endsWith('.json'));
    assert.equal(copies().length, 1);
    assert.deepEqual(fs.readFileSync(path.join(staging, copies()[0])), payload);
    assert.equal((await app.call(app.admin, '/api/admin/archives/run', { forceWeekly: true })).status, 200);
    assert.equal(fs.readdirSync(path.join(app.dataDir, 'archive', 'files')).filter(name => !name.endsWith('.json')).length, 1);

    // Nothing live is left to claim; the content is uploaded and stored again.
    const next = await app.init(bob, payload);
    assert.equal((await app.prove(bob, next.uploadId, sha256(next.proof.nonce, payload))).status, 409);
    assert.equal(await app.status(bob, await app.send(bob, next.uploadId, payload)), 200);
    assert.equal(app.stored().length, 1);
});
