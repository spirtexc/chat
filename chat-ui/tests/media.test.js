import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyLink, embedsFor, messageEmbeds, pasteSeparator, soleEmbed, splitLinks, uploadedMedia, MAX_EMBEDS_PER_MESSAGE } from '../src/utils/media.js';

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
test('repeated links embed as often as posted, up to the cap', () => {
  assert.equal(embedsFor(splitLinks('https://a.test/1.gif\nhttps://a.test/1.gif https://a.test/1.webp')).length, 3);
  const many = Array.from({ length: 30 }, (_, i) => `https://a.test/${i}.gif`).join(' ');
  assert.equal(embedsFor(splitLinks(many)).length, MAX_EMBEDS_PER_MESSAGE);
});
const links = text => splitLinks(text).filter(s => s.type === 'link').map(s => s.value);
test('links glued together by pasting are split', () => {
  const one = 'https://media3.giphy.com/media/v1.Y2lk/abc/giphy.webp';
  const two = 'https://media2.giphy.com/media/v1.Y2lk/def/giphy.webp';
  const three = 'http://media.giphy.com/media/ghi/giphy.gif?cid=1&ct=g';
  const text = `看${one}${two}${three}${one}`;
  assert.deepEqual(links(text), [one, two, three, one]);
  assert.equal(splitLinks(text).map(s => s.value).join(''), text);
  assert.equal(embedsFor(splitLinks(text)).length, 4);
});
test('a URL carried inside another URL stays one link', () => {
  for (const url of ['https://a.test/r?url=https://b.test/x.gif', 'https://web.archive.org/web/2020/https://b.test/',
    'https://a.test/?https://b.test', 'https://a.test/#https://b.test', 'https://a.test/?l=https://b.test,https://c.test',
    'https://a.test/p?q=see+https://b.test', 'https://a.test/?u=https%3A%2F%2Fb.test']) {
    assert.deepEqual(links(url), [url], url);
  }
});
test('only a message that is a single embeddable link hides its URL', () => {
  const sole = text => soleEmbed(splitLinks(text))?.kind ?? null;
  assert.equal(sole('https://youtu.be/0MNUJMzLZIM'), 'youtube');
  assert.equal(sole('  https://a.test/x.gif \n'), 'image');
  assert.equal(sole('https://a.test/x.mp4'), 'video');
  for (const text of ['看 https://a.test/x.gif', 'https://a.test/x.gif.', 'https://a.test/x.gif https://a.test/y.gif',
    'https://a.test/page', 'hello', '']) {
    assert.equal(sole(text), null, text);
  }
});
test('pasting a link right after a link inserts a space', () => {
  assert.equal(pasteSeparator('https://a.test/1.gif', 'https://a.test/2.gif'), ' ');
  for (const [before, pasted] of [['', 'https://a.test'], ['hi ', 'https://a.test'], ['https://a.test ', 'https://b.test'],
    ['https://a.test/?url=', 'https://b.test'], ['https://a.test/1.gif', 'more text']]) {
    assert.equal(pasteSeparator(before, pasted), '', before + pasted);
  }
});
test('uploaded media uses an extension allowlist, never SVG or HTML', () => {
  assert.deepEqual(uploadedMedia('intro_edited.mp4'), { type: 'video/mp4', kind: 'video' });
  assert.equal(uploadedMedia('p.JPG').kind, 'image');
  assert.equal(uploadedMedia('s.m4a').kind, 'audio');
  for (const name of ['a.svg', 'a.html', 'a.pdf', 'mp4', 'a.constructor', '已過期', undefined]) assert.equal(uploadedMedia(name), null, String(name));
});

test('nothing in an assistant message loads by itself', () => {
  const content = 'https://attacker.example/p.png?d=secret https://youtu.be/0MNUJMzLZIM https://attacker.example/a.mp3';
  assert.equal(messageEmbeds({ content }).embeds.length, 3);
  const bot = messageEmbeds({ content, bot: true });
  assert.deepEqual([bot.embeds, bot.sole], [[], null]);
  assert.equal(messageEmbeds({ content: 'https://attacker.example/p.png', bot: true }).sole, null);
});

test('the admin agent page renders model output as text only', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/components/AdminAgent.jsx', import.meta.url), 'utf8');
  assert.ok(!/dangerouslySetInnerHTML|<a[\s>]|<img|<iframe|<video|<audio/.test(source));
});
