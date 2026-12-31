'use strict';
// Structured server events, one JSON object per line, size-bounded and rotated.
// Callers pass fixed codes and identifiers only: never passwords, tokens,
// message text or error messages, which can carry any of them.
const fs = require('node:fs');
const path = require('node:path');

const FIELDS = ['kind', 'username', 'ip', 'reason', 'code', 'method', 'path', 'status', 'error'];
const clean = value => typeof value === 'number' ? value
    : String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, 160);

function createEventLog(directory, { maxBytes = 1024 * 1024, files = 4, now = Date.now } = {}) {
    const current = path.join(directory, 'events.log');
    const name = index => index ? `${current}.${index}` : current;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    function rotate() {
        let size = 0;
        try { size = fs.statSync(current).size; } catch { return; }
        if (size < maxBytes) return;
        fs.rmSync(name(files - 1), { force: true });
        for (let index = files - 2; index >= 0; index--) {
            if (fs.existsSync(name(index))) fs.renameSync(name(index), name(index + 1));
        }
    }
    return {
        // Logging must never break the request that reports.
        write(type, fields = {}) {
            try {
                const entry = { at: now(), type };
                for (const field of FIELDS) if (fields[field] !== undefined && fields[field] !== null) entry[field] = clean(fields[field]);
                rotate();
                fs.appendFileSync(current, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
            } catch { console.error('[EVENTS] Event log unavailable'); }
        },
        // Oldest first.
        read({ since = 0 } = {}) {
            const result = [];
            for (let index = files - 1; index >= 0; index--) {
                let text;
                try { text = fs.readFileSync(name(index), 'utf8'); } catch { continue; }
                for (const line of text.split('\n')) {
                    if (!line) continue;
                    try { const entry = JSON.parse(line); if (entry.at >= since) result.push(entry); } catch { /* torn line */ }
                }
            }
            return result;
        },
    };
}
module.exports = { createEventLog };
