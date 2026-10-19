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
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lifecycle-'));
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
        socket.once('connect_error', reject);
    });
}

function send(socket, session, targetId, targetType, content, fileId) {
    return new Promise(resolve => socket.emit('message:send', {
        senderId: session.userId, targetId, targetType, content, fileId
    }, resolve));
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

test('invite codes require atomic single use, expire, restore slots, and are revoked with inviter deletion', async () => {
    const app = await startServer({ INVITE_TTL_MS: '350' });
    const { baseUrl } = app;
    try {
        assert.equal((await fetch(`${baseUrl}/api/admin/accounts`)).status, 401, 'admin routes require admin auth');
        const admin = await adminLogin(baseUrl);
        assert.equal((await fetch(`${baseUrl}/api/login`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'open_registration', password: 'lifecycle-pass-1' })
        })).status, 400, 'self-registration without an invite is denied');

        const singleUse = await issueAdminInvite(baseUrl, admin);
        const [first, second] = await Promise.all([
            signup(baseUrl, 'race_signup_a', 'lifecycle-pass-1', singleUse),
            signup(baseUrl, 'race_signup_b', 'lifecycle-pass-1', singleUse)
        ]);
        assert.deepEqual([first.response.status, second.response.status].sort(), [200, 400]);
        assert.equal((await signup(baseUrl, 'race_signup_c', 'lifecycle-pass-1', singleUse)).response.status, 400,
            'a redeemed code cannot be reused');

        const expiredCode = await issueAdminInvite(baseUrl, admin);
        await new Promise(resolve => setTimeout(resolve, 450));
        assert.equal((await signup(baseUrl, 'expired_invite_user', 'lifecycle-pass-1', expiredCode)).response.status, 400,
            'expired invite is rejected');

        const inviter = await registered(baseUrl, admin, 'invite_owner');
        const userInvites = await Promise.all([1, 2, 3].map(() => fetch(`${baseUrl}/api/invites`, {
            method: 'POST', headers: auth(inviter)
        })));
        assert.deepEqual(userInvites.map(response => response.status).sort(), [200, 200, 429],
            'concurrent generation must not exceed two active invite slots');
        await new Promise(resolve => setTimeout(resolve, 450));
        assert.equal((await fetch(`${baseUrl}/api/invites`, { method: 'POST', headers: auth(inviter) })).status, 200,
            'expired unused codes return invite slots');

        const retainedCode = await issueAdminInvite(baseUrl, admin);
        const retained = await signup(baseUrl, 'invitee_retained', 'lifecycle-pass-1', retainedCode);
        assert.equal(retained.response.status, 200);
        const ownedCodeResponse = await fetch(`${baseUrl}/api/invites`, { method: 'POST', headers: auth(inviter) });
        const ownedCode = await ownedCodeResponse.json();
        assert.equal(ownedCodeResponse.status, 200);
        assert.equal((await fetch(`${baseUrl}/api/account`, { method: 'DELETE', headers: auth(inviter) })).status, 200);
        assert.equal((await fetch(`${baseUrl}/api/chats`, { headers: auth(retained.data) })).status, 200,
            'already registered invitees remain active when inviter is deleted');
        assert.equal((await signup(baseUrl, 'revoked_invite_user', 'lifecycle-pass-1', ownedCode.code)).response.status, 400,
            'unused codes are revoked when their inviter is deleted');
    } finally { await app.stop(); }
});

