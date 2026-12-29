'use strict';
// A private chat with oneself ("saved messages"): one party, no DM request.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { io: ioClient } = require('socket.io-client');
const { canSeeMessage, canAccessFile } = require('./message-access');
const { Storage } = require('./storage');
const { backup, restore } = require('./maintenance');

const sha256 = (...parts) => parts.reduce((hash, part) => hash.update(part), crypto.createHash('sha256')).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const PASSWORD = 'saved-pass-1';

async function freePort() {
    return new Promise(resolve => {
        const listener = net.createServer().listen(0, '127.0.0.1', () => { const { port } = listener.address(); listener.close(() => resolve(port)); });
    });
}

// The data directory outlives the server so a test can restart or back it up.
async function fixture(t, env = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-saved-'));
    const dataDir = path.join(root, 'source');
    const sockets = [];
    let server, base, admin;
    const call = (session, url, body, method = body ? 'POST' : 'GET') => fetch(base + url, {
        method, body: body && (Buffer.isBuffer(body) ? body : JSON.stringify(body)),
        headers: { ...(session && { Authorization: `Bearer ${session.token}` }), ...(body && !Buffer.isBuffer(body) && { 'Content-Type': 'application/json' }) },
    });
    const json = async (session, url, body, method) => {
        const response = await call(session, url, body, method);
        assert.equal(response.status, 200, `${url} ${response.status}`);
        return response.json();
    };
    const app = {
        root, dataDir, call, json,
        get admin() { return admin; },
        async start(directory = dataDir) {
            const port = await freePort();
            base = `http://127.0.0.1:${port}`;
            server = spawn(process.execPath, ['server.js'], {
                cwd: __dirname, stdio: 'ignore',
                env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: directory,
                    ADMIN_USERNAME: 'test_admin', ADMIN_PASSWORD: 'test-admin-password', ...env },
            });
            for (let i = 0; ; i++) {
                try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* starting */ }
                assert(i < 200 && server.exitCode === null, 'server did not start');
                await pause(50);
            }
            admin = await json(null, '/api/admin/login', { username: 'test_admin', password: 'test-admin-password' });
        },
        async stop() {
            sockets.splice(0).forEach(socket => socket.disconnect());
            if (server && server.exitCode === null && server.signalCode === null) {
                server.kill('SIGTERM');
                await new Promise(resolve => server.once('exit', resolve));
            }
        },
        login: username => json(null, '/api/login', { username, password: PASSWORD }),
        async user(username) {
            const { invites } = await json(admin, '/api/admin/invites', { count: 1 });
            return json(null, '/api/login', { username, password: PASSWORD, inviteCode: invites[0].code });
        },
        async tab(session) {
            const socket = ioClient(base, { auth: { token: session.token }, transports: ['websocket'], reconnection: false });
            sockets.push(socket);
            const received = [];
            socket.on('message:new', message => received.push(message));
            await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
            return { socket, received };
        },
        send: (tab, session, targetId, content, fileId) => tab.socket.timeout(4000).emitWithAck('message:send',
            { senderId: session.userId, targetId, targetType: 'private', content, fileId }),
        history: (session, targetId = session.userId) => json(session, `/api/messages?targetType=private&targetId=${targetId}`),
        privates: async session => (await json(session, '/api/chats')).privates,
        async upload(session, payload, filename) {
            const { uploadId } = await json(session, '/api/upload/init', { filename, size: payload.length, hash: sha256(payload) });
            await json(session, `/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, payload);
            return (await json(session, '/api/upload/complete', { uploadId })).fileId;
        },
        async status(session, fileId) { const response = await call(session, `/api/files/${fileId}`); await response.arrayBuffer(); return response.status; },
    };
    t.after(async () => { await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
    await app.start();
    return app;
}

function stored(directory) {
    const storage = new Storage(directory);
    try {
        const state = { uploads: {}, sessions: {}, adminSessions: {} };
        storage.load(state);
        return state;
    } finally { storage.close(); }
}
const contents = messages => messages.map(message => message.content);

test('a self message is visible to its sender only, whatever relation data says', () => {
    const state = {
        groups: [], archivedUsers: {}, pendingAccountArchives: {}, files: { f: { createdBy: 'x' } },
        dmRelations: { 'a:a': { requesterId: 'a', recipientId: 'a', status: 'rejected', requestMessageId: null } },
        messages: [{ id: 'm', senderId: 'a', targetId: 'a', targetType: 'private', fileId: 'f' }],
    };
    assert.equal(canSeeMessage(state, 'a', state.messages[0]), true);
    assert.equal(canAccessFile(state, 'a', 'f'), true);
    assert.equal(canSeeMessage(state, 'b', state.messages[0]), false);
    assert.equal(canAccessFile(state, 'b', 'f'), false);
});

test('text to oneself: once per tab, no request or limit, own history, survives restart and rename', async t => {
    const app = await fixture(t);
    let alice = await app.user('alice');
    const bob = await app.user('bobby');
    const tabs = [await app.tab(alice), await app.tab(alice)];
    const other = await app.tab(bob);

    assert.equal((await app.send(tabs[0], alice, bob.userId, 'for bob')).ok, true);
    await pause(100);
    for (const tab of [...tabs, other]) tab.received.length = 0;
    assert.deepEqual(await app.privates(bob), [{ id: alice.userId, name: 'alice', type: 'private' }]);

    const notes = Array.from({ length: 8 }, (_, i) => `note ${i}`); // more than the DM pending limit
    for (const note of notes) {
        const ack = await app.send(tabs[0], alice, alice.userId, note);
        assert.equal(ack.ok, true, ack.error);
        assert.equal(ack.pending, false);
    }
    await pause(150);
    for (const tab of tabs) assert.deepEqual(contents(tab.received), notes);
    assert.deepEqual(other.received, []);
    assert.deepEqual(await app.json(alice, '/api/dm-requests'), []);
    assert.equal((await app.call(alice, `/api/dm-requests/${alice.userId}/accept`, {})).status, 404);
    assert.deepEqual(contents(await app.history(alice)), notes);
    assert.deepEqual(contents(await app.history(alice, bob.userId)), ['for bob']);
    assert.deepEqual(await app.history(bob, bob.userId), []);
    assert.deepEqual(contents(await app.history(bob, alice.userId)), ['for bob']);
    assert.equal((await app.privates(alice)).filter(chat => chat.id === alice.userId).length, 1);

    await app.json(alice, '/api/profile/username', { username: 'alice2', currentPassword: PASSWORD });
    await app.stop();
    assert.deepEqual(Object.keys(stored(app.dataDir).dmRelations), [[alice.userId, bob.userId].sort().join(':')]);
    await app.start();
    alice = await app.login('alice2');
    assert.deepEqual(contents(await app.history(alice)), notes);
    assert.deepEqual((await app.privates(alice)).find(chat => chat.id === alice.userId), { id: alice.userId, name: 'alice2', type: 'private' });
});

test('files to oneself: private to the owner, instant upload, deletion and restore, backup and restore', async t => {
    const app = await fixture(t);
    let alice = await app.user('alice');
    const bob = await app.user('bobby');
    const payload = Buffer.from('saved file bytes');
    const fileId = await app.upload(alice, payload, 'clip.mp3');
    let tab = await app.tab(alice);
    assert.equal((await app.send(tab, alice, alice.userId, '', fileId)).ok, true);

    // Instant upload of the same content makes a second record, sent to oneself too.
    const { uploadId, proof } = await app.json(alice, '/api/upload/init', { filename: 'again.mp3', size: payload.length, hash: sha256(payload) });
    const second = (await app.json(alice, '/api/upload/proof', { uploadId, proof: sha256(proof.nonce, payload) })).fileId;
    assert.equal((await app.send(tab, alice, alice.userId, '', second)).ok, true);

    assert.deepEqual((await app.history(alice)).map(message => message.fileName), ['clip.mp3', 'again.mp3']);
    for (const id of [fileId, second]) {
        assert.equal(await app.status(alice, id), 200);
        assert.equal((await app.call(alice, `/api/files/${id}/ticket`, {})).status, 200);
        assert.equal(await app.status(bob, id), 403);
        assert.equal((await app.call(bob, `/api/files/${id}/ticket`, {})).status, 403);
    }
    assert.equal((await app.send(await app.tab(bob), bob, bob.userId, '', fileId)).error, 'File access denied');

    assert.equal((await app.call(alice, '/api/account', undefined, 'DELETE')).status, 200);
    assert.deepEqual(await app.history(bob, alice.userId), []);
    assert.equal(await app.status(bob, fileId), 403);
    await app.json(app.admin, `/api/admin/accounts/${alice.userId}/restore`, {});
    alice = await app.login('alice');
    assert.equal((await app.history(alice)).length, 2);
    assert.equal(await app.status(alice, fileId), 200);
    await app.stop();

    const state = { uploads: {}, sessions: {}, adminSessions: {} };
    const storage = new Storage(app.dataDir, { projectRoot: app.root });
    let snapshot;
    try {
        storage.load(state);
        storage.updateSettings({ revision: storage.settings().revision, backupDestination: './source/backups/chosen/', backupRetentionCount: 1 }, 'test_admin');
        snapshot = path.join(app.dataDir, 'backups/chosen', backup(storage, state).name);
    } finally { storage.close(); }
    const target = path.join(app.root, 'recovered');
    restore(snapshot, target);
    await app.start(target);
    alice = await app.login('alice');
    assert.equal((await app.history(alice)).length, 2);
    assert.equal(await app.status(alice, fileId), 200);
    tab = await app.tab(alice);
    assert.equal((await app.send(tab, alice, alice.userId, 'after restore')).ok, true);
});

test('a file sent to oneself expires like any other', async t => {
    const app = await fixture(t, { FILE_RETENTION_MS: '1500', LIFECYCLE_INTERVAL_MS: '100' });
    const alice = await app.user('alice');
    const fileId = await app.upload(alice, Buffer.from('short lived'), 'note.txt');
    const tab = await app.tab(alice);
    assert.equal((await app.send(tab, alice, alice.userId, '', fileId)).ok, true);
    assert.equal(await app.status(alice, fileId), 200);
    await pause(2000);
    assert.equal(await app.status(alice, fileId), 410);
    const [message] = await app.history(alice);
    assert.equal(message.fileExpired, true);
    assert.equal((await app.send(tab, alice, alice.userId, '', fileId)).error, 'File expired or unavailable');
});
