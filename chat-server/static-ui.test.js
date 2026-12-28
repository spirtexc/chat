const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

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

// http.request, because fetch does not allow setting Host.
function request(port, route, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: route, method, headers, timeout: 3000 }, res => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { text += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
        req.end(body);
    });
}

test('the backend serves the built UI without weakening API, origin or host checks', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-static-'));
    const ui = path.join(root, 'dist');
    fs.mkdirSync(path.join(ui, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(ui, 'index.html'), '<!doctype html><title>fixture</title>');
    fs.writeFileSync(path.join(ui, 'assets', 'index-abc123.js'), 'export {};');
    fs.writeFileSync(path.join(ui, 'vite.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(root, 'secret.txt'), 'outside the UI directory');
    const port = await freePort();
    const server = spawn(process.execPath, ['server.js'], { cwd: __dirname, stdio: 'ignore',
        env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', CHAT_DATA_DIR: path.join(root, 'data'),
            CHAT_UI_DIR: ui, CORS_ORIGINS: 'https://chat.example.ts.net:8443', SFTP_ROOT: '', SFTP_SHARED_SECRET: '' } });
    t.after(async () => {
        if (server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); }
        fs.rmSync(root, { recursive: true, force: true });
    });
    for (let i = 0; ; i++) {
        try { await request(port, '/healthz'); break; }
        catch (error) {
            if (i === 200 || server.exitCode !== null) throw error;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    }

    for (const route of ['/', '/admin', '/admin/', '/index.html']) {
        const page = await request(port, route, { headers: { Accept: 'text/html' } });
        assert.equal(page.status, 200, route);
        assert.match(page.text, /fixture/);
        assert.equal(page.headers['cache-control'], 'no-cache', route);
        assert.equal(page.headers['x-content-type-options'], 'nosniff');
    }
    // Module scripts are requested with an Origin header; static files do not depend on it.
    const asset = await request(port, '/assets/index-abc123.js', { headers: { Origin: 'http://evil.example' } });
    assert.equal(asset.status, 200);
    assert.match(asset.headers['content-type'], /javascript/);
    assert.match(asset.headers['cache-control'], /immutable/);
    assert.equal((await request(port, '/vite.svg')).headers['cache-control'], 'no-cache');
    assert.equal((await request(port, '/assets/missing.js')).status, 404);
    assert.doesNotMatch((await request(port, '/..%2fsecret.txt')).text, /outside/);

    for (let i = 0; i < 350; i++) assert.equal((await request(port, '/')).status, 200);
    const api = await request(port, '/api/chats');
    assert.equal(api.status, 401);
    assert.equal(api.headers['ratelimit-remaining'], '299', 'static files must not use the API quota');
    const unknown = await request(port, '/api/nothing', { headers: { Accept: 'text/html' } });
    assert.equal(unknown.status, 401);
    assert.doesNotMatch(unknown.text, /fixture/);

    const login = origin => request(port, '/api/login', { method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}' });
    for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'https://chat.example.ts.net:8443']) {
        assert.equal((await login(origin)).status, 400, origin);
    }
    assert.equal((await login('http://evil.example')).status, 403);
    const poll = origin => request(port, '/socket.io/?EIO=4&transport=polling', { headers: { Origin: origin } });
    assert.equal((await poll(`http://127.0.0.1:${port}`)).status, 200);

    assert.equal((await request(port, '/', { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await request(port, '/api/chats', { headers: { Host: 'evil.example' } })).status, 403);
    assert.equal((await request(port, '/', { headers: { Host: 'chat.example.ts.net:8443' } })).status, 200);

    const internal = (route, headers) => request(port, route, { method: 'POST', headers });
    assert.equal((await internal('/internal/sftp/auth', {})).status, 403, 'direct calls reach the secret check');
    for (const [route, headers] of [['/internal/sftp/auth', { 'X-Forwarded-For': '100.64.0.1' }],
        ['/INTERNAL/sftp/tick', { 'X-Forwarded-For': '100.64.0.1' }],
        ['/internal/sftp/tick', { Host: 'chat.example.ts.net:8443' }]]) {
        assert.equal((await internal(route, headers)).status, 404, route);
    }
});