test('DM requests expose one first message, cap queued messages, and accept or reject without leaking details', async () => {
    const app = await startServer();
    const { baseUrl } = app;
    const sockets = [];
    try {
        const admin = await adminLogin(baseUrl);
        const alice = await registered(baseUrl, admin, 'dm_alice');
        const bob = await registered(baseUrl, admin, 'dm_bob');
        const carol = await registered(baseUrl, admin, 'dm_carol');
        const socketAlice = await socketFor(baseUrl, alice.token); sockets.push(socketAlice);
        const socketBob = await socketFor(baseUrl, bob.token); sockets.push(socketBob);
        const socketCarol = await socketFor(baseUrl, carol.token); sockets.push(socketCarol);

        assert.deepEqual(await send(socketAlice, alice, alice.userId, 'private', 'self'),
            { ok: false, error: 'Cannot message yourself' }, 'self-DM is rejected');
        const firstDelivered = new Promise(resolve => socketBob.once('message:new', resolve));
        assert.equal((await send(socketAlice, alice, bob.userId, 'private', 'first request')).ok, true);
        assert.equal((await firstDelivered).content, 'first request');
        const pendingUrl = `${baseUrl}/api/messages?targetId=${alice.userId}&targetType=private`;
        assert.deepEqual((await (await fetch(pendingUrl, { headers: auth(bob) })).json()).map(message => message.content), ['first request'],
            'recipient sees the initial request message only');
        for (let i = 1; i <= 5; i++) assert.equal((await send(socketAlice, alice, bob.userId, 'private', `queued ${i}`)).ok, true);
        const overLimit = await send(socketAlice, alice, bob.userId, 'private', 'queued overflow');
        assert.equal(overLimit.error, '訊息未發送：用戶未接受好友請求');
        assert.deepEqual((await (await fetch(pendingUrl, { headers: auth(bob) })).json()).map(message => message.content), ['first request']);
        const requestList = await (await fetch(`${baseUrl}/api/dm-requests`, { headers: auth(bob) })).json();
        assert.equal(requestList.some(request => request.userId === alice.userId), true);
        const accepted = await fetch(`${baseUrl}/api/dm-requests/${alice.userId}/accept`, { method: 'POST', headers: auth(bob) });
        assert.equal(accepted.status, 200);
        assert.equal((await (await fetch(pendingUrl, { headers: auth(bob) })).json()).length, 6,
            'accept reveals queued messages and enables ordinary chat');

        assert.equal((await send(socketCarol, carol, bob.userId, 'private', 'another request')).ok, true);
        assert.equal((await send(socketCarol, carol, bob.userId, 'private', 'queued before refusal')).ok, true);
        assert.equal((await fetch(`${baseUrl}/api/dm-requests/${carol.userId}/reject`, { method: 'POST', headers: auth(bob) })).status, 200);
        const rejectedMessage = await send(socketCarol, carol, bob.userId, 'private', 'after refusal');
        assert.equal(rejectedMessage.error, '訊息未發送：用戶未接受好友請求');
        assert.deepEqual((await (await fetch(`${baseUrl}/api/messages?targetId=${carol.userId}&targetType=private`, { headers: auth(bob) })).json()).map(message => message.content), ['another request']);
        const senderHistory = await (await fetch(`${baseUrl}/api/messages?targetId=${bob.userId}&targetType=private`, { headers: auth(carol) })).json();
        assert.equal(senderHistory.some(message => message.sendFailed && message.sendError === '訊息未發送：用戶未接受好友請求'), true,
            'queued sends rejected by the recipient show the same generic failure to the sender');
    } finally { sockets.forEach(socket => socket.disconnect()); await app.stop(); }
});

