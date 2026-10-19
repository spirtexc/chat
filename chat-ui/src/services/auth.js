const API_URL = '/api';
const SESSION_KEY = 'chat_session_v1';
const invalidSessionListeners = new Set();

export const authService = {
    onSessionInvalid: (listener) => {
        invalidSessionListeners.add(listener);
        return () => invalidSessionListeners.delete(listener);
    },
    isCurrentSession: token => !!token && authService.getSession()?.token === token,
    invalidateSession: token => {
        if (!authService.isCurrentSession(token)) return;
        authService.clearSession();
        for (const listener of invalidSessionListeners) listener();
    },
    authorizedFetch: async (url, options = {}) => {
        const headers = new Headers(options.headers || authService.getAuthHeaders());
        const token = headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
        const response = await fetch(url, { ...options, headers });
        if (response.status === 401) authService.invalidateSession(token);
        return response;
    },
    getAuthHeaders: () => {
        const session = authService.getSession();
        return session?.token ? { Authorization: `Bearer ${session.token}` } : {};
    },
    login: async (username, password, inviteCode = '') => {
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
    },

    getSession: () => {
        try {
            const session = JSON.parse(localStorage.getItem(SESSION_KEY));
            if (!session) return null;
            if (typeof session.token !== 'string' || !session.token ||
                typeof session.userId !== 'string' || !session.userId ||
                typeof session.username !== 'string' || !session.username || !Number.isFinite(session.expiresAt)) {
                authService.clearSession();
                return null;
            }
            return session;
        } catch {
            authService.clearSession();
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
        const res = await authService.authorizedFetch(`${API_URL}/users/names?ids=${encodeURIComponent(query)}`, { headers: authService.getAuthHeaders() });
        if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.error || `Failed to get usernames (${res.status})`);
        }
        return await res.json();
    }
};
