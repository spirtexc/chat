// Rules of the agent modules that need no server.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { publicAddress, urlsIn, htmlToText, createPageReader, createSearch } = require('./agent/web');
const { createBudget } = require('./agent/budget');
const { computeReminders } = require('./agent/reminders');
const { createEventLog } = require('./agent/event-log');
const { createMemory } = require('./agent/memory');
const { readAgentConfig, nodeSupported } = require('./agent/config');
const { prepareBotAccount } = require('./agent');
const { triggers } = require('./agent/bot');

const temporary = t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-agent-unit-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return directory;
};

test('only public addresses count as web addresses', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '100.100.100.100', '169.254.169.254', '168.63.129.16', '0.0.0.0', '224.0.0.1',
        '::1', '::', 'fe80::1', 'fd7a:115c:a1e0::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'not-an-address']) {
        assert.equal(publicAddress(address), false, address);
    }
    for (const address of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) assert.equal(publicAddress(address), true, address);
});

test('page reading checks every hop, connects to the checked address and is bounded', async t => {
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(req.headers);
        if (req.url === '/to-private') return res.writeHead(302, { Location: 'http://internal.test/secret' }).end();
        if (req.url === '/to-metadata') return res.writeHead(302, { Location: 'http://169.254.169.254/latest' }).end();
        if (req.url === '/loop') return res.writeHead(302, { Location: '/loop' }).end();
        if (req.url === '/binary') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end('x');
        if (req.url === '/slow') return;
        if (req.url === '/big') return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('y'.repeat(100_000));
        res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script>steal()</script><p>Hello &amp; welcome</p>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const { port } = server.address();
    // The test server stands for a public host; `internal.test` is a private one.
    const lookup = async name => [{ address: name === 'public.test' ? '127.0.0.1' : '10.0.0.5', family: 4 }];
    const read = createPageReader({ lookup, allow: address => address === '127.0.0.1', ports: [String(port)], maxBytes: 5000, maxChars: 100, timeoutMs: 700 });
    const at = route => `http://public.test:${port}${route}`;
    assert.equal(await read(at('/')), 'Hello & welcome');
    assert.equal(requests[0].authorization, undefined);
    assert.equal(requests[0].cookie, undefined);
    assert.equal((await read(at('/big'))).length, 100);
    await assert.rejects(read(at('/to-private')), /address not allowed/);
    await assert.rejects(read(at('/to-metadata')), /address not allowed/);
    await assert.rejects(read(at('/loop')), /too many redirects/);
    await assert.rejects(read(at('/binary')), /not a text page/);
    await assert.rejects(read(at('/slow')), /time limit|abort/i);
    const strict = createPageReader({ lookup });
    for (const url of ['ftp://example.com/', 'http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/', 'http://internal.test/', 'http://user:pw@example.com/', 'http://example.com:3000/']) {
        await assert.rejects(strict(url), /address not allowed/, url);
    }
    // One private answer among several refuses the name.
    await assert.rejects(createPageReader({ lookup: async () => [{ address: '1.1.1.1', family: 4 }, { address: '127.0.0.1', family: 4 }] })('http://mixed.test/'), /address not allowed/);
});

test('addresses a person wrote, search results and the missing key', async () => {
    assert.deepEqual(urlsIn('see https://example.com/a?b=1#c, and (http://example.org).'), ['https://example.com/a?b=1', 'http://example.org/']);
    assert.equal(htmlToText('<style>x{}</style>a<br>b'), 'a\nb');
    assert.equal(createSearch({ provider: 'tavily', apiKey: '', url: 'https://api.tavily.com/search' }), null);
    let sent;
    const search = createSearch({ provider: 'tavily', apiKey: 'k', url: 'https://api.tavily.com/search' }, async (url, options) => {
        sent = { url, options };
        return { ok: true, json: async () => ({ results: [{ title: 't', url: 'https://x.test/', content: 'c' }, { url: 'file:///etc/passwd' }] }) };
    });
    assert.deepEqual(await search.search('q'), [{ title: 't', url: 'https://x.test/', snippet: 'c' }]);
    assert.equal(sent.options.headers.Authorization, 'Bearer k');
});

test('configuration: off without a key, plain HTTP only to this host', () => {
    assert.equal(readAgentConfig({}).enabled, false);
    assert.equal(readAgentConfig({ NVIDIA_API_KEY: 'k', AGENT_BASE_URL: 'http://models.example' }).enabled, false);
    assert.equal(readAgentConfig({ NVIDIA_API_KEY: 'k', AGENT_REQUESTS_PER_MINUTE: '500' }).perMinute, 40);
    assert.equal(nodeSupported('22.18.0'), false);
    assert.equal(nodeSupported('22.19.0'), true);
});

test('forty requests a minute, ten of them kept for the administrator', () => {
    let time = 0;
    const budget = createBudget({ now: () => time });
    const take = (kind, count) => Array.from({ length: count }, () => budget.take(kind)).filter(Boolean).length;
    assert.equal(take('bot', 35), 30);
    assert.equal(take('admin', 15), 10);
    time = 60_001;
    assert.equal(take('admin', 45), 40);
});

