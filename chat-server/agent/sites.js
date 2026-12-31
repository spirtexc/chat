'use strict';
// The sites the agents may contact. Default is no: a host that is not on the
// approved list is refused, and recorded as waiting for the administrator.
// Exact host names only; a subdomain is its own entry. Kept in the data
// directory, and every change by the administrator goes to an audit file under
// archive/.
const fs = require('node:fs');
const path = require('node:path');

const STATUSES = ['approved', 'denied', 'pending'];
const MAX_PENDING = 50, MAX_PER_REQUESTER = 10, MAX_DECIDED = 500;

// Lower case, punycode, no trailing dot. Null for anything that is not a host.
function normalizeHost(value) {
    if (typeof value !== 'string' || !value || value.length > 253 || /[\s/\\?#@%]/.test(value)) return null;
    // No port: only an IPv6 address in brackets may hold colons.
    if (value.replace(/^\[[^\]]*\]$/, '').includes(':')) return null;
    try {
        const url = new URL(`http://${value}`);
        return url.hostname.replace(/\.+$/, '') || null;
    } catch { return null; }
}

class SiteError extends Error {
    constructor(host, status) { super('site not approved'); this.host = host; this.status = status; }
}

function createSites({ file, auditFile, now = Date.now }) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(auditFile), { recursive: true, mode: 0o700 });
    let sites = new Map();
    try {
        for (const item of JSON.parse(fs.readFileSync(file, 'utf8'))) {
            if (normalizeHost(item.host) === item.host && STATUSES.includes(item.status)) sites.set(item.host, item);
        }
    } catch (error) {
        // Unreadable: keep it for inspection and allow nothing.
        if (error.code !== 'ENOENT') {
            console.error('[AGENT] The site list could not be read; nothing is approved');
            try { fs.renameSync(file, `${file}.bad`); } catch { /* stays */ }
        }
    }
    const durable = (name, flags, text) => {
        const handle = fs.openSync(name, flags, 0o600);
        try { fs.writeFileSync(handle, text); fs.fsyncSync(handle); }
        finally { fs.closeSync(handle); }
    };
    function save(next) {
        durable(`${file}.tmp`, 'w', JSON.stringify([...next.values()]));
        fs.renameSync(`${file}.tmp`, file);
        sites = next;
    }
    const ofStatus = status => [...sites.values()].filter(item => item.status === status);

    // Returns if the address may be contacted; otherwise throws and, for a new
    // host, adds it to the waiting list. Called before every request and redirect.
    function check(address, { by, name }) {
        let url;
        try { url = new URL(address); } catch { throw new SiteError('', 'denied'); }
        const host = url.hostname.replace(/\.+$/, '');
        const known = sites.get(host);
        if (known?.status === 'approved') return;
        if (known) throw new SiteError(host, known.status);
        const next = new Map(sites);
        const waiting = ofStatus('pending');
        const mine = waiting.filter(item => item.by === by && item.name === name);
        // Bounded: the oldest gives way, a requester's own first.
        if (mine.length >= MAX_PER_REQUESTER) next.delete(mine[0].host);
        else if (waiting.length >= MAX_PENDING) next.delete(waiting[0].host);
        next.set(host, { host, status: 'pending', by, name, url: url.href.slice(0, 500), at: now() });
        try { save(next); } catch { console.error('[AGENT] A site request could not be saved'); }
        throw new SiteError(host, 'pending');
    }

    // The administrator's change: 'approved', 'denied' or 'removed'. False if the
    // input is not valid.
    function set(input, status, admin) {
        const host = normalizeHost(input);
        if (!host || !['approved', 'denied', 'removed'].includes(status)) return false;
        const previous = sites.get(host);
        const next = new Map(sites);
        if (status === 'removed') {
            if (!previous) return false;
            next.delete(host);
        } else {
            if (previous?.status !== status && ofStatus(status).length >= MAX_DECIDED) return false;
            next.delete(host);
            next.set(host, { host, status, by: previous?.by, name: previous?.name, url: previous?.url, at: now() });
        }
        // Recorded first: a change that cannot be audited is not made.
        durable(auditFile, 'a', `${JSON.stringify({ at: now(), admin, host, from: previous?.status || null, to: status })}\n`);
        save(next);
        return true;
    }

    const list = () => Object.fromEntries(STATUSES.map(status => [status, ofStatus(status).reverse()]));
    return { check, set, list };
}
module.exports = { createSites, normalizeHost, SiteError };
