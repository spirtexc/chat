'use strict';
// Web search and page reading for both agents. Pages are fetched only from public
// addresses, and only for URLs the search returned or a person wrote, so injected
// text cannot send data away in an address it made up.
const dns = require('node:dns');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const blocked = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
    ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(address, bits, 'ipv4');
// Cloud provider platform address outside the ranges above.
blocked.addAddress('168.63.129.16', 'ipv4');
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) blocked.addSubnet(address, bits, 'ipv6');
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

function publicAddress(address) {
    const family = net.isIP(address);
    if (family === 4) return !blocked.check(address, 'ipv4');
    // Only global unicast: loopback, link-local, private, tailnet and mapped IPv4 are outside it.
    return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

function normalizeUrl(value) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url.href;
}
function urlsIn(text) {
    return (String(text).match(/https?:\/\/[^\s<>"'`）】」』，。、；]+/gi) || [])
        .map(found => normalizeUrl(found.replace(/[.,;:!?)\]}]+$/, ''))).filter(Boolean);
}

const lookupAll = hostname => dns.promises.lookup(hostname, { all: true, verbatim: true });

function htmlToText(html) {
    const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return html.replace(/<!--[\s\S]*?(-->|$)/g, ' ')
        .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?(<\/\1\s*>|$)/gi, ' ')
        .replace(/<\/(p|div|li|h[1-6]|tr|section|article)\s*>|<br\s*\/?>/gi, '\n')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
            if (name[0] !== '#') return entities[name.toLowerCase()] ?? whole;
            const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
            return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        })
        .replace(/[^\S\n]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
}

// `lookup`, `allow` and `ports` exist for tests.
function createPageReader({ lookup = lookupAll, allow = publicAddress, ports = ['', '80', '443'],
    maxBytes = 1024 * 1024, maxChars = 6000, timeoutMs = 10_000, maxRedirects = 3 } = {}) {
    async function request(href, signal, visit) {
        const url = new URL(href);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !ports.includes(url.port)) throw new Error('address not allowed');
        // Before the name is even looked up.
        visit(url.href);
        const hostname = url.hostname.replace(/^\[|\]$/g, '');
        const family = net.isIP(hostname);
        const addresses = family ? [{ address: hostname, family }] : await lookup(hostname);
        if (!addresses.length || !addresses.every(entry => allow(entry.address))) throw new Error('address not allowed');
        const pinned = addresses[0];
        return new Promise((resolve, reject) => {
            const outgoing = (url.protocol === 'https:' ? https : http).request(url, {
                signal, agent: false,
                // Connect to the address just checked, whatever the name answers next.
                lookup: (name, options, callback) => options.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family),
                headers: { 'User-Agent': 'chat-assistant', Accept: 'text/html,text/plain,application/json', 'Accept-Encoding': 'identity' },
            }, response => {
                const status = response.statusCode;
                if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
                    response.destroy();
                    return resolve({ location: new URL(response.headers.location, url).href });
                }
                const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
                if (status !== 200 || !/^(text\/|application\/(json|xml|xhtml\+xml|rss\+xml|atom\+xml)$)/.test(type)) {
                    response.destroy();
                    return reject(new Error(status !== 200 ? `status ${status}` : 'not a text page'));
                }
                const chunks = [];
                let size = 0, done = false;
                const finish = () => { if (done) return; done = true; resolve({ type, body: Buffer.concat(chunks).toString('utf8') }); };
                response.on('data', chunk => {
                    chunks.push(chunk.subarray(0, maxBytes - size));
                    size += chunk.length;
                    if (size >= maxBytes) { finish(); response.destroy(); }
                });
                response.on('end', finish);
                response.on('error', reject);
            });
            outgoing.on('error', reject);
            outgoing.end();
        });
    }
    // `visit(url)` throws for a site that may not be contacted; it sees every hop.
    return async function read(href, outer, visit = () => {}) {
        // One deadline for name lookups, redirects and the body.
        const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
        const aborted = new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('time limit')), { once: true }));
        let current = href;
        for (let hop = 0; hop <= maxRedirects; hop++) {
            const result = await Promise.race([request(current, signal, visit), aborted]);
            if (!result.location) return (result.type.includes('html') ? htmlToText(result.body) : result.body).slice(0, maxChars);
            current = result.location;
        }
        throw new Error('too many redirects');
    };
}

// The provider behind one method: search(query, signal) -> [{ title, url, snippet }].
function createSearch({ provider, apiKey, url }, fetcher = fetch) {
    if (provider !== 'tavily' || !apiKey || !url) return null;
    return {
        name: 'Tavily',
        async search(query, signal, visit = () => {}) {
            visit(url);
            const response = await fetcher(url, {
                method: 'POST', redirect: 'error',
                signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]),
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
                body: JSON.stringify({ query, max_results: 5, search_depth: 'basic' }),
            });
            if (!response.ok) throw new Error(`status ${response.status}`);
            const data = await response.json();
            return (Array.isArray(data.results) ? data.results : []).slice(0, 5).map(item => ({
                title: String(item.title || '').slice(0, 200), url: normalizeUrl(item.url),
                snippet: String(item.content || '').slice(0, 800),
            })).filter(item => item.url);
        },
    };
}
module.exports = { publicAddress, normalizeUrl, urlsIn, htmlToText, createPageReader, createSearch };
