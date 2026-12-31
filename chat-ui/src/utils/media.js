// Pure parsing/classification helpers for links and uploaded media. No DOM access.

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
export const MAX_EMBEDS_PER_MESSAGE = 20;

const LINK_KINDS = {
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image',
    mp4: 'video', webm: 'video',
    mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio', aac: 'audio', flac: 'audio', opus: 'audio',
};

// Allowlist only: the blob is always re-typed from this table, so SVG/HTML can
// never be rendered from an uploaded file, whatever its declared MIME type.
const UPLOAD_TYPES = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    avif: 'image/avif', bmp: 'image/bmp',
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', ogv: 'video/ogg',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', aac: 'audio/aac',
    flac: 'audio/flac', opus: 'audio/ogg',
};

function extensionOf(name) {
    const match = /\.([a-z0-9]+)$/i.exec(name || '');
    return match ? match[1].toLowerCase() : '';
}

function lookup(table, name) {
    const extension = extensionOf(name);
    return Object.hasOwn(table, extension) ? table[extension] : null;
}

export function uploadedMedia(fileName) {
    const type = lookup(UPLOAD_TYPES, fileName);
    return type ? { type, kind: type.split('/')[0] } : null;
}

function parseHttpUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
    } catch {
        return null;
    }
}

function youtubeId(url) {
    if (url.port) return null;
    let id = null;
    if (url.hostname === 'youtu.be') {
        id = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    } else if (YOUTUBE_HOSTS.has(url.hostname)) {
        id = url.pathname === '/watch' ? url.searchParams.get('v')
            : /^\/shorts\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    }
    return id && YOUTUBE_ID.test(id) ? id : null;
}

export function classifyLink(value) {
    const url = parseHttpUrl(value);
    // Credentials in a URL are never auto-loaded.
    if (!url || url.username || url.password) return null;
    const id = youtubeId(url);
    if (id) return { kind: 'youtube', src: `https://www.youtube-nocookie.com/embed/${id}` };
    const kind = lookup(LINK_KINDS, url.pathname);
    return kind ? { kind, src: url.href } : null;
}

// Drop sentence punctuation and unmatched closing brackets after a URL.
function trimUrl(raw) {
    const pairs = { ')': '(', ']': '[', '}': '{' };
    let url = raw;
    for (;;) {
        const last = url.at(-1);
        if ('.,;:!?*~'.includes(last)) url = url.slice(0, -1);
        else if (pairs[last] && url.split(last).length > url.split(pairs[last]).length) url = url.slice(0, -1);
        else return url;
    }
}

// Links pasted back to back arrive glued together. Start a new link at each
// inner http(s):// unless the preceding character shows it is part of the outer
// URL (?url=https://..., web.archive.org/web/2020/https://...).
function splitGlued(raw) {
    return raw.split(/(?<=[^/=?&#:,;+|@%([{])(?=https?:\/\/)/i);
}

// Splits text into { type: 'text' | 'link' } segments whose values concatenate
// back to the original string.
export function splitLinks(text) {
    const segments = [];
    let end = 0;
    for (const match of String(text ?? '').matchAll(URL_PATTERN)) {
        let start = match.index;
        for (const part of splitGlued(match[0])) {
            const value = trimUrl(part);
            if (parseHttpUrl(value)) {
                if (start > end) segments.push({ type: 'text', value: text.slice(end, start) });
                segments.push({ type: 'link', value });
                end = start + value.length;
            }
            start += part.length;
        }
    }
    if (end < String(text ?? '').length) segments.push({ type: 'text', value: String(text).slice(end) });
    return segments;
}

// One embed per media link, repeats included, in message order.
export function embedsFor(segments) {
    return segments
        .map(segment => segment.type === 'link' && classifyLink(segment.value))
        .filter(Boolean)
        .slice(0, MAX_EMBEDS_PER_MESSAGE);
}

// The embed of a message that is nothing but one embeddable link, else null.
export function soleEmbed(segments) {
  const links = segments.filter(segment => segment.type === 'link');
  if (links.length !== 1 || segments.some(segment => segment.type === 'text' && segment.value.trim())) return null;
  return classifyLink(links[0].value);
}

// What a message may load by itself. The assistant's messages load nothing: an
// address it wrote could carry conversation text to another server.
export function messageEmbeds(message) {
    const segments = splitLinks(message.content);
    return message.bot ? { segments, embeds: [], sole: null }
        : { segments, embeds: embedsFor(segments), sole: soleEmbed(segments) };
}

// A space to put before pasted text when it would otherwise glue a link onto the
// link just before the caret.
export function pasteSeparator(before, pasted) {
    if (!/^https?:\/\//i.test(pasted)) return '';
    const last = splitLinks(before).at(-1);
    return last?.type === 'link' && !/[/=?&#:,;+|@%([{]$/.test(before) ? ' ' : '';
}
