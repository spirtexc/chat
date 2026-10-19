const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const DEFAULT_STATE = '/home/spi/.openclaw/state/chat-project-error-watch.json';

// Never emit arbitrary log text: error messages can contain credentials or user chat.
function evidence(line) {
  const types = [...new Set(line.match(/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|AggregateError|EACCES|ENOENT|ECONNRESET|ECONNREFUSED|ETIMEDOUT)\b/g) || [])];
  const locations = [...line.matchAll(/\b((?:server|config|authorization|storage)\.(?:js|cjs)):(\d+)(?::(\d+))?/g)]
    .slice(0, 3).map(m => `${m[1]}:${m[2]}${m[3] ? `:${m[3]}` : ''}`);
  return { category: line.includes('[SERVER] Unhandled request error') ? 'unhandled-request-error' : 'unclassified-backend-error', types, locations, detail: 'Message text withheld for privacy; investigate locally without copying private payloads.' };
}
function monitor(logPath, statePath = DEFAULT_STATE) {
  function load() {
    try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return { offset: 0 }; throw e; }
  }
  function save(state) {
    fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
    const temp = `${statePath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    fs.renameSync(temp, statePath);
  }
  function stat() {
    try { return fs.statSync(logPath); }
    catch (e) { if (e.code === 'ENOENT') return { size: 0, dev: 0, ino: 0 }; throw e; }
  }
  function bytes(start, end) {
    if (end === start) return Buffer.alloc(0);
    const fd = fs.openSync(logPath, 'r');
    try {
      const buffer = Buffer.alloc(end - start);
      if (fs.readSync(fd, buffer, 0, buffer.length, start) !== buffer.length) throw Error('Log changed during read; retry without acknowledgement');
      return buffer;
    } finally { fs.closeSync(fd); }
  }
  function anchor(offset) { return digest(bytes(Math.max(0, offset - 128), offset)); }
  function locked(fn) {
    fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
    const lock = `${statePath}.lock`;
    fs.mkdirSync(lock, { mode: 0o700 }); // Fail visibly rather than race or break another process's lock.
    try { return fn(); } finally { fs.rmdirSync(lock); }
  }
  function scan() {
    return locked(() => {
      const state = load();
      if (state.pending) return state.pending;
      const s = stat();
      if (!Number.isSafeInteger(state.offset) || state.offset < 0) throw Error('Invalid checkpoint');
      const identity = `${s.dev}:${s.ino}`;
      const rotated = state.offset > s.size || (state.identity && state.identity !== identity) || (state.anchor && state.offset <= s.size && state.anchor !== anchor(state.offset));
      const startOffset = rotated ? 0 : state.offset;
      const chunk = bytes(startOffset, Math.min(s.size, startOffset + 65536));
      const newline = chunk.lastIndexOf(10);
      if (newline < 0 && chunk.length === 65536) throw Error('Oversized unterminated log entry; checkpoint unchanged');
      let complete = newline < 0 ? Buffer.alloc(0) : chunk.subarray(0, newline + 1);
      // Bound both evidence cardinality and model input, even with many tiny lines.
      let lineEnd = 0;
      for (let count = 0; count < 20; count++) {
        const next = complete.indexOf(10, lineEnd);
        if (next < 0) break;
        lineEnd = next + 1;
      }
      complete = complete.subarray(0, lineEnd);
      const entries = new Map();
      for (const line of complete.toString('utf8').split(/\r?\n/).filter(Boolean)) {
        const fingerprint = digest(line.replace(/\b\d{4}-\d\d-\d\d[T ][\d:.]+Z?\b/g, '<timestamp>'));
        const idempotencyKey = `chat-server-error:v1:${fingerprint}`;
        const existing = entries.get(idempotencyKey);
        if (existing) existing.occurrences++;
        else entries.set(idempotencyKey, { idempotencyKey, occurrences: 1, ...evidence(line), recordedCardId: state.receipts?.[idempotencyKey] || null });
      }
      const pending = { startOffset, endOffset: startOffset + complete.length, rotated: !!rotated,
        identity, contentHash: digest(complete), entries: [...entries.values()], more: startOffset + complete.length < s.size };
      pending.scanId = digest(JSON.stringify(pending));
      // Empty scans need no model or ack. Only complete blank lines can advance here.
      if (!pending.entries.length) {
        if (pending.endOffset !== state.offset || rotated) save({ ...state, offset: pending.endOffset, identity, anchor: anchor(pending.endOffset) });
        return pending;
      }
      save({ ...state, pending });
      return pending;
    });
  }
  function record(scanId, key, cardId) {
    return locked(() => {
      const state = load();
      if (state.pending?.scanId !== scanId || !state.pending.entries.some(e => e.idempotencyKey === key)) throw Error('Unknown scan/key');
      if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(cardId || '')) throw Error('Expected confirmed Workboard card UUID');
      if (state.receipts?.[key] && state.receipts[key] !== cardId) throw Error('Conflicting card receipt');
      state.receipts = { ...state.receipts, [key]: cardId };
      state.pending.entries.find(e => e.idempotencyKey === key).recordedCardId = cardId;
      save(state);
      return { recorded: true, cardId };
    });
  }
  function ack(scanId) {
    return locked(() => {
      const state = load(), p = state.pending;
      if (!p || p.scanId !== scanId) throw Error('Unknown scan; ack requires scanId, not a byte offset');
      if (p.entries.some(e => !state.receipts?.[e.idempotencyKey])) throw Error('Unrecorded errors; checkpoint unchanged');
      const s = stat();
      if (`${s.dev}:${s.ino}` !== p.identity || s.size < p.endOffset || digest(bytes(p.startOffset, p.endOffset)) !== p.contentHash) throw Error('Log changed; preserve pending snapshot and investigate rotation before acknowledgement');
      state.offset = p.endOffset;
      state.identity = p.identity;
      state.anchor = anchor(p.endOffset);
      delete state.pending;
      state.updatedAt = new Date().toISOString();
      save(state);
      return { acknowledged: true, offset: state.offset };
    });
  }
  return { scan, record, ack };
}
if (require.main === module) {
  try {
    const [action, ...args] = process.argv.slice(2);
    const watch = monitor(path.resolve(__dirname, '../chat-server/server_error.log'));
    if (!['scan', 'record', 'ack'].includes(action)) throw Error('Usage: server-error-watch.cjs scan | record <scanId> <key> <confirmed-card-uuid> | ack <scanId>');
    process.stdout.write(`${JSON.stringify(watch[action](...args))}\n`);
  } catch (e) { process.stderr.write(`${e.message}\n`); process.exitCode = 1; }
}
module.exports = { monitor, evidence };
