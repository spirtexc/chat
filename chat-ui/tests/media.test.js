import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLink, embedsFor, splitLinks, uploadedMedia, MAX_EMBEDS_PER_MESSAGE } from '../src/utils/media.js';

const embed = 'https://www.youtube-nocookie.com/embed/0MNUJMzLZIM';

test('direct media links are classified by path extension', () => {
  assert.equal(classifyLink('https://media3.giphy.com/media/v1.abc/xyz/giphy.webp').kind, 'image');
  assert.equal(classifyLink('https://media.giphy.com/media/v1.abc/xyz/giphy.gif?cid=1').kind, 'image');
  assert.equal(classifyLink('http://example.com/a.MP4').kind, 'video');
  assert.equal(classifyLink('https://example.com/a.webm').kind, 'video');
  assert.equal(classifyLink('https://example.com/a.mp3').kind, 'audio');
  for (const link of ['https://example.com/a.svg', 'https://example.com/a.html', 'https://example.com/?f=a.gif',
    'https://user:pw@example.com/a.gif', 'javascript:alert(1)//a.gif', 'data:image/png;base64,AA.png', 'ftp://example.com/a.gif']) {
    assert.equal(classifyLink(link), null, link);
  }
});
test('YouTube watch, short and shorts links embed without autoplay', () => {
  for (const link of ['https://www.youtube.com/watch?v=0MNUJMzLZIM&pp=ugUEEgJlbg%3D%3D', 'https://youtu.be/0MNUJMzLZIM?si=x',
    'https://youtube.com/shorts/0MNUJMzLZIM', 'https://m.youtube.com/watch?v=0MNUJMzLZIM']) {
    assert.deepEqual(classifyLink(link), { kind: 'youtube', src: embed }, link);
  }
});
test('YouTube requires an exact host and a valid id', () => {
  for (const link of ['https://youtube.com.evil.test/watch?v=0MNUJMzLZIM', 'https://evilyoutube.com/watch?v=0MNUJMzLZIM',
    'https://youtu.be.evil.test/0MNUJMzLZIM', 'https://www.youtube.com:8443/watch?v=0MNUJMzLZIM',
    'https://www.youtube.com/watch?v=short', 'https://www.youtube.com/watch?v=0MNUJMzLZIM%22%3E', 'https://youtu.be/0MNUJMzLZIMx']) {
    assert.equal(classifyLink(link), null, link);
  }
});
test('text around links is preserved and punctuation is not part of the link', () => {
  const text = '看這個 https://a.test/x.gif。還有（https://en.wikipedia.org/wiki/A_(b)） see (https://a.test/y), <b>ok</b> http://';
  const segments = splitLinks(text);
  assert.equal(segments.map(s => s.value).join(''), text);
  assert.deepEqual(segments.filter(s => s.type === 'link').map(s => s.value),
    ['https://a.test/x.gif', 'https://en.wikipedia.org/wiki/A_(b)', 'https://a.test/y']);
  assert.deepEqual(splitLinks(''), []);
  assert.deepEqual(splitLinks(undefined), []);
});
test('embeds are deduplicated and capped', () => {
  const many = Array.from({ length: 20 }, (_, i) => `https://a.test/${i}.gif https://a.test/${i}.gif`).join(' ');
  assert.equal(embedsFor(splitLinks(many)).length, MAX_EMBEDS_PER_MESSAGE);
});
test('uploaded media uses an extension allowlist, never SVG or HTML', () => {
  assert.deepEqual(uploadedMedia('intro_edited.mp4'), { type: 'video/mp4', kind: 'video' });
  assert.equal(uploadedMedia('p.JPG').kind, 'image');
  assert.equal(uploadedMedia('s.m4a').kind, 'audio');
  for (const name of ['a.svg', 'a.html', 'a.pdf', 'mp4', 'a.constructor', '已過期', undefined]) assert.equal(uploadedMedia(name), null, String(name));
});
