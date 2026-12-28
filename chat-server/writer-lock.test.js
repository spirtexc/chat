const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Storage } = require('./storage');

const bootFile = '/proc/sys/kernel/random/boot_id';

test('a lock left by an earlier boot is stale even when its PID is in use', { skip: !fs.existsSync(bootFile) }, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-lock-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const lock = path.join(root, '.writer-lock');
    const write = boot => {
        fs.mkdirSync(lock);
        fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
        if (boot) fs.writeFileSync(path.join(lock, 'boot'), boot);
    };
    for (const boot of [fs.readFileSync(bootFile, 'utf8').trim(), null]) {
        write(boot);
        assert.throws(() => new Storage(root), /Data root locked/);
        fs.rmSync(lock, { recursive: true });
    }
    write('00000000-0000-0000-0000-000000000000');
    new Storage(root).close();
    assert.equal(fs.existsSync(lock), false);
});
