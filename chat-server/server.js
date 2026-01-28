const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: (origin, callback) => callback(null, true), // Allow all origins for dev tunnels
        methods: ["GET", "POST"]
    }
});

app.use(cors({ origin: true }));
app.use(express.json());

// --- Storage Setup ---
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const TEMP_DIR = path.join(__dirname, 'temp_uploads');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR);

// --- In-Memory Database ---
const DB = {
    users: {}, // { username: { userId, username, passwordHash, lastLogin, registerDate } }
    messages: [], // Array of message objects
    groups: [], // Array of group objects
    files: {}, // { fileId: { id, hash, originalName, size, mimeType, path, createdBy, createdAt } }
    uploads: {}, // { uploadId: { id, fileId, chunksReceived, totalSize, tempPath, hash, originalName, mimeType } }
};

// --- Utils ---
const generateId = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
const hashPassword = (pwd) => Buffer.from(pwd).toString('base64');
const EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

// --- API Endpoints ---

// Login / Auto-Register
app.post('/api/login', (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) return res.status(400).json({ error: "Missing credentials" });

    const now = Date.now();
    let user = DB.users[username];

    if (user) {
        // Check Expiration
        if (now - user.lastLogin > EXPIRY_MS) {
            // Expired: Create NEW account (new userId)
            user = createNewUser(username, password);
        } else {
            // Check Password
            if (user.passwordHash !== hashPassword(password)) {
                return res.status(401).json({ error: "Invalid password" });
            }
            user.lastLogin = now;
        }
    } else {
        // New User
        user = createNewUser(username, password);
    }

    DB.users[username] = user;
    console.log(`[AUTH] User "${username}" logged in (ID: ${user.userId})`);
    res.json({
        userId: user.userId,
        username: user.username,
        loginTime: user.lastLogin
    });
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
    const userId = req.query.userId;
    if (!userId) return res.status(400).json({ error: "Missing userId" });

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
    const { name, creatorId } = req.body;
    const newGroup = {
        id: generateId('group'),
        name,
        members: [creatorId],
        type: 'group'
    };
    DB.groups.push(newGroup);

    console.log(`[CHAT] Group created: "${name}" (ID: ${newGroup.id}) by User: ${creatorId}`);

    // Notify creator (and potentially others if we had widespread broadcasting)
    io.emit('chat:update', { type: 'group_created', group: newGroup });

    res.json(newGroup);
});

