import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { subscribeAccountEvents } from '../src/services/accountEvents.js';

test('account subscriptions reject foreign/missing identity and cleanly detach', () => {
    const socket = new EventEmitter();
    const logins = [];
    const expired = [];
    const unsubscribe = subscribeAccountEvents(socket, 'alice', {
        onLogin: event => logins.push(event), onExpired: event => expired.push(event)
    });
    for (const payload of [undefined, null, {}, { userId: 'bob' }]) {
        socket.emit('user:login', payload);
        socket.emit('user:expired', payload);
    }
    assert.deepEqual(logins, []);
    assert.deepEqual(expired, []);
    const login = { userId: 'alice', loginTime: 123 };
    const expiry = { userId: 'alice', expiredAt: 124, reason: 'inactive' };
    socket.emit('user:login', login);
    socket.emit('user:expired', expiry);
    assert.deepEqual(logins, [login]);
    assert.deepEqual(expired, [expiry]);
    unsubscribe();
    socket.emit('user:login', login);
    socket.emit('user:expired', expiry);
    assert.equal(socket.listenerCount('user:login'), 0);
    assert.equal(socket.listenerCount('user:expired'), 0);
    assert.equal(logins.length, 1);
    assert.equal(expired.length, 1);
});

test('cleanup preserves another subscriber and remount does not duplicate callbacks', () => {
    const socket = new EventEmitter();
    let calls = 0;
    const callbacks = { onLogin: () => calls++, onExpired: () => calls++ };
    const independent = () => {};
    socket.on('user:expired', independent);
    subscribeAccountEvents(socket, 'alice', callbacks)();
    const cleanup = subscribeAccountEvents(socket, 'alice', callbacks);
    socket.emit('user:expired', { userId: 'alice' });
    assert.equal(calls, 1);
    cleanup();
    assert.deepEqual(socket.listeners('user:expired'), [independent]);
});
