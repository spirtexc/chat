'use strict';
// A rolled-back transaction must not hand the keyed maps Object.prototype, and no
// request value may select an entry it does not name.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { io: ioClient } = require('socket.io-client');
const { DurabilityGate } = require('./durability-gate');

const PASSWORD = 'proto-pass-1';
const NAMES = ['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
    return new Promise(resolve => {
        const listener = net.createServer().listen(0, '127.0.0.1', () => { const { port } = listener.address(); listener.close(() => resolve(port)); });
    });
}

async function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-proto-'));
    const port = await freePort(), base = `http://127.0.0.1:${port}`, sockets = [];
    const server = spawn(process.execPath, ['server.js'], {
        cwd: __dirname, stdio: 'ignore',
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: root,
            ADMIN_USERNAME: 'test_admin', ADMIN_PASSWORD: 'test-admin-password' },
    });
    t.after(async () => {
        sockets.forEach(socket => socket.disconnect());
        if (server.exitCode === null && server.signalCode === null) {
            server.kill('SIGTERM');
            await new Promise(resolve => server.once('exit', resolve));
        }
        fs.rmSync(root, { recursive: true, force: true });
    });
    for (let i = 0; ; i++) {
        try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* starting */ }
        assert(i < 200 && server.exitCode === null, 'server did not start');
        await pause(50);
    }
    // body: an object is sent as JSON, a Buffer as it is.
    const call = async (token, url, body, method = body === undefined ? 'GET' : 'POST') => {
        const response = await fetch(base + url, {
            method, body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
            headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && !Buffer.isBuffer(body) && { 'Content-Type': 'application/json' }) },
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        let data = null;
        try { data = JSON.parse(bytes); } catch { /* not JSON */ }
        return { status: response.status, headers: response.headers, bytes, data };
    };
    const ok = async (...args) => {
        const result = await call(...args);
        assert.equal(result.status, 200, `${args[1]} ${result.status}`);
        return result.data;
    };
    const admin = (await ok(null, '/api/admin/login', { username: 'test_admin', password: 'test-admin-password' })).token;
    const invite = async () => (await ok(admin, '/api/admin/invites', { count: 1 })).invites[0].code;
    return {
        root, call, ok, admin, invite,
        user: async username => ok(null, '/api/login', { username, password: PASSWORD, inviteCode: await invite() }),
        connect(token) {
            const socket = ioClient(base, { auth: { token }, transports: ['websocket'], reconnection: false });
            sockets.push(socket);
            return new Promise(resolve => {
                socket.once('connect', () => resolve({ socket, result: 'connected' }));
                socket.once('connect_error', error => resolve({ socket, result: error.message }));
            });
        },
        async upload(token, payload, filename) {
            const { uploadId } = await ok(token, '/api/upload/init', { filename, size: payload.length, hash: sha256(payload) });
            await ok(token, `/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, payload);
            return (await ok(token, '/api/upload/complete', { uploadId })).fileId;
        },
        // The audit insert fails, so the request answers 503 and is rolled back.
        async forceRollback() {
            const db = new Database(path.join(root, 'identity.sqlite'));
            try {
                db.exec("CREATE TRIGGER fail_policy BEFORE INSERT ON audit BEGIN SELECT RAISE(ABORT,'injected'); END");
                const { revision } = (await ok(admin, '/api/admin/storage')).settings;
                assert.equal((await call(admin, '/api/admin/storage', { revision, backupIntervalDays: 3 })).status, 503);
                db.exec('DROP TRIGGER fail_policy');
            } finally { db.close(); }
        },
    };
}

test('rollback restores every keyed map without a prototype', async () => {
    const maps = ['users', 'files', 'uploads', 'sessions', 'adminSessions', 'invites', 'inviteHistory',
        'dmRelations', 'archivedUsers', 'pendingAccountArchives'];
    const state = { messages: [], groups: [] };
    for (const name of maps) state[name] = Object.create(null);
    state.users.__proto__ = { userId: 'kept' };
    const storage = { db: { inTransaction: false, exec() {} }, save() {} };
    const gate = new DurabilityGate(storage, state);
    await assert.rejects(gate.run(() => { state.messages.push('discarded'); throw new Error('injected'); }), /injected/);
    for (const name of maps) assert.equal(Object.getPrototypeOf(state[name]), null, name);
    assert.deepEqual(Object.keys(state.users), ['__proto__']);
    assert.equal(state.users.__proto__.userId, 'kept');
    assert(Array.isArray(state.messages) && Array.isArray(state.groups));
    assert.equal(state.messages.length, 0);
});

test('after a rollback, inherited property names open nothing and real sessions still work', async t => {
    const app = await fixture(t);
    const alice = await app.user('proto_alice');
    const odd = await app.user('__proto__');
    await app.forceRollback();

    for (const name of NAMES) {
        for (const [url, body] of [['/api/admin/users'], ['/api/admin/invites'], ['/api/admin/accounts'],
            ['/api/admin/invites', { count: 1 }], ['/api/admin/logout', {}],
            ['/api/chats'], ['/api/invites'], ['/api/logout', {}],
            ['/api/upload/chunk?uploadId=x&chunkIndex=0', Buffer.from('x')]]) {
            assert.equal((await app.call(name, url, body)).status, 401, `${name} ${url}`);
        }
        assert.equal((await app.connect(name)).result, 'Authentication required', `socket ${name}`);
    }

    // Real sessions and an account whose name is such a property survive the rollback.
    await app.ok(app.admin, '/api/admin/users');
    await app.ok(alice.token, '/api/chats');
    await app.ok(odd.token, '/api/chats');
    assert.equal((await app.ok(null, '/api/login', { username: '__proto__', password: PASSWORD })).userId, odd.userId);
    assert.equal((await app.ok(alice.token, '/api/users/resolve?identifier=__proto__')).userId, odd.userId);

    // Unregistered names, invitation codes and IDs select nothing.
    for (const username of ['constructor', 'toString', 'valueOf']) {
        assert.equal((await app.call(null, '/api/login', { username, password: PASSWORD })).status, 400, username);
    }
    for (const inviteCode of ['constructor', '__proto__']) {
        assert.equal((await app.call(null, '/api/login', { username: 'proto_new', password: PASSWORD, inviteCode })).status, 400, inviteCode);
    }
    const group = await app.ok(alice.token, '/api/groups', { name: 'proto group' });
    for (const name of ['constructor', 'toString']) {
        assert.equal((await app.call(alice.token, `/api/users/resolve?identifier=${name}`)).status, 404);
        assert.equal((await app.call(alice.token, `/api/groups/${group.id}/members`, { inputId: name })).status, 404);
    }
    for (const name of NAMES) {
        assert.equal((await app.call(alice.token, `/api/files/${name}`)).status, 404, name);
        assert.equal((await app.call(alice.token, `/api/files/${name}/ticket`, {})).status, 404, name);
        assert.equal((await app.call(alice.token, '/api/upload/complete', { uploadId: name })).status, 404, name);
        assert.equal((await app.call(alice.token, '/api/upload/proof', { uploadId: name, proof: 'x' })).status, 404, name);
        assert.equal((await app.call(alice.token, `/api/upload/chunk?uploadId=${name}&chunkIndex=0`, Buffer.from('x'))).status, 404, name);
        assert.equal((await app.call(app.admin, `/api/admin/accounts/${name}/restore`, {})).status, 404, name);
    }
    const { socket } = await app.connect(alice.token);
    const send = (targetId, targetType, fileId) => socket.timeout(4000).emitWithAck('message:send',
        { senderId: alice.userId, targetId, targetType, content: 'x', fileId });
    for (const name of NAMES) {
        assert.equal((await send('public', 'public', name)).error, 'File expired or unavailable', name);
        assert.equal((await send(name, 'private')).error, 'Recipient account is unavailable', name);
    }
    assert.equal((await send('public', 'public')).ok, true);
});

test('a socket token must be the issued string', async t => {
    const app = await fixture(t);
    const alice = await app.user('token_alice');
    // The last value cannot be converted to a property key without throwing.
    const tokens = () => [[alice.token], [[alice.token]], 5, true, {}, { token: alice.token }, { toString: 1, valueOf: 1 }];
    for (const token of tokens()) {
        assert.equal((await app.connect(token)).result, 'Authentication required', JSON.stringify(token));
    }
    assert.equal((await app.connect(alice.token)).result, 'connected');
    assert.equal((await app.call(alice.token, '/api/logout', {})).status, 204);
    for (const token of [alice.token, ...tokens()]) {
        assert.equal((await app.connect(token)).result, 'Authentication required', JSON.stringify(token));
    }
});

test('array, object and missing inputs are refused with 400', async t => {
    const app = await fixture(t);
    const alice = await app.user('input_alice');
    const group = await app.ok(alice.token, '/api/groups', { name: 'inputs' });
    const bad = { toString: 1, valueOf: 1 };
    const refused = [
        ['/api/users/names?ids=a&ids=b'],
        ['/api/users/resolve?identifier=a&identifier=b'],
        ['/api/groups', Buffer.from('x')],
        [`/api/groups/${group.id}/members`, { inputId: 5 }],
        [`/api/groups/${group.id}/members`, { inputId: ['input_alice'] }],
        [`/api/groups/${group.id}/members`, { inputId: bad }],
        ['/api/upload/init', Buffer.from('x')],
        ['/api/upload/init', { filename: 'a.txt', size: 1, hash: ['a'.repeat(64)] }],
        ['/api/upload/init', { filename: 'a.txt', size: 1, hash: bad }],
        ['/api/upload/complete', Buffer.from('x')],
        ['/api/upload/complete', { uploadId: bad }],
        ['/api/upload/proof', { uploadId: bad, proof: 'x' }],
        ['/api/upload/chunk?uploadId=a&uploadId=b&chunkIndex=0', Buffer.from('x')],
    ];
    for (const [url, body] of refused) {
        assert.equal((await app.call(alice.token, url, body)).status, 400, `${url} ${body && JSON.stringify(body)}`);
    }
    assert.equal((await app.call(app.admin, '/api/admin/invites', { count: bad })).status, 400);
    const names = await app.ok(alice.token, `/api/users/names?ids=${alice.userId},__proto__`);
    assert.deepEqual(Object.entries(names), [[alice.userId, 'input_alice'], ['__proto__', '__proto__']]);
});

test('files with non-Latin-1 names download with the right bytes and name', async t => {
    const app = await fixture(t);
    const alice = await app.user('name_alice');
    const cases = [
        ['中文文件 (测试).txt', '中文文件 (测试).txt', '____ (__).txt'],
        ['a"b\'* 😀.bin', 'a"b\'* 😀.bin', 'a_b\'* _.bin'],
        // A lone surrogate is stored as sent and replaced in the header.
        ['bad\ud800.txt', 'bad\ufffd.txt', 'bad_.txt'],
        ['plain name.txt', 'plain name.txt', 'plain name.txt'],
    ];
    for (const [filename, expected, fallback] of cases) {
        const payload = Buffer.from(`内容 ${filename}`);
        const fileId = await app.upload(alice.token, payload, filename);
        for (let attempt = 0; attempt < 2; attempt++) {
            const download = await app.call(alice.token, `/api/files/${fileId}`);
            assert.equal(download.status, 200, expected);
            assert.deepEqual(download.bytes, payload);
            const header = download.headers.get('content-disposition');
            const match = /^attachment; filename="([^"]*)"; filename\*=UTF-8''([A-Za-z0-9._~!%-]+)$/.exec(header);
            assert(match, header);
            assert.equal(match[1], fallback);
            assert.equal(decodeURIComponent(match[2]), expected);
        }
    }
});