app.post('/api/groups/:id/members', (req, res) => {
    const { id } = req.params;
    const { inputId } = req.body; // inputId could be username or #userId

    if (!inputId) return res.status(400).json({ error: "Missing inputId" });

    const group = DB.groups.find(g => g.id === id);
    if (!group) return res.status(404).json({ error: "Group not found" });

    let targetUser;
    if (inputId.startsWith('#')) {
        const actualId = inputId.substring(1);
        targetUser = Object.values(DB.users).find(u => u.userId === actualId);
    } else {
        targetUser = DB.users[inputId];
    }

    if (!targetUser) {
        console.log(`[AUTH] Member add failed: user "${inputId}" not found`);
        return res.status(404).json({ error: "User not found" });
    }

    const userId = targetUser.userId;
    if (!group.members.includes(userId)) {
        group.members.push(userId);
        io.emit('chat:update', { type: 'member_added', groupId: id, userId });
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
    const ids = (req.query.ids || '').split(',');
    const map = {};
    ids.forEach(id => {
        map[id] = getUserName(id);
    });
    res.json(map);
});

// --- File Upload Routes ---

// 1. Init Upload
app.post('/api/upload/init', (req, res) => {
    const { filename, size, mime, hash, userId } = req.body;

    // De-duplication check
    const existingFile = Object.values(DB.files).find(f => f.hash === hash && f.size === size);
    if (existingFile) {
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
        originalName: filename,
        mimeType: mime,
        userId
    };

    console.log(`[UPLOAD] Init: ${filename} (${size} bytes) -> ID: ${uploadId}`);
    res.json({ uploadId, exists: false });
});

// 2. Chunk Upload
app.post('/api/upload/chunk', (req, res) => {
    const { uploadId, chunkIndex } = req.query;
    const uploadSession = DB.uploads[uploadId];

    if (!uploadSession) return res.status(404).json({ error: "Upload session not found" });

    const chunkPath = path.join(uploadSession.tempDir, `chunk_${chunkIndex}`);
    const writeStream = fs.createWriteStream(chunkPath);

    req.pipe(writeStream);

    writeStream.on('finish', () => {
        uploadSession.chunksReceived.push(parseInt(chunkIndex));
        res.json({ success: true });
    });

    writeStream.on('error', (err) => {
        console.error("Chunk write error:", err);
        res.status(500).json({ error: "Failed to write chunk" });
    });
});

// 3. Complete Upload
app.post('/api/upload/complete', async (req, res) => {
    const { uploadId } = req.body;
    const session = DB.uploads[uploadId];

    if (!session) return res.status(404).json({ error: "Session not found" });

    // Verify all chunks might be complex if we don't know total chunks, 
    // but frontend says "complete", so we trust and try to merge.

    const fileId = generateId('file');
    const finalPath = path.join(UPLOAD_DIR, fileId + path.extname(session.originalName));
    const writeStream = fs.createWriteStream(finalPath);

    // Sort chunks to be safe
    const chunks = fs.readdirSync(session.tempDir)
        .filter(f => f.startsWith('chunk_'))
        .sort((a, b) => parseInt(a.split('_')[1]) - parseInt(b.split('_')[1]));

    for (const chunk of chunks) {
        const chunkData = fs.readFileSync(path.join(session.tempDir, chunk));
        writeStream.write(chunkData);
    }
    writeStream.end();

    writeStream.on('finish', () => {
        // In real prod: Verify Hash here

        // Cleanup temp with a delay to avoid EBUSY on Windows
        setTimeout(() => {
            try {
                if (fs.existsSync(session.tempDir)) {
                    fs.rmSync(session.tempDir, { recursive: true, force: true });
                }
            } catch (err) {
                console.error(`[UPLOAD] Cleanup error for ${uploadId}:`, err.message);
                // Optional: Retry once after longer delay?
            }
        }, 1000); // Wait 1 second for file locks to release

        delete DB.uploads[uploadId];

        // Store metadata
        const fileRecord = {
            id: fileId,
            hash: session.hash,
            originalName: session.originalName,
            size: session.totalSize,
            mimeType: session.mimeType,
            path: finalPath,
            createdBy: session.userId,
            createdAt: Date.now()
        };
        DB.files[fileId] = fileRecord;

        console.log(`[UPLOAD] Complete: ${fileId} saved to ${finalPath}`);
        res.json({ fileId, success: true });
    });
});

// 4. Get File
app.get('/api/files/:fileId', (req, res) => {
    const { fileId } = req.params;
    const file = DB.files[fileId];

    if (!file) return res.status(404).json({ error: "File not found" });

    if (!fs.existsSync(file.path)) {
        return res.status(404).json({ error: "Physical file missing" });
    }

    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalName}"`);
    fs.createReadStream(file.path).pipe(res);
});


// Get Messages
app.get('/api/messages', (req, res) => {
    const { targetId, targetType, userId } = req.query;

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
io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('message:send', (msg) => {
        // msg: { senderId, targetType, targetId, content, fileId }
        const fullMsg = {
            ...msg,
            id: generateId('msg'),
            timestamp: Date.now()
        };

        // If fileId is present, ensure it's valid?
        if (msg.fileId && !DB.files[msg.fileId]) {
            console.warn(`[MSG] Warning: Message references missing file ${msg.fileId}`);
        }

        DB.messages.push(fullMsg);

        console.log(`[MSG] ${msg.senderId} -> ${msg.targetType}:${msg.targetId} | Content: "${msg.content}" | File: ${msg.fileId || 'None'}`);

        // Inject file meta for broadcast
        if (fullMsg.fileId && DB.files[fullMsg.fileId]) {
            fullMsg.fileName = DB.files[fullMsg.fileId].originalName;
            fullMsg.fileSize = DB.files[fullMsg.fileId].size;
        }

        io.emit('message:new', fullMsg);
    });

    socket.on('disconnect', () => {
        console.log('User disconnected');
    });
});

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});

