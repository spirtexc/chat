const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { pipeline, Transform } = require('stream');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const runFile = promisify(execFile);

const app = express();
app.disable('x-powered-by');
const server = http.createServer(app);
const config = require('./runtime-config').readConfig();
const { createRateLimiter, createFailureGuard } = require('./rate-limit');
const { relationKey, canSeeMessage, canAccessFile } = require('./message-access');
const web = require('./web');
const { createTickets, streamType } = require('./media-tickets');
const profile = require('./profile');
const { createEventLog } = require('./agent/event-log');
const { createAgents, prepareBotAccount, isReservedName } = require('./agent');
const { isBeta, setBeta } = require('./beta');
const { clientAddress } = require('./rate-limit');
const configuredOrigins = config.origins;
const allowedOrigins = new Set(configuredOrigins);
const servesUI = web.hasUI(config.uiDir);
// A UI served from here calls back with the server's own loopback origin.
if (servesUI) for (const name of ['localhost', config.host === '::1' ? '[::1]' : config.host]) {
    allowedOrigins.add(new URL(`http://${name}:${config.port}`).origin);
}
function checkOrigin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    callback(new Error('Origin not allowed'));
}
const io = new Server(server, {
    maxHttpBufferSize: 64 * 1024,
    cors: {
        origin: checkOrigin,
        methods: ["GET", "POST"]
    }
});

