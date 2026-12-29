// The little GIF writing and reading needed to shrink an animated avatar.
// Browsers can decode GIF animation but offer no encoder for it.
const TRANSPARENT = 255;

// Indices of the frames to keep when at most `max` of `count` may remain.
export function pickFrames(count, max) {
  const kept = Math.min(count, max);
  return Array.from({ length: kept }, (_, i) => Math.floor(i * count / kept));
}

// Number of images in a GIF file (stops early once `enough` is reached).
export function gifFrameCount(bytes, enough = 2) {
  const table = flags => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + table(bytes[10]);
  let frames = 0;
  const skipBlocks = () => { while (bytes[at]) at += bytes[at] + 1; at += 1; };
  while (at < bytes.length && frames < enough) {
    const block = bytes[at];
    if (block === 0x21) { at += 2; skipBlocks(); }
    else if (block === 0x2c) { frames += 1; at += 10 + table(bytes[at + 9]) + 1; skipBlocks(); }
    else break;
  }
  return frames;
}

// Median cut over a 15-bit colour histogram; returns at most 255 colours.
function buildPalette(histogram) {
  const colours = [];
  histogram.forEach((count, key) => {
    if (count) colours.push({ key, count, rgb: [key >> 10, (key >> 5) & 31, key & 31] });
  });
  const measure = list => {
    let channel = 0, range = 0;
    for (let c = 0; c < 3; c++) {
      let low = 31, high = 0;
      for (const colour of list) { low = Math.min(low, colour.rgb[c]); high = Math.max(high, colour.rgb[c]); }
      if (high - low > range) { range = high - low; channel = c; }
    }
    const total = list.reduce((sum, colour) => sum + colour.count, 0);
    return { list, channel, total, score: range * total };
  };
  const boxes = colours.length ? [measure(colours)] : [];
  while (boxes.length < TRANSPARENT) {
    let pick = -1;
    boxes.forEach((box, i) => { if (box.score > 0 && (pick < 0 || box.score > boxes[pick].score)) pick = i; });
    if (pick < 0) break;
    const { list, channel, total } = boxes[pick];
    list.sort((a, b) => a.rgb[channel] - b.rgb[channel]);
    let split = 0;
    for (let seen = 0; split < list.length - 1 && seen < total / 2; split++) seen += list[split].count;
    boxes.splice(pick, 1, measure(list.slice(0, split || 1)), measure(list.slice(split || 1)));
  }
  const palette = new Uint8Array(768);
  const index = new Uint8Array(32768);
  boxes.forEach(({ list, total }, i) => {
    for (let c = 0; c < 3; c++) {
      const mean = list.reduce((sum, colour) => sum + colour.rgb[c] * colour.count, 0) / total;
      palette[i * 3 + c] = Math.round(mean * 255 / 31);
    }
    for (const colour of list) index[colour.key] = i;
  });
  return { palette, index };
}

// LZW as GIF defines it, with 8-bit symbols.
function compress(pixels, out) {
  const clear = 256, end = 257;
  const bytes = [];
  let bits = 0, held = 0, size = 9, next = 258;
  const table = new Map();
  const emit = code => {
    held |= code << bits;
    bits += size;
    while (bits >= 8) { bytes.push(held & 255); held >>>= 8; bits -= 8; }
  };
  emit(clear);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const key = (prefix << 8) | pixels[i];
    const known = table.get(key);
    if (known !== undefined) { prefix = known; continue; }
    emit(prefix);
    if (next < 4096) {
      if (next === 1 << size) size += 1;
      table.set(key, next++);
    } else {
      emit(clear);
      table.clear();
      size = 9;
      next = 258;
    }
    prefix = pixels[i];
  }
  emit(prefix);
  if (next === 1 << size && size < 12) size += 1;
  emit(end);
  if (bits) bytes.push(held & 255);
  out.push(8);
  for (let at = 0; at < bytes.length; at += 255) {
    const block = bytes.slice(at, at + 255);
    out.push(block.length, ...block);
  }
  out.push(0);
}

// frames: [{ data: RGBA bytes of width*height, delay: milliseconds }]. Loops forever.
export function encodeGif(width, height, frames) {
  const histogram = new Uint32Array(32768);
  const keyOf = (data, at) => ((data[at] >> 3) << 10) | ((data[at + 1] >> 3) << 5) | (data[at + 2] >> 3);
  let transparent = false;
  for (const { data } of frames) {
    for (let at = 0; at < data.length; at += 4) {
      if (data[at + 3] < 128) transparent = true;
      else histogram[keyOf(data, at)] += 1;
    }
  }
  const { palette, index } = buildPalette(histogram);
  const word = value => [value & 255, value >> 8];
  const text = value => [...value].map(char => char.charCodeAt(0));
  const out = [...text('GIF89a'), ...word(width), ...word(height), 0xf7, 0, 0, ...palette,
    0x21, 0xff, 11, ...text('NETSCAPE2.0'), 3, 1, 0, 0, 0];
  const pixels = new Uint8Array(width * height);
  for (const { data, delay } of frames) {
    for (let i = 0; i < pixels.length; i++) pixels[i] = data[i * 4 + 3] < 128 ? TRANSPARENT : index[keyOf(data, i * 4)];
    // Whole frames; clear first only when a later frame may have holes.
    const control = transparent ? (2 << 2) | 1 : 1 << 2;
    const hundredths = Math.min(65535, Math.max(2, Math.round(delay / 10)));
    out.push(0x21, 0xf9, 4, control, ...word(hundredths), TRANSPARENT, 0,
      0x2c, 0, 0, 0, 0, ...word(width), ...word(height), 0);
    compress(pixels, out);
  }
  out.push(0x3b);
  return Uint8Array.from(out);
}
