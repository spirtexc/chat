const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { afterEach } = require('node:test');
let testDataDir;
afterEach(() => { if (testDataDir) fs.rmSync(testDataDir, { recursive: true, force: true }); });
const crypto = require('node:crypto');
const { io: ioClient } = require('socket.io-client');

process.env.ADMIN_USERNAME = 'test_admin';
process.env.ADMIN_PASSWORD = 'test-admin-password';

async function adminHeaders(baseUrl) {
    const response = await fetch(`${baseUrl}/api/admin/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD })
    });
    if (!response.ok) throw new Error('Test admin login failed');
    return { Authorization: `Bearer ${(await response.json()).token}` };
}

async function register(baseUrl, username, password) {
    const headers = await adminHeaders(baseUrl);
    const invitation = await fetch(`${baseUrl}/api/admin/invites`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ count: 1 }) });
    const { invites } = await invitation.json();
    return fetch(`${baseUrl}/api/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, inviteCode: invites[0].code })
    });
}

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

test('security controls: CORS, auth, login throttling, upload integrity and ownership', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-security-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: { ...process.env, CHAT_DATA_DIR: testDataDir, PORT: String(port), HOST: '127.0.0.1', CORS_ORIGINS: 'http://allowed.example' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    server.stdout.on('data', chunk => { output += chunk; });
    server.stderr.on('data', chunk => { output += chunk; });
    let createdFilePath;
    const sockets = [];
    const tempDirs = [];

    try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error(`Server exited early: ${output}`);
            try {
                await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
                ready = true;
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        }
        assert.equal(ready, true, `Server did not start: ${output}`);

        const allowedPreflight = await fetch(`${baseUrl}/api/chats`, {
            method: 'OPTIONS',
            headers: {
                Origin: 'http://allowed.example',
                'Access-Control-Request-Method': 'GET',
                'Access-Control-Request-Headers': 'authorization'
            }
        });
        assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'http://allowed.example');

        const rejectedPreflight = await fetch(`${baseUrl}/api/chats`, {
            method: 'OPTIONS',
            headers: { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'GET' }
        });
        assert.equal(rejectedPreflight.status, 403);
        assert.equal((await fetch(`${baseUrl}/api/login`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'bad name', password: 'correct-horse-4' })
        })).status, 400, 'invalid new username must be rejected');
        assert.equal((await fetch(`${baseUrl}/api/groups`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'x'.repeat(40_000) })
        })).status, 413, 'oversized JSON body must be rejected');

        assert.equal((await fetch(`${baseUrl}/api/chats`)).status, 401);
        const loginResponse = await register(baseUrl, 'security_user', 'correct-horse-1');
        assert.equal(loginResponse.status, 200);
        const session = await loginResponse.json();
        assert.equal(typeof session.token, 'string');
        assert.equal(session.password, undefined);
        const authHeaders = { Authorization: `Bearer ${session.token}` };
        assert.equal((await fetch(`${baseUrl}/api/chats`, { headers: authHeaders })).status, 200);
        const secondLogin = await register(baseUrl, 'other_security_user', 'correct-horse-2');
        const secondSession = await secondLogin.json();
        const connectSocket = (token, origin = 'http://allowed.example') => new Promise((resolve, reject) => {
            const socket = ioClient(baseUrl, {
                auth: { token }, transports: ['websocket'], reconnection: false,
                extraHeaders: { Origin: origin }, timeout: 2000
            });
            sockets.push(socket);
            socket.once('connect', () => resolve(socket));
            socket.once('connect_error', reject);
        });
        await assert.rejects(connectSocket('invalid-token'), /Authentication required/);
        await assert.rejects(connectSocket(session.token, 'http://evil.example'));

        const payload = Buffer.from('verified upload payload');
        const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
        const initResponse = await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'verified.txt', size: payload.length, mime: 'text/plain', hash: sha256 })
        });
        assert.equal(initResponse.status, 200);
        const { uploadId } = await initResponse.json();
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: { Authorization: `Bearer ${secondSession.token}` }, body: payload
        })).status, 403, 'another user must not write to the upload');
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: payload.subarray(0, 4)
        })).status, 400, 'short chunk must be rejected');
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: Buffer.alloc(1024 * 1024 + 1)
        })).status, 400, 'oversized chunk must be rejected');
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: payload
        })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: payload
        })).status, 409, 'duplicate chunk must be rejected');
        const completed = await fetch(`${baseUrl}/api/upload/complete`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ uploadId })
        });
        assert.equal(completed.status, 200);
        const { fileId } = await completed.json();
        createdFilePath = path.join(testDataDir, 'uploads', `${fileId}.txt`);
        assert.deepEqual(Buffer.from(await (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: authHeaders })).arrayBuffer()), payload);

        assert.equal((await fetch(`${baseUrl}/api/files/${fileId}`, {
            headers: { Authorization: `Bearer ${secondSession.token}` }
        })).status, 403, 'unrelated user must not download the file');

        const thirdLogin = await register(baseUrl, 'third_security_user', 'correct-horse-3');
        const thirdSession = await thirdLogin.json();
        const socketA = await connectSocket(session.token);
        const socketB = await connectSocket(secondSession.token);
        const socketC = await connectSocket(thirdSession.token);
        let thirdUserMessageCount = 0;
        socketC.on('message:new', () => { thirdUserMessageCount += 1; });

        const privateMessage = new Promise(resolve => socketB.once('message:new', resolve));
        socketA.emit('message:send', {
            senderId: session.userId, targetId: secondSession.userId,
            targetType: 'private', content: 'private delivery probe'
        });
        assert.equal((await privateMessage).content, 'private delivery probe');
        socketA.emit('message:send', {
            senderId: secondSession.userId, targetId: thirdSession.userId,
            targetType: 'private', content: 'forged sender probe'
        });
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(thirdUserMessageCount, 0, 'forged sender message must be ignored');

        const createGroup = await fetch(`${baseUrl}/api/groups`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'security-test-group', creatorId: 'forged-creator' })
        });
        assert.equal(createGroup.status, 200);
        const group = await createGroup.json();
        assert.deepEqual(group.members, [session.userId], 'creator identity must come from the session');
        assert.equal((await fetch(`${baseUrl}/api/groups/${group.id}/members`, {
            method: 'POST', headers: { Authorization: `Bearer ${thirdSession.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ inputId: `#${secondSession.userId}` })
        })).status, 403, 'non-member must not invite users');
        assert.equal((await fetch(`${baseUrl}/api/groups/${group.id}/members`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ inputId: `#${secondSession.userId}` })
        })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/messages?targetId=${group.id}&targetType=group`, {
            headers: { Authorization: `Bearer ${thirdSession.token}` }
        })).status, 403, 'non-member must not read group history');
        assert.deepEqual(await (await fetch(`${baseUrl}/api/messages?targetId=${session.userId}&targetType=private`, {
            headers: { Authorization: `Bearer ${thirdSession.token}` }
        })).json(), [], 'unrelated user must not read private history');
        socketC.emit('message:send', {
            senderId: thirdSession.userId, targetId: group.id, targetType: 'group', content: 'unauthorized group probe'
        });
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(thirdUserMessageCount, 0, 'non-member group send must not be stored or broadcast');
        assert.deepEqual(await (await fetch(`${baseUrl}/api/messages?targetId=${group.id}&targetType=group`, { headers: authHeaders })).json(), [], 'unauthorized group message must not be stored');
        const groupMessage = new Promise(resolve => socketB.once('message:new', resolve));
        socketA.emit('message:send', {
            senderId: session.userId, targetId: group.id, targetType: 'group', content: 'group delivery probe'
        });
        assert.equal((await groupMessage).content, 'group delivery probe');
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(thirdUserMessageCount, 0, 'group message must not reach non-members');

        const badHash = '0'.repeat(64);
        const badInit = await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'bad.txt', size: payload.length, mime: 'text/plain', hash: badHash })
        });
        const { uploadId: badUploadId } = await badInit.json();
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${badUploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: payload
        })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/upload/complete`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ uploadId: badUploadId })
        })).status, 400, 'incorrect checksum must not complete');

        for (let i = 0; i < 3; i++) {
            const byte = Buffer.from([i + 10]);
            const init = await fetch(`${baseUrl}/api/upload/init`, {
                method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ filename: `quota-${i}.bin`, size: 1, hash: crypto.createHash('sha256').update(byte).digest('hex') })
            });
            assert.equal(init.status, 200);
            const data = await init.json();
            tempDirs.push(path.join(testDataDir, 'temp_uploads', data.uploadId));
        }
        assert.equal((await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'quota-over.bin', size: 1, hash: crypto.createHash('sha256').update(Buffer.from([99])).digest('hex') })
        })).status, 429, 'per-user active upload quota must be enforced');

        const loginAttempts = [];
        for (let i = 0; i < 12; i++) {
            loginAttempts.push(await fetch(`${baseUrl}/api/login`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
            }));
        }
        assert.equal(loginAttempts.some(response => response.status === 429), true, 'login limit must throttle repeated attempts');

        assert.equal((await fetch(`${baseUrl}/api/logout`, { method: 'POST', headers: authHeaders })).status, 204);
        assert.equal((await fetch(`${baseUrl}/api/chats`, { headers: authHeaders })).status, 401);
        assert.equal(socketA.connected, false, 'logout must disconnect authenticated sockets');
    } finally {
        for (const socket of sockets) socket.disconnect();
        server.kill('SIGTERM');
        await new Promise(resolve => server.once('exit', resolve));
        if (createdFilePath && fs.existsSync(createdFilePath)) fs.unlinkSync(createdFilePath);
        for (const tempDir of tempDirs) fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

test('inactive temporary uploads expire and are removed', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-security-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: {
            ...process.env, CHAT_DATA_DIR: testDataDir, PORT: String(port), HOST: '127.0.0.1',
            CORS_ORIGINS: 'http://allowed.example', UPLOAD_IDLE_TIMEOUT_MS: '250', UPLOAD_CLEANUP_INTERVAL_MS: '50'
        },
        stdio: 'ignore'
    });
    let uploadDir;
    try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error('Cleanup test server exited early');
            try {
                await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
                ready = true;
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        assert.equal(ready, true, 'cleanup test server must start');
        const login = await register(baseUrl, 'cleanup_test_user', 'cleanup-pass-1');
        const session = await login.json();
        const upload = await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'idle.bin', size: 1, hash: crypto.createHash('sha256').update('x').digest('hex') })
        });
        const { uploadId } = await upload.json();
        uploadDir = path.join(testDataDir, 'temp_uploads', uploadId);
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.equal(await fs.promises.stat(uploadDir).then(() => true, () => false), false, 'stale temporary directory must be removed');
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: { Authorization: `Bearer ${session.token}` }, body: Buffer.from('x')
        })).status, 404, 'stale upload session must no longer be usable');
    } finally {
        server.kill('SIGTERM');
        await new Promise(resolve => server.once('exit', resolve));
        if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    }
});

