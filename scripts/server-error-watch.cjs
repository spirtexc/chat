const fs = require('fs');
const path = require('path');

const logPath = path.resolve(__dirname, '../chat-server/server_error.log');
const statePath = '/home/spi/.openclaw/state/chat-project-error-watch.json';

function logSize() {
  try {
    return fs.statSync(logPath).size;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

function readState() {
  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return Number.isSafeInteger(state.offset) && state.offset >= 0 ? state.offset : 0;
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
}

function writeState(offset) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 });
  const tempPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify({ offset, updatedAt: new Date().toISOString() })}\n`, { mode: 0o600 });
  fs.renameSync(tempPath, statePath);
}

const [action, rawOffset] = process.argv.slice(2);
if (action === 'init') {
  const offset = logSize();
  writeState(offset);
  process.stdout.write(`${JSON.stringify({ initialized: true, offset })}\n`);
} else if (action === 'scan') {
  const previousOffset = readState();
  const size = logSize();
  const startOffset = previousOffset > size ? 0 : previousOffset;
  let content = '';
  if (size > startOffset) {
    const fd = fs.openSync(logPath, 'r');
    try {
      const buffer = Buffer.alloc(size - startOffset);
      fs.readSync(fd, buffer, 0, buffer.length, startOffset);
      content = buffer.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  }
  process.stdout.write(`${JSON.stringify({ startOffset, endOffset: size, truncated: startOffset === 0 && previousOffset > size, entries: content.split(/\r?\n/).filter(Boolean) })}\n`);
} else if (action === 'ack') {
  const offset = Number(rawOffset);
  const size = logSize();
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) {
    process.stderr.write('Invalid acknowledgement offset\n');
    process.exitCode = 2;
  } else {
    writeState(offset);
    process.stdout.write(`${JSON.stringify({ acknowledged: true, offset })}\n`);
  }
} else {
  process.stderr.write('Usage: node scripts/server-error-watch.cjs <init|scan|ack [offset]>\n');
  process.exitCode = 2;
}
