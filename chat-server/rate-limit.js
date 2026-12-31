const net = require('node:net');

function normalizeAddress(address) {
    return String(address || 'unknown').replace(/^::ffff:(?=\d+\.)/i, '');
}

function isLoopback(address) {
    return address === '::1' || (net.isIPv4(address) && address.startsWith('127.'));
}

// Client address behind our own proxy. X-Forwarded-For is read only when the
// direct peer is loopback, and only its last entry: Tailscale Serve replaces the
// header with the real source address and the Vite proxy adds nothing. Earlier
// entries are never trusted. Local processes on this host are trusted.
function clientAddress(req) {
    const peer = normalizeAddress(req.socket.remoteAddress);
    if (!isLoopback(peer)) return peer;
    const last = String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim();
    return net.isIP(last) ? normalizeAddress(last) : peer;
}

// Fixed-window counter held in process memory.
function createCounter(windowMs, now = Date.now) {
    const buckets = new Map();
    let calls = 0;
    const current = key => {
        const bucket = buckets.get(key);
        return bucket && bucket.resetAt > now() ? bucket : null;
    };
    return {
        get: current,
        add(key) {
            if (++calls % 256 === 0) {
                for (const [name, entry] of buckets) if (entry.resetAt <= now()) buckets.delete(name);
            }
            let bucket = current(key);
            if (!bucket) buckets.set(key, bucket = { count: 0, resetAt: now() + windowMs });
            bucket.count += 1;
            return bucket;
        },
    };
}

function retryAfter(res, resetAt, now = Date.now) {
    res.setHeader('Retry-After', String(Math.max(1, Math.ceil((resetAt - now()) / 1000))));
}

// classify(req) returns { key, limit }; the default budgets by client address.
function createRateLimiter({ windowMs, limit, onLimit, classify, now = Date.now }) {
    const counter = createCounter(windowMs, now);
    return (req, res, next) => {
        const budget = classify?.(req) || { key: `ip:${clientAddress(req)}`, limit };
        const bucket = counter.add(budget.key);
        res.setHeader('RateLimit-Limit', String(budget.limit));
        res.setHeader('RateLimit-Remaining', String(Math.max(0, budget.limit - bucket.count)));
        res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
        if (bucket.count > budget.limit) {
            retryAfter(res, bucket.resetAt, now);
            // Told once per window: a flood must not fill the event log.
            if (bucket.count === budget.limit + 1) onLimit?.(req);
            return res.status(429).json({ error: 'Too many requests; try again later' });
        }
        next();
    };
}

// Failed password attempts per account, across all client addresses.
function createFailureGuard({ windowMs, limit, now = Date.now }) {
    const counter = createCounter(windowMs, now);
    return {
        // Sends 429 and returns true when the account has no attempts left.
        blocked(key, res) {
            const bucket = counter.get(key);
            if (!bucket || bucket.count < limit) return false;
            retryAfter(res, bucket.resetAt, now);
            res.status(429).json({ error: 'Too many failed sign-in attempts; try again later' });
            return true;
        },
        fail(key) { counter.add(key); },
    };
}

module.exports = { clientAddress, createRateLimiter, createFailureGuard };