test('account deletion revokes membership, socket and session; same-name signup is fresh; restore is admin-only', async () => {
    const app = await startServer();
    const { baseUrl } = app;
    const sockets = [];
    try {
        const admin = await adminLogin(baseUrl);
        const owner = await registered(baseUrl, admin, 'account_owner');
        const member = await registered(baseUrl, admin, 'surviving_member');
        const ownerSocket = await socketFor(baseUrl, owner.token); sockets.push(ownerSocket);
        const publicMessage = new Promise(resolve => ownerSocket.once('message:new', resolve));
        assert.equal((await send(ownerSocket, owner, 'public', 'public', 'preserve authored message')).ok, true);
        assert.equal((await publicMessage).content, 'preserve authored message');
        const groupResponse = await fetch(`${baseUrl}/api/groups`, {
            method: 'POST', headers: { ...auth(owner), 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'removed-member-group' })
        });
        const group = await groupResponse.json();
        assert.equal((await fetch(`${baseUrl}/api/groups/${group.id}/members`, {
            method: 'POST', headers: { ...auth(owner), 'Content-Type': 'application/json' }, body: JSON.stringify({ inputId: `#${member.userId}` })
        })).status, 200);

        const deleted = await fetch(`${baseUrl}/api/account`, { method: 'DELETE', headers: auth(owner) });
        assert.equal(deleted.status, 200);
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(ownerSocket.connected, false, 'all user sockets disconnect on deletion');
        assert.equal((await fetch(`${baseUrl}/api/chats`, { headers: auth(owner) })).status, 401, 'deleted sessions are invalid');
        const memberChats = await (await fetch(`${baseUrl}/api/chats`, { headers: auth(member) })).json();
        assert.equal(memberChats.groups.some(item => item.id === group.id && item.members.includes(owner.userId)), false,
            'deletion removes the user from groups');
        const history = await (await fetch(`${baseUrl}/api/messages?targetId=public&targetType=public`, { headers: auth(member) })).json();
        assert.equal(history.some(message => message.senderId === owner.userId && message.content === 'preserve authored message'), true);
        const names = await (await fetch(`${baseUrl}/api/users/names?ids=${owner.userId}`, { headers: auth(member) })).json();
        assert.equal(names[owner.userId], '已注銷用戶');

        const fresh = await signup(baseUrl, 'account_owner', 'new-account-password', await issueAdminInvite(baseUrl, admin));
        assert.equal(fresh.response.status, 200);
        assert.notEqual(fresh.data.userId, owner.userId, 'same-name registration gets a new identity');
        const freshChats = await (await fetch(`${baseUrl}/api/chats`, { headers: auth(fresh.data) })).json();
        assert.equal(freshChats.groups.some(item => item.id === group.id), false, 'fresh account does not inherit groups');
        assert.deepEqual(freshChats.privates, [], 'fresh account does not inherit private relationships');
        assert.equal((await fetch(`${baseUrl}/api/admin/accounts/${owner.userId}/restore`, {
            method: 'POST', headers: auth(fresh.data)
        })).status, 401, 'ordinary user cannot restore archived account');
        assert.equal((await fetch(`${baseUrl}/api/admin/accounts/${owner.userId}/restore`, {
            method: 'POST', headers: admin
        })).status, 409, 'restore does not replace a newly registered same-name account');
        await fetch(`${baseUrl}/api/account`, { method: 'DELETE', headers: auth(fresh.data) });
        const restored = await fetch(`${baseUrl}/api/admin/accounts/${owner.userId}/restore`, { method: 'POST', headers: admin });
        assert.equal(restored.status, 200, 'admin can explicitly restore the old account');
        const oldLogin = await fetch(`${baseUrl}/api/login`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'account_owner', password: 'lifecycle-pass-1' })
        });
        assert.equal(oldLogin.status, 200);
        assert.equal((await oldLogin.json()).userId, owner.userId);
    } finally { sockets.forEach(socket => socket.disconnect()); await app.stop(); }
});

test('inactive accounts are automatically deleted after the configured inactivity period', async () => {
    const app = await startServer({ ACCOUNT_INACTIVITY_MS: '300', LIFECYCLE_INTERVAL_MS: '50' });
    try {
        const admin = await adminLogin(app.baseUrl);
        const user = await registered(app.baseUrl, admin, 'inactive_user');
        await new Promise(resolve => setTimeout(resolve, 500));
        const login = await fetch(`${app.baseUrl}/api/login`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'inactive_user', password: 'lifecycle-pass-1' })
        });
        assert.equal(login.status, 400, 'expired account is deleted and cannot sign in without a new invitation');
        assert.equal((await fetch(`${app.baseUrl}/api/chats`, { headers: auth(user) })).status, 401);
    } finally { await app.stop(); }
});

