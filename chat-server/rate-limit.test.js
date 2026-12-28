// No installed dependencies needed: exercises the limiter module directly.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clientAddress, createRateLimiter, createFailureGuard } = require('./rate-limit');

const request = (forwarded, peer = '127.0.0.1') => ({
    socket: { remoteAddress: peer }, headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded },
});
function response() {
    return { headers: {}, code: 200, setHeader(name, value) { this.headers[name] = value; },
        status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}
function hit(limiter, req) {
    const res = response();
    limiter(req, res, () => {});
    return res.code;
}

test('forwarded address is honoured only from loopback, and only the last hop', () => {
    assert.equal(clientAddress(request('100.64.0.1')), '100.64.0.1');
    assert.equal(clientAddress(request('100.64.0.1', '::1')), '100.64.0.1');
    assert.equal(clientAddress(request('100.64.0.1', '::ffff:127.0.0.1')), '100.64.0.1');
    assert.equal(clientAddress(request('1.2.3.4, 100.64.0.1')), '100.64.0.1');
    assert.equal(clientAddress(request('1.2.3.4', '203.0.113.9')), '203.0.113.9');
    assert.equal(clientAddress(request()), '127.0.0.1');
    assert.equal(clientAddress(request('not-an-address')), '127.0.0.1');
});
test('clients have separate budgets and prepended values do not create new ones', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, limit: 2 });
    for (let i = 0; i < 2; i++) assert.equal(hit(limiter, request('100.64.0.1')), 200);
    assert.equal(hit(limiter, request('100.64.0.1')), 429);
    assert.equal(hit(limiter, request('9.9.9.9, 100.64.0.1')), 429);
    assert.equal(hit(limiter, request('100.64.0.2')), 200);
    assert.equal(hit(limiter, request()), 200);
});
test('classified keys get their own limit, and windows reset', () => {
    let time = 0;
    const limiter = createRateLimiter({ windowMs: 1000, limit: 1, now: () => time,
        classify: req => req.userId && { key: `user:${req.userId}`, limit: 3 } });
    const user = { ...request('100.64.0.1'), userId: 'a' };
    assert.equal(hit(limiter, request('100.64.0.1')), 200);
    assert.equal(hit(limiter, request('100.64.0.1')), 429);
    for (let i = 0; i < 3; i++) assert.equal(hit(limiter, user), 200);
    assert.equal(hit(limiter, user), 429);
    time = 1000;
    assert.equal(hit(limiter, user), 200);
});
test('failure guard blocks one account only, until the window passes', () => {
    let time = 0;
    const guard = createFailureGuard({ windowMs: 1000, limit: 2, now: () => time });
    guard.fail('alice');
    assert.equal(guard.blocked('alice', response()), false);
    guard.fail('alice');
    const res = response();
    assert.equal(guard.blocked('alice', res), true);
    assert.equal(res.code, 429);
    assert.equal(guard.blocked('bob', response()), false);
    time = 1000;
    assert.equal(guard.blocked('alice', response()), false);
});
