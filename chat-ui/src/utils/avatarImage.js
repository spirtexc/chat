import { encodeGif, gifFrameCount, pickFrames } from './gif.js';

export const AVATAR_MAX_BYTES = 512 * 1024;

// Tried in order until the GIF fits; an avatar is shown at 72px at most.
const ATTEMPTS = [
  { side: 160, frames: 60 }, { side: 128, frames: 45 }, { side: 96, frames: 30 },
  { side: 72, frames: 20 }, { side: 48, frames: 10 },
];

async function decodeStill(file) {
  try {
    return await createImageBitmap(file);
  } catch {
    // Some very large images decode through an <img> where the bitmap call fails.
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally { URL.revokeObjectURL(url); }
  }
}

// Draws the centred square of `source` onto a new canvas.
function square(source, width, height, side) {
  const crop = Math.min(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(side, crop);
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(source,
    (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, canvas.width, canvas.height);
  return canvas;
}

async function still(file) {
  const source = await decodeStill(file);
  const canvas = square(source, source.width, source.height, 256);
  source.close?.();
  // At most 256x256, so even an incompressible PNG stays under the limit.
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('empty')), 'image/png'));
}

async function shrinkAnimation(bytes) {
  const decoder = new ImageDecoder({ data: bytes, type: 'image/gif' });
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const count = decoder.tracks.selectedTrack.frameCount;
    const wanted = new Set(pickFrames(count, ATTEMPTS[0].frames));
    const kept = [];
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      if (wanted.has(i)) kept.push({ canvas: square(image, image.displayWidth, image.displayHeight, ATTEMPTS[0].side), delay: 0 });
      // A skipped frame's time goes to the one before it, so the speed is unchanged.
      const lasted = (image.duration ?? 0) / 1000;
      // Browsers play delays of 10 ms or less as 100 ms.
      kept[kept.length - 1].delay += lasted > 10 ? lasted : 100;
      image.close();
    }
    for (const attempt of ATTEMPTS) {
      const chosen = pickFrames(kept.length, attempt.frames);
      let side;
      const frames = chosen.map((from, i) => {
        const canvas = square(kept[from].canvas, kept[from].canvas.width, kept[from].canvas.height, attempt.side);
        side = canvas.width;
        const delay = kept.slice(from, chosen[i + 1] ?? kept.length).reduce((sum, frame) => sum + frame.delay, 0);
        return { data: canvas.getContext('2d').getImageData(0, 0, side, side).data, delay };
      });
      const gif = encodeGif(side, side, frames);
      if (gif.length <= AVATAR_MAX_BYTES) return new Blob([gif], { type: 'image/gif' });
    }
    throw new Error('Animation does not fit');
  } finally { decoder.close(); }
}

// Returns { image, stillFrame } with image.size <= AVATAR_MAX_BYTES. A GIF that
// already fits is kept as it is; stillFrame reports a lost animation.
export async function prepareAvatar(file) {
  const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
  const isGif = /^GIF8[79]a$/.test(String.fromCharCode(...head));
  if (!isGif) return { image: await still(file), stillFrame: false };
  if (file.size <= AVATAR_MAX_BYTES) return { image: file, stillFrame: false };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const animated = gifFrameCount(bytes) > 1;
  if (animated && globalThis.ImageDecoder) {
    try { return { image: await shrinkAnimation(bytes), stillFrame: false }; }
    catch { /* fall back to the first frame */ }
  }
  return { image: await still(file), stillFrame: animated };
}
