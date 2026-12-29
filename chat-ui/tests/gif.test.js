import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeGif, gifFrameCount, pickFrames } from '../src/utils/gif.js';

// A minimal reader for what encodeGif writes, to check the pixels survive.
function decode(bytes) {
  const palette = bytes.subarray(13, 13 + 768);
  const frames = [];
  let at = 13 + 768, delay = 0;
  const blocks = () => {
    const data = [];
    while (bytes[at]) { data.push(...bytes.subarray(at + 1, at + 1 + bytes[at])); at += bytes[at] + 1; }
    at += 1;
    return data;
  };
  while (bytes[at] !== 0x3b) {
    if (bytes[at] === 0x21) {
      if (bytes[at + 1] === 0xf9) delay = (bytes[at + 4] | (bytes[at + 5] << 8)) * 10;
      at += 2; blocks(); continue;
    }
    assert.equal(bytes[at], 0x2c);
    const size = (bytes[at + 5] | (bytes[at + 6] << 8)) * (bytes[at + 7] | (bytes[at + 8] << 8));
    at += 11;
    const data = blocks();
    let held = 0, bits = 0, next = 0, width = 9, table = [], previous = null;
    const pixels = [];
    const read = () => {
      while (bits < width) { held |= data[next++] << bits; bits += 8; }
      const code = held & ((1 << width) - 1);
      held >>>= width; bits -= width;
      return code;
    };
    const reset = () => { table = Array.from({ length: 258 }, (_, i) => [i]); width = 9; previous = null; };
    reset();
    for (;;) {
      const code = read();
      if (code === 256) { reset(); continue; }
      if (code === 257) break;
      const entry = table[code] ?? [...previous, previous[0]];
      assert.ok(code <= table.length, 'code within table');
      pixels.push(...entry);
      if (previous && table.length < 4096) table.push([...previous, entry[0]]);
      if (table.length === 1 << width && width < 12) width += 1;
      previous = entry;
    }
    assert.equal(pixels.length, size);
    frames.push({ delay, colours: pixels.map(i => i === 255 ? null : [...palette.subarray(i * 3, i * 3 + 3)]) });
  }
  return frames;
}

test('encoded frames read back with their pixels, holes and delays', () => {
  // Noise in few colours forces long code tables, including the 4096 reset.
  const side = 160;
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647);
  const colours = [[0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0], [0, 0, 255], null];
  const source = [0, 1].map(() => Array.from({ length: side * side }, () => colours[random() % colours.length]));
  const frames = source.map((pixels, n) => ({
    delay: 100 + n * 50,
    data: Uint8ClampedArray.from(pixels.flatMap(colour => colour ? [...colour, 255] : [0, 0, 0, 0])),
  }));
  const gif = encodeGif(side, side, frames);
  assert.equal(String.fromCharCode(...gif.subarray(0, 6)), 'GIF89a');
  assert.equal(gifFrameCount(gif, 10), 2);
  const decoded = decode(gif);
  assert.deepEqual(decoded.map(frame => frame.delay), [100, 150]);
  decoded.forEach((frame, n) => assert.deepEqual(frame.colours, source[n]));
});

test('many colours are reduced to a palette close to the original', () => {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) data.set([x * 4, y * 4, (x + y) * 2, 255], (y * 64 + x) * 4);
  const [frame] = decode(encodeGif(64, 64, [{ data, delay: 100 }]));
  const error = frame.colours.reduce((sum, colour, i) => sum + colour.reduce((s, v, c) => s + Math.abs(v - data[i * 4 + c]), 0), 0);
  assert.ok(error / (64 * 64 * 3) < 10);
});

test('frames are dropped evenly', () => {
  assert.deepEqual(pickFrames(3, 10), [0, 1, 2]);
  assert.deepEqual(pickFrames(10, 4), [0, 2, 5, 7]);
});