test('stale-upload cleanup does not delete a session during a slow chunk write', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-security-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: {
            ...process.env, CHAT_DATA_DIR: testDataDir, PORT: String(port), HOST: '127.0.0.1',
            CORS_ORIGINS: 'http://allowed.example', UPLOAD_IDLE_TIMEOUT_MS: '150', UPLOAD_CLEANUP_INTERVAL_MS: '25'
        },
        stdio: 'ignore'
    });
    let uploadDir;
    let createdFilePath;
    try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error('Slow-upload test server exited early');
            try {
                await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
                ready = true;
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        assert.equal(ready, true, 'slow-upload test server must start');
        const login = await register(baseUrl, 'slow_upload_test', 'slow-upload-pass');
        const session = await login.json();
        const authHeaders = { Authorization: `Bearer ${session.token}` };
        const payload = Buffer.alloc(1024 * 1024, 0x61);
        const init = await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                filename: 'slow.bin', size: payload.length,
                hash: crypto.createHash('sha256').update(payload).digest('hex')
            })
        });
        assert.equal(init.status, 200);
        const { uploadId } = await init.json();
        uploadDir = path.join(testDataDir, 'temp_uploads', uploadId);

        let timer;
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(payload.subarray(0, payload.length / 2));
                timer = setTimeout(() => {
                    controller.enqueue(payload.subarray(payload.length / 2));
                    controller.close();
                }, 350);
            },
            cancel() { clearTimeout(timer); }
        });
        const chunk = await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body, duplex: 'half'
        });
        assert.equal(chunk.status, 200, 'slow but progressing chunk must complete successfully');

        const complete = await fetch(`${baseUrl}/api/upload/complete`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ uploadId })
        });
        assert.equal(complete.status, 200, 'chunk session must survive cleanup while its writer is active');
        const { fileId } = await complete.json();
        createdFilePath = path.join(testDataDir, 'uploads', `${fileId}.bin`);
        assert.deepEqual(Buffer.from(await (await fetch(`${baseUrl}/api/files/${fileId}`, { headers: authHeaders })).arrayBuffer()), payload);
    } finally {
        server.kill('SIGTERM');
        await new Promise(resolve => server.once('exit', resolve));
        if (createdFilePath) fs.rmSync(createdFilePath, { force: true });
        if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    }
});

