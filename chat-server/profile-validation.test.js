// No installed dependencies needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cleanNickname, imageType } = require('./profile');

test('nicknames are trimmed, clearable and bounded', () => {
    assert.equal(cleanNickname('  小明  '), '小明');
    assert.equal(cleanNickname('👩‍💻 dev'), '👩‍💻 dev');
    assert.equal(cleanNickname('   '), null);
    assert.equal(cleanNickname('a'.repeat(32)), 'a'.repeat(32));
    assert.equal(cleanNickname('😀'.repeat(32)), '😀'.repeat(32));
    assert.equal(cleanNickname('a'.repeat(33)), undefined);
    for (const value of [undefined, 5, null]) assert.equal(cleanNickname(value), undefined);
});
test('nicknames cannot hide, reorder or imitate identities', () => {
    for (const value of ['a\nb', 'a\u0000', 'a\u202Eb', '\u2066x', 'ad\u200Bmin', '\u200D', '\u3164', 'x\u2028y',
        'x @bob', 'x ＠bob', '#user_1', '\uE000', '\u0301']) {
        assert.equal(cleanNickname(value), undefined, JSON.stringify(value));
    }
});
test('avatar type comes from the file content', () => {
    const file = head => Buffer.concat([Buffer.from(head, 'latin1'), Buffer.alloc(16)]);
    assert.equal(imageType(file('\x89PNG\r\n\x1a\n')).type, 'image/png');
    assert.equal(imageType(file('\xff\xd8\xff')).type, 'image/jpeg');
    assert.equal(imageType(file('GIF89a')).type, 'image/gif');
    assert.equal(imageType(file('RIFF\0\0\0\0WEBP')).type, 'image/webp');
    for (const head of ['<svg xmlns=', '<!doctype html>', 'RIFF\0\0\0\0WAVE', 'BM']) assert.equal(imageType(file(head)), null, head);
    assert.equal(imageType(Buffer.from('GIF89a')), null);
    assert.equal(imageType(undefined), null);
});