test('reminder rules', () => {
    const now = Date.now();
    const failed = (at, username) => ({ type: 'login_failed', at, username, ip: '192.0.2.1' });
    const spread = Array.from({ length: 5 }, (_, i) => failed(now - i * 11 * 60_000, 'slow'));
    assert.deepEqual(computeReminders({ events: spread, backup: {}, freeRatio: 0.5, now }), []);
    const burst = Array.from({ length: 5 }, (_, i) => failed(now - i * 60_000, 'fast'));
    const all = computeReminders({ events: [...burst, { type: 'server_error', at: now, code: 'x' }], backup: { error: 'no' }, freeRatio: 0.05, now });
    assert.deepEqual(all.map(item => item.id), ['server_errors', 'logins_username_fast', 'logins_ip_192.0.2.1', 'backup', 'disk']);
});

test('the event log is bounded, rotated and one line per event', t => {
    const directory = temporary(t);
    const log = createEventLog(directory, { maxBytes: 500, files: 3 });
    for (let i = 0; i < 60; i++) log.write('server_error', { code: `event ${i}\nforged`, secret: 'ignored' });
    assert.deepEqual(fs.readdirSync(directory).sort(), ['events.log', 'events.log.1', 'events.log.2']);
    const events = log.read();
    assert.equal(events.at(-1).code, 'event 59 forged');
    assert.ok(events.length < 30 && !JSON.stringify(events).includes('ignored'));
});

test('memory: size, retention, identities and clean-up', t => {
    let cutoff = 0;
    const memory = createMemory(temporary(t), { maxBytes: 300, cutoff: () => cutoff });
    for (let i = 1; i <= 8; i++) memory.append('group', 'g1', { at: i, userId: i % 2 ? 'u1' : 'u2', speaker: 'x', question: `q${i}`, answer: 'a' });
    assert.ok(!memory.read('group', 'g1').includes('q1\n') && memory.read('group', 'g1').includes('q8'));
    cutoff = 7;
    assert.ok(!memory.read('group', 'g1').includes('q6') && memory.read('group', 'g1').includes('q7'));
    memory.removeUser('u1');
    assert.ok(!memory.read('group', 'g1').includes('q7') && memory.read('group', 'g1').includes('q8'));
    for (const id of ['../x', 'a/b', '', 'a.b']) assert.throws(() => memory.append('dm', id, { at: 9, userId: 'u2', speaker: 's', question: 'q', answer: 'a' }));
    memory.append('dm', 'u9', { at: 9, userId: 'u9', speaker: 's', question: 'q', answer: 'a' });
    memory.sweep({ users: new Set(['u2']), groups: new Set() });
    assert.equal(memory.read('dm', 'u9'), '');
    assert.equal(memory.read('group', 'g1'), '');
});

test('a person holding the name keeps it', () => {
    const state = users => ({ users, archivedUsers: {}, pendingAccountArchives: {} });
    const options = { config: { enabled: true }, newUserId: () => 'user_bot', hashPassword: () => 'scrypt:x' };
    const taken = state({ Agent: { userId: 'u1', username: 'Agent' } });
    const result = prepareBotAccount({ state: taken, ...options });
    assert.equal(result.userId, null);
    assert.match(result.conflict, /already uses/);
    assert.deepEqual(Object.keys(taken.users), ['Agent']);
    assert.match(prepareBotAccount({ state: state({}), adminUsername: 'AGENT', ...options }).conflict, /already uses/);
    const free = state({});
    assert.equal(prepareBotAccount({ state: free, ...options }).userId, 'user_bot');
    assert.equal(free.users.agent.neverExpires, true);
});

test('what calls the bot', () => {
    const state = { groups: [{ id: 'g', members: ['bot'] }] };
    const is = (targetType, content, targetId = targetType === 'group' ? 'g' : 'public', senderId = 'u') => triggers(state, 'bot', { targetType, targetId, content, senderId });
    for (const text of ['@agent', 'hi @Agent!', '你好@agent请问', '@agent.', '(@agent)']) assert.equal(is('public', text), true, text);
    for (const text of ['agent', '@agents', 'me@agent', '@agent_x', '@agent.smith', '@@agentx']) assert.equal(is('public', text), false, text);
    assert.equal(is('public', '@agent', 'public', 'bot'), false);
    assert.equal(is('group', '@agent'), true);
    assert.equal(is('group', '@agent', 'other'), false);
    assert.equal(is('private', 'anything', 'bot'), true);
    assert.equal(is('private', '@agent', 'someone'), false);
});

