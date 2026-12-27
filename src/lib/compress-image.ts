import { loadImage, makeCanvas, toBlob } from './canvas';
import { formatSize, UserError } from './ui';

/** Phones (iOS above all) fail on canvases bigger than about 16 megapixels. */
const MAX_PIXELS = 16_000_000;
/** Below this JPEG quality blocks become obvious, so shrink the picture instead. */
const FLOOR = 0.5;
const TOP = 0.95;
/** Last resort: the smallest picture still worth having, at a poor quality. */
const MIN_SIDE = 160;
const LAST_QUALITY = 0.25;

export interface Compressed {
  blob: Blob; width: number; height: number;
  originalWidth: number; originalHeight: number;
  /** JPEG quality used, or null when the file was returned untouched. */ quality: number | null;
}

async function isJpeg(file: Blob) {
  const b = new Uint8Array(await file.slice(0, 3).arrayBuffer());
  return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

/** Finds the best quality from `low` to `top` that fits. `best` is the picture already made at `low`. */
async function raiseQuality(encode: (quality: number) => Promise<Blob>, limit: number, best: Blob, low: number, top: number) {
  let quality = low;
  let high = top;
  for (let i = 0; i < 7; i++) {
    const mid = i ? (low + high) / 2 : top;
    const blob = await encode(mid);
    if (blob.size <= limit) {
      low = mid; best = blob; quality = mid;
      if (mid === top) break;
    } else high = mid;
  }
  return { blob: best, quality };
}

/** Makes a JPG of at most `limit` bytes, keeping as many pixels as a decent quality allows. */
export async function compressImage(file: File, limit: number): Promise<Compressed> {
  const bitmap = await loadImage(file);
  const { width: originalWidth, height: originalHeight } = bitmap;
  const original = { originalWidth, originalHeight };
  if (file.size <= limit && (await isJpeg(file))) {
    bitmap.close();
    return { blob: file, width: originalWidth, height: originalHeight, quality: null, ...original };
  }

  const cap = Math.min(1, Math.sqrt(MAX_PIXELS / (originalWidth * originalHeight)));
  const work = makeCanvas(1, 1).canvas;
  const draw = (scale: number) => {
    // Resizing also clears the canvas, so paint the white background every time.
    work.width = Math.max(1, Math.floor(originalWidth * scale));
    work.height = Math.max(1, Math.floor(originalHeight * scale));
    const ctx = work.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, work.width, work.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, work.width, work.height);
  };
  const encode = (quality: number) => toBlob(work, 'image/jpeg', quality);
  const done = (blob: Blob, quality: number) => ({ blob, quality, width: work.width, height: work.height, ...original });

  try {
    draw(cap);
    let best = await encode(FLOOR);
    if (best.size > limit) {
      // Largest scale that fits at the quality floor.
      let high = cap;
      let low = Math.min(cap, MIN_SIDE / Math.max(originalWidth, originalHeight));
      draw(low);
      best = await encode(FLOOR);
      if (best.size > limit) {
        const last = await encode(LAST_QUALITY);
        if (last.size <= limit) return done(last, LAST_QUALITY);
        throw new UserError(`Couldn't get ${file.name} under ${formatSize(limit)}. The smallest we could make it is ${formatSize(last.size)}. Try a higher limit.`);
      }
      for (let i = 0; i < 9; i++) {
        const mid = Math.sqrt(low * high);
        draw(mid);
        const blob = await encode(FLOOR);
        if (blob.size <= limit) { low = mid; best = blob; } else high = mid;
      }
      draw(low);
    }
    // Use up the room that is left with better quality.
    const { blob, quality } = await raiseQuality(encode, limit, best, FLOOR, TOP);
    return done(blob, quality);
  } finally {
    bitmap.close();
    work.width = work.height = 0;
  }
}

/** Adds the print resolution and, if the file is under `min` bytes, blank comment data. Neither changes the picture. */
async function finishJpeg(blob: Blob, min: number, dpi?: number) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const jfif = bytes[2] === 0xff && bytes[3] === 0xe0 && String.fromCharCode(...bytes.subarray(6, 10)) === 'JFIF';
  if (jfif && dpi) bytes.set([1, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255], 13);
  const at = jfif ? 4 + (bytes[4] << 8 | bytes[5]) : 2;
  const comments: Uint8Array<ArrayBuffer>[] = [];
  for (let need = min - bytes.length; need > 0;) {
    const size = Math.max(4, Math.min(need, 65_537)); // marker, length, then up to 65,533 bytes
    const c = new Uint8Array(size).fill(0x20);
    c.set([0xff, 0xfe, (size - 2) >> 8, (size - 2) & 255]);
    comments.push(c);
    need -= size;
  }
  return { blob: new Blob([bytes.subarray(0, at), ...comments, bytes.subarray(at)], { type: 'image/jpeg' }), padded: comments.length > 0 };
}

/** Makes a JPG from `min` to `limit` bytes without changing the width or height. */
export async function compressExact(canvas: HTMLCanvasElement, { limit, min = 0, dpi }: { limit: number; min?: number; dpi?: number }) {
  const encode = (quality: number) => toBlob(canvas, 'image/jpeg', quality);
  const first = await encode(LAST_QUALITY);
  if (first.size > limit) {
    throw new UserError(`Couldn't get ${canvas.width} × ${canvas.height} pixels under ${formatSize(limit)}. The smallest we could make it is ${formatSize(first.size)}. Try a higher limit or a smaller width and height.`);
  }
  let best = await raiseQuality(encode, limit, first, LAST_QUALITY, TOP);
  if (best.blob.size < min && best.quality === TOP) best = await raiseQuality(encode, limit, best.blob, TOP, 1);
  return { quality: best.quality, ...(await finishJpeg(best.blob, min, dpi)) };
}
