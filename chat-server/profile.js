'use strict';
// Validation and storage of user-chosen profile values. No installed dependencies.
const fs = require('node:fs');
const path = require('node:path');

const USERNAME = /^[A-Za-z0-9_.-]{3,32}$/;
const NICKNAME_MAX = 32;
const AVATAR_MAX_BYTES = 512 * 1024;
// Under archive/ so backups (including ones an older server verifies) carry them.
const AVATAR_DIRECTORY = path.join('archive', 'avatars');

// Controls, format characters (bidi overrides, zero width; the emoji joiner is
// allowed), line separators, unassigned or private-use code points, blank
// fillers, and the @/# that would let a nickname imitate a username or ID.
const FORBIDDEN = /[\p{Cc}\p{Co}\p{Cs}\p{Cn}\p{Zl}\p{Zp}@#\uFF20\uFF03\uFE6B\uFE5F\u115F\u1160\u2800\u3164\uFFA0]|(?!\u200D)\p{Cf}/u;

// Returns the nickname to store, null to clear it, or undefined when invalid.
function cleanNickname(value) {
    if (typeof value !== 'string' || value.length > 200) return undefined;
    const nickname = value.normalize('NFC').trim();
    if (!nickname) return null;
    if ([...nickname].length > NICKNAME_MAX || FORBIDDEN.test(nickname) || !/[^\s\p{M}\p{Cf}]/u.test(nickname)) return undefined;
    return nickname;
}

// The image type by content; the client's claimed type and name are ignored.
function imageType(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
    const ascii = (from, to) => bytes.toString('latin1', from, to);
    if (ascii(0, 8) === '\x89PNG\r\n\x1a\n') return { extension: 'png', type: 'image/png' };
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { extension: 'jpg', type: 'image/jpeg' };
    if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return { extension: 'gif', type: 'image/gif' };
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { extension: 'webp', type: 'image/webp' };
    return null;
}

// Removes avatar files no account refers to (e.g. after a failed commit).
function sweepAvatars(directory, users) {
    const used = new Set(Object.values(users).map(user => user.avatar?.file));
    for (const name of fs.readdirSync(directory)) {
        if (!used.has(name)) fs.rmSync(path.join(directory, name), { force: true });
    }
}

module.exports = { USERNAME, NICKNAME_MAX, AVATAR_MAX_BYTES, AVATAR_DIRECTORY, cleanNickname, imageType, sweepAvatars };
