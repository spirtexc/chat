const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { readConfig } = require('./runtime-config');

test('runtime config fails closed for public binds, invalid ports, origins and partial secrets', () => {
    assert.equal(readConfig({}).host, '127.0.0.1');
    assert(readConfig({}).origins.every(origin => !origin.includes('.ts.net')));
    for (const env of [{ HOST: '0.0.0.0' }, { HOST: '::' }, { HOST: 'localhost' },
        { PORT: '0' }, { PORT: '65536' }, { PORT: 'abc' }, { CORS_ORIGINS: '' },
        { CORS_ORIGINS: '*' }, { CORS_ORIGINS: 'https://example.com/path' },
        { CORS_ORIGINS: 'https://user:secret@example.com' }, { ADMIN_USERNAME: 'admin' }]) {
        assert.throws(() => readConfig(env));
    }
    assert.deepEqual(readConfig({ CORS_ORIGINS: 'https://example.ts.net:8443' }).origins, ['https://example.ts.net:8443']);
});

test('isolated backend liveness, safe error responses/logs and probe failure', { timeout: 15000 }, async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-operations-'));
    const listener = net.createServer();
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const base = `http://127.0.0.1:${port}`;
    const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), CHAT_DATA_DIR: dataDir,
        ADMIN_AUTH_PATH: path.join(dataDir, 'absent.json'), ADMIN_USERNAME: '', ADMIN_PASSWORD: '',
        CORS_ORIGINS: 'https://allowed.example', CHAT_HEALTH_URL: `${base}/healthz` };
    let output = '';
    const child = spawn(process.execPath, ['server.js'], { cwd: __dirname, env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', value => { output += value; });
    child.stderr.on('data', value => { output += value; });
    const exited = new Promise(resolve => child.once('exit', resolve));
    async function probe(extra = {}) {
        const proc = spawn(process.execPath, [path.join(__dirname, '../scripts/check-health.cjs')], { env: { ...env, ...extra }, stdio: 'ignore' });
        return new Promise(resolve => proc.once('exit', resolve));
    }
    try {
        let response;
        for (let i = 0; i < 100; i++) {
            if (child.exitCode !== null) throw new Error('Backend exited early');
            try { response = await fetch(`${base}/healthz`); break; }
            catch { await new Promise(resolve => setTimeout(resolve, 25)); }
        }
        assert(response);
        assert.deepEqual(await response.json(), { status: 'ok' });
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(response.headers.get('x-powered-by'), null);
        assert.equal((await fetch(`${base}/healthz`, { headers: { Origin: 'https://evil.example' } })).status, 403);
        const secret = 'DO_NOT_LOG_private_password';
        const malformed = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `{"password":"${secret}",` });
        assert.equal(malformed.status, 400);
        assert.deepEqual(await malformed.json(), { error: 'Invalid JSON body' });
        assert(!output.includes(secret));
        assert.equal(await probe(), 0);
        assert.equal(await probe({ CHAT_HEALTH_URL: 'http://example.com/healthz' }), 1);
    } finally {
        child.kill('SIGTERM');
        await exited;
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
    assert.equal(await probe(), 1);
});
