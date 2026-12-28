'use strict';
// Serves the built UI from the backend, plus the two request checks the Vite dev
// server used to provide: an allowed Host, and no proxied access to /internal.
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const API_PATHS = /^\/(api|internal|socket\.io|healthz)(\/|$)/i;
const HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function hostname(header) {
    try { return new URL(`http://${header}`).hostname; } catch { return null; }
}

// Blocks DNS rebinding: only loopback names and the hosts of allowed origins.
function hostGuard(origins) {
    const allowed = new Set([...LOCAL_HOSTS, ...origins.map(origin => new URL(origin).hostname)]);
    return (req, res, next) => {
        if (allowed.has(hostname(req.headers.host))) return next();
        res.status(403).json({ error: 'Host not allowed' });
    };
}

// The SFTP control routes are for processes on this host. A reverse proxy
// (Tailscale Serve) also connects from loopback, but adds X-Forwarded-For.
function directOnly(req, res, next) {
    if (req.headers['x-forwarded-for'] === undefined && LOCAL_HOSTS.includes(hostname(req.headers.host))) return next();
    res.status(404).json({ error: 'Not found' });
}

const hasUI = directory => fs.existsSync(path.join(directory, 'index.html'));

function serveUI(directory) {
    const router = express.Router();
    const assets = path.join(path.resolve(directory), 'assets') + path.sep;
    router.use(express.static(directory, {
        redirect: false,
        cacheControl: false,
        setHeaders(res, file) {
            res.set(HEADERS);
            // Vite puts a content hash in every file name under assets/.
            res.set('Cache-Control', file.startsWith(assets) ? 'public, max-age=31536000, immutable' : 'no-cache');
        },
    }));
    // Page routes such as /admin load the same single-page app.
    router.use((req, res, next) => {
        if (!['GET', 'HEAD'].includes(req.method) || API_PATHS.test(req.path) || path.extname(req.path) || !req.accepts('html')) return next();
        res.set({ ...HEADERS, 'Cache-Control': 'no-cache' });
        res.sendFile('index.html', { root: path.resolve(directory), cacheControl: false }, error => { if (error) next(error); });
    });
    return router;
}

module.exports = { hostGuard, directOnly, hasUI, serveUI };
