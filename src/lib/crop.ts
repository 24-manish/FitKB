import { makeCanvas } from './canvas';

/** What part of a picture fills the frame. `x` and `y` are the frame's centre as fractions of the turned picture. */
export interface View {
  x: number; y: number;
  /** 1 just covers the frame; less leaves white edges. */ zoom: number;
  /** Quarter turns clockwise, 0 to 3. */ turns: number;
}
export type Picture = CanvasImageSource & { width: number; height: number };

export const MAX_ZOOM = 8;
const MAX_PIXELS = 16_000_000;

const turned = (p: { width: number; height: number }, turns: number) => (turns % 2 ? [p.height, p.width] : [p.width, p.height]);
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** The zoom at which the whole picture is visible. */
export function minZoom(p: Picture, turns: number, w: number, h: number) {
  const [pw, ph] = turned(p, turns);
  return Math.min(w / pw, h / ph) / Math.max(w / pw, h / ph);
}

/** Keeps the frame filled, or the picture centred where it is smaller than the frame. */
export function fit(p: Picture, v: View, w: number, h: number): View {
  const [pw, ph] = turned(p, v.turns);
  const zoom = clamp(v.zoom, minZoom(p, v.turns, w, h), MAX_ZOOM);
  const scale = Math.max(w / pw, h / ph) * zoom;
  const place = (at: number, half: number) => (half >= 0.5 ? 0.5 : clamp(at, half, 1 - half));
  return { turns: v.turns, zoom, x: place(v.x, w / (2 * scale * pw)), y: place(v.y, h / (2 * scale * ph)) };
}

/** Moves the picture by a distance given as fractions of the frame. */
export function pan(p: Picture, v: View, w: number, h: number, dx: number, dy: number): View {
  const [pw, ph] = turned(p, v.turns);
  const scale = Math.max(w / pw, h / ph) * v.zoom;
  return fit(p, { ...v, x: v.x - (dx * w) / (scale * pw), y: v.y - (dy * h) / (scale * ph) }, w, h);
}

export const turn = (v: View): View => ({ ...v, turns: (v.turns + 1) % 4, x: 1 - v.y, y: v.x });

/** Height left for the picture above the name and date. */
export const pictureHeight = (h: number, lines: number) => h - (lines ? Math.round(h * (0.02 + 0.085 * lines)) : 0);

/** Draws the finished picture: the crop, with any lines of text on a white strip below it. */
export function compose(p: Picture, view: View, w: number, h: number, lines: string[]) {
  const top = pictureHeight(h, lines.length);
  const v = fit(p, view, w, top);
  const [pw, ph] = turned(p, v.turns);
  const scale = Math.max(w / pw, top / ph) * v.zoom;

  // Large reductions go in halves, because some browsers skip pixels otherwise.
  let steps = Math.max(0, Math.floor(Math.log2(1 / scale)));
  while (steps && w * top * 4 ** steps > MAX_PIXELS) steps--;
  const f = 2 ** steps;
  let { canvas: crop, ctx } = makeCanvas(w * f, top * f, '#fff');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate((w * f) / 2, (top * f) / 2);
  ctx.scale(scale * f, scale * f);
  ctx.translate((0.5 - v.x) * pw, (0.5 - v.y) * ph);
  ctx.rotate((v.turns * Math.PI) / 2);
  ctx.drawImage(p, -p.width / 2, -p.height / 2);
  while (crop.width > w) {
    const half = makeCanvas(crop.width / 2, crop.height / 2);
    half.ctx.imageSmoothingQuality = 'high';
    half.ctx.drawImage(crop, 0, 0, half.canvas.width, half.canvas.height);
    crop.width = crop.height = 0; // frees memory on phones
    crop = half.canvas;
  }

  const out = makeCanvas(w, h, '#fff');
  out.ctx.drawImage(crop, 0, 0);
  let textSize = Infinity;
  out.ctx.fillStyle = '#000';
  out.ctx.textAlign = 'center';
  out.ctx.textBaseline = 'middle';
  lines.forEach((line, i) => {
    const font = (px: number) => `600 ${px}px Arial, "Noto Sans Devanagari", sans-serif`;
    let px = h * 0.07;
    out.ctx.font = font(px);
    px *= Math.min(1, (w * 0.94) / out.ctx.measureText(line).width);
    out.ctx.font = font(px);
    textSize = Math.min(textSize, px);
    out.ctx.fillText(line, w / 2, top + h * (0.01 + 0.085 * (i + 0.5)));
  });
  return { canvas: out.canvas, scale, textSize, edges: pw * scale < w - 1 || ph * scale < top - 1 };
}

/** Puts the ink found inside `box` of a see-through picture on white paper with a small margin. */
export function inkOnWhite(ink: HTMLCanvasElement, box: { x: number; y: number; width: number; height: number }, black: boolean) {
  const margin = Math.ceil(Math.max(box.width, box.height) * 0.04);
  const { canvas, ctx } = makeCanvas(box.width + 2 * margin, box.height + 2 * margin);
  ctx.drawImage(ink, box.x, box.y, box.width, box.height, margin, margin, box.width, box.height);
  if (black) {
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}