test('chunk arriving after stale cleanup gets a not-found response', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-security-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: {
            ...process.env, CHAT_DATA_DIR: testDataDir, PORT: String(port), HOST: '127.0.0.1',
            CORS_ORIGINS: 'http://allowed.example', UPLOAD_IDLE_TIMEOUT_MS: '150', UPLOAD_CLEANUP_INTERVAL_MS: '25'
        },
        stdio: 'ignore'
    });
    let uploadDir;
    try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error('Late-chunk test server exited early');
            try {
                await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
                ready = true;
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        assert.equal(ready, true, 'late-chunk test server must start');
        const login = await register(baseUrl, 'late_chunk_test', 'late-chunk-pass');
        const session = await login.json();
        const authHeaders = { Authorization: `Bearer ${session.token}` };
        const payload = Buffer.from('x');
        const init = await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'late.bin', size: payload.length, hash: crypto.createHash('sha256').update(payload).digest('hex') })
        });
        const { uploadId } = await init.json();
        uploadDir = path.join(testDataDir, 'temp_uploads', uploadId);
        await new Promise(resolve => setTimeout(resolve, 300));
        const lateChunk = await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: payload
        });
        assert.equal(lateChunk.status, 404, 'late chunk must fail after cleanup instead of appearing successful');
        assert.match((await lateChunk.json()).error, /not found/i);
    } finally {
        server.kill('SIGTERM');
        await new Promise(resolve => server.once('exit', resolve));
        if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    }
});