app.use(web.hostGuard(configuredOrigins));
// Server failures answered to anyone but the SFTP supervisor go to the event log.
app.use((req, res, next) => {
    res.once('finish', () => {
        if (res.statusCode < 500 || /^\/internal\//i.test(req.originalUrl)) return;
        eventLog?.write('server_error', { method: req.method, path: req.route?.path || req.path, status: res.statusCode, error: req.errorName });
    });
    next();
});
app.use('/internal', web.directOnly);
// Static files are public and answered before CORS, rate limits and storage.
if (servesUI) app.use(web.serveUI(config.uiDir));
app.use(cors({ origin: checkOrigin, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type', 'Authorization'] }));

// Signed-in users are budgeted per account (about 90 requests/minute per open
// tab); everything else per client address.
function sessionBudget(req) {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    for (const [kind, sessions] of [['user', DB.sessions], ['admin', DB.adminSessions]]) {
        const session = findSession(sessions, token);
        if (session && session.expiresAt > Date.now()) {
            return { key: `${kind}:${session.userId || session.username}`, limit: 900 };
        }
    }
    return null;
}
// Audio/video streaming. Registered ahead of the /api middleware: it has its own
// rate limit and must not open a storage transaction for every Range request.
const mediaTickets = createTickets({ ttlMs: Number(process.env.MEDIA_TICKET_TTL_MS) || 10 * 60_000 });
const mediaLimit = createRateLimiter({ windowMs: 60_000, limit: 300, classify: req => {
    const ticket = mediaTickets.read(req.query.ticket);
    return ticket && { key: `media:${ticket.userId}`, limit: 600 };
} });
app.get('/api/media/:fileId', mediaLimit, async (req, res) => {
    let result;
    try {
        // Serialized with writers so uncommitted state is never read; the lock
        // is released before any file bytes are sent.
        result = await gate.exclusive(() => authorizeStream(req.query.ticket, req.params.fileId));
    } catch { return res.status(503).json({ error: 'Storage busy or unavailable; retry later' }); }
    if (result.status) return res.status(result.status).json({ error: result.error });
    res.sendFile(result.path, {
        cacheControl: false, dotfiles: 'allow', lastModified: false, etag: false,
        headers: {
            'Content-Type': result.type, 'Content-Disposition': 'inline', 'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
        },
    }, error => {
        // An unsatisfiable range arrives here; a viewer closing the stream is normal.
        if (!error || res.headersSent) return;
        if (error.status === 416) return res.set(error.headers).status(416).end();
        res.status(503).json({ error: 'File temporarily unavailable' });
    });
});

function authorizeStream(value, fileId) {
    const ticket = mediaTickets.read(value, fileId);
    const session = ticket && findSession(DB.sessions, ticket.sessionToken);
    const user = session && session.userId === ticket.userId && session.expiresAt > Date.now() && findUserById(ticket.userId);
    if (!user || sftp.expired(user, ACCOUNT_INACTIVITY_MS)) return { status: 401, error: 'Authentication required' };
    if (!userCanAccessFile(user.userId, fileId)) return { status: 403, error: 'File access denied' };
    const file = lookup(DB.files, fileId);
    if (file.expired || Date.now() >= file.expiresAt) return { status: 410, error: 'File expired' };
    if (file.missing) return { status: 410, error: 'File unavailable' };
    try {
        safePath(DATA_DIR, path.relative(DATA_DIR, file.path));
        if (!fs.lstatSync(file.path).isFile()) throw new Error('Not a regular file');
    } catch { return { status: 410, error: 'File unavailable' }; }
    const type = streamType(file.originalName);
    return type ? { path: path.resolve(file.path), type } : { status: 415, error: 'This file cannot be streamed' };
}

app.use('/api', createRateLimiter({ windowMs: 60_000, limit: 300, classify: sessionBudget }));
const loginFailures = createFailureGuard({ windowMs: 15 * 60_000, limit: 30 });
const ordinaryJSON = express.json({limit:'32kb'}), controlJSON = express.json({limit:'2mb'});
// Read before the storage gate so a slow upload does not hold the writer lock.
const avatarBody = express.raw({type: () => true, limit: profile.AVATAR_MAX_BYTES});
app.use((req,res,next) => {
    if (req.method === 'POST' && req.path === '/api/profile/avatar') return avatarBody(req,res,next);
    if (req.path === '/internal/sftp/tick') {
        if (!sftpConfig || !sftp.authorized(req,sftpConfig.secret)) return res.status(403).json({error:'Forbidden'});
        return controlJSON(req,res,next);
    }
    return ordinaryJSON(req,res,next);
});

// Liveness only: not a durability, archive, ingress or capacity guarantee.
app.get('/healthz', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ok' });
});

// --- Storage Setup ---
const DATA_DIR = config.dataDir;
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const TEMP_DIR = path.join(DATA_DIR, 'temp_uploads');
const ARCHIVE_DIR = path.join(DATA_DIR, 'archive');
const ACCOUNT_ARCHIVE_DIR = path.join(ARCHIVE_DIR, 'accounts');
const FILE_ARCHIVE_DIR = path.join(ARCHIVE_DIR, 'files');
const STAGING_DIR = path.join(ARCHIVE_DIR, 'staging');
const WEEKLY_ARCHIVE_DIR = path.join(ARCHIVE_DIR, 'weekly');
const MONTHLY_ARCHIVE_DIR = path.join(ARCHIVE_DIR, 'monthly');
const AVATAR_DIR = path.join(DATA_DIR, profile.AVATAR_DIRECTORY);
const DOWNLOADS_IN_PROGRESS = new Set();
const ADMIN_AUTH_PATH = config.adminAuthPath;
let eventLog;
// Fixed messages only: the console and the event log never see request data.
function reportError(message) {
    console.error(message);
    eventLog?.write('server_error', { code: message });
}

for (const directory of [UPLOAD_DIR, TEMP_DIR, ARCHIVE_DIR, ACCOUNT_ARCHIVE_DIR, FILE_ARCHIVE_DIR,
    STAGING_DIR, WEEKLY_ARCHIVE_DIR, MONTHLY_ARCHIVE_DIR, AVATAR_DIR]) {
    require('./storage').assertNoSymlinks(directory);
    if (!fs.existsSync(directory)) fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
}

// --- In-Memory Database ---
const DB = {
    users: Object.create(null), // { username: { userId, username, passwordHash, lastLogin, registerDate } }
    messages: [], // Array of message objects
    groups: [], // Array of group objects
    files: Object.create(null), // { fileId: { id, hash, originalName, size, mimeType, path, createdBy, createdAt } }
    uploads: Object.create(null), // uploadId -> upload metadata
    sessions: Object.create(null), // bearer token -> { userId, expiresAt }
    adminSessions: Object.create(null),
    invites: Object.create(null),
    inviteHistory: Object.create(null),
    dmRelations: Object.create(null),
    archivedUsers: Object.create(null),
    pendingAccountArchives: Object.create(null),
};

// --- Utils ---
// A request value selects an entry only if it is a string naming an own property.
function lookup(map, key) {
    return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined;
}
// A session without a numeric deadline is no session.
function findSession(map, token) {
    const session = lookup(map, token);
    return Number.isFinite(session?.expiresAt) ? session : undefined;
}
const generateId = (prefix) => `${prefix}_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
const hashPassword = (pwd) => {
    const salt = crypto.randomBytes(16);
    const digest = crypto.scryptSync(pwd, salt, 64);
    return `scrypt:${salt.toString('hex')}:${digest.toString('hex')}`;
};
const passwordMatches = (stored, password) => {
    // Upgrade old reversible base64 values at successful login.
    if (!String(stored || '').startsWith('scrypt:')) {
        const legacy = Buffer.from(stored, 'base64').toString();
        if (legacy !== password) return false;
        return true;
    }
    const [, saltHex, digestHex] = stored.split(':');
    if (!/^[a-f0-9]{32}$/i.test(saltHex || '') || !/^[a-f0-9]{128}$/i.test(digestHex || '')) return false;
    const expected = Buffer.from(digestHex, 'hex');
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return crypto.timingSafeEqual(expected, actual);
};
function durationFromEnv(name, fallback) {
    const value = Number(process.env[name]);
    return Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff ? value : fallback;
}
const EXPIRY_MS = durationFromEnv('SESSION_TTL_MS', 7 * 24 * 60 * 60 * 1000);
const UPLOAD_IDLE_TIMEOUT_MS = durationFromEnv('UPLOAD_IDLE_TIMEOUT_MS', 60 * 60 * 1000);
const UPLOAD_MAX_LIFETIME_MS = durationFromEnv('UPLOAD_MAX_LIFETIME_MS', 24 * 60 * 60 * 1000);
const UPLOAD_CLEANUP_INTERVAL_MS = durationFromEnv('UPLOAD_CLEANUP_INTERVAL_MS', 15 * 60 * 1000);
const INVITE_TTL_MS = durationFromEnv('INVITE_TTL_MS', 3 * 24 * 60 * 60 * 1000);
const ACCOUNT_INACTIVITY_MS = durationFromEnv('ACCOUNT_INACTIVITY_MS', 7 * 24 * 60 * 60 * 1000);
const LIFECYCLE_INTERVAL_MS = durationFromEnv('LIFECYCLE_INTERVAL_MS', 60 * 1000);
const FILE_RETENTION_MS = durationFromEnv('FILE_RETENTION_MS', 7 * 24 * 60 * 60 * 1000);
const UPLOAD_PROOF_TTL_MS = durationFromEnv('UPLOAD_PROOF_TTL_MS', 2 * 60 * 1000);
const DM_PENDING_LIMIT = 5;
const DM_FAILURE_TEXT = '訊息未發送：用戶未接受好友請求';
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const { Storage, syncFile, calendarCutoff, safePath } = require('./storage');
const { DurabilityGate } = require('./durability-gate');
const sftp = require('./sftp');
const sftpConfig = sftp.readConfig(process.env, DATA_DIR);
const sftpAuthFailures = new Map();
const sftpHealth = { at: 0, serviceUp: false, error: null, usage: {}, revoked: new Set(), managed: new Set(), empty: new Set() };
const storage = new Storage(DATA_DIR);
storage.load(DB);
// After the data lock: only the server that owns the directory writes here.
eventLog = createEventLog(path.join(DATA_DIR, 'logs'));
// SFTP activity has its own small database, so a successful SFTP request never
// clones or rewrites the chat database. Merged back here and after any rollback.
const sftpActivity = sftp.openActivity(DATA_DIR, !!sftpConfig);
sftpActivity?.apply(DB.users);
// Lets the SFTP supervisor tell this website's data apart from another or empty directory.
const installationId = storage.installationId();
require('./reconciliation').quarantineOrphans(storage, DB);
profile.sweepAvatars(AVATAR_DIR, DB.users);
const gate = new DurabilityGate(storage, DB);
gate.afterRollback = () => sftpActivity?.apply(DB.users);
// Read before the storage gate so a slow upload does not hold the writer lock.
app.post('/api/upload/chunk', receiveChunk);
// Mounted here, ahead of the gate; the agents are built once storage is loaded.
let agentRouter;
app.use('/api/admin/agent', (req, res, next) => agentRouter(req, res, next));
app.use('/api', gate.middleware());
// Apply retained history cutoff before any restored/restarted history can be served.
DB.messages = DB.messages.filter(message => message.timestamp >= calendarCutoff(Date.now(), storage.settings().messageRetentionMonths));
const adminCredentials = storage.administrator(loadAdminCredentials());
const agentConfig = require('./agent/config').readAgentConfig();
const botAccount = prepareBotAccount({ state: DB, config: agentConfig, adminUsername: adminCredentials?.username,
    newUserId: () => generateId('user'), hashPassword });
storage.save(DB);
const agents = createAgents({
    state: DB, gate, storage, dataDir: DATA_DIR, eventLog, account: botAccount, config: agentConfig,
    userName: userId => getUserName(userId), post: postBotMessage,
    cutoff: () => calendarCutoff(Date.now(), storage.settings().messageRetentionMonths),
});
agentRouter = agents.agentRoutes(req => {
    const session = findSession(DB.adminSessions, bearer(req));
    return session && session.expiresAt > Date.now() ? session.username : null;
});
if (botAccount.conflict) console.warn('[AGENT] The name "agent" is in use; the chat assistant is off');

// Broadcasts, room changes and disconnects are published only after SQL commit.
const originalEmit = io.emit.bind(io);
io.emit = (...args) => { gate.defer(() => originalEmit(...args)); return io; };
for (const method of ['to', 'in']) {
    const original = io[method].bind(io);
    io[method] = (...args) => { const operator = original(...args);
        for (const action of ['emit','socketsJoin','socketsLeave','disconnectSockets']) {
            const execute = operator[action].bind(operator);
            operator[action] = (...values) => { gate.defer(() => execute(...values)); return operator; };
        } return operator; };
}
let stopping = false;
async function shutdown() {
    if (stopping) return; stopping = true;
    server.close();
    await gate.drain();
    sftpActivity?.close(); storage.close(); process.exit(0);
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

function loadAdminCredentials() {
    if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
        return { username: process.env.ADMIN_USERNAME, passwordHash: hashPassword(process.env.ADMIN_PASSWORD) };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(ADMIN_AUTH_PATH, 'utf8'));
        if (typeof parsed.username === 'string' && /^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/i.test(parsed.passwordHash || '')) return parsed;
    } catch {}
    return null;
}

function requireAuth(req, res, next) {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const session = findSession(DB.sessions, token);
    if (!session || session.expiresAt <= Date.now()) {
        if (session) delete DB.sessions[token];
        return res.status(401).json({ error: 'Authentication required' });
    }
    const user = findUserById(session.userId);
    if (!user) {
        delete DB.sessions[token];
        return res.status(401).json({ error: 'Authentication required' });
    }
    if (sftp.expired(user, ACCOUNT_INACTIVITY_MS)) {
        deleteAccount(user.userId, 'inactive');
        return res.status(401).json({ error: 'Account deactivated due to inactivity' });
    }
    user.lastActivityAt = Date.now();
    req.userId = session.userId;
    purgeInactiveUsers();
    next();
}

function findUserById(userId) {
    return Object.values(DB.users).find(user => user.userId === userId && !user.deletedAt);
}

function findActiveUserById(userId, now = Date.now()) {
    const user = findUserById(userId);
    // An assistant that is off cannot be found, messaged or added.
    if (!user || (user.bot && !agents.bot)) return null;
    if (sftp.expired(user, ACCOUNT_INACTIVITY_MS, now)) {
        try { deleteAccount(userId, 'inactive'); } catch { reportError('[ACCOUNT] Expired account archive failed'); }
        return null;
    }
    return user;
}

function purgeInactiveUsers(now = Date.now()) {
    for (const user of Object.values(DB.users)) {
        if (user.deletedAt || sftp.expired(user, ACCOUNT_INACTIVITY_MS, now)) {
            try { deleteAccount(user.userId, 'inactive'); } catch { reportError('[ACCOUNT] Inactive account archive failed; will retry'); }
        }
    }
}

function cleanupInvites(now = Date.now()) {
    for (const [code, invite] of Object.entries(DB.invites)) {
        if (invite.expiresAt <= now || (invite.createdBy !== 'admin' && !findUserById(invite.createdBy))) delete DB.invites[code];
    }
}

function weekStartUtc(timestamp) {
    const date = new Date(timestamp);
    date.setUTCHours(0, 0, 0, 0);
    const weekday = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() - weekday + 1);
    return date;
}

function dateKey(date) { return date.toISOString().slice(0, 10); }

function sha256File(filePath) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

// Each send has its own file record (name, owner, expiry), but records with the
// same content may share one stored path and one archive copy.
const sameContent = (file, hash, size) => file.size === size && String(file.hash).toLowerCase() === hash.toLowerCase();
function storedBytesPresent(file) {
    try {
        safePath(DATA_DIR, path.relative(DATA_DIR, file.path));
        const stat = fs.lstatSync(file.path);
        return stat.isFile() && stat.size === file.size;
    } catch { return false; }
}
const archiveLocation = file => file.archivePath || file.archiveSource;
// The record's archive copy, only if its content is intact.
function intactArchive(file, checked) {
    const location = archiveLocation(file);
    if (!location) return false;
    if (!checked.has(location)) {
        let digest = null;
        try { digest = sha256File(location); } catch {}
        checked.set(location, digest);
    }
    return checked.get(location) === String(file.hash).toLowerCase();
}

// Removes stored bytes once no record sharing them is live and every expired one
// has an intact archive copy. Run only on committed state: a rolled-back expiry
// must still find its file.
function releaseExpiredBytes() {
    const stored = new Map();
    for (const file of Object.values(DB.files)) {
        if (!stored.has(file.path)) stored.set(file.path, []);
        stored.get(file.path).push(file);
    }
    const checked = new Map();
    for (const [location, records] of stored) {
        if (records.some(file => !file.expired && !file.missing) || !records.some(file => file.expired) || !fs.existsSync(location)) continue;
        if (!records.every(file => !file.expired || intactArchive(file, checked))) continue;
        try {
            safePath(DATA_DIR, path.relative(DATA_DIR, location));
            fs.rmSync(location, { force: true });
        } catch { reportError('[FILES] Expired file removal failed; will retry'); }
    }
}

function expireCompletedFiles(now = Date.now()) {
    const checked = new Map();
    for (const file of Object.values(DB.files)) {
        if (file.expired || now - file.createdAt < FILE_RETENTION_MS || DOWNLOADS_IN_PROGRESS.has(file.id)) continue;
        // Identical content already archived: share that copy instead of storing another.
        const twin = Object.values(DB.files).find(other => other.expired && sameContent(other, file.hash, file.size) && intactArchive(other, checked));
        if (twin) {
            file.expiresAt = file.createdAt + FILE_RETENTION_MS;
            file.expired = true;
            if (twin.archivePath) file.archivePath = twin.archivePath;
            else file.archiveSource = twin.archiveSource;
            continue;
        }
        const destination = path.join(STAGING_DIR, 'files', `${file.id}-${path.basename(file.originalName)}`);
        fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
        let moved = false;
        try {
            fs.copyFileSync(file.path, destination);
            syncFile(destination); syncFile(path.dirname(destination));
            moved = true;
            file.expiresAt = file.createdAt + FILE_RETENTION_MS;
            const metadata = { id: file.id, originalName: file.originalName, size: file.size, mimeType: file.mimeType,
                createdBy: file.createdBy, createdAt: file.createdAt, expiresAt: file.expiresAt,
                archivedAt: now, source: path.relative(DATA_DIR, file.path), sha256: sha256File(destination) };
            fs.writeFileSync(`${destination}.json`, JSON.stringify(metadata), { mode: 0o600 });
            file.expired = true;
            file.archiveSource = destination;
        } catch (error) {
            if (moved && fs.existsSync(destination)) {
                try {
                    fs.rmSync(`${destination}.json`, { force: true });
                    // Keep the original bytes; retry never depends on an uncommitted rename.
                } catch {}
            }
            reportError('[FILES] Expiry archive failed; will retry');
        }
    }
}

async function makeBundle({ name, destination, start, end, inputs }) {
    const finalPath = path.join(destination, name);
    const manifestPath = `${finalPath}.manifest.json`;
    if (fs.existsSync(finalPath) && fs.existsSync(manifestPath)) {
        const prior = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const priorSources = (prior.entries || []).map(entry => `${entry.path}:${entry.sha256}`).sort();
        const currentSources = inputs.filter(input => fs.existsSync(input.path)).map(input => {
            const relativeName = `data/${input.name}`;
            return `${relativeName}:${sha256File(input.path)}`;
        }).sort();
        if (prior.archiveSha256 === sha256File(finalPath) && JSON.stringify(priorSources) === JSON.stringify(currentSources)) {
            return { path: finalPath, manifest: prior, reused: true };
        }
    }
    const stage = fs.mkdtempSync(path.join(STAGING_DIR, 'bundle-'));
    const entries = [];
    let tempBundle = null;
    try {
        for (const input of inputs) {
            if (!fs.existsSync(input.path)) continue;
            const archivePath = `data/${input.name}`;
            const outPath = path.join(stage, archivePath);
            fs.mkdirSync(path.dirname(outPath), { recursive: true, mode: 0o700 });
            fs.copyFileSync(input.path, outPath);
            entries.push({ path: archivePath, source: input.source, timestamp: input.timestamp,
                sha256: sha256File(outPath), size: fs.statSync(outPath).size });
        }
        const manifest = { archive: name, periodStart: new Date(start).toISOString(), periodEnd: new Date(end).toISOString(), entries };
        fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
        tempBundle = `${finalPath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
        await runFile('tar', ['-czf', tempBundle, '-C', stage, 'manifest.json', 'data']);
        await runFile('tar', ['-tzf', tempBundle]);
        for (const entry of entries) {
            const extracted = await runFile('tar', ['-xOf', tempBundle, entry.path], {
                encoding: 'buffer', maxBuffer: Math.max(1024 * 1024, entry.size + 1024)
            });
            if (crypto.createHash('sha256').update(extracted.stdout).digest('hex') !== entry.sha256) {
                throw new Error('Archive source checksum mismatch');
            }
        }
        manifest.archiveSha256 = sha256File(tempBundle);
        manifest.completedAt = new Date().toISOString();
        fs.renameSync(tempBundle, finalPath);
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
        if (manifest.archiveSha256 !== sha256File(finalPath)) throw new Error('Archive checksum mismatch');
        return { path: finalPath, manifest, reused: false };
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
        if (tempBundle) fs.rmSync(tempBundle, { force: true });
    }
}

let archiveRunPromise = null;
async function runArchiveJobs(now = Date.now(), force = false) {
    const forceWeekly = force === true || force?.weekly === true;
    const forceMonthly = force === true || force?.monthly === true;
    if (archiveRunPromise) return archiveRunPromise;
    archiveRunPromise = (async () => {
        fs.mkdirSync(path.join(STAGING_DIR, 'files'), { recursive: true, mode: 0o700 });
        const periodBuckets = new Map();
        const add = (timestamp, input) => {
            const week = weekStartUtc(timestamp);
            const key = dateKey(week);
            if (!periodBuckets.has(key)) periodBuckets.set(key, { start: week.getTime(), inputs: [] });
            periodBuckets.get(key).inputs.push(input);
        };
        for (const entry of fs.readdirSync(path.join(STAGING_DIR, 'files'), { withFileTypes: true }).filter(item => item.isFile() && !item.name.endsWith('.json'))) {
            const sourcePath = path.join(STAGING_DIR, 'files', entry.name);
            const metaPath = `${sourcePath}.json`;
            try {
                const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
                add(meta.archivedAt, { path: sourcePath, name: `files/${entry.name}`, source: meta.source, timestamp: meta.archivedAt });
            } catch {}
        }
        for (const entry of Object.values(DB.archivedUsers)) {
            const accountPath = path.join(ACCOUNT_ARCHIVE_DIR, `${entry.user.userId}.json`);
            if (fs.existsSync(accountPath)) add(entry.deletedAt, { path: accountPath, name: `accounts/${entry.user.userId}.json`, source: 'account deletion', timestamp: entry.deletedAt });
        }
        for (const accountFile of fs.readdirSync(ACCOUNT_ARCHIVE_DIR).filter(name => name.endsWith('.json'))) {
            const userId = accountFile.slice(0, -5);
            if (DB.archivedUsers[userId]) continue;
            try {
                const entry = JSON.parse(fs.readFileSync(path.join(ACCOUNT_ARCHIVE_DIR, accountFile), 'utf8'));
                add(entry.deletedAt, { path: path.join(ACCOUNT_ARCHIVE_DIR, accountFile), name: `accounts/${accountFile}`, source: 'account deletion', timestamp: entry.deletedAt });
            } catch {}
        }
        for (const [key, bucket] of periodBuckets) {
            const weekEnd = bucket.start + 7 * 24 * 60 * 60 * 1000 - 1;
            if (!forceWeekly && weekEnd > now) continue;
            const startDate = new Date(bucket.start);
            await makeBundle({ name: `week-${key}.tar.gz`, destination: WEEKLY_ARCHIVE_DIR,
                start: bucket.start, end: weekEnd, inputs: bucket.inputs });
            // Inputs are removed only after bundle creation, tar validation, and checksumming succeeded.
            for (const input of bucket.inputs) {
                if (input.source && input.name.startsWith('files/')) {
                    // Records with identical content share this staged copy.
                    const sharing = Object.values(DB.files).filter(file => file.expired && file.archiveSource === input.path);
                    const named = DB.files[path.basename(input.name).split('-')[0]];
                    if (named?.expired || sharing.length) {
                        const permanent = path.join(FILE_ARCHIVE_DIR, path.basename(input.path));
                        fs.mkdirSync(FILE_ARCHIVE_DIR, { recursive: true, mode: 0o700 });
                        if (!fs.existsSync(permanent)) { fs.copyFileSync(input.path, permanent); syncFile(permanent); syncFile(FILE_ARCHIVE_DIR); }
                        const metaPath = `${input.path}.json`;
                        if (fs.existsSync(metaPath)) { fs.copyFileSync(metaPath, `${permanent}.json`); syncFile(`${permanent}.json`); }
                        for (const file of new Set([...sharing, ...(named?.expired ? [named] : [])])) {
                            file.archivePath = permanent;
                            delete file.archiveSource;
                        }
                    }
                } else if (input.name.startsWith('accounts/')) {
                    // Account archive JSON is retained as the restore source; it contains only data
                    // already removed from the active account store and is protected by mode 0600.
                }
            }
        }

        const monthStart = new Date(now);
        monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
        const closedMonthEnd = monthStart.getTime() - 1;
        if (forceMonthly || closedMonthEnd >= 0) {
            const weekly = fs.readdirSync(WEEKLY_ARCHIVE_DIR).filter(name => /^week-\d{4}-\d{2}-\d{2}\.tar\.gz$/.test(name));
            const monthBuckets = new Map();
            for (const name of weekly) {
                const weekDate = new Date(name.slice(5, 15) + 'T00:00:00.000Z');
                const monthKey = `${weekDate.getUTCFullYear()}-${String(weekDate.getUTCMonth() + 1).padStart(2, '0')}`;
                const end = Date.UTC(weekDate.getUTCFullYear(), weekDate.getUTCMonth() + 1, 0, 23, 59, 59, 999);
                if (!forceMonthly && end > now) continue;
                if (!monthBuckets.has(monthKey)) monthBuckets.set(monthKey, { start: Date.UTC(weekDate.getUTCFullYear(), weekDate.getUTCMonth(), 1), end, inputs: [] });
                monthBuckets.get(monthKey).inputs.push({ path: path.join(WEEKLY_ARCHIVE_DIR, name), name, source: 'weekly archive', timestamp: weekDate.getTime() });
            }
            for (const [monthKey, bucket] of monthBuckets) {
                const result = await makeBundle({ name: `month-${monthKey}.tar.gz`, destination: MONTHLY_ARCHIVE_DIR,
                    start: bucket.start, end: bucket.end, inputs: bucket.inputs });
                if (result.manifest.archiveSha256 !== sha256File(result.path)) throw new Error('Monthly archive checksum mismatch');
                for (const input of bucket.inputs) fs.rmSync(input.path, { force: true });
                for (const input of bucket.inputs) fs.rmSync(`${input.path}.manifest.json`, { force: true });
            }
        }
    })();
    try { return await archiveRunPromise; }
    finally { archiveRunPromise = null; }
}

// Account deletions commit before the slow archive step, which runs in its own
// transaction: nothing outside the gate may act on a deletion that could roll back.
async function runLifecycle(now = Date.now()) {
    await gate.run(() => {
        cleanupInvites(now);
        purgeInactiveUsers(now);
        expireCompletedFiles(now);
    });
    await gate.exclusive(releaseExpiredBytes);
    await gate.exclusive(() => { try { agents.sweep(); } catch { reportError('[AGENT] Memory cleanup failed; will retry'); } });
    await gate.run(async () => {
        try { await runArchiveJobs(now); } catch { reportError('[ARCHIVE] Scheduled archive failed; will retry'); }
    });
}

function createInvite(createdBy) {
    const code = crypto.randomBytes(32).toString('base64url');
    const createdAt = Date.now();
    DB.invites[code] = { code, createdBy, createdAt, expiresAt: createdAt + INVITE_TTL_MS };
    DB.inviteHistory[code] = {
        id: crypto.randomUUID(), codePreview: `${code.slice(0, 3)}…${code.slice(-3)}`,
        createdBy: createdBy === 'admin' ? adminCredentials.username : findUserById(createdBy)?.username || createdBy,
        createdAt, expiresAt: createdAt + INVITE_TTL_MS,
    };
    return DB.invites[code];
}

function bearer(req) {
    return (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
}

function requireAdmin(req, res, next) {
    const token = bearer(req);
    const session = findSession(DB.adminSessions, token);
    if (!session || session.expiresAt <= Date.now()) {
        if (session) delete DB.adminSessions[token];
        return res.status(401).json({ error: 'Administrator authentication required' });
    }
    req.adminUser = session.username;
    next();
}

function cleanupStaleUploads(now = Date.now()) {
    for (const [uploadId, upload] of Object.entries(DB.uploads)) {
        // Do not remove a directory while a chunk writer or completion is using it.
        // Activity is refreshed as bytes arrive so a live slow transfer isn't stale.
        const idleExpired = now - upload.lastActivityAt >= UPLOAD_IDLE_TIMEOUT_MS;
        const lifetimeExpired = now - upload.createdAt >= UPLOAD_MAX_LIFETIME_MS;
        if (upload.chunksWriting.size === 0 && !upload.completing && (idleExpired || lifetimeExpired)) {
            fs.rmSync(upload.tempDir, { recursive: true, force: true });
            delete DB.uploads[uploadId];
        }
    }
    for (const entry of fs.readdirSync(TEMP_DIR, { withFileTypes: true })) {
        if (!DB.uploads[entry.name]) {
            const tempPath = path.join(TEMP_DIR, entry.name);
            try {
                if (now - fs.statSync(tempPath).mtimeMs >= UPLOAD_IDLE_TIMEOUT_MS) {
                    fs.rmSync(tempPath, { recursive: true, force: true });
                }
            } catch {}
        }
    }
}

// Upload sessions are memory-only, so temp data left by a restart is not resumable.
cleanupStaleUploads();
const background = work => { if (gate.busy) return; return gate.run(work).catch(() => reportError('[STORAGE] Background operation failed; retained for retry')); };
const uploadCleanupTimer = setInterval(() => background(cleanupStaleUploads), UPLOAD_CLEANUP_INTERVAL_MS);
uploadCleanupTimer.unref?.();
const lifecycle = () => runLifecycle().catch(() => reportError('[ACCOUNT] Lifecycle unavailable; will retry'));
lifecycle();
let lifecyclePending = false;
const lifecycleTimer = setInterval(() => {
    if (lifecyclePending) return;
    lifecyclePending = true;
    lifecycle().finally(() => { lifecyclePending = false; });
}, LIFECYCLE_INTERVAL_MS);
lifecycleTimer.unref?.();

const maintenance = require('./maintenance');
async function runMaintenance() {
    const before = storage.settings().status.backup?.lastAttempt;
    await maintenance.runDue(storage, DB);
    const backup = storage.settings().status.backup;
    if (backup?.error && backup.lastAttempt !== before) eventLog.write('backup_failed', { code: 'scheduled backup failed' });
}
const maintenanceTimer = setInterval(() => gate.exclusive(runMaintenance).catch(() => reportError('[STORAGE] Maintenance unavailable')), 60_000);
maintenanceTimer.unref?.();

// SFTP control is loopback-only with a dedicated secret, never a website bearer token.
// It does not take the website writer gate: each handler runs synchronously against
// the in-memory accounts, and only activity is written, to its own database. The
// gate is used just when an account itself must change (expiry, a new space).
const spaceOf = user => user.sftpSpaceId ? sftp.space(user) : null;
let sftpInventory = [];
async function sftpTick({connections = [], usage = {}, revoked = [], managed = [], empty = [], serviceUp = false, error = null}) {
    if (!Array.isArray(connections) || connections.length > 2000 || !Array.isArray(revoked) || revoked.length > 10000 || !Array.isArray(managed) || managed.length > 10000 || !Array.isArray(empty) || empty.length > 10000 || typeof usage !== 'object' || !usage) throw new Error('Invalid control report');
    const gone = new Set(revoked);
    // REST connection snapshots are usage/health only, never activity authority.
    // Only an approved account is given a space, or a new one after a purge.
    const needsSpace = user => sftp.approved(user) && (!user.sftpSpaceId || gone.has(spaceOf(user)));
    const stale = now => Object.values(DB.users).some(user => !user.deletedAt &&
        (sftp.expired(user,ACCOUNT_INACTIVITY_MS,now) || needsSpace(user)));
    // An idle tick writes nothing. A busy website is never waited for.
    if (!gate.busy && stale(Date.now())) await gate.run(() => {
        const now = Date.now();
        for (const user of Object.values(DB.users)) {
            if (user.deletedAt || sftp.expired(user,ACCOUNT_INACTIVITY_MS,now)) continue;
            if (needsSpace(user)) user.sftpSpaceId = crypto.randomBytes(16).toString('hex');
        }
        purgeInactiveUsers(now);
    });
    const now = Date.now();
    // The supervisor purges every space missing from this list, so an account that
    // has one stays listed when SFTP access is off; 'enabled' only closes it.
    let users = Object.values(DB.users).filter(user => user.sftpSpaceId && !sftp.expired(user,ACCOUNT_INACTIVITY_MS,now))
        .map(user => ({userId:user.userId,space:spaceOf(user),username:sftp.loginName(user),expiresAt:sftp.deadline(user,ACCOUNT_INACTIVITY_MS),quotaBytes:user.sftpQuotaBytes ?? sftp.DEFAULT_QUOTA,enabled:sftp.approved(user)}));
    // A removal is irreversible, so none is reported while a change is uncommitted or still due.
    if (gate.busy || stale(now)) {
        const listed = new Set(users.map(user => user.userId));
        users = users.concat(sftpInventory.filter(user => !listed.has(user.userId)));
    }
    sftpInventory = users;
    sftpHealth.revoked = gone;
    Object.assign(sftpHealth,{at:Date.now(),serviceUp:serviceUp === true,error:typeof error === 'string' ? error.slice(0,160) : null,usage,managed:new Set(managed),empty:new Set(empty)});
    return {installation:installationId,users};
}
const sftpHealthy = now => sftpHealth.serviceUp && now - sftpHealth.at <= 2500 && !sftpHealth.error;
// null means not measured right now. Zero is reported for a space that has never
// had a home directory, which the supervisor checks on disk.
function sftpUsage(user) {
    if (!sftpHealthy(Date.now())) return null;
    if (user.sftpSpaceId && sftpHealth.empty.has(spaceOf(user))) return 0;
    const used = sftpHealth.usage[sftp.loginName(user)];
    return Number.isSafeInteger(used) ? used : null;
}
function sftpControl(action, body) {
    const now = Date.now();
    if (action === 'begin' || action === 'finish') {
        const {username, space, token, success, version = 0} = body;
        const user = lookup(DB.users, username);
        if (!user || user.deletedAt || !sftp.approved(user) || version !== (user.authVersion || 0) || spaceOf(user) !== space || sftpHealth.revoked.has(space) || !sftpHealth.managed.has(space)) return null;
        if (action === 'finish') {
            if (typeof token !== 'string' || typeof success !== 'boolean' || !sftp.finish(user,token,success,now)) return null;
            // Durable before the gateway may answer the client.
            if (success) sftpActivity.record(user);
            return {accepted:true};
        }
        if (!sftpHealthy(now)) return null;
        const admission = sftp.begin(user,ACCOUNT_INACTIVITY_MS,now);
        return admission ? {token:admission} : null;
    }
    if (!['auth','gateway-auth'].includes(action)) return null;
    // 503, not a refusal: the gateway must not count an outage against the client.
    if (!sftpHealthy(now)) throw new Error('SFTP service unhealthy');
    const {username,password,protocol,public_key,keyboard_interactive,tls_cert,ip} = body;
    // SFTPGo calls back ('auth') with the internal name, which may be a 35-character userId.
    const nameLimit = action === 'auth' ? 64 : 32;
    if (typeof username !== 'string' || username.length > nameLimit || typeof password !== 'string' || !password || password.length > 128 || protocol !== 'SSH' || public_key || keyboard_interactive || tls_cert) return null;
    // The gateway authenticates by login name; SFTPGo calls back with the stable one.
    const user = action === 'auth'
        ? Object.values(DB.users).find(item => !item.deletedAt && sftp.loginName(item) === username) : lookup(DB.users, username);
    if (!user || !sftp.approved(user) || !user.sftpSpaceId || sftp.expired(user,ACCOUNT_INACTIVITY_MS,now) || sftpHealth.revoked.has(spaceOf(user)) || !sftpHealth.managed.has(spaceOf(user))) return null;
    if (action === 'auth') {
        if (!sftp.redeem(user,password,now)) return null;
        user.lastActivityAt=now;
        sftpActivity.record(user);
        return sftp.descriptor(user,sftpConfig.root,ACCOUNT_INACTIVITY_MS);
    }
    const key = `${String(ip || '').slice(0,64)}:${username}`;
    let bucket = sftpAuthFailures.get(key);
    if (bucket && bucket.until > now && bucket.count >= 10) return null;
    if (!bucket || bucket.until <= now) bucket = {count:0,until:now+15*60_000};
    bucket.count += 1; sftpAuthFailures.set(key,bucket);
    for (const [name,item] of sftpAuthFailures) if (item.until <= now) sftpAuthFailures.delete(name);
    if (sftpAuthFailures.size > 4096) return null;
    if (!passwordMatches(user.passwordHash,password)) {
        eventLog.write('login_failed', { kind: 'sftp', reason: 'wrong password', username: user.username, ip: String(ip || '') });
        return null;
    }
    sftpAuthFailures.delete(key);
    return {...sftp.descriptor(user,sftpConfig.root,ACCOUNT_INACTIVITY_MS),upstreamPassword:sftp.ticket(user,now),authVersion:user.authVersion || 0};
}
app.post('/internal/sftp/:action', async (req,res) => {
    if (!sftpConfig || !sftp.authorized(req,sftpConfig.secret)) return res.status(403).json({error:'Forbidden'});
    try {
        if (gate.failed || gate.closing) throw new Error('Storage unavailable');
        const result = req.params.action === 'tick' ? await sftpTick(req.body || {}) : sftpControl(req.params.action, req.body || {});
        if (!result) return res.status(403).json({error:'SFTP authentication unavailable or denied'});
        res.set('Cache-Control','no-store').json(result);
    } catch { res.status(503).json({error:'SFTP control unavailable'}); }
});

// --- API Endpoints ---

// The name is logged only if it looks like one, so a password typed into the
// wrong box is unlikely to be kept. The address is the one the proxy saw.
function loginFailed(req, kind, username, reason) {
    eventLog.write('login_failed', { kind, reason, ip: clientAddress(req),
        username: typeof username === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(username) ? username : undefined });
}

// Existing accounts can sign in; new accounts require a single-use invitation.
app.post('/api/login', createRateLimiter({
    windowMs: 15 * 60_000,
    limit: 10,
    onLimit: req => {
        console.warn('[AUTH] Login rejected (429): rate limit exceeded');
        loginFailed(req, 'user', req.body?.username, 'rate limit');
    }
}), (req, res) => {
    try {
        const { username, password } = req.body || {};

        if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
            console.warn('[AUTH] Login rejected (400): username or password missing');
            return res.status(400).json({ error: "Username and password are required" });
        }
        if (username.length > 32 || password.length > 128) {
            console.warn('[AUTH] Login rejected (400): credential length invalid');
            return res.status(400).json({ error: 'Credential length is invalid' });
        }

        const now = Date.now();
        let user = lookup(DB.users, username);
        if (user && (user.deletedAt || sftp.expired(user, ACCOUNT_INACTIVITY_MS, now))) {
            deleteAccount(user.userId, 'inactive');
            user = undefined;
        }

        if (user) {
            if (loginFailures.blocked(`user:${username}`, res)) return loginFailed(req, 'user', username, 'account locked');
            if (user.bot || !passwordMatches(user.passwordHash, password)) {
                loginFailures.fail(`user:${username}`);
                loginFailed(req, 'user', username, 'wrong password');
                console.warn('[AUTH] Login rejected (401): invalid password');
                return res.status(401).json({ error: "Invalid password" });
            }
            user.passwordHash = hashPassword(password);
            user.lastLogin = now;
            user.lastActivityAt = now;
        } else {
            if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username) || password.length < 8) {
                console.warn('[AUTH] Login rejected (400): new-account credentials invalid');
                return res.status(400).json({ error: 'New accounts need a 3–32 character username and password of at least 8 characters' });
            }
            if (isReservedName(username)) return res.status(400).json({ error: 'This username is reserved' });
            cleanupInvites(now);
            const inviteCode = typeof req.body.inviteCode === 'string' ? req.body.inviteCode : '';
            const invite = lookup(DB.invites, inviteCode);
            if (!invite || invite.expiresAt <= now || (invite.createdBy !== 'admin' && !findUserById(invite.createdBy))) {
                loginFailed(req, 'user', username, 'no such account or invitation');
                return res.status(400).json({ error: 'A valid invitation code is required' });
            }
            delete DB.invites[inviteCode];
            if (DB.inviteHistory[inviteCode]) DB.inviteHistory[inviteCode].redeemedAt = now;
            user = createNewUser(username, password);
            user.invitedBy = invite.createdBy;
            claimSftpName(user);
        }

        DB.users[username] = user;
        const token = crypto.randomBytes(32).toString('hex');
        DB.sessions[token] = { userId: user.userId, expiresAt: now + EXPIRY_MS };
        const sessionExpiryTimer = setTimeout(() => {
            delete DB.sessions[token];
            for (const socket of io.sockets.sockets.values()) {
                if (socket.authToken === token) gate.defer(() => socket.disconnect(true));
            }
        }, EXPIRY_MS);
        sessionExpiryTimer.unref?.();
        io.to(`user:${user.userId}`).emit('user:login', {
            userId: user.userId, loginTime: user.lastLogin
        });
        res.json({
            userId: user.userId,
            username: user.username,
            loginTime: user.lastLogin,
            token,
            expiresAt: now + EXPIRY_MS
        });
    } catch (err) {
        req.errorName = err?.name;
        console.error('[AUTH] Login failed (500)');
        res.status(500).json({ error: "Internal Server Error during login" });
    }
});

