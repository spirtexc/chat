'use strict';
// The durable record of private content the administrator's agent read. Under
// archive/ so backups carry it. A read that cannot be recorded is not made.
const fs = require('node:fs');
const path = require('node:path');

function createReads(directory, { maxBytes = 2 * 1024 * 1024 } = {}) {
    const file = path.join(directory, 'private-reads.jsonl');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return {
        record(entry) {
            try { if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, `${file}.1`); } catch (error) { if (error.code !== 'ENOENT') throw error; }
            const saved = { at: Date.now(), ...entry };
            const handle = fs.openSync(file, 'a', 0o600);
            try { fs.writeFileSync(handle, `${JSON.stringify(saved)}\n`); fs.fsyncSync(handle); }
            finally { fs.closeSync(handle); }
            return saved;
        },
        // Newest first.
        list(limit = 50) {
            const result = [];
            for (const name of [`${file}.1`, file]) {
                let text;
                try { text = fs.readFileSync(name, 'utf8'); } catch { continue; }
                for (const line of text.split('\n')) if (line) try { result.push(JSON.parse(line)); } catch { /* torn line */ }
            }
            return result.slice(-limit).reverse();
        },
    };
}
module.exports = { createReads };
