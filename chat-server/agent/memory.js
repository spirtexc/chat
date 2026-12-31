'use strict';
// One Markdown file per private chat with the bot and one per group, written by
// the server from the shortened exchanges. File names come from internal ids.
// Kept in the data area and left out of backups.
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ENTRY = /<!-- entry (\d+) ([A-Za-z0-9_-]+) -->\n/g;

function createMemory(directory, { maxBytes = 8 * 1024, cutoff = () => 0 } = {}) {
    const folders = { dm: path.join(directory, 'dm'), group: path.join(directory, 'group') };
    for (const folder of Object.values(folders)) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    function location(kind, id) {
        if (!Object.hasOwn(folders, kind) || !ID.test(id)) throw new Error('Invalid memory identity');
        return path.join(folders[kind], `${id}.md`);
    }
    function entries(file) {
        let text;
        try { if (!fs.lstatSync(file).isFile()) return []; text = fs.readFileSync(file, 'utf8'); } catch { return []; }
        const parts = text.split(ENTRY), result = [];
        for (let index = 1; index + 2 < parts.length; index += 3) result.push({ at: Number(parts[index]), userId: parts[index + 1], body: parts[index + 2] });
        return result;
    }
    const render = entry => `<!-- entry ${entry.at} ${entry.userId} -->\n${entry.body}`;
    function write(file, list) {
        const oldest = cutoff();
        const kept = list.filter(entry => entry.at >= oldest);
        while (kept.length && Buffer.byteLength(kept.map(render).join('')) > maxBytes) kept.shift();
        if (!kept.length) return fs.rmSync(file, { force: true });
        fs.writeFileSync(`${file}.tmp`, kept.map(render).join(''), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
    }
    // Text can never imitate an entry header.
    const safe = text => String(text).replace(/<!--/g, '<! --');
    const all = () => Object.entries(folders).flatMap(([kind, folder]) => fs.readdirSync(folder)
        .filter(name => name.endsWith('.md')).map(name => ({ kind, id: name.slice(0, -3), file: path.join(folder, name) })));
    return {
        // Sizes only; the text is read through `read`.
        list: () => all().flatMap(({ kind, id, file }) => { try { return [{ kind, id, bytes: fs.statSync(file).size }]; } catch { return []; } }),
        // False when there is nothing by that name.
        clear(kind, id) {
            if (!Object.hasOwn(folders, kind) || typeof id !== 'string' || !ID.test(id) || !fs.existsSync(location(kind, id))) return false;
            fs.rmSync(location(kind, id), { force: true });
            return true;
        },
        // `at` is the older of the two messages, so neither outlives retention.
        append(kind, id, { at, userId, speaker, question, answer }) {
            const file = location(kind, id);
            write(file, [...entries(file), { at, userId, body: `**${safe(speaker)}:** ${safe(question)}\n**agent:** ${safe(answer)}\n\n` }]);
        },
        read(kind, id) {
            const oldest = cutoff();
            return entries(location(kind, id)).filter(entry => entry.at >= oldest).map(entry => entry.body).join('').trim();
        },
        removeUser(userId) {
            if (!ID.test(userId)) return;
            fs.rmSync(location('dm', userId), { force: true });
            for (const item of all().filter(item => item.kind === 'group')) {
                const list = entries(item.file);
                if (list.some(entry => entry.userId === userId)) write(item.file, list.filter(entry => entry.userId !== userId));
            }
        },
        // Applies retention, and drops files whose account or group is gone.
        sweep({ users, groups }) {
            for (const item of all()) {
                const present = item.kind === 'dm' ? users : groups;
                if (!present.has(item.id)) fs.rmSync(item.file, { force: true });
                else write(item.file, entries(item.file).filter(entry => item.kind === 'dm' || users.has(entry.userId)));
            }
        },
    };
}
module.exports = { createMemory };