app.post('/api/admin/login', createRateLimiter({ windowMs: 15 * 60_000, limit: 10,
    onLimit: req => loginFailed(req, 'admin', req.body?.username, 'rate limit') }), (req, res) => {
    const { username, password } = req.body || {};
    if (loginFailures.blocked('admin', res)) return loginFailed(req, 'admin', username, 'account locked');
    if (!adminCredentials || typeof username !== 'string' || typeof password !== 'string' ||
        username !== adminCredentials.username || !passwordMatches(adminCredentials.passwordHash, password)) {
        loginFailures.fail('admin');
        loginFailed(req, 'admin', username, 'wrong credentials');
        return res.status(401).json({ error: 'Invalid administrator credentials' });
    }
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
    DB.adminSessions[token] = { username, expiresAt };
    res.json({ token, username, expiresAt });
});

app.use('/api/admin', requireAdmin);

app.get('/api/admin/storage', (req, res) => { res.set('Cache-Control','no-store').json(storage.view()); });
app.post('/api/admin/storage', (req, res) => {
    try { res.json(storage.updateSettings(req.body, req.adminUser)); }
    catch (error) {
        if (error.code?.startsWith('SQLITE')) return res.status(503).json({error: 'Settings could not be saved. Check storage and retry.'});
        res.status(error.status || 400).json({error: error.message});
    }
});

