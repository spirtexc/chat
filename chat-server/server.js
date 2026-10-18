const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { pipeline, Transform } = require('stream');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const configuredOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173')
    .split(',').map(origin => origin.trim()).filter(Boolean);
for (const origin of configuredOrigins) {
    let parsed;
    try { parsed = new URL(origin); } catch { throw new Error(`Invalid CORS origin: ${origin}`); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
        throw new Error(`CORS_ORIGINS entries must be exact HTTP(S) origins: ${origin}`);
    }
}
const allowedOrigins = new Set(configuredOrigins);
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

app.use(cors({ origin: checkOrigin, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type', 'Authorization'] }));

function createRateLimiter({ windowMs, limit, onLimit }) {
    const buckets = new Map();
    let calls = 0;
    return (req, res, next) => {
        const now = Date.now();
        const key = req.ip || req.socket.remoteAddress || 'unknown';
        let bucket = buckets.get(key);
        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + windowMs };
            buckets.set(key, bucket);
        }
        bucket.count += 1;
        if (++calls % 256 === 0) {
            for (const [ip, entry] of buckets) if (entry.resetAt <= now) buckets.delete(ip);
        }
        res.setHeader('RateLimit-Limit', String(limit));
        res.setHeader('RateLimit-Remaining', String(Math.max(0, limit - bucket.count)));
        res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
        if (bucket.count > limit) {
            res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
            onLimit?.();
            return res.status(429).json({ error: 'Too many requests; try again later' });
        }
        next();
    };
}

app.use('/api', createRateLimiter({ windowMs: 60_000, limit: 300 }));
app.use(express.json({ limit: '32kb' }));

// --- Storage Setup ---
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const TEMP_DIR = path.join(__dirname, 'temp_uploads');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR);

// --- In-Memory Database ---
const DB = {
    users: Object.create(null), // { username: { userId, username, passwordHash, lastLogin, registerDate } }
    messages: [], // Array of message objects
    groups: [], // Array of group objects
    files: Object.create(null), // { fileId: { id, hash, originalName, size, mimeType, path, createdBy, createdAt } }
    uploads: Object.create(null), // uploadId -> upload metadata
    sessions: Object.create(null), // bearer token -> { userId, expiresAt }
};

// --- Utils ---
const generateId = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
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

function requireAuth(req, res, next) {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const session = DB.sessions[token];
    if (!session || session.expiresAt <= Date.now()) {
        if (session) delete DB.sessions[token];
        return res.status(401).json({ error: 'Authentication required' });
    }
    req.userId = session.userId;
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
const uploadCleanupTimer = setInterval(cleanupStaleUploads, UPLOAD_CLEANUP_INTERVAL_MS);
uploadCleanupTimer.unref?.();

// --- API Endpoints ---

// Login / Auto-Register
app.post('/api/login', createRateLimiter({
    windowMs: 15 * 60_000,
    limit: 10,
    onLimit: () => console.warn('[AUTH] Login rejected (429): rate limit exceeded')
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
        let user = DB.users[username];

        if (user) {
            // Expiry ends sessions, never frees the username for account takeover.
            if (!passwordMatches(user.passwordHash, password)) {
                console.warn('[AUTH] Login rejected (401): invalid password');
                return res.status(401).json({ error: "Invalid password" });
            }
            user.passwordHash = hashPassword(password);
            user.lastLogin = now;
        } else {
            if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username) || password.length < 8) {
                console.warn('[AUTH] Login rejected (400): new-account credentials invalid');
                return res.status(400).json({ error: 'New accounts need a 3–32 character username and password of at least 8 characters' });
            }
            // New User
            user = createNewUser(username, password);
        }

        DB.users[username] = user;
        const token = crypto.randomBytes(32).toString('hex');
        DB.sessions[token] = { userId: user.userId, expiresAt: now + EXPIRY_MS };
        const sessionExpiryTimer = setTimeout(() => {
            delete DB.sessions[token];
            for (const socket of io.sockets.sockets.values()) {
                if (socket.authToken === token) socket.disconnect(true);
            }
        }, EXPIRY_MS);
        sessionExpiryTimer.unref?.();
        res.json({
            userId: user.userId,
            username: user.username,
            loginTime: user.lastLogin,
            token,
            expiresAt: now + EXPIRY_MS
        });
    } catch (err) {
        console.error('[AUTH] Login failed (500):', err instanceof Error ? err.message : 'unknown error');
        res.status(500).json({ error: "Internal Server Error during login" });
    }
});

