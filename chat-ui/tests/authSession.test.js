import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authService } from '../src/services/auth.js';

const saved = token => ({ token, userId: 'user-test', username: 'tester', expiresAt: Date.now() + 60000 });
const key = 'chat_session_v1';
const values = new Map();
globalThis.localStorage = {
    getItem: name => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: name => values.delete(name),
};
const store = token => localStorage.setItem(key, JSON.stringify(saved(token)));

test('protected 401 invalidates current session once regardless of error text', async () => {
    store('old-token');
    let calls = 0;
    const unsubscribe = authService.onSessionInvalid(() => calls++);
    try {
        globalThis.fetch = async () => new Response('not JSON', { status: 401 });
        await authService.authorizedFetch('/api/chats');
        assert.equal(authService.getSession(), null);
        assert.equal(calls, 1);
        authService.invalidateSession('old-token');
        assert.equal(calls, 1);
        unsubscribe();
        store('next'); authService.invalidateSession('next');
        assert.equal(calls, 1, 'unsubscribed listener is not invoked');
    } finally { unsubscribe(); }
});

test('network errors and 403/404/500 preserve the session', async () => {
    for (const status of [403, 404, 500]) {
        store('retained');
        globalThis.fetch = async () => new Response('{}', { status });
        await authService.authorizedFetch('/api/chats');
        assert.equal(authService.getSession().token, 'retained');
    }
    globalThis.fetch = async () => { throw new TypeError('Network unavailable'); };
    await assert.rejects(authService.authorizedFetch('/api/chats'), /Network unavailable/);
    assert.equal(authService.getSession().token, 'retained');
});

test('a delayed old-token rejection cannot clear a newer login', async () => {
    store('old');
    let finish;
    globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
    const request = authService.authorizedFetch('/api/messages');
    store('new');
    finish(new Response('{}', { status: 401 }));
    await request;
    assert.equal(authService.getSession().token, 'new');
});

test('malformed and incomplete stored sessions are removed', () => {
    for (const value of ['{', '{}', JSON.stringify({ ...saved('a'), token: '' }), JSON.stringify({ ...saved('a'), expiresAt: 'invalid' })]) {
        localStorage.setItem(key, value);
        assert.equal(authService.getSession(), null);
        assert.equal(localStorage.getItem(key), null);
    }
});