app.post('/api/admin/logout', (req, res) => {
    delete DB.adminSessions[bearer(req)];
    res.status(204).end();
});

app.get('/api/admin/agent', (req, res) => {
    res.set('Cache-Control', 'no-store').json(agents.adminStatus(req.adminUser));
});
app.get('/api/admin/agent/reminders', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ reminders: agents.reminders(), pending: agents.sites.list().pending });
});
app.post('/api/admin/agent/memory/clear', (req, res) => {
    const { kind, id } = req.body || {};
    if (!agents.memory.clear(kind, id)) return res.status(404).json({ error: 'No such memory' });
    eventLog.write('memory_cleared', { kind });
    res.set('Cache-Control', 'no-store').json({ success: true });
});

// Which sites the agents may contact.
app.post('/api/admin/agent/sites', (req, res) => {
    const { host, status } = req.body || {};
    if (!agents.sites.set(host, status, req.adminUser)) return res.status(400).json({ error: 'Give a host name and approved, denied or removed' });
    res.set('Cache-Control', 'no-store').json({ sites: agents.sites.list() });
});

app.post('/api/admin/invites', (req, res) => {
    const requested = req.body?.count === undefined ? 1 : req.body.count;
    const count = ['number', 'string'].includes(typeof requested) ? Number(requested) : NaN;
    if (!Number.isSafeInteger(count) || count < 1 || count > 1000) return res.status(400).json({ error: 'Invite count must be between 1 and 1000' });
    res.json({ invites: Array.from({ length: count }, () => createInvite('admin')) });
});

app.get('/api/admin/invites', (req, res) => {
    const now = Date.now();
    const invites = Object.values(DB.inviteHistory).map(invite => ({
        ...invite,
        status: invite.redeemedAt ? 'redeemed' : invite.revokedAt ? 'revoked' : invite.expiresAt <= now ? 'expired' : 'active',
    })).filter(invite => req.query.includeUnusable === 'true' || req.query.includeExpired === 'true' || invite.status === 'active')
        .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    res.set('Cache-Control', 'no-store').json({ invites });
});

// Retrieve only the requested token; never include full codes in inventory responses.
app.get('/api/admin/invites/:id/code', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const entry = Object.entries(DB.inviteHistory).find(([, invite]) => invite.id === req.params.id);
    if (!entry) return res.status(404).json({ error: 'Invitation not found' });
    res.json({ code: entry[0] });
});

app.get('/api/admin/users', (req,res) => {
    const healthy = !!sftpConfig && sftpHealth.serviceUp && Date.now() - sftpHealth.at <= 2500 && !sftpHealth.error;
    res.set('Cache-Control','no-store').json({sftp:{enabled:!!sftpConfig,available:healthy,lastReportAt:sftpHealth.at || null,error:sftpHealth.error},users:Object.values(DB.users).filter(user => !user.deletedAt && !user.bot).map(user => ({userId:user.userId,username:user.username,createdAt:user.registerDate,lastActivityAt:user.lastActivityAt || user.lastLogin || user.registerDate,expiresAt:sftp.deadline(user,ACCOUNT_INACTIVITY_MS),expired:sftp.expired(user,ACCOUNT_INACTIVITY_MS),neverExpires:user.neverExpires === true,quotaBytes:user.sftpQuotaBytes ?? sftp.DEFAULT_QUOTA,usedBytes:sftpUsage(user),sftpAccess:sftp.accessState(user),sftpRequestedAt:user.sftpRequestedAt || null,beta:isBeta(user)}))});
});
app.post('/api/admin/users/:userId/policy', (req,res) => {
    const user = findActiveUserById(req.params.userId);
    if (!user || user.bot) return res.status(404).json({error:'Active account not found'});
    let policy;
    try { policy = sftp.validatePolicy(req.body); } catch (error) { return res.status(400).json({error:error.message}); }
    Object.assign(user,policy,{sftpPolicyChangedAt:Date.now(),sftpPolicyChangedBy:req.adminUser});
    res.json({success:true,application:'SFTP changes apply on the next healthy supervisor sweep; connected sessions are disconnected for quota/policy changes.'});
});