// Every API other than login requires a server-issued bearer token.
app.use('/api', requireAuth);

app.post('/api/logout', (req, res) => {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    delete DB.sessions[token];
    for (const socket of io.sockets.sockets.values()) {
        if (socket.authToken === token) socket.disconnect(true);
    }
    res.status(204).end();
});

function createNewUser(username, password) {
    return {
        userId: generateId('user'),
        username,
        passwordHash: hashPassword(password),
        registerDate: Date.now(),
        lastLogin: Date.now()
    };
}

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
    return user ? user.username : userId;
}

app.post('/api/groups', (req, res) => {
    const { name } = req.body;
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

    console.log(`[CHAT] Group created: ${newGroup.id} by ${creatorId}`);

    // Notify creator (and potentially others if we had widespread broadcasting)
    io.to(`user:${creatorId}`).emit('chat:update', { type: 'group_created', group: newGroup });

    res.json(newGroup);
});

app.post('/api/groups/:id/members', (req, res) => {
    const { id } = req.params;
    const { inputId } = req.body; // inputId could be username or #userId

    if (!inputId) return res.status(400).json({ error: "Missing inputId" });

    const group = DB.groups.find(g => g.id === id);
    if (!group) return res.status(404).json({ error: "Group not found" });
    if (!group.members.includes(req.userId)) return res.status(403).json({ error: 'Group membership required' });

    let targetUser;
    if (inputId.startsWith('#')) {
        const actualId = inputId.substring(1);
        targetUser = Object.values(DB.users).find(u => u.userId === actualId);
    } else {
        targetUser = DB.users[inputId];
    }

    if (!targetUser) {
        console.log('[AUTH] Member add failed: target user not found');
        return res.status(404).json({ error: "User not found" });
    }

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
    if (!identifier || !identifier.trim()) return res.status(400).json({ error: "Missing identifier" });

    identifier = identifier.trim();
    let user;

    if (identifier.startsWith('#')) {
        // Explicit ID search
        const actualId = identifier.substring(1);
        user = Object.values(DB.users).find(u => u.userId === actualId);
    } else {
        // Username search
        user = DB.users[identifier];
    }

    if (!user) {
        return res.status(404).json({ error: "User not found" });
    }

    res.json({
        userId: user.userId,
        username: user.username
    });
});

app.get('/api/users/names', (req, res) => {
    // Helper to resolve specific IDs
    // The frontend sends ?ids=id1,id2
    const ids = (req.query.ids || '').split(',').slice(0, 100);
    const map = {};
    ids.forEach(id => {
        map[id] = getUserName(id);
    });
    res.json(map);
});

// --- File Upload Routes ---

