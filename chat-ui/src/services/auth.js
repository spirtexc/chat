const API_URL = '/api';
const SESSION_KEY = 'chat_session_v1';

export const authService = {
    getAuthHeaders: () => {
        const session = authService.getSession();
        return session?.token ? { Authorization: `Bearer ${session.token}` } : {};
    },
    login: async (username, password, inviteCode = '') => {
        try {
            const res = await fetch(`${API_URL}/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password, inviteCode })
            });

            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Login failed');
            }

            const session = await res.json();
            localStorage.setItem(SESSION_KEY, JSON.stringify(session));
            return session;
        } catch (error) {
            throw error;
        }
    },

    getSession: () => {
        try {
            return JSON.parse(localStorage.getItem(SESSION_KEY));
        } catch {
            return null;
        }
    },

    clearSession: () => localStorage.removeItem(SESSION_KEY),

    logout: async () => {
        const headers = authService.getAuthHeaders();
        authService.clearSession();
        try {
            await fetch(`${API_URL}/logout`, { method: 'POST', headers });
        } catch {
            // The client is logged out locally even if the server is unreachable.
        }
    },

    getUsernames: async (userIds) => {
        // userIds is array
        const query = userIds.join(',');
        const res = await fetch(`${API_URL}/users/names?ids=${encodeURIComponent(query)}`, { headers: authService.getAuthHeaders() });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to get usernames (${res.status})`);
        }
        return await res.json();
    }
};