// Opening, resizing, declining and turning off SFTP. Turning it off keeps the
// account's space and files; only account deletion or expiry removes them.
app.post('/api/admin/users/:userId/sftp', (req,res) => {
    const user = findActiveUserById(req.params.userId);
    if (!user || user.bot) return res.status(404).json({error:'Active account not found'});
    const {access, quotaBytes} = req.body || {};
    if (!['approved','declined','off'].includes(access) || (quotaBytes !== undefined && (access !== 'approved' || !sftp.validQuota(quotaBytes)))) {
        return res.status(400).json({error:'Provide access approved, declined or off, with an integer quotaBytes only when approving'});
    }
    const state = sftp.accessState(user);
    if (access === 'declined' && state !== 'requested') return res.status(409).json({error:'This account has no pending SFTP request'});
    if (access === 'off' && state !== 'approved') return res.status(409).json({error:'SFTP access is not on for this account'});
    if (access === 'approved') {
        user.sftpAccess = 'approved';
        user.sftpQuotaBytes = quotaBytes ?? user.sftpQuotaBytes ?? sftp.DEFAULT_QUOTA;
    } else if (access === 'declined') user.sftpAccess = 'declined';
    else {
        delete user.sftpAccess;
        // Open connections stay refused even if access is given back before the next sweep.
        user.authVersion = (user.authVersion || 0) + 1;
    }
    delete user.sftpRequestedAt;
    Object.assign(user,{sftpPolicyChangedAt:Date.now(),sftpPolicyChangedBy:req.adminUser});
    res.json({success:true,sftpAccess:sftp.accessState(user),quotaBytes:user.sftpQuotaBytes ?? sftp.DEFAULT_QUOTA});
});

// Who gets new features first; applies to the next request, without a restart.
app.post('/api/admin/users/:userId/beta', (req, res) => {
    const user = findActiveUserById(req.params.userId);
    if (!user || user.bot) return res.status(404).json({ error: 'Active account not found' });
    const { beta } = req.body || {};
    if (typeof beta !== 'boolean') return res.status(400).json({ error: 'Provide beta as true or false' });
    setBeta(user, beta);
    res.json({ success: true, beta });
});

app.get('/api/admin/accounts', (req, res) => {
    const archived = new Map([...Object.values(DB.archivedUsers), ...Object.values(DB.pendingAccountArchives)].map(entry => [entry.user.userId, entry]));
    res.json({ archived: [...archived.values()].filter(entry => !findUserById(entry.user.userId)).map(entry => ({ userId: entry.user.userId, username: entry.user.username, deletedAt: entry.deletedAt, reason: entry.reason })) });
});

app.get('/api/admin/archives', (req, res) => {
    const archives = [];
    for (const [tier, directory] of [['weekly', WEEKLY_ARCHIVE_DIR], ['monthly', MONTHLY_ARCHIVE_DIR]]) {
        for (const name of fs.readdirSync(directory).filter(item => item.endsWith('.tar.gz'))) {
            const archivePath = path.join(directory, name);
            let manifest = null;
            try { manifest = JSON.parse(fs.readFileSync(`${archivePath}.manifest.json`, 'utf8')); } catch {}
            archives.push({ tier, name, size: fs.statSync(archivePath).size, sha256: sha256File(archivePath), manifest });
        }
    }
    res.json({ archives });
});

app.post('/api/admin/archives/run', async (req, res) => {
    const releaseWriter = gate.hold();
    try {
        const force = { weekly: req.body?.forceWeekly === true, monthly: req.body?.forceMonthly === true };
        // A slow upload may have deferred periodic expiry; stage due files under this same gate.
        expireCompletedFiles();
        const pending = archiveRunPromise;
        await runArchiveJobs(Date.now(), force);
        if (pending) await runArchiveJobs(Date.now(), force);
        res.json({ success: true });
    } catch {
        res.status(500).json({ error: 'Archive run failed; sources were retained for retry' });
    } finally { releaseWriter(); }
});

app.get('/api/admin/archives/:tier/:name', (req, res) => {
    if (!['weekly', 'monthly'].includes(req.params.tier) || path.basename(req.params.name) !== req.params.name || !req.params.name.endsWith('.tar.gz')) {
        return res.status(400).json({ error: 'Invalid archive name' });
    }
    const directory = req.params.tier === 'weekly' ? WEEKLY_ARCHIVE_DIR : MONTHLY_ARCHIVE_DIR;
    const archivePath = path.join(directory, req.params.name);
    if (!fs.existsSync(archivePath)) return res.status(404).json({ error: 'Archive not found' });
    res.download(archivePath, req.params.name);
});

app.post('/api/admin/accounts/:userId/restore', (req, res) => {
    const result = restoreAccount(req.params.userId);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json({ success: true, ...result });
});

// Every ordinary API other than login requires a user bearer token.
app.use('/api', requireAuth);

app.post('/api/invites', (req, res) => {
    cleanupInvites();
    const existing = Object.values(DB.invites).filter(invite => invite.createdBy === req.userId).length;
    if (existing >= 2) return res.status(429).json({ error: 'You have no invitation slots available' });
    res.json(createInvite(req.userId));
});

app.get('/api/invites', (req, res) => {
    cleanupInvites();
    res.json(Object.values(DB.invites).filter(invite => invite.createdBy === req.userId));
});

app.post('/api/logout', (req, res) => {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    delete DB.sessions[token];
    for (const socket of io.sockets.sockets.values()) {
        if (socket.authToken === token) gate.defer(() => socket.disconnect(true));
    }
    res.status(204).end();
});

function createNewUser(username, password) {
    const now = Date.now();
    return {
        userId: generateId('user'),
        username,
        passwordHash: hashPassword(password),
        registerDate: now,
        lastLogin: now,
        lastActivityAt: now
    };
}

function deleteAccount(userId, reason = 'manual') {
    const user = Object.values(DB.users).find(item => item.userId === userId);
    if (!user || user.bot) return false;
    const existingPending = DB.pendingAccountArchives[userId];
    if (user.deletedAt && !existingPending) return false;
    removeAvatar(user);
    gate.defer(() => { try { agents.memory.removeUser(userId); } catch { reportError('[AGENT] Memory cleanup failed; will retry'); } });
    const relations = existingPending?.relations || Object.fromEntries(Object.entries(DB.dmRelations).filter(([, relation]) => relation.requesterId === userId || relation.recipientId === userId));
    const entry = existingPending || {
        user: { ...user },
        groupIds: DB.groups.filter(group => group.members.includes(userId)).map(group => group.id),
        relations,
        messages: DB.messages.filter(message => message.senderId === userId || message.targetId === userId),
        deletedAt: Date.now(), reason
    };
    // Revoke access first. If disk archival fails, the account remains blocked and the
    // pending snapshot is retried by the lifecycle worker.
    const firstDeactivation = !user.deletedAt;
    user.deletedAt = entry.deletedAt;
    if (firstDeactivation) {
        io.to(`user:${userId}`).emit('user:expired', {
            userId, expiredAt: entry.deletedAt, reason: entry.reason
        });
    }
    for (const group of DB.groups) {
        if (!group.members.includes(userId)) continue;
        group.members = group.members.filter(memberId => memberId !== userId);
        io.to(`group:${group.id}`).emit('chat:update', { type: 'member_removed', groupId: group.id, userId });
    }
    for (const [token, session] of Object.entries(DB.sessions)) {
        if (session.userId === userId) delete DB.sessions[token];
    }
    for (const socket of io.sockets.sockets.values()) {
        if (socket.userId === userId) gate.defer(() => socket.disconnect(true));
    }
    for (const [code, invite] of Object.entries(DB.invites)) {
        if (invite.createdBy !== userId) continue;
        if (DB.inviteHistory[code]) DB.inviteHistory[code].revokedAt = Date.now();
        delete DB.invites[code];
    }
    for (const key of Object.keys(entry.relations || {})) delete DB.dmRelations[key];
    DB.pendingAccountArchives[userId] = entry;

    try {
        const archivePath = safePath(DATA_DIR, `archive/accounts/${userId}.json`);
        const tempArchivePath = `${archivePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
        fs.writeFileSync(tempArchivePath, JSON.stringify(entry), { mode: 0o600 }); syncFile(tempArchivePath);
        fs.renameSync(tempArchivePath, archivePath); syncFile(ACCOUNT_ARCHIVE_DIR);
        DB.archivedUsers[userId] = entry;
        delete DB.pendingAccountArchives[userId];
        if (DB.users[user.username]?.userId === userId) delete DB.users[user.username];
    } catch { reportError('[ACCOUNT] Archive mirror pending; durable tombstone retained for retry'); }
    return true;
}

function restoreAccount(userId) {
    const entry = lookup(DB.archivedUsers, userId) || lookup(DB.pendingAccountArchives, userId);
    if (!entry) return { error: 'Archived account not found', status: 404 };
    const existing = DB.users[entry.user.username];
    if (existing && (!existing.deletedAt || existing.userId !== userId)) return { error: 'Username is already in use', status: 409 };
    // The SFTP decision is restored; the old personal files were purged, so an
    // approved account gets an empty space and any other account none.
    const user = { ...entry.user, lastActivityAt: Date.now() };
    delete user.deletedAt;
    if (sftp.approved(user)) user.sftpSpaceId = crypto.randomBytes(16).toString('hex');
    else delete user.sftpSpaceId;
    if (DB.users[user.username]?.deletedAt) delete DB.users[user.username];
    claimSftpName(user);
    DB.users[user.username] = user;
    DB.archivedUsers[userId] = entry;
    for (const groupId of entry.groupIds || []) {
        const group = DB.groups.find(item => item.id === groupId);
        if (group && !group.members.includes(userId)) group.members.push(userId);
    }
    Object.assign(DB.dmRelations, entry.relations || {});
    delete DB.archivedUsers[userId]; delete DB.pendingAccountArchives[userId];
    return { userId, username: user.username };
}

// SFTPGo accounts, quota use and homes are keyed by name, so an account keeps
// one for life; another account that would get the same one uses its ID.
function claimSftpName(user) {
    if (Object.values(DB.users).some(other => other.userId !== user.userId && sftp.loginName(other) === sftp.loginName(user))) {
        user.sftpName = user.userId;
    }
}

function removeAvatar(user) {
    const file = user.avatar?.file;
    if (!file) return;
    delete user.avatar;
    // Only after the change is durable.
    gate.defer(() => { try { fs.rmSync(path.join(AVATAR_DIR, file), { force: true }); } catch {} });
}

function publicProfile(userId) {
    const user = findUserById(userId);
    if (!user) return { username: getUserName(userId), nickname: null, avatar: null };
    return { username: user.username, nickname: user.nickname || null, avatar: user.avatar?.version || null };
}

// Everyone signed in may show this user, so tell them to reload it.
function announceProfile(userId) { io.emit('user:profile', { userId }); }

const credentialLimit = createRateLimiter({ windowMs: 15 * 60_000, limit: 10,
    classify: req => ({ key: req.userId, limit: 10 }) });
const avatarLimit = createRateLimiter({ windowMs: 15 * 60_000, limit: 20,
    classify: req => ({ key: req.userId, limit: 20 }) });

app.get('/api/profile', (req, res) => {
    res.set('Cache-Control', 'no-store').json({ userId: req.userId, ...publicProfile(req.userId) });
});

app.post('/api/profile', (req, res) => {
    const nickname = profile.cleanNickname(req.body?.nickname);
    if (nickname === undefined) return res.status(400).json({ error: `Nickname must be 1-${profile.NICKNAME_MAX} visible characters without @ or #` });
    const user = findUserById(req.userId);
    if (nickname === null) delete user.nickname; else user.nickname = nickname;
    announceProfile(req.userId);
    res.json({ userId: req.userId, ...publicProfile(req.userId) });
});