test('site list: exact hosts, default no, every redirect hop, bounded', async t => {
    const { createSites, normalizeHost } = require('./agent/sites');
    const directory = temporary(t);
    const files = { file: path.join(directory, 'sites.json'), auditFile: path.join(directory, 'audit', 'sites.jsonl') };
    const sites = createSites(files);
    const who = { by: 'user', name: 'alice' };
    const refused = url => { try { sites.check(url, who); return false; } catch (error) { return error.status; } };
    assert.equal(normalizeHost('BÜCHER.example.'), 'xn--bcher-kva.example');
    for (const bad of ['a b', 'a.com/x', 'u@a.com', 'a.com:80', '']) assert.equal(normalizeHost(bad), null, bad);

    assert.equal(refused('https://example.com/a'), 'pending');
    assert.equal(sites.set('EXAMPLE.com.', 'approved', 'admin'), true);
    assert.equal(refused('https://example.com./other'), false);
    assert.equal(refused('https://www.example.com/'), 'pending', 'no implicit subdomains');

    const asked = [];
    const server = http.createServer((req, res) => { res.writeHead(302, { Location: 'http://elsewhere.test/x' }); res.end(); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const read = createPageReader({ allow: () => true, ports: ['', String(server.address().port)],
        lookup: async name => { asked.push(name); return [{ address: '127.0.0.1', family: 4 }]; } });
    sites.set('start.test', 'approved', 'admin');
    await assert.rejects(read(`http://start.test:${server.address().port}/`, undefined, url => sites.check(url, who)), /site not approved/);
    assert.deepEqual(asked, ['start.test'], 'the refused hop is not even looked up');

    for (let i = 0; i < 80; i++) refused(`http://h${i}.test/`);
    assert.equal(sites.list().pending.length, 10, 'per requester');
    for (let i = 0; i < 80; i++) { try { sites.check(`http://g${i}.test/`, { by: 'user', name: `u${i}` }); } catch { /* refused */ } }
    assert.equal(sites.list().pending.length, 50, 'overall');
    assert.deepEqual(createSites(files).list().approved.map(item => item.host).sort(), ['example.com', 'start.test']);
});

test('memory compaction: summary, fallback, deletion meanwhile, retention and accounts', async t => {
    const directory = temporary(t);
    let answer = () => 'SUMMARY-TEXT', oldest = 0, calls = [];
    const memory = createMemory(directory, { maxBytes: 700, cutoff: () => oldest, compact: async text => { calls.push(text); return answer(); } });
    const add = (n, userId = 'u1', id = 'g1') => memory.append('group', id, { at: 1000 + n, userId, speaker: userId, question: `Q${n} ${'x'.repeat(120)}`,
        answer: 'a', message: `m${n}`, reply: `r${n}` });
    const settle = () => new Promise(resolve => setTimeout(resolve, 20));
    for (let n = 1; n <= 5; n++) add(n, n === 1 ? 'u2' : 'u1');
    await settle();
    let list = memory.entries('group', 'g1');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('Q1 ') && !calls[0].includes('Q5 '));
    assert.deepEqual([list[0].userId, list[0].number, list[0].at], ['summary', 6, 1001]);
    assert.ok(list.at(-1).body.includes('Q5 '), 'recent ones stay word for word');

    // Deleting the summary hides what it was made from.
    assert.deepEqual(memory.remove('group', 'g1', 6, 6), [6]);
    assert.ok(['m1', 'r1', 'm2'].every(id => memory.state('group', 'g1').hidden.includes(id)));

    // Something deleted while the model is writing: the summary is not kept.
    answer = () => { memory.remove('group', 'g2', 1, 1); return 'STALE'; };
    for (let n = 1; n <= 5; n++) add(n, 'u1', 'g2');
    await settle();
    assert.ok(!memory.read('group', 'g2').includes('STALE') && !memory.read('group', 'g2').includes('Q1 '));

    // No summary available: the oldest go and the file is bounded.
    answer = () => null;
    for (let n = 1; n <= 8; n++) add(n, 'u1', 'g3');
    await settle();
    assert.ok(fs.statSync(path.join(directory, 'group', 'g3.md')).size <= 700);
    assert.ok(memory.read('group', 'g3').includes('Q8 '));

    // A summary goes with any account it drew on, and with its oldest source.
    answer = () => 'SUMMARY-TEXT';
    for (let n = 1; n <= 5; n++) add(n, n === 1 ? 'u2' : 'u1', 'g4');
    for (let n = 1; n <= 5; n++) add(n, 'u1', 'g5');
    await settle();
    assert.ok(memory.read('group', 'g4').includes('SUMMARY-TEXT'));
    memory.removeUser('u2');
    assert.ok(!memory.read('group', 'g4').includes('SUMMARY-TEXT'));
    oldest = 1002;
    assert.ok(!memory.read('group', 'g5').includes('SUMMARY-TEXT'));
});

test('summaries come last in the request limit', () => {
    const budget = createBudget({ now: () => 0 });
    const take = (kind, count) => Array.from({ length: count }, () => budget.take(kind)).filter(Boolean).length;
    assert.equal(take('background', 40), 15);
    assert.equal(take('bot', 40), 15);
    assert.equal(take('admin', 40), 10);
});
