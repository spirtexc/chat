const API_URL = '/api';
const SESSION_KEY = 'chat_session_v1';

export const authService = {
    login: async (username, password) => {
        try {
            const res = await fetch(`${API_URL}/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password })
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

    logout: () => {
        localStorage.removeItem(SESSION_KEY);
    },

    getUsernames: async (userIds) => {
        // userIds is array
        const query = userIds.join(',');
        const res = await fetch(`${API_URL}/users/names?ids=${query}`);
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to get usernames (${res.status})`);
        }
        return await res.json();
    }
};