// 403, not 401: a mistyped password must not sign the browser out.
function confirmPassword(user, password, res) {
    if (typeof password === 'string' && password && password.length <= 128 && passwordMatches(user.passwordHash, password)) return true;
    res.status(403).json({ error: 'Current password is incorrect' });
    return false;
}

function usernameTaken(username, userId) {
    const wanted = username.toLowerCase();
    const others = [...Object.values(DB.users),
        ...[...Object.values(DB.archivedUsers), ...Object.values(DB.pendingAccountArchives)].map(entry => entry.user)];
    return adminCredentials?.username.toLowerCase() === wanted ||
        others.some(other => other.userId !== userId && other.username.toLowerCase() === wanted);
}

app.post('/api/profile/username', credentialLimit, (req, res) => {
    const { username, currentPassword } = req.body || {};
    if (typeof username !== 'string' || !profile.USERNAME.test(username)) {
        return res.status(400).json({ error: 'Username must be 3-32 letters, digits, underscores, dots or hyphens' });
    }
    const user = findUserById(req.userId);
    if (!confirmPassword(user, currentPassword, res)) return;
    if (usernameTaken(username, req.userId) || (isReservedName(username) && !isReservedName(user.username))) {
        return res.status(409).json({ error: 'Username is already in use' });
    }
    if (username !== user.username) {
        user.sftpName = sftp.loginName(user);
        delete DB.users[user.username];
        user.username = username;
        DB.users[username] = user;
        announceProfile(req.userId);
    }
    res.json({ userId: req.userId, ...publicProfile(req.userId) });
});

app.post('/api/profile/password', credentialLimit, (req, res) => {
    const { newPassword, currentPassword } = req.body || {};
    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
        return res.status(400).json({ error: 'New password must be 8-128 characters' });
    }
    const user = findUserById(req.userId);
    if (!confirmPassword(user, currentPassword, res)) return;
    user.passwordHash = hashPassword(newPassword);
    user.authVersion = (user.authVersion || 0) + 1;
    const current = bearer(req);
    for (const [token, session] of Object.entries(DB.sessions)) {
        if (session.userId === req.userId && token !== current) delete DB.sessions[token];
    }
    for (const socket of io.sockets.sockets.values()) {
        if (socket.userId === req.userId && socket.authToken !== current) gate.defer(() => socket.disconnect(true));
    }
    res.json({ success: true });
});

app.post('/api/profile/avatar', avatarLimit, (req, res) => {
    const image = profile.imageType(req.body);
    if (!image) return res.status(415).json({ error: 'Avatar must be a PNG, JPEG, GIF or WebP image' });
    const user = findUserById(req.userId);
    const version = crypto.randomBytes(8).toString('hex');
    const file = `${user.userId}-${version}.${image.extension}`;
    const destination = path.join(AVATAR_DIR, file);
    fs.writeFileSync(destination, req.body, { flag: 'wx', mode: 0o600 });
    syncFile(destination); syncFile(AVATAR_DIR);
    removeAvatar(user);
    user.avatar = { file, version, type: image.type };
    announceProfile(req.userId);
    res.json({ userId: req.userId, ...publicProfile(req.userId) });
});

app.post('/api/profile/avatar/remove', (req, res) => {
    removeAvatar(findUserById(req.userId));
    announceProfile(req.userId);
    res.json({ userId: req.userId, ...publicProfile(req.userId) });
});

function ownSftp(user) {
    const state = sftp.accessState(user), approved = state === 'approved';
    const quotaBytes = approved ? user.sftpQuotaBytes ?? sftp.DEFAULT_QUOTA : null;
    const usedBytes = approved ? sftpUsage(user) : null;
    // A quota may be lowered below what is already stored.
    return { state, serviceEnabled: !!sftpConfig, quotaBytes, usedBytes,
        remainingBytes: usedBytes === null ? null : Math.max(0, quotaBytes - usedBytes) };
}
const sftpRequestLimit = createRateLimiter({ windowMs: 15 * 60_000, limit: 10,
    classify: req => ({ key: req.userId, limit: 10 }) });

app.get('/api/profile/sftp', (req, res) => {
    res.set('Cache-Control', 'no-store').json(ownSftp(findUserById(req.userId)));
});

// Asking again while pending or approved changes nothing.
app.post('/api/profile/sftp/request', sftpRequestLimit, (req, res) => {
    const user = findUserById(req.userId);
    if (['none', 'declined'].includes(sftp.accessState(user))) {
        user.sftpAccess = 'requested';
        user.sftpRequestedAt = Date.now();
    }
    res.json(ownSftp(user));
});

app.get('/api/agent', (req, res) => {
    res.set('Cache-Control', 'no-store').json(agents.publicStatus());
});

app.get('/api/users/profiles', (req, res) => {
    const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 100);
    res.set('Cache-Control', 'no-store').json(Object.fromEntries(ids.map(id => [id, publicProfile(id)])));
});

