'use strict';
// Short-lived tickets let <video>/<audio> fetch one file without the bearer
// token in the URL. A ticket only names who asked; every request still checks
// the session and file access. Kept in memory, like sessions.
const crypto = require('node:crypto');

const STREAM_TYPES = {
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', opus: 'audio/ogg',
};

function streamType(fileName) {
    const extension = /\.([a-z0-9]+)$/i.exec(fileName || '')?.[1].toLowerCase();
    return extension && Object.hasOwn(STREAM_TYPES, extension) ? STREAM_TYPES[extension] : null;
}

function createTickets({ ttlMs, perSession = 100, now = Date.now }) {
    const tickets = new Map();
    return {
        issue(sessionToken, userId, fileId) {
            const mine = [];
            for (const [value, ticket] of tickets) {
                if (ticket.expiresAt <= now()) tickets.delete(value);
                else if (ticket.sessionToken === sessionToken) mine.push(value);
            }
            // Oldest first: a Map iterates in insertion order.
            for (const value of mine.slice(0, Math.max(0, mine.length - perSession + 1))) tickets.delete(value);
            const value = crypto.randomBytes(32).toString('base64url');
            const expiresAt = now() + ttlMs;
            tickets.set(value, { sessionToken, userId, fileId, expiresAt });
            return { value, expiresAt };
        },
        // The ticket, only while unexpired and only for the file it names.
        read(value, fileId) {
            const ticket = typeof value === 'string' ? tickets.get(value) : undefined;
            if (!ticket || ticket.expiresAt <= now()) return null;
            return fileId === undefined || ticket.fileId === fileId ? ticket : null;
        },
    };
}

module.exports = { createTickets, streamType };
