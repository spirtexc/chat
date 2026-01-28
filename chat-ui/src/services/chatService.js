import { io } from 'socket.io-client';

const API_URL = '/api';
let socket;

export const chatService = {
    connect: () => {
        if (!socket) {
            socket = io();
        }
        return socket;
    },

    disconnect: () => {
        if (socket) {
            socket.disconnect();
            socket = null;
        }
    },

    getUserChats: async (userId) => {
        const res = await fetch(`${API_URL}/chats?userId=${userId}`);
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to load chats (${res.status})`);
        }
        return await res.json();
    },

    createGroup: async (name, creatorId) => {
        const res = await fetch(`${API_URL}/groups`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, creatorId })
        });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to create group (${res.status})`);
        }
        return await res.json();
    },

    addGroupMember: async (groupId, userId) => {
        const res = await fetch(`${API_URL}/groups/${groupId}/members`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ inputId: userId })
        });

        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Server returned ${res.status}`);
        }

        const data = await res.json();
        return data.success;
    },

    createPrivateChat: async (myId, identifier) => {
        if (!identifier?.trim()) throw new Error("Please enter a username or #ID");
        const res = await fetch(`${API_URL}/users/resolve?identifier=${encodeURIComponent(identifier.trim())}`);
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to resolve user (${res.status})`);
        }
        const user = await res.json();
        return { id: user.userId, name: user.username, type: 'private' };
    },

    getMessages: async (targetId, targetType, userId) => {
        const query = `targetId=${targetId}&targetType=${targetType}${userId ? `&userId=${userId}` : ''}`;
        const res = await fetch(`${API_URL}/messages?${query}`);
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to load messages (${res.status})`);
        }
        return await res.json();
    },

    sendMessage: (senderId, targetId, targetType, content, fileId) => {
        if (!socket) chatService.connect();
        socket.emit('message:send', { senderId, targetId, targetType, content, fileId });
    }
};
