import { io } from 'socket.io-client';
import { authService } from './auth';

const API_URL = '/api';
let socket;

export const chatService = {
    connect: () => {
        if (!socket) {
            socket = io({ auth: { token: authService.getSession()?.token } });
        }
        return socket;
    },

    disconnect: () => {
        if (socket) {
            socket.disconnect();
            socket = null;
        }
    },

    getUserChats: async () => {
        const res = await authService.authorizedFetch(`${API_URL}/chats`, { headers: authService.getAuthHeaders() });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to load chats (${res.status})`);
        }
        return await res.json();
    },

    // Whether the assistant is on, so the page can say where messages go.
    getAgentStatus: async () => {
        const res = await authService.authorizedFetch(`${API_URL}/agent`, { headers: authService.getAuthHeaders() });
        if (!res.ok) throw new Error('Assistant status unavailable');
        return await res.json();
    },

    createGroup: async (name, creatorId) => {
        const res = await authService.authorizedFetch(`${API_URL}/groups`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authService.getAuthHeaders() },
            body: JSON.stringify({ name, creatorId })
        });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to create group (${res.status})`);
        }
        return await res.json();
    },

    addGroupMember: async (groupId, userId) => {
        const res = await authService.authorizedFetch(`${API_URL}/groups/${groupId}/members`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authService.getAuthHeaders() },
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
        const res = await authService.authorizedFetch(`${API_URL}/users/resolve?identifier=${encodeURIComponent(identifier.trim())}`, { headers: authService.getAuthHeaders() });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to resolve user (${res.status})`);
        }
        const user = await res.json();
        return { id: user.userId, name: user.username, type: 'private' };
    },

    getMessages: async (targetId, targetType) => {
        const query = `targetId=${encodeURIComponent(targetId)}&targetType=${encodeURIComponent(targetType)}`;
        const res = await authService.authorizedFetch(`${API_URL}/messages?${query}`, { headers: authService.getAuthHeaders() });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to load messages (${res.status})`);
        }
        return await res.json();
    },

    sendMessage: (senderId, targetId, targetType, content, fileId) => {
        if (!socket) chatService.connect();
        return new Promise((resolve) => {
            socket.emit('message:send', { senderId, targetId, targetType, content, fileId }, resolve);
        });
    },

    createInvite: async () => {
        const res = await authService.authorizedFetch(`${API_URL}/invites`, { method: 'POST', headers: authService.getAuthHeaders() });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Invite request failed (${res.status})`);
        return data;
    },

    // Outstanding codes of the signed-in user, with the server's clock.
    getInvites: async () => {
        const res = await authService.authorizedFetch(`${API_URL}/invites`, { headers: authService.getAuthHeaders(), cache: 'no-store' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Invite request failed (${res.status})`);
        return { invites: data, now: Date.parse(res.headers.get('date')) || Date.now() };
    },

    getDMRequests: async () => {
        const res = await authService.authorizedFetch(`${API_URL}/dm-requests`, { headers: authService.getAuthHeaders() });
        if (!res.ok) throw new Error(`DM requests failed (${res.status})`);
        return res.json();
    },

    decideDMRequest: async (userId, decision) => {
        const res = await authService.authorizedFetch(`${API_URL}/dm-requests/${encodeURIComponent(userId)}/${decision}`, {
            method: 'POST', headers: authService.getAuthHeaders()
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Request decision failed (${res.status})`);
        return data;
    }
};
