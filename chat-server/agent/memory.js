'use strict';
// One Markdown file per private chat with the bot, one per group and one for the
// administrator agent (memory_admin_spi.md), written by the server from the
// shortened exchanges. File names come from internal ids. Kept in the data area
// and left out of backups. A file that outgrows its limit has its older entries
// summarised by the model; if that is not possible the oldest are dropped.
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ENTRY = /<!-- entry (\d+) ([A-Za-z0-9_-]+) (\d+) ([A-Za-z0-9_-]+) ([A-Za-z0-9_-]+) -->\n/g;
const HEADER_PARTS = 6, MAX_HIDDEN = 500;

// `compact(text)` resolves to a summary, or null if none can be made now.
function createMemory(directory, { maxBytes = 8 * 1024, cutoff = () => 0, adminFile, compact = null } = {}) {
    const folders = { dm: path.join(directory, 'dm'), group: path.join(directory, 'group') };
    for (const folder of Object.values(folders)) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    function location(kind, id) {
        if (kind === 'admin' && id === 'spi' && adminFile) return adminFile;
        if (!Object.hasOwn(folders, kind) || !ID.test(id)) throw new Error('Invalid memory identity');
        return path.join(folders[kind], `${id}.md`);
    }
    function entries(file) {
        let text;
        try { if (!fs.lstatSync(file).isFile()) return []; text = fs.readFileSync(file, 'utf8'); } catch { return []; }
        const parts = text.split(ENTRY), result = [];
        for (let index = 1; index + HEADER_PARTS - 1 < parts.length; index += HEADER_PARTS) {
            const [at, userId, number, message, reply, body] = parts.slice(index, index + HEADER_PARTS);
            result.push({ at: Number(at), userId, number: Number(number), message, reply, body });
        }
        return result;
    }
    const render = entry => `<!-- entry ${entry.at} ${entry.userId} ${entry.number} ${entry.message} ${entry.reply} -->\n${entry.body}`;
    // Beside each memory: the next entry number (never reused), and messages the
    // user removed, which stay out of later context.
    const stateFile = (kind, id) => location(kind, id).replace(/\.md$/, '.json');
    function stateOf(kind, id) {
        const empty = { next: 1, version: 0, hidden: [] };
        try { return { ...empty, ...JSON.parse(fs.readFileSync(stateFile(kind, id), 'utf8')) }; }
        catch { return empty; }
    }
    function saveState(kind, id, value) {
        const file = stateFile(kind, id);
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
    }
    const size = list => Buffer.byteLength(list.map(render).join(''));
    function write(file, list, limit = maxBytes) {
        const oldest = cutoff();
        const kept = list.filter(entry => entry.at >= oldest);
        while (kept.length && size(kept) > limit) kept.shift();
        if (!kept.length) return fs.rmSync(file, { force: true });
        fs.writeFileSync(`${file}.tmp`, kept.map(render).join(''), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
    }
    // Text can never imitate an entry header.
    const safe = text => String(text).replace(/<!--/g, '<! --');
    const all = () => Object.entries(folders).flatMap(([kind, folder]) => fs.readdirSync(folder)
        .filter(name => name.endsWith('.md')).map(name => ({ kind, id: name.slice(0, -3), file: path.join(folder, name) })));
    // One summary at a time, after the reply has gone out.
    const waiting = new Map();
    let running = false;
    function schedule(kind, id) {
        waiting.set(`${kind}/${id}`, [kind, id]);
        if (running) return;
        running = true;
        setImmediate(async () => {
            while (waiting.size) {
                const [key, identity] = waiting.entries().next().value;
                waiting.delete(key);
                try { await summarise(...identity); }
                catch { console.error('[AGENT] Memory could not be compacted'); }
            }
            running = false;
        });
    }
    async function summarise(kind, id) {
        const file = location(kind, id);
        const list = entries(file).filter(entry => entry.at >= cutoff());
        if (size(list) <= maxBytes) return;
        // The newest stay word for word, up to half the limit.
        let first = list.length;
        while (first > 0 && size(list.slice(first - 1)) <= maxBytes / 2) first -= 1;
        const older = list.slice(0, first);
        const before = stateOf(kind, id);
        let text = null;
        if (older.length) try { text = await compact(older.map(entry => entry.body).join('')); } catch { /* dropped below */ }
        const current = stateOf(kind, id), now = entries(file);
        const sources = new Set(older.map(entry => entry.number));
        // Something was deleted meanwhile: the summary may repeat it, so it is thrown away.
        if (!text || current.version !== before.version || now.filter(entry => sources.has(entry.number)).length !== sources.size) {
            return write(file, now);
        }
        const summaries = current.summaries || {};
        const ids = [...new Set(older.flatMap(entry => summaries[entry.number]?.sources || [entry.message, entry.reply]))];
        const authors = [...new Set(older.flatMap(entry => summaries[entry.number]?.authors || [entry.userId]))];
        // Dated by its oldest source, so it never outlives message retention.
        const summary = { at: Math.min(...older.map(entry => entry.at)), userId: 'summary', number: current.next, message: '-', reply: '-',
            body: `Summary of earlier exchanges: ${safe(text).trim()}\n\n` };
        const next = [summary, ...now.filter(entry => !sources.has(entry.number))];
        const present = Object.fromEntries(Object.entries(summaries).filter(([number]) => next.some(entry => entry.number === Number(number))));
        saveState(kind, id, { ...current, next: current.next + 1,
            summaries: { ...present, [summary.number]: { sources: ids.slice(-MAX_HIDDEN), authors } } });
        write(file, next);
    }

    return {
        // Sizes only; the text is read through `read`.
        list: () => all().flatMap(({ kind, id, file }) => { try { return [{ kind, id, bytes: fs.statSync(file).size }]; } catch { return []; } }),
        // False when there is nothing by that name.
        clear(kind, id) {
            if (!Object.hasOwn(folders, kind) || typeof id !== 'string' || !ID.test(id) || !fs.existsSync(location(kind, id))) return false;
            const current = stateOf(kind, id);
            saveState(kind, id, { ...current, version: current.version + 1, summaries: {} });
            fs.rmSync(location(kind, id), { force: true });
            return true;
        },
        state: stateOf,
        // `at` is the older of the two messages, so neither outlives retention.
        append(kind, id, { at, userId, speaker, question, answer, message, reply }) {
            const file = location(kind, id), current = stateOf(kind, id);
            const list = [...entries(file), { at, userId, number: current.next, message, reply,
                body: `**${safe(speaker)}:** ${safe(question)}\n**agent:** ${safe(answer)}\n\n` }];
            saveState(kind, id, { ...current, next: current.next + 1 });
            // With a summariser the file may wait at up to twice the limit.
            write(file, list, compact ? maxBytes * 2 : maxBytes);
            if (compact && size(entries(file)) > maxBytes) schedule(kind, id);
        },
        read(kind, id) {
            return this.entries(kind, id).map(entry => entry.body).join('').trim();
        },
        entries(kind, id) {
            const oldest = cutoff();
            return entries(location(kind, id)).filter(entry => entry.at >= oldest);
        },
        // Removes the entries numbered `from` to `to`; returns their numbers.
        remove(kind, id, from, to) {
            const file = location(kind, id), list = entries(file);
            const gone = list.filter(entry => entry.number >= from && entry.number <= to);
            if (!gone.length) return [];
            const current = stateOf(kind, id);
            // Hidden first: if the second write fails, less is remembered, not more.
            saveState(kind, id, { ...current, version: current.version + 1,
                hidden: [...current.hidden, ...gone.flatMap(entry => current.summaries?.[entry.number]?.sources || [entry.message, entry.reply])].slice(-MAX_HIDDEN) });
            // No new summary here, so no trimming beyond what was there.
            write(file, list.filter(entry => !gone.includes(entry)), maxBytes * 2);
            return gone.map(entry => entry.number);
        },
        removeUser(userId) {
            if (!ID.test(userId)) return;
            fs.rmSync(location('dm', userId), { force: true });
            fs.rmSync(stateFile('dm', userId), { force: true });
            for (const item of all().filter(item => item.kind === 'group')) {
                const list = entries(item.file), current = stateOf(item.kind, item.id);
                // A summary that drew on their messages goes as well.
                const theirs = entry => entry.userId === userId || !!current.summaries?.[entry.number]?.authors.includes(userId);
                // Also stops a summary being written right now.
                saveState(item.kind, item.id, { ...current, version: current.version + 1 });
                if (list.some(theirs)) write(item.file, list.filter(entry => !theirs(entry)), maxBytes * 2);
            }
        },
        // Applies retention, and drops files whose account or group is gone.
        sweep({ users, groups }) {
            for (const [kind, folder] of Object.entries(folders)) {
                for (const name of fs.readdirSync(folder)) {
                    if (name.endsWith('.json') && !(kind === 'dm' ? users : groups).has(name.slice(0, -5))) fs.rmSync(path.join(folder, name), { force: true });
                }
            }
            for (const item of all()) {
                const present = item.kind === 'dm' ? users : groups;
                if (!present.has(item.id)) fs.rmSync(item.file, { force: true });
                else {
                    const current = stateOf(item.kind, item.id);
                    const gone = entry => item.kind === 'group' && (entry.userId === 'summary'
                        ? !current.summaries?.[entry.number]?.authors.every(author => users.has(author)) : !users.has(entry.userId));
                    write(item.file, entries(item.file).filter(entry => !gone(entry)), maxBytes * 2);
                }
            }
            if (adminFile) write(adminFile, entries(adminFile), maxBytes * 2);
        },
    };
}
module.exports = { createMemory };