// 1. Init Upload
app.post('/api/upload/init', (req, res) => {
    const { filename, size, mime, hash } = req.body;
    const userId = req.userId;
    if (typeof filename !== 'string' || !filename.trim() || filename.length > 255 || !Number.isSafeInteger(size) || size < 0 || size > 25 * 1024 * 1024 || !/^[a-f0-9]{64}$/i.test(hash || '')) {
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

    // De-duplication check
    const existingFile = Object.values(DB.files).find(f => f.hash === hash && f.size === size);
    if (existingFile && userCanAccessFile(userId, existingFile.id)) {
        console.log(`[UPLOAD] Deduplication match: ${existingFile.id}`);
        return res.json({ fileId: existingFile.id, exists: true });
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
        lastActivityAt: Date.now()
    };

    console.log(`[UPLOAD] Init: ${size} bytes -> ID: ${uploadId}`);
    res.json({ uploadId, exists: false });
});

// 2. Chunk Upload
app.post('/api/upload/chunk', (req, res) => {
    const { uploadId, chunkIndex } = req.query;
    const uploadSession = DB.uploads[uploadId];

    if (!uploadSession) return res.status(404).json({ error: "Upload session not found" });
    if (uploadSession.userId !== req.userId) return res.status(403).json({ error: 'Upload access denied' });
    if (uploadSession.completing) return res.status(409).json({ error: 'Upload is completing' });
    if (!/^\d{1,5}$/.test(String(chunkIndex)) || Number(chunkIndex) >= uploadSession.totalChunks) return res.status(400).json({ error: 'Invalid chunk index' });
    const index = Number(chunkIndex);
    const expectedBytes = index === uploadSession.totalChunks - 1
        ? uploadSession.totalSize - index * 1024 * 1024
        : 1024 * 1024;
    const contentLength = req.get('content-length');
    if (contentLength && Number(contentLength) !== expectedBytes) {
        req.resume();
        return res.status(400).json({ error: 'Chunk size does not match expected size' });
    }
    if (uploadSession.chunksReceived.includes(index) || uploadSession.chunksWriting.has(index)) {
        return res.status(409).json({ error: 'Chunk already received' });
    }

    const chunkPath = path.join(uploadSession.tempDir, `chunk_${index}`);
    const writeStream = fs.createWriteStream(chunkPath);
    let chunkBytes = 0;
    uploadSession.chunksWriting.add(index);
    const limiter = new Transform({ transform(chunk, encoding, callback) {
        chunkBytes += chunk.length;
        if (chunkBytes > 1024 * 1024 || chunkBytes > expectedBytes) return callback(new Error('Chunk exceeds expected size'));
        uploadSession.lastActivityAt = Date.now();
        callback(null, chunk);
    },
    flush(callback) {
        callback(chunkBytes === expectedBytes ? undefined : new Error('Chunk size does not match expected size'));
    }});
    pipeline(req, limiter, writeStream, (err) => {
        uploadSession.chunksWriting.delete(index);
        // Cleanup must never make an in-flight request appear successful after
        // its upload session has disappeared (for example after shutdown logic).
        if (DB.uploads[uploadId] !== uploadSession) {
            if (!res.destroyed) res.status(404).json({ error: 'Upload session not found' });
            return;
        }
        if (err) {
            try { fs.rmSync(chunkPath, { force: true }); } catch {}
            if (!res.destroyed) res.status(400).json({ error: 'Invalid chunk body' });
            return;
        }
        uploadSession.chunksReceived.push(index);
        uploadSession.lastActivityAt = Date.now();
        res.json({ success: true });
    });
});

// 3. Complete Upload
app.post('/api/upload/complete', async (req, res) => {
    const { uploadId } = req.body;
    const session = DB.uploads[uploadId];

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
        fs.writeFileSync(finalPath, Buffer.concat(chunks, totalBytes), { flag: 'wx' });
        DB.files[fileId] = {
            id: fileId, hash: session.hash, originalName: session.originalName,
            size: totalBytes, mimeType: session.mimeType, path: finalPath,
            createdBy: session.userId, createdAt: Date.now()
        };
        fs.rmSync(session.tempDir, { recursive: true, force: true });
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
    const file = DB.files[fileId];
    if (!file) return false;
    return file.createdBy === userId || DB.messages.some(m => m.fileId === fileId && (
        m.targetType === 'public' ||
        (m.targetType === 'private' && (m.senderId === userId || m.targetId === userId)) ||
        (m.targetType === 'group' && DB.groups.some(g => g.id === m.targetId && g.members.includes(userId)))
    ));
}

// 4. Get File
app.get('/api/files/:fileId', (req, res) => {
    const { fileId } = req.params;
    const file = DB.files[fileId];

    if (!file) return res.status(404).json({ error: "File not found" });

    if (!userCanAccessFile(req.userId, fileId)) return res.status(403).json({ error: 'File access denied' });

    if (!fs.existsSync(file.path)) {
        return res.status(404).json({ error: "Physical file missing" });
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file.originalName).replace(/["\\\r\n]/g, '_')}"`);
    fs.createReadStream(file.path).pipe(res);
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
            )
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
                fileName: DB.files[m.fileId].originalName,
                fileSize: DB.files[m.fileId].size
            };
        }
        return m;
    });

    res.json(enrichedMsgs);
});


// --- Socket.io ---
io.use((socket, next) => {
    const origin = socket.handshake.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return next(new Error('Origin not allowed'));
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const session = token && DB.sessions[token];
    if (!session || session.expiresAt <= Date.now()) return next(new Error('Authentication required'));
    socket.userId = session.userId;
    socket.authToken = token;
    next();
});

io.on('connection', (socket) => {
    console.log('User connected:', socket.id);
    const activeSession = DB.sessions[socket.authToken];
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, activeSession.expiresAt - Date.now()));
    expiryTimer.unref?.();
    socket.join(`user:${socket.userId}`);
    DB.groups.filter(g => g.members.includes(socket.userId)).forEach(g => socket.join(`group:${g.id}`));
    socket.messageRate = { count: 0, resetAt: Date.now() + 60_000 };

    socket.on('message:send', (msg) => {
        const activeSession = DB.sessions[socket.authToken];
        if (!activeSession || activeSession.expiresAt <= Date.now()) {
            socket.disconnect(true);
            return;
        }
        if (socket.messageRate.resetAt <= Date.now()) socket.messageRate = { count: 0, resetAt: Date.now() + 60_000 };
        if (++socket.messageRate.count > 60) return;
        // msg: { senderId, targetType, targetId, content, fileId }
        if (!msg || msg.senderId !== socket.userId || typeof msg.targetId !== 'string' || msg.targetId.length > 128 ||
            typeof msg.content !== 'string' || msg.content.length > 5000) return;
        if (!['public', 'group', 'private'].includes(msg.targetType)) return;
        if (msg.targetType === 'public' && msg.targetId !== 'public') return;
        if (msg.targetType === 'group' && !DB.groups.some(g => g.id === msg.targetId && g.members.includes(socket.userId))) return;
        if (msg.targetType === 'private' && !Object.values(DB.users).some(u => u.userId === msg.targetId)) return;
        if (msg.fileId && !DB.files[msg.fileId]) return;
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
        if (msg.fileId && !userCanAccessFile(socket.userId, msg.fileId)) return;

        DB.messages.push(fullMsg);

        console.log(`[MSG] ${socket.userId} -> ${msg.targetType}:${msg.targetId}`);

        // Inject file meta for broadcast
        if (fullMsg.fileId && DB.files[fullMsg.fileId]) {
            fullMsg.fileName = DB.files[fullMsg.fileId].originalName;
            fullMsg.fileSize = DB.files[fullMsg.fileId].size;
        }

        if (msg.targetType === 'public') io.emit('message:new', fullMsg);
        else if (msg.targetType === 'group') io.to(`group:${msg.targetId}`).emit('message:new', fullMsg);
        else {
            io.to(`user:${socket.userId}`).emit('message:new', fullMsg);
            io.to(`user:${msg.targetId}`).emit('message:new', fullMsg);
        }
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
    try {
        fs.appendFileSync(path.join(__dirname, 'server_error.log'), errorMsg);
    } catch (e) { /* ignore log write error */ }

    res.status(500).json({ error: "Internal Server Error" });
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
    console.log(`Server running on port ${PORT}`);
});