app.get('/api/users/:userId/avatar', (req, res) => {
    const avatar = findUserById(req.params.userId)?.avatar;
    let bytes;
    try { bytes = avatar && fs.readFileSync(safePath(DATA_DIR, `archive/avatars/${avatar.file}`)); } catch { bytes = null; }
    if (!bytes) return res.status(404).json({ error: 'No avatar' });
    res.set({ 'Content-Type': avatar.type, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox", 'Cross-Origin-Resource-Policy': 'same-origin' }).send(bytes);
});

app.delete('/api/account', (req, res) => {
    try {
        deleteAccount(req.userId, 'manual');
        res.json({ success: true });
    } catch {
        res.status(500).json({ error: 'Account could not be archived' });
    }
});


// Get User Chats (Public + Groups + Private)
app.get('/api/chats', (req, res) => {
    const userId = req.userId;

    // 1. Public
    const publicChat = { id: 'public', name: 'Public Chat', type: 'public' };

    // 2. Groups (where user is member)
    const userGroups = DB.groups.filter(g => g.members.includes(userId));

    // 3. Private
    const distinctTalkers = new Set();
    DB.messages.filter(m => m.targetType === 'private' && (m.senderId === userId || m.targetId === userId))
        .forEach(m => {
            const otherId = m.senderId === userId ? m.targetId : m.senderId;
            distinctTalkers.add(otherId);
        });

    const privateChats = Array.from(distinctTalkers).map(uid => ({
        id: uid,
        name: getUserName(uid) || uid,
        type: 'private'
    }));

    res.json({
        public: publicChat,
        groups: userGroups,
        privates: privateChats
    });
});

function getUserName(userId) {
    // Slow lookup but fine for memory db
    const user = Object.values(DB.users).find(u => u.userId === userId);
    if (user) return user.username;
    return lookup(DB.archivedUsers, userId) || lookup(DB.pendingAccountArchives, userId) ? '已注銷用戶' : userId;
}

app.get('/api/dm-requests', (req, res) => {
    const requests = Object.values(DB.dmRelations)
        .filter(relation => relation.recipientId === req.userId && relation.status === 'pending')
        .map(relation => {
            const first = DB.messages.find(message => message.id === relation.requestMessageId);
            return { userId: relation.requesterId, username: getUserName(relation.requesterId), firstMessage: first || null };
        });
    res.json(requests);
});

app.post('/api/dm-requests/:userId/:decision', (req, res) => {
    const key = relationKey(req.userId, req.params.userId);
    const relation = DB.dmRelations[key];
    if (!relation || relation.recipientId !== req.userId || relation.status !== 'pending') {
        return res.status(404).json({ error: 'Friend request not found' });
    }
    if (!['accept', 'reject'].includes(req.params.decision)) return res.status(400).json({ error: 'Invalid decision' });
    relation.status = req.params.decision === 'accept' ? 'accepted' : 'rejected';
    if (relation.status === 'accepted') {
        const queued = DB.messages.filter(message => message.targetType === 'private' &&
            message.senderId === relation.requesterId && message.targetId === relation.recipientId &&
            message.id !== relation.requestMessageId);
        for (const message of queued) io.to(`user:${relation.recipientId}`).emit('message:new', message);
    } else {
        const queued = DB.messages.filter(message => message.targetType === 'private' &&
            message.senderId === relation.requesterId && message.targetId === relation.recipientId &&
            message.id !== relation.requestMessageId);
        for (const message of queued) {
            message.sendFailed = true;
            message.sendError = DM_FAILURE_TEXT;
            io.to(`user:${relation.requesterId}`).emit('message:new', message);
        }
    }
    io.to(`user:${relation.requesterId}`).emit('chat:update', { type: 'dm_request_decided', userId: req.userId });
    io.to(`user:${relation.recipientId}`).emit('chat:update', { type: 'dm_request_decided', userId: relation.requesterId });
    res.json({ success: true, status: relation.status });
});

app.post('/api/groups', (req, res) => {
    const { name } = req.body || {};
    const creatorId = req.userId;
    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Group name required' });
    const newGroup = {
        id: generateId('group'),
        name,
        members: [creatorId],
        type: 'group'
    };
    DB.groups.push(newGroup);
    io.in(`user:${creatorId}`).socketsJoin(`group:${newGroup.id}`);

    console.log('[CHAT] Group created');

    // Notify creator (and potentially others if we had widespread broadcasting)
    io.to(`user:${creatorId}`).emit('chat:update', { type: 'group_created', group: newGroup });

    res.json(newGroup);
});

app.post('/api/groups/:id/members', (req, res) => {
    const { id } = req.params;
    const { inputId } = req.body || {}; // inputId could be username or #userId

    if (typeof inputId !== 'string' || !inputId) return res.status(400).json({ error: "Missing inputId" });

    const group = DB.groups.find(g => g.id === id);
    if (!group) return res.status(404).json({ error: "Group not found" });
    if (!group.members.includes(req.userId)) return res.status(403).json({ error: 'Group membership required' });

    let targetUser;
    if (inputId.startsWith('#')) {
        const actualId = inputId.substring(1);
        targetUser = Object.values(DB.users).find(u => u.userId === actualId);
    } else {
        targetUser = lookup(DB.users, inputId);
    }

    if (!targetUser) {
        console.log('[AUTH] Member add failed: target user not found');
        return res.status(404).json({ error: "User not found" });
    }

    targetUser = findActiveUserById(targetUser.userId);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    const userId = targetUser.userId;
    if (!group.members.includes(userId)) {
        group.members.push(userId);
        io.to(`user:${userId}`).emit('chat:update', { type: 'member_added', groupId: id, userId });
        io.in(`user:${userId}`).socketsJoin(`group:${id}`);
        return res.json({ success: true });
    }
    res.json({ success: false, message: "Already member" });
});

app.get('/api/users/resolve', (req, res) => {
    let { identifier } = req.query;
    if (typeof identifier !== 'string' || !identifier.trim()) return res.status(400).json({ error: "Missing identifier" });

    identifier = identifier.trim();
    let user;

    if (identifier.startsWith('#')) {
        // Explicit ID search
        const actualId = identifier.substring(1);
        user = Object.values(DB.users).find(u => u.userId === actualId);
    } else {
        // Username search
        user = lookup(DB.users, identifier);
    }

    if (!user) {
        return res.status(404).json({ error: "User not found" });
    }

    user = findActiveUserById(user.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    res.json({
        userId: user.userId,
        username: user.username
    });
});

app.get('/api/users/names', (req, res) => {
    // Helper to resolve specific IDs
    // The frontend sends ?ids=id1,id2
    const { ids = '' } = req.query;
    if (typeof ids !== 'string') return res.status(400).json({ error: 'ids must be one comma-separated value' });
    // fromEntries defines own properties, so an ID like __proto__ stays a plain key.
    res.json(Object.fromEntries(ids.split(',').slice(0, 100).map(id => [id, getUserName(id)])));
});

// --- File Upload Routes ---

// 1. Init Upload
app.post('/api/upload/init', (req, res) => {
    const { filename, size, mime, hash } = req.body || {};
    const userId = req.userId;
    if (typeof filename !== 'string' || !filename.trim() || filename.length > 255 || !Number.isSafeInteger(size) || size < 0 || size > 25 * 1024 * 1024 || typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) {
        return res.status(400).json({ error: 'Invalid upload metadata (maximum 25 MB)' });
    }

    const activeUploads = Object.values(DB.uploads);
    const userUploads = activeUploads.filter(upload => upload.userId === userId);
    const userOutstandingBytes = userUploads.reduce((sum, upload) => sum + upload.totalSize, 0);
    const globalOutstandingBytes = activeUploads.reduce((sum, upload) => sum + upload.totalSize, 0);
    if (userUploads.length >= 3 || userOutstandingBytes + size > 50 * 1024 * 1024 ||
        activeUploads.length >= 100 || globalOutstandingBytes + size > 512 * 1024 * 1024) {
        return res.status(429).json({ error: 'Upload quota reached; complete or retry later' });
    }

    const uploadId = generateId('upload');
    const tempDir = path.join(TEMP_DIR, uploadId);

    if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir);

    DB.uploads[uploadId] = {
        id: uploadId,
        chunksReceived: [],
        totalSize: size,
        tempDir,
        hash,
        originalName: path.basename(filename).replace(/[\r\n\0]/g, '_'),
        mimeType: typeof mime === 'string' ? mime.slice(0, 128) : 'application/octet-stream',
        userId,
        totalChunks: Math.ceil(size / (1024 * 1024)),
        chunksWriting: new Set(),
        completing: false,
        createdAt: Date.now(),
        lastActivityAt: Date.now(),
        // Offered whether or not the content is stored, so a hash alone learns nothing from it.
        challenge: { nonce: crypto.randomBytes(32).toString('hex'), expiresAt: Date.now() + UPLOAD_PROOF_TTL_MS }
    };

    console.log('[UPLOAD] Initialized');
    const { nonce, expiresAt } = DB.uploads[uploadId].challenge;
    res.json({ uploadId, exists: false, proof: { nonce, expiresAt } });
});

function addFileRecord(fileId, session, storedPath) {
    const now = Date.now();
    DB.files[fileId] = {
        id: fileId, hash: session.hash, originalName: session.originalName,
        size: session.totalSize, mimeType: session.mimeType, path: storedPath,
        createdBy: session.userId, createdAt: now, expiresAt: now + FILE_RETENTION_MS
    };
}

// Instant upload: the caller proves it holds the whole file by hashing our nonce
// with it, and gets its own record over the stored bytes. One try per upload;
// anything else leaves the upload open for ordinary chunks. The limit bounds how
// often an account can make the server hash a stored file.
const proofLimit = createRateLimiter({ windowMs: 10 * 60_000, limit: 30, classify: req => ({ key: `proof:${req.userId}`, limit: 30 }) });
app.post('/api/upload/proof', proofLimit, (req, res) => {
    const { uploadId, proof } = req.body || {};
    if (typeof uploadId !== 'string') return res.status(400).json({ error: 'uploadId must be text' });
    const session = lookup(DB.uploads, uploadId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.userId !== req.userId) return res.status(403).json({ error: 'Upload access denied' });
    if (session.completing) return res.status(409).json({ error: 'Upload is already completing' });
    const challenge = session.challenge;
    delete session.challenge;
    const refuse = () => res.status(409).json({ error: 'Instant upload unavailable; upload the file' });
    if (!challenge || Date.now() >= challenge.expiresAt || typeof proof !== 'string' || !/^[a-f0-9]{64}$/i.test(proof)) return refuse();
    const stored = Object.values(DB.files).find(file => !file.missing && !file.expired && Date.now() < file.expiresAt &&
        sameContent(file, session.hash, session.totalSize) && storedBytesPresent(file));
    if (!stored) return refuse();
    let expected;
    try { expected = crypto.createHash('sha256').update(challenge.nonce).update(fs.readFileSync(stored.path)).digest(); }
    catch { return refuse(); }
    if (!crypto.timingSafeEqual(expected, Buffer.from(proof, 'hex'))) return refuse();

    const fileId = generateId('file');
    addFileRecord(fileId, session, stored.path);
    gate.defer(() => { try { fs.rmSync(session.tempDir, { recursive: true, force: true }); } catch {} });
    delete DB.uploads[uploadId];
    res.json({ fileId, success: true });
});

// 2. Chunk Upload
// The body is received to a .part file before the storage gate is taken; the
// route below, under the gate, only records it.
function chunkTarget(uploadId, chunkIndex, userId) {
    if (typeof uploadId !== 'string' || typeof chunkIndex !== 'string') return { status: 400, error: 'uploadId and chunkIndex must each be given once' };
    const session = lookup(DB.uploads, uploadId);
    if (!session) return { status: 404, error: 'Upload session not found' };
    if (session.userId !== userId) return { status: 403, error: 'Upload access denied' };
    if (session.completing) return { status: 409, error: 'Upload is completing' };
    if (!/^\d{1,5}$/.test(chunkIndex) || Number(chunkIndex) >= session.totalChunks) return { status: 400, error: 'Invalid chunk index' };
    const index = Number(chunkIndex);
    const expectedBytes = index === session.totalChunks - 1 ? session.totalSize - index * 1024 * 1024 : 1024 * 1024;
    return { session, index, expectedBytes };
}

function receiveChunk(req, res, next) {
    // Read-only checks. Anything that fails is left for requireAuth and the route
    // to answer under the gate; the body is then never stored.
    const login = findSession(DB.sessions, bearer(req));
    const user = login && login.expiresAt > Date.now() && findUserById(login.userId);
    if (!user || sftp.expired(user, ACCOUNT_INACTIVITY_MS)) return next();
    const { uploadId, chunkIndex } = req.query;
    const { session, index, expectedBytes } = chunkTarget(uploadId, chunkIndex, login.userId);
    const contentLength = req.get('content-length');
    if (!session || (contentLength && Number(contentLength) !== expectedBytes) ||
        session.chunksReceived.includes(index) || session.chunksWriting.has(index)) return next();

    const partPath = path.join(session.tempDir, `chunk_${index}.part`);
    let chunkBytes = 0, released = false;
    session.chunksWriting.add(index);
    const release = () => {
        if (released) return; released = true;
        session.chunksWriting.delete(index);
        lookup(DB.uploads, uploadId)?.chunksWriting.delete(index);
        try { fs.rmSync(partPath, { force: true }); } catch {}
    };
    const limiter = new Transform({ transform(chunk, encoding, callback) {
        chunkBytes += chunk.length;
        if (chunkBytes > 1024 * 1024 || chunkBytes > expectedBytes) return callback(new Error('Chunk exceeds expected size'));
        session.lastActivityAt = Date.now();
        callback(null, chunk);
    },
    flush(callback) {
        callback(chunkBytes === expectedBytes ? undefined : new Error('Chunk size does not match expected size'));
    }});
    pipeline(req, limiter, fs.createWriteStream(partPath), (err) => {
        if (err) {
            release();
            if (!res.destroyed) res.status(400).json({ error: 'Invalid chunk body' });
            return;
        }
        req.chunk = { partPath, release };
        res.once('close', release);
        if (res.destroyed) return release();
        next();
    });
}

app.post('/api/upload/chunk', (req, res) => {
    const { uploadId, chunkIndex } = req.query;
    const { session: uploadSession, index, expectedBytes, status, error } = chunkTarget(uploadId, chunkIndex, req.userId);
    if (!uploadSession) { req.resume(); return res.status(status).json({ error }); }
    const contentLength = req.get('content-length');
    if (contentLength && Number(contentLength) !== expectedBytes) {
        req.resume();
        return res.status(400).json({ error: 'Chunk size does not match expected size' });
    }
    if (uploadSession.chunksReceived.includes(index) || (!req.chunk && uploadSession.chunksWriting.has(index))) {
        req.resume();
        return res.status(409).json({ error: 'Chunk already received' });
    }
    if (!req.chunk) { req.resume(); return res.status(409).json({ error: 'Chunk was not accepted; retry it' }); }
    fs.renameSync(req.chunk.partPath, path.join(uploadSession.tempDir, `chunk_${index}`));
    req.chunk.release();
    uploadSession.chunksReceived.push(index);
    uploadSession.lastActivityAt = Date.now();
    res.json({ success: true });
});

// 3. Complete Upload
app.post('/api/upload/complete', async (req, res) => {
    const { uploadId } = req.body || {};
    if (typeof uploadId !== 'string') return res.status(400).json({ error: 'uploadId must be text' });
    const session = lookup(DB.uploads, uploadId);

    if (!session) return res.status(404).json({ error: "Session not found" });
    if (session.userId !== req.userId) return res.status(403).json({ error: 'Upload access denied' });
    if (session.completing) return res.status(409).json({ error: 'Upload is already completing' });
    if (session.chunksWriting.size || session.chunksReceived.length !== session.totalChunks ||
        Array.from({ length: session.totalChunks }, (_, i) => i).some(i => !session.chunksReceived.includes(i))) {
        return res.status(400).json({ error: 'Upload is missing one or more chunks' });
    }
    session.completing = true;

    const fileId = generateId('file');
    const finalPath = path.join(UPLOAD_DIR, fileId + path.extname(session.originalName));
    try {
        const chunks = [];
        const digest = crypto.createHash('sha256');
        let totalBytes = 0;
        for (let i = 0; i < session.totalChunks; i++) {
            const data = fs.readFileSync(path.join(session.tempDir, `chunk_${i}`));
            chunks.push(data);
            digest.update(data);
            totalBytes += data.length;
        }
        if (totalBytes !== session.totalSize || digest.digest('hex') !== session.hash.toLowerCase()) {
            throw new Error('Upload size or checksum mismatch');
        }
        // Store identical content once, after checking the stored copy is intact.
        const stored = Object.values(DB.files).find(file => sameContent(file, session.hash, totalBytes) &&
            storedBytesPresent(file) && sha256File(file.path) === session.hash.toLowerCase());
        if (!stored) {
            fs.writeFileSync(finalPath, Buffer.concat(chunks, totalBytes), { flag: 'wx', mode: 0o600 });
            syncFile(finalPath); syncFile(UPLOAD_DIR);
        }
        addFileRecord(fileId, session, stored ? stored.path : finalPath);
        gate.defer(() => { try { fs.rmSync(session.tempDir, { recursive: true, force: true }); } catch {} });
        delete DB.uploads[uploadId];
        res.json({ fileId, success: true });
    } catch (err) {
        session.completing = false;
        if (err.message === 'Upload size or checksum mismatch') {
            fs.rmSync(session.tempDir, { recursive: true, force: true });
            delete DB.uploads[uploadId];
            return res.status(400).json({ error: 'Upload verification failed; please restart the upload' });
        }
        console.error('[UPLOAD] Completion failed');
        res.status(500).json({ error: 'Upload could not be completed' });
    }
});

function userCanAccessFile(userId, fileId) {
    return canAccessFile(DB, userId, fileId);
}

// A player URL for one audio/video file, valid for a few minutes.
app.post('/api/files/:fileId/ticket', (req, res) => {
    const { fileId } = req.params;
    const file = lookup(DB.files, fileId);
    if (!file) return res.status(404).json({ error: 'File not found' });
    if (!userCanAccessFile(req.userId, fileId)) return res.status(403).json({ error: 'File access denied' });
    if (file.expired || file.missing || Date.now() >= file.expiresAt) return res.status(410).json({ error: 'File unavailable' });
    if (!streamType(file.originalName)) return res.status(415).json({ error: 'This file cannot be streamed' });
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const ticket = mediaTickets.issue(token, req.userId, fileId);
    res.set('Cache-Control', 'no-store').json({
        url: `/api/media/${encodeURIComponent(fileId)}?ticket=${ticket.value}`, expiresAt: ticket.expiresAt,
    });
});

// Header values are ASCII: an ASCII fallback, then the real name per RFC 5987.
function attachmentDisposition(originalName) {
    // toWellFormed: a lone surrogate would make encodeURIComponent throw.
    const name = path.basename(String(originalName)).toWellFormed();
    const fallback = name.replace(/[^\x20-\x7e]|["\\]/gu, '_');
    const encoded = encodeURIComponent(name).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

// 4. Get File
app.get('/api/files/:fileId', (req, res) => {
    const { fileId } = req.params;
    const file = lookup(DB.files, fileId);

    if (!file) return res.status(404).json({ error: "File not found" });

    if (!userCanAccessFile(req.userId, fileId)) return res.status(403).json({ error: 'File access denied' });

    if (file.expired || Date.now() >= file.expiresAt) return res.status(410).json({ error: 'File expired' });

    if (file.missing) return res.status(410).json({error: 'File unavailable'});
    try { safePath(DATA_DIR, path.relative(DATA_DIR, file.path)); if (!fs.lstatSync(file.path).isFile()) throw new Error('Not a regular file'); }
    catch (error) {
        if (error.code !== 'ENOENT') return res.status(503).json({error:'File temporarily unavailable'});
        file.missing = true; file.missingAt = Date.now();
        return res.status(410).json({error:'Physical file missing'});
    }

    // Built first: nothing below may throw once the file is marked as downloading.
    const disposition = attachmentDisposition(file.originalName);
    if (res.destroyed) return res.end();
    DOWNLOADS_IN_PROGRESS.add(fileId);
    const stream = fs.createReadStream(file.path);
    stream.once('close', () => DOWNLOADS_IN_PROGRESS.delete(fileId));
    // pipe() leaves the source open when the client goes away.
    res.once('close', () => stream.destroy());
    stream.once('error', () => {
        DOWNLOADS_IN_PROGRESS.delete(fileId);
        console.error('[FILES] Download stream failed');
        if (!res.headersSent) res.status(500).json({ error: 'Download unavailable' });
        else res.destroy();
    });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', disposition);
    stream.pipe(res);
});


// Get Messages
app.get('/api/messages', (req, res) => {
    const { targetId, targetType } = req.query;
    const userId = req.userId;

    let msgs;
    if (targetType === 'private') {
        if (!userId) return res.status(400).json({ error: "Missing userId for private messages" });
        // Bidirectional filter: (A->B or B->A)
        msgs = DB.messages.filter(m =>
            m.targetType === 'private' && (
                (m.senderId === userId && m.targetId === targetId) ||
                (m.senderId === targetId && m.targetId === userId)
            ) && canSeeMessage(DB, userId, m)
        );
    } else {
        if (targetType === 'group' && !DB.groups.some(g => g.id === targetId && g.members.includes(userId))) {
            return res.status(403).json({ error: 'Group membership required' });
        }
        if (targetType !== 'group' && targetType !== 'public') return res.status(400).json({ error: 'Invalid target type' });
        // Public or Group
        msgs = DB.messages.filter(m => m.targetId === targetId && m.targetType === targetType);
    }

    // Enhance messages with file info if needed, or just send fileId. 
    // Frontend can fetch file metadata if needed, but for now we just send what we have.
    // If we want to show filename in chat without fetching, we might settle for fileId 
    // and let frontend fetch /files/:id (which downloads) OR add a /api/files/:id/meta endpoint?
    // For simplicity, let's inject a little metadata if fileId exists.
    const enrichedMsgs = msgs.map(m => {
        if (m.fileId && DB.files[m.fileId]) {
            return {
                ...m,
                fileMissing: !!DB.files[m.fileId].missing,
                fileName: DB.files[m.fileId].missing ? '已失效' : (DB.files[m.fileId].expired || Date.now() >= DB.files[m.fileId].expiresAt) ? '已過期' : DB.files[m.fileId].originalName,
                fileSize: DB.files[m.fileId].size,
                fileExpired: DB.files[m.fileId].expired || Date.now() >= DB.files[m.fileId].expiresAt
            };
        }
        return m;
    });

    res.json(enrichedMsgs);
});


// Call inside a storage transaction: delivery happens after commit.
function publishMessage(message, { toSelf = false, pendingOnly = false } = {}) {
    // Do not log conversation identities or contents.
    // Inject file meta for broadcast
    if (message.fileId && DB.files[message.fileId]) {
        message.fileName = DB.files[message.fileId].originalName;
        message.fileSize = DB.files[message.fileId].size;
        message.fileExpired = false;
    }
    if (message.targetType === 'public') io.emit('message:new', message);
    else if (message.targetType === 'group') io.to(`group:${message.targetId}`).emit('message:new', message);
    // One emit for a self message, so no tab receives it twice.
    else if (toSelf || pendingOnly) io.to(`user:${message.senderId}`).emit('message:new', message);
    else {
        io.to(`user:${message.senderId}`).emit('message:new', message);
        io.to(`user:${message.targetId}`).emit('message:new', message);
    }
}

// The assistant's replies: the same durable write as a user's message.
async function postBotMessage(targetType, targetId, content, saved, { command = false } = {}) {
    await gate.run(() => {
        const botId = agents.bot?.userId;
        if (!botId) return;
        if (targetType === 'private' && !findUserById(targetId)) return;
        if (targetType === 'group' && !DB.groups.some(group => group.id === targetId && group.members.includes(botId))) return;
        const message = { senderId: botId, targetId, targetType, content, fileId: null, id: generateId('msg'), timestamp: Date.now(),
            // Set only here: clients never embed anything from these.
            bot: true, ...(command ? { command: true } : {}) };
        DB.messages.push(message);
        publishMessage(message);
        if (saved) gate.defer(() => saved(message));
    });
}

// --- Socket.io ---
io.use((socket, next) => {
  gate.run(() => {
    const proceed = next; next = error => gate.defer(() => proceed(error));
    const origin = socket.handshake.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return next(new Error('Origin not allowed'));
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const session = findSession(DB.sessions, token);
    if (!session || session.expiresAt <= Date.now()) return next(new Error('Authentication required'));
    const user = findUserById(session.userId);
    if (!user || sftp.expired(user, ACCOUNT_INACTIVITY_MS)) {
        if (user) { try { deleteAccount(user.userId, 'inactive'); } catch {} }
        return next(new Error('Authentication required'));
    }
    user.lastActivityAt = Date.now();
    socket.userId = session.userId;
    socket.authToken = token;
    next();
  }).catch(() => next(new Error('Storage unavailable')));
});

io.on('connection', (socket) => {
    console.log('User connected');
    const activeSession = findSession(DB.sessions, socket.authToken);
    // Signed out between the handshake and this event.
    if (!activeSession) return socket.disconnect(true);
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, activeSession.expiresAt - Date.now()));
    expiryTimer.unref?.();
    socket.join(`user:${socket.userId}`);
    DB.groups.filter(g => g.members.includes(socket.userId)).forEach(g => socket.join(`group:${g.id}`));
    socket.messageRate = { count: 0, resetAt: Date.now() + 60_000 };

    socket.on('message:send', (msg, acknowledge) => {
      gate.run(() => {
        const ack = value => gate.defer(() => { if (typeof acknowledge === 'function') acknowledge(value); });
        const activeSession = findSession(DB.sessions, socket.authToken);
        if (!activeSession || activeSession.expiresAt <= Date.now()) {
            socket.disconnect(true);
            ack({ ok: false, error: 'Session expired' });
            return;
        }
        // Check the deadline before counting this as activity. Acknowledge first:
        // account deletion queues the disconnect, and effects run in order.
        const sender = findUserById(socket.userId);
        if (!sender || sftp.expired(sender, ACCOUNT_INACTIVITY_MS)) {
            ack({ ok: false, error: 'Account deactivated' });
            if (sender) deleteAccount(sender.userId, 'inactive');
            gate.defer(() => socket.disconnect(true));
            return;
        }
        sender.lastActivityAt = Date.now();
        purgeInactiveUsers();
        if (socket.messageRate.resetAt <= Date.now()) socket.messageRate = { count: 0, resetAt: Date.now() + 60_000 };
        if (++socket.messageRate.count > 60) { ack({ ok: false, error: 'Rate limit exceeded' }); return; }
        // msg: { senderId, targetType, targetId, content, fileId }
        if (!msg || msg.senderId !== socket.userId || typeof msg.targetId !== 'string' || msg.targetId.length > 128 ||
            typeof msg.content !== 'string' || msg.content.length > 5000 ||
            (msg.fileId && typeof msg.fileId !== 'string')) { ack({ ok: false, error: 'Invalid message' }); return; }
        if (!['public', 'group', 'private'].includes(msg.targetType)) { ack({ ok: false, error: 'Invalid target type' }); return; }
        if (msg.targetType === 'public' && msg.targetId !== 'public') { ack({ ok: false, error: 'Invalid target' }); return; }
        if (msg.targetType === 'group' && !DB.groups.some(g => g.id === msg.targetId && g.members.includes(socket.userId))) { ack({ ok: false, error: 'Group membership required' }); return; }
        // A private chat with oneself is the saved-messages chat: no DM request, relation or limit.
        const toSelf = msg.targetType === 'private' && msg.targetId === socket.userId;
        if (msg.targetType === 'private' && !findActiveUserById(msg.targetId)) { ack({ ok: false, error: 'Recipient account is unavailable' }); return; }
        const attached = msg.fileId ? lookup(DB.files, msg.fileId) : null;
        if (msg.fileId && (!attached || attached.missing || attached.expired || Date.now() >= attached.expiresAt)) { ack({ ok: false, error: 'File expired or unavailable' }); return; }
        const fullMsg = {
            senderId: socket.userId,
            targetId: msg.targetId,
            targetType: msg.targetType,
            content: msg.content,
            fileId: msg.fileId || null,
            id: generateId('msg'),
            timestamp: Date.now()
        };

        // If fileId is present, ensure it's valid?
        if (msg.fileId && !userCanAccessFile(socket.userId, msg.fileId)) { ack({ ok: false, error: 'File access denied' }); return; }

        let relation;
        let isFirstRequestMessage = false;
        // The assistant takes messages without a friend request or pending limit.
        if (msg.targetType === 'private' && !toSelf && !agents.isBot(msg.targetId)) {
            const key = relationKey(socket.userId, msg.targetId);
            relation = DB.dmRelations[key];
            if (relation?.status === 'rejected') { ack({ ok: false, error: DM_FAILURE_TEXT, code: 'friend_request_not_accepted' }); return; }
            if (relation?.status === 'pending') {
                if (relation.requesterId !== socket.userId) { ack({ ok: false, error: DM_FAILURE_TEXT, code: 'friend_request_not_accepted' }); return; }
                const pendingCount = DB.messages.filter(message => message.targetType === 'private' &&
                    message.senderId === relation.requesterId && message.targetId === relation.recipientId &&
                    message.id !== relation.requestMessageId).length;
                if (pendingCount >= DM_PENDING_LIMIT) { ack({ ok: false, error: DM_FAILURE_TEXT, code: 'friend_request_not_accepted' }); return; }
            } else if (!relation) {
                relation = { requesterId: socket.userId, recipientId: msg.targetId, status: 'pending', createdAt: Date.now(), requestMessageId: null };
                DB.dmRelations[key] = relation;
                isFirstRequestMessage = true;
            }
        }

        DB.messages.push(fullMsg);
        if (isFirstRequestMessage) relation.requestMessageId = fullMsg.id;

        publishMessage(fullMsg, { toSelf, pendingOnly: relation?.status === 'pending' && !isFirstRequestMessage });
        // After commit; the answer is written later through the same durable path.
        gate.defer(() => agents.bot?.onMessage(fullMsg));
        ack({ ok: true, messageId: fullMsg.id, pending: relation?.status === 'pending' && !isFirstRequestMessage });
      }).catch(() => { if (typeof acknowledge === 'function') acknowledge({ok:false,error:'Storage unavailable; message not acknowledged'}); });
    });

    socket.on('disconnect', () => {
        clearTimeout(expiryTimer);
        console.log('User disconnected');
    });
});

// --- Error Handling ---
app.use((err, req, res, next) => {
    if (err.message === 'Origin not allowed') return res.status(403).json({ error: 'Origin not allowed' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    const errorMsg = '[SERVER] Unhandled request error\n';
    console.error('[SERVER] Unhandled request error');
    req.errorName = err?.name;
    try {
        fs.appendFileSync(path.join(__dirname, 'server_error.log'), errorMsg, { mode: 0o600 });
    } catch (e) { /* ignore log write error */ }

    if (res.headersSent) return res.destroy();
    res.status(500).json({ error: "Internal Server Error" });
});

const PORT = config.port;
const HOST = config.host;
server.listen(PORT, HOST, () => {
    console.log(`Server running on port ${PORT}`);
});