test('upload sessions have a hard maximum lifetime despite recent activity', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-security-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: {
            ...process.env, CHAT_DATA_DIR: testDataDir, PORT: String(port), HOST: '127.0.0.1',
            CORS_ORIGINS: 'http://allowed.example', UPLOAD_IDLE_TIMEOUT_MS: '5000',
            UPLOAD_MAX_LIFETIME_MS: '250', UPLOAD_CLEANUP_INTERVAL_MS: '25'
        },
        stdio: 'ignore'
    });
    let uploadDir;
    try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error('Lifetime test server exited early');
            try {
                await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
                ready = true;
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        assert.equal(ready, true, 'lifetime test server must start');
        const login = await register(baseUrl, 'upload_lifetime_test', 'upload-lifetime-pass');
        const session = await login.json();
        const authHeaders = { Authorization: `Bearer ${session.token}` };
        const payload = Buffer.from('x');
        const init = await fetch(`${baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'lifetime.bin', size: payload.length, hash: crypto.createHash('sha256').update(payload).digest('hex') })
        });
        const { uploadId } = await init.json();
        uploadDir = path.join(testDataDir, 'temp_uploads', uploadId);
        assert.equal((await fetch(`${baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: authHeaders, body: payload
        })).status, 200, 'recent activity should initially succeed');
        await new Promise(resolve => setTimeout(resolve, 350));
        const complete = await fetch(`${baseUrl}/api/upload/complete`, {
            method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ uploadId })
        });
        assert.equal(complete.status, 404, 'maximum lifetime should expire a recently active upload');
    } finally {
        server.kill('SIGTERM');
        await new Promise(resolve => server.once('exit', resolve));
        if (uploadDir) fs.rmSync(uploadDir, { recursive: true, force: true });
    }
});

test('session expiry revokes HTTP access and disconnects live sockets', async () => {
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-security-'));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname,
        env: {
            ...process.env, CHAT_DATA_DIR: testDataDir, PORT: String(port), HOST: '127.0.0.1',
            CORS_ORIGINS: 'http://allowed.example', SESSION_TTL_MS: '300'
        },
        stdio: 'ignore'
    });
    let socket;
    try {
        let ready = false;
        for (let i = 0; i < 100; i++) {
            if (server.exitCode !== null) throw new Error('Session test server exited early');
            try {
                await fetch(`${baseUrl}/api/chats`, { signal: AbortSignal.timeout(500) });
                ready = true;
                break;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        assert.equal(ready, true, 'session test server must start');
        const login = await register(baseUrl, 'expiry_test_user', 'expiry-pass-1');
        const session = await login.json();
        socket = ioClient(baseUrl, {
            auth: { token: session.token }, transports: ['websocket'], reconnection: false,
            extraHeaders: { Origin: 'http://allowed.example' }
        });
        await new Promise((resolve, reject) => {
            socket.once('connect', resolve);
            socket.once('connect_error', reject);
        });
        await new Promise(resolve => setTimeout(resolve, 500));
        assert.equal(socket.connected, false, 'expired session must disconnect live sockets');
        assert.equal((await fetch(`${baseUrl}/api/chats`, {
            headers: { Authorization: `Bearer ${session.token}` }
        })).status, 401, 'expired session must not authorize HTTP requests');
    } finally {
        socket?.disconnect();
        server.kill('SIGTERM');
        await new Promise(resolve => server.once('exit', resolve));
    }
});
