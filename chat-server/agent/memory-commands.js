'use strict';
// /memory and /memory delete, for the chat assistant and the administrator
// agent. Handled by code: no model call and no model limit.
const PAGE = 10;
const HELP = '指令：/memory 查看記憶，/memory delete 3（或 2-4）刪除。(Commands: /memory, /memory delete 3 or 2-4.)';

function parseCommand(content) {
    const text = String(content).trim();
    if (!/^\/memory(\s|$)/i.test(text)) return null;
    const rest = text.slice('/memory'.length).trim();
    if (/^\d{0,4}$/.test(rest)) return { type: 'list', page: Number(rest) || 1 };
    const found = /^(?:delete|删除|刪除)\s*(\d{1,9})(?:\s*-\s*(\d{1,9}))?$/i.exec(rest);
    return found ? { type: 'delete', from: Number(found[1]), to: Number(found[2] || found[1]) } : { type: 'help' };
}

const preview = (text, length) => [...text.replace(/\s+/g, ' ').trim()].slice(0, length).join('');
function line(entry) {
    if (entry.userId === 'summary') return `#${entry.number} [摘要 summary] ${preview(entry.body.replace(/^Summary of earlier exchanges:/, ''), 100)}`;
    const [question, answer = ''] = entry.body.split('\n**agent:** ');
    return `#${entry.number} ${preview(question.replace(/^\*\*[^\n]*?:\*\* /, ''), 60)} → ${preview(answer, 40)}`;
}

// `identity` is the memory of the conversation the command came from.
function runCommand(memory, identity, command) {
    try {
        if (command.type === 'help') return HELP;
        if (command.type === 'delete') {
            const removed = memory.remove(...identity, command.from, command.to);
            return removed.length ? `已刪除 ${removed.map(number => `#${number}`).join(' ')}。(Deleted.)` : '沒有這個編號。(No entry with that number.)';
        }
        const all = memory.entries(...identity).reverse();
        if (!all.length) return '目前沒有記憶。(Nothing is remembered.)';
        const pages = Math.ceil(all.length / PAGE), page = Math.min(command.page, pages);
        return [`記憶 (Memory) ${page}/${pages}`, ...all.slice((page - 1) * PAGE, page * PAGE).map(line), HELP].join('\n');
    } catch {
        console.error('[AGENT] Memory command failed');
        return '記憶指令失敗，請稍後再試。(The memory command failed.)';
    }
}
module.exports = { parseCommand, runCommand };
