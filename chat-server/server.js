const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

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

// --- In-Memory Database ---
const DB = {
    users: {}, // { username: { userId, username, passwordHash, lastLogin, registerDate } }
    messages: [], // Array of message objects
    groups: [], // Array of group objects
    // Helper to map userId -> socketId if needed, or just broadcast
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

    // 3. Private (derived from messages or explicit contacts?)
    // For simplicity in this mock-backend, we'll scan messages to find people we talked to,
    // OR we can implement a "create private chat" that explicitly stores it.
    // The frontend requested "createPrivateChat" - let's store "open chats" in memory per user if we can,
    // but better to stick to stateless if possible? 
    // Let's rely on the frontend sending us who they want to talk to, OR return a list of "Recent Contacts".
    // For now, let's just return groups and public. The frontend handles "opening" a private chat via ID.
    // BUT the frontend expects a list. 
    // Let's add a "contacts" array to DB.users? No, strict spec "Do not invent missing logic".
    // Re-reading spec: "User clicks + ... Selects Private ... inputs ID".
    // It doesn't explicitly say "List all private chats". But the sidebar has a list.
    // We'll infer private chats from the Message History for now.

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

    res.json(msgs);
});


// --- Socket.io ---
io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('message:send', (msg) => {
        // msg: { senderId, targetType, targetId, content }
        const fullMsg = {
            ...msg,
            id: generateId('msg'),
            timestamp: Date.now()
        };

        DB.messages.push(fullMsg);

        console.log(`[MSG] ${msg.senderId} -> ${msg.targetType}:${msg.targetId} | Payload: "${msg.content.substring(0, 30)}${msg.content.length > 30 ? '...' : ''}"`);

        // Broadcast to everyone (simplest for now, client filters)
        // OR use Rooms.
        // Public -> everyone
        // Group -> Room 'group_id'
        // Private -> Room 'user_id'

        // Let's just emit 'message:new' to everyone and let frontend filter for simplicity/speed 
        // unless performance is concern.
        // Actually, for Private chat security, we should emit only to relevant parties.
        // But spec: "Private chat MUST reference userId".
        // Let's do simple broadcast for Public/Group, target for Private?
        // For now: Broadcast ALL. Frontend filters.
        // Improvement: Join rooms.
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
