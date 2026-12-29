// No installed dependencies needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTickets, streamType } = require('./media-tickets');

test('tickets are scoped to one file, expire and are bounded per session', () => {
    let time = 0;
    const tickets = createTickets({ ttlMs: 1000, perSession: 2, now: () => time });
    const first = tickets.issue('s1', 'alice', 'file_a');
    assert.equal(tickets.read(first.value, 'file_a').userId, 'alice');
    assert.equal(tickets.read(first.value, 'file_b'), null);
    for (const value of [undefined, '', 'nope', ['a']]) assert.equal(tickets.read(value, 'file_a'), null);
    const other = tickets.issue('s2', 'bob', 'file_a');
    tickets.issue('s1', 'alice', 'file_b');
    tickets.issue('s1', 'alice', 'file_c');
    assert.equal(tickets.read(first.value, 'file_a'), null, 'oldest of the session is dropped');
    assert.ok(tickets.read(other.value, 'file_a'));
    time = 1000;
    assert.equal(tickets.read(other.value, 'file_a'), null);
});
test('only audio and video extensions can be streamed', () => {
    assert.equal(streamType('clip.MP4'), 'video/mp4');
    assert.equal(streamType('a.mp3'), 'audio/mpeg');
    for (const name of ['a.svg', 'a.html', 'a.png', 'mp4', 'a.constructor', undefined]) assert.equal(streamType(name), null);
});
