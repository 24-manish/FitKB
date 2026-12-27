/** Geometry and ink clean-up for the Sign PDF tool. No DOM access in this file. */

/** A box on the displayed page. Every value is a fraction (0-1) of the page's width or height. */
export interface Box { x: number; y: number; w: number; h: number }
export interface Size { width: number; height: number }
/** The parts of a pdf.js viewport used here. */
export interface View extends Size { rotation: number; convertToPdfPoint(x: number, y: number): number[] }

const MIN_WIDTH = 0.015;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Height fraction that keeps a picture's shape on a given page. `aspect` = width / height. */
const heightFor = (w: number, aspect: number, page: Size) => (w * page.width) / aspect / page.height;

/** Builds a box of the wanted width, shrunk if needed so it fits on the page. */
export function fitBox(x: number, y: number, w: number, aspect: number, page: Size): Box {
  const widest = Math.min(1, 1 / heightFor(1, aspect, page));
  const width = clamp(w, Math.min(MIN_WIDTH, widest), widest);
  const h = heightFor(width, aspect, page);
  return { x: clamp(x, 0, 1 - width), y: clamp(y, 0, 1 - h), w: width, h };
}

export const moveBox = (b: Box, dx: number, dy: number): Box =>
  ({ ...b, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) });

/** Resizes from the bottom-right corner; the top-left corner stays put. */
export function resizeBox(b: Box, dx: number, dy: number): Box {
  const wanted = 1 + (dx * b.w + dy * b.h) / (b.w * b.w + b.h * b.h);
  const k = clamp(wanted, Math.min(1, MIN_WIDTH / b.w), Math.min((1 - b.x) / b.w, (1 - b.y) / b.h));
  return { ...b, w: b.w * k, h: b.h * k };
}

/** Same real size and same relative position on a page that may have another shape. */
export function copyBox(b: Box, aspect: number, from: Size, to: Size): Box {
  const size = fitBox(0, 0, (b.w * from.width) / to.width, aspect, to);
  const slide = (pos: number, len: number, newLen: number) => (len < 1 ? (pos / (1 - len)) * (1 - newLen) : 0);
  return { ...size, x: slide(b.x, b.w, size.w), y: slide(b.y, b.h, size.h) };
}

/** Where pdf-lib must draw a picture so it looks upright inside `b` on the displayed page. */
export function pdfPlacement(b: Box, view: View) {
  const at = (x: number, y: number) => view.convertToPdfPoint(x * view.width, y * view.height);
  const [x, y] = at(b.x, b.y + b.h);
  const right = at(b.x + b.w, b.y + b.h);
  const top = at(b.x, b.y);
  return {
    x, y, angle: view.rotation,
    width: Math.hypot(right[0] - x, right[1] - y),
    height: Math.hypot(top[0] - x, top[1] - y),
  };
}

export interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Smallest rectangle holding all visible pixels, or null if the picture is empty. */
export function inkBounds({ data, width, height }: Pixels) {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0, i = 3; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (data[i] < 16) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

export function hasTransparency({ data }: Pixels) {
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
  return clear > data.length / 4 / 50;
}

/**
 * Makes paper transparent, in place. Paper colour is measured separately in each part of the
 * photo, so a soft shadow across the page doesn't turn into a grey patch.
 */
export function removePaper(img: Pixels) {
  const { data, width, height } = img;
  const cols = clamp(Math.round(width / 110), 1, 12), rows = clamp(Math.round(height / 110), 1, 12);
  const paper = new Float32Array(cols * rows * 3);
  const counts = new Uint32Array(256);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x0 = Math.floor((c * width) / cols), x1 = Math.floor(((c + 1) * width) / cols);
    const y0 = Math.floor((r * height) / rows), y1 = Math.floor(((r + 1) * height) / rows);
    for (let ch = 0; ch < 3; ch++) {
      counts.fill(0);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) counts[data[(y * width + x) * 4 + ch]]++;
      let left = (x1 - x0) * (y1 - y0) * 0.25, v = 255; // 75th percentile: paper, not ink or glare
      while (v > 1 && (left -= counts[v]) > 0) v--;
      paper[(r * cols + c) * 3 + ch] = Math.max(v, 1);
    }
  }

  const n = width * height;
  const dark = new Float32Array(n);
  const ratio = new Float32Array(n * 3);
  for (let y = 0; y < height; y++) {
    const fy = clamp(((y + 0.5) * rows) / height - 0.5, 0, rows - 1), r0 = Math.floor(fy), r1 = Math.min(r0 + 1, rows - 1), ty = fy - r0;
    for (let x = 0; x < width; x++) {
      const fx = clamp(((x + 0.5) * cols) / width - 0.5, 0, cols - 1), c0 = Math.floor(fx), c1 = Math.min(c0 + 1, cols - 1), tx = fx - c0;
      const i = y * width + x;
      let min = 1;
      for (let ch = 0; ch < 3; ch++) {
        const p = (r: number, c: number) => paper[(r * cols + c) * 3 + ch];
        const base = (p(r0, c0) * (1 - tx) + p(r0, c1) * tx) * (1 - ty) + (p(r1, c0) * (1 - tx) + p(r1, c1) * tx) * ty;
        const v = Math.min(1, data[i * 4 + ch] / base);
        ratio[i * 3 + ch] = v;
        if (v < min) min = v;
      }
      dark[i] = 1 - min;
    }
  }

  // Scale to this pen: faint pencil and dark gel ink both end up solid.
  counts.fill(0);
  for (let i = 0; i < n; i++) counts[Math.floor(dark[i] * 255)]++;
  let rest = n * 0.005, peak = 255;
  while (peak > 0 && (rest -= counts[peak]) > 0) peak--;
  const full = Math.max(0.25, (peak / 255) * 0.75), none = Math.max(0.1, full * 0.35);

  for (let i = 0; i < n; i++) {
    const a = clamp((dark[i] - none) / (full - none), 0, 1);
    for (let ch = 0; ch < 3 && a > 0; ch++) data[i * 4 + ch] = 255 * clamp((ratio[i * 3 + ch] - (1 - a)) / a, 0, 1);
    data[i * 4 + 3] = a * 255;
  }
  dropSpecks(img, Math.max(6, n / 60000));
}

/** Clears isolated dots smaller than `minArea` pixels (dust, paper grain). */
function dropSpecks({ data, width, height }: Pixels, minArea: number) {
  const n = width * height;
  const seen = new Uint8Array(n);
  const queue = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (seen[start] || !data[start * 4 + 3]) continue;
    let head = 0, tail = 0;
    seen[start] = 1; queue[tail++] = start;
    while (head < tail) {
      const p = queue[head++], px = p % width;
      for (let dy = -width; dy <= width; dy += width) for (let dx = -1; dx <= 1; dx++) {
        const q = p + dy + dx;
        if (px + dx < 0 || px + dx >= width || q < 0 || q >= n || seen[q] || !data[q * 4 + 3]) continue;
        seen[q] = 1; queue[tail++] = q;
      }
    }
    if (tail < minArea) for (let k = 0; k < tail; k++) data[queue[k] * 4 + 3] = 0;
  }
}
