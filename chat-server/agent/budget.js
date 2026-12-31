'use strict';
// One sliding minute of model requests shared by both agents. The bot may never
// take the last `reserve`, which stay for the administrator.
function createBudget({ perMinute = 40, reserve = 10, windowMs = 60_000, now = Date.now } = {}) {
    let used = [];
    return {
        take(kind) {
            const time = now();
            used = used.filter(entry => entry.time > time - windowMs);
            if (used.length >= perMinute) return false;
            if (kind !== 'admin' && used.filter(entry => entry.kind !== 'admin').length >= Math.max(0, perMinute - reserve)) return false;
            // Summaries come last: only while half of the bot's share is unused.
            if (kind === 'background' && used.length >= (perMinute - reserve) / 2) return false;
            used.push({ time, kind });
            return true;
        },
    };
}
module.exports = { createBudget };