test('files expire after retention, active uploads survive cleanup, and only admins can read retried weekly/monthly archives', async () => {
    const app = await startServer({ FILE_RETENTION_MS: '250', LIFECYCLE_INTERVAL_MS: '50' });
    const sockets = [];
    try {
        const admin = await adminLogin(app.baseUrl);
        const owner = await registered(app.baseUrl, admin, 'file_owner');
        const reader = await registered(app.baseUrl, admin, 'file_reader');
        const content = Buffer.from('expires after retention');
        const fileId = await upload(app.baseUrl, owner, content, 'expiry.txt');
        const socket = await socketFor(app.baseUrl, owner.token); sockets.push(socket);
        assert.equal((await send(socket, owner, 'public', 'public', 'shared file reference', fileId)).ok, true);
        // Upload a second chunk slowly while the completed file expires and is archived.
        const inFlightBytes = Buffer.alloc(1024 * 1024, 0x64);
        const init = await fetch(`${app.baseUrl}/api/upload/init`, {
            method: 'POST', headers: { ...auth(owner), 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: 'slow.bin', size: inFlightBytes.length, hash: crypto.createHash('sha256').update(inFlightBytes).digest('hex') })
        });
        const { uploadId } = await init.json();
        let timer;
        const body = new ReadableStream({
            start(controller) {
                controller.enqueue(inFlightBytes.subarray(0, inFlightBytes.length / 2));
                timer = setTimeout(() => { controller.enqueue(inFlightBytes.subarray(inFlightBytes.length / 2)); controller.close(); }, 400);
            },
            cancel() { clearTimeout(timer); }
        });
        const chunkPromise = fetch(`${app.baseUrl}/api/upload/chunk?uploadId=${uploadId}&chunkIndex=0`, {
            method: 'POST', headers: auth(owner), body, duplex: 'half'
        });
        await new Promise(resolve => setTimeout(resolve, 350));
        const expiredHistory = await fetch(`${app.baseUrl}/api/messages?targetId=public&targetType=public`, { headers: auth(reader) });
        const expiredMessage = (await expiredHistory.json()).find(message => message.fileId === fileId);
        assert.equal(expiredMessage.fileExpired, true);
        assert.equal(expiredMessage.fileName, '已過期');
        const download = await fetch(`${app.baseUrl}/api/files/${fileId}`, { headers: auth(reader) });
        assert.equal(download.status, 410);
        assert.equal((await download.json()).error, 'File expired');
        assert.equal((await chunkPromise).status, 200, 'expiry cleanup must not remove or corrupt an active chunk upload');
        const complete = await fetch(`${app.baseUrl}/api/upload/complete`, {
            method: 'POST', headers: { ...auth(owner), 'Content-Type': 'application/json' }, body: JSON.stringify({ uploadId })
        });
        assert.equal(complete.status, 200);

        assert.equal((await fetch(`${app.baseUrl}/api/admin/archives`, { headers: auth(reader) })).status, 401,
            'non-admin archive listing is denied');
        const weekStart = new Date(); weekStart.setUTCHours(0, 0, 0, 0); weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
        const weeklyName = `week-${weekStart.toISOString().slice(0, 10)}.tar.gz`;
        const weeklyPath = path.join(app.dataDir, 'archive', 'weekly', weeklyName);
        fs.mkdirSync(weeklyPath, { recursive: true }); // Simulate a failed archive write; source must remain for retry.
        const failed = await fetch(`${app.baseUrl}/api/admin/archives/run`, {
            method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ forceWeekly: true })
        });
        assert.equal(failed.status, 500, 'archive failure is reported');
        const sourceFiles = fs.readdirSync(path.join(app.dataDir, 'archive', 'staging', 'files'));
        assert.equal(sourceFiles.some(name => name.startsWith(fileId)), true, 'failed archive keeps source data for retry');
        fs.rmSync(weeklyPath, { recursive: true, force: true });
        const retried = await fetch(`${app.baseUrl}/api/admin/archives/run`, {
            method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ forceWeekly: true })
        });
        assert.equal(retried.status, 200);
        assert.equal(fs.existsSync(weeklyPath), true, 'weekly archive is produced after retry');
        const manifest = JSON.parse(fs.readFileSync(`${weeklyPath}.manifest.json`, 'utf8'));
        assert.equal(manifest.entries.some(entry => entry.sha256 && entry.timestamp), true, 'manifest includes source time and checksum');
        const weeklyDownload = await fetch(`${app.baseUrl}/api/admin/archives/weekly/${weeklyName}`, { headers: admin });
        assert.equal(weeklyDownload.status, 200, 'admin can read weekly archive');

        const monthly = await fetch(`${app.baseUrl}/api/admin/archives/run`, {
            method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ forceMonthly: true })
        });
        assert.equal(monthly.status, 200, 'monthly merge succeeds idempotently');
        const monthlyFiles = fs.readdirSync(path.join(app.dataDir, 'archive', 'monthly')).filter(name => name.endsWith('.tar.gz'));
        assert.equal(monthlyFiles.length > 0, true, 'monthly bundle is created from weekly bundle');
        assert.equal(fs.existsSync(weeklyPath), false, 'validated monthly bundle replaces its weekly source');
    } finally { sockets.forEach(socket => socket.disconnect()); await app.stop(); }
});

