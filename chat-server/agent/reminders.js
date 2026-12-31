'use strict';
// What the administrator should handle. Plain server rules, no model call.
const fs = require('node:fs');

const DAY = 24 * 60 * 60 * 1000;
const BURST_WINDOW = 10 * 60 * 1000;
const BURST_COUNT = 5;

// The largest number of failures any 10 minute window holds, per key.
function bursts(events, field) {
    const times = new Map();
    for (const event of events) {
        if (event.type !== 'login_failed' || !event[field]) continue;
        if (!times.has(event[field])) times.set(event[field], []);
        times.get(event[field]).push(event.at);
    }
    const result = [];
    for (const [value, list] of times) {
        list.sort((a, b) => a - b);
        let best = 0, last = 0;
        for (let end = 0, start = 0; end < list.length; end++) {
            while (list[end] - list[start] > BURST_WINDOW) start++;
            if (end - start + 1 >= best) { best = end - start + 1; last = list[end]; }
        }
        if (best >= BURST_COUNT) result.push({ value, count: best, at: last });
    }
    return result.sort((a, b) => b.at - a.at).slice(0, 10);
}

function diskFree(directory) {
    try {
        const stat = fs.statfsSync(directory);
        return stat.blocks ? stat.bavail / stat.blocks : null;
    } catch { return null; }
}

function computeReminders({ events, backup, freeRatio, now = Date.now() }) {
    const recent = events.filter(event => event.at >= now - DAY);
    const reminders = [];
    const errors = recent.filter(event => event.type === 'server_error');
    if (errors.length) {
        const last = errors.at(-1);
        reminders.push({ id: 'server_errors', level: 'error', at: last.at,
            text: `${errors.length} server error${errors.length === 1 ? '' : 's'} in the last 24 hours (latest: ${last.code || `${last.method} ${last.path} ${last.status}`}).` });
    }
    for (const [field, label] of [['username', 'account'], ['ip', 'address']]) {
        for (const burst of bursts(recent, field)) {
            reminders.push({ id: `logins_${field}_${burst.value}`, level: 'warning', at: burst.at,
                text: `${burst.count} failed sign-ins within 10 minutes for ${label} ${burst.value}.` });
        }
    }
    const failed = recent.filter(event => event.type === 'backup_failed').at(-1);
    // A later successful backup clears the stored error, and with it the reminder.
    if (backup?.error) {
        reminders.push({ id: 'backup', level: 'error', at: backup.lastAttempt || failed?.at || now, text: 'The last backup failed. Check Storage & maintenance.' });
    }
    if (freeRatio !== null && freeRatio < 0.10) {
        reminders.push({ id: 'disk', level: 'error', at: now, text: `Free disk space is ${(freeRatio * 100).toFixed(1)}% (under 10%).` });
    }
    return reminders;
}
module.exports = { computeReminders, diskFree };