test('administrator invitation inventory masks tokens and retains redeemed, expired and revoked history', async () => {
    const app = await startServer({ INVITE_TTL_MS: '1500', LIFECYCLE_INTERVAL_MS: '50' });
    const { baseUrl } = app;
    try {
        assert.equal((await fetch(`${baseUrl}/api/admin/invites`)).status, 401);
        const admin = await adminLogin(baseUrl);
        const list = async (includeUnusable = false) => {
            const response = await fetch(`${baseUrl}/api/admin/invites?includeUnusable=${includeUnusable}`, { headers: admin });
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            return (await response.json()).invites;
        };
        const code = await issueAdminInvite(baseUrl, admin);
        let rows = await list();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].createdBy, ADMIN_USERNAME);
        assert.equal(rows[0].codePreview, `${code.slice(0, 3)}…${code.slice(-3)}`);
        assert.equal(rows[0].status, 'active');
        assert.equal(rows[0].expiresAt - rows[0].createdAt, 1500);
        assert.equal(JSON.stringify(rows).includes(code), false);
        assert.equal(Object.hasOwn(rows[0], 'code'), false);
        const id = rows[0].id;
        const copyUrl = `${baseUrl}/api/admin/invites/${id}/code`;
        assert.equal((await fetch(copyUrl)).status, 401);
        const copied = await fetch(copyUrl, { headers: admin });
        assert.equal(copied.status, 200);
        assert.equal(copied.headers.get('cache-control'), 'no-store');
        assert.equal((await copied.json()).code, code);
        assert.equal((await fetch(`${baseUrl}/api/admin/invites/missing/code`, { headers: admin })).status, 404);
        const owner = await signup(baseUrl, 'history_owner', 'lifecycle-pass-1', code);
        assert.equal(owner.response.status, 200);
        assert.equal((await fetch(`${baseUrl}/api/admin/invites`, { headers: auth(owner.data) })).status, 401);
        const ownInvite = await (await fetch(`${baseUrl}/api/invites`, { method: 'POST', headers: auth(owner.data) })).json();
        assert.equal((await fetch(copyUrl, { headers: auth(owner.data) })).status, 401);
        assert.equal((await list()).some(row => row.id === id), false, 'redeemed hidden by default');
        rows = await list(true);
        assert.equal(rows.find(row => row.id === id).status, 'redeemed');
        assert.equal((await (await fetch(copyUrl, { headers: admin })).json()).code, code, 'redeemed code can still be copied');
        assert.equal(rows.find(row => row.codePreview === `${ownInvite.code.slice(0, 3)}…${ownInvite.code.slice(-3)}`).createdBy, 'history_owner');
        assert.equal((await fetch(`${baseUrl}/api/account`, { method: 'DELETE', headers: auth(owner.data) })).status, 200);
        assert.equal((await list()).some(row => row.status !== 'active'), false, 'revoked hidden by default');
        rows = await list(true);
        assert.ok(rows.some(row => row.status === 'revoked'));
        assert.equal((await signup(baseUrl, 'revoked_history', 'lifecycle-pass-1', ownInvite.code)).response.status, 400);
        const unused = await issueAdminInvite(baseUrl, admin);
        const unusedRow = (await list()).find(row => row.codePreview === `${unused.slice(0, 3)}…${unused.slice(-3)}`);
        await new Promise(resolve => setTimeout(resolve, 1650));
        rows = await list();
        assert.equal(rows.some(row => row.id === unusedRow.id), false, 'expired hidden by default after cleanup');
        assert.equal(rows.length, 0, 'all unusable rows hidden by default');
        rows = await list(true);
        assert.equal(rows.find(row => row.id === id).status, 'redeemed', 'redeemed remains redeemed after original expiry');
        assert.equal(rows.find(row => row.id === unusedRow.id).status, 'expired');
        assert.equal(rows.find(row => row.id === unusedRow.id).createdAt, unusedRow.createdAt);
        assert.equal((await signup(baseUrl, 'expired_history', 'lifecycle-pass-1', unused)).response.status, 400);
    } finally { await app.stop(); }
});
