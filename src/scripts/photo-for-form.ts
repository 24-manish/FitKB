import { loadImage, makeCanvas } from '../lib/canvas';
import { compressExact } from '../lib/compress-image';
import { compose, fit, inkOnWhite, MAX_ZOOM, minZoom, pan, pictureHeight, turn, type Picture, type View } from '../lib/crop';
import { inkBounds, removePaper } from '../lib/sign-pdf';
import { $, addResult, baseName, clearResults, KB, onFiles, run, setStatus, UserError } from '../lib/ui';

const stage = $<HTMLCanvasElement>('#stage');
const zoom = $<HTMLInputElement>('#zoom');
const make = $<HTMLButtonElement>('#make');
const input = (id: string) => $<HTMLInputElement>(`#${id}`);
const [width, height, dpi, max, min, caption, name, date] = ['width', 'height', 'dpi', 'max', 'min', 'caption', 'name', 'date'].map(input);
const clean = input('clean');
const ink = $<HTMLSelectElement>('#ink');
const unit = $<HTMLSelectElement>('#unit');
const presets = [...document.querySelectorAll<HTMLButtonElement>('[data-w]')];

const STAGE = 840;
const PREVIEW = 2000;
const MAX_PIXELS = 16_000_000;

let file: File;
let photo: ImageBitmap | null = null;
/** A smaller copy of the photo, so dragging stays smooth. */
let copy: HTMLCanvasElement;
/** The cleaned-up signature, while that option is on, and the photo's view to go back to. */
let signature: { canvas: HTMLCanvasElement; before: View } | null = null;
/** What is being cropped: `full` for the result and `small` for the preview. */
let full: Picture | null = null;
let small: Picture;
const START: View = { x: 0.5, y: 0.5, zoom: 1, turns: 0 };
let view = START;
/** Keep all of the picture in the frame, whatever its shape, until the user zooms. */
let whole = false;
/** Last valid output size in pixels. */
let size = { w: 413, h: 531 };
/** Goes up with every change, so a result for old settings is never shown. */
let version = 0;
let loads = 0;

const inches = (u: string) => (u === 'cm' ? 1 / 2.54 : 1 / 25.4);
const toPixels = (v: number) => Math.round(unit.value === 'px' ? v : v * inches(unit.value) * dpi.valueAsNumber);
const lines = () => (caption.checked ? [name.value.trim(), date.value.trim()].filter(Boolean) : []);

function readSize() {
  if (unit.value !== 'px' && !(dpi.valueAsNumber >= 50 && dpi.valueAsNumber <= 1200)) throw new UserError('Enter a DPI from 50 to 1200. If the form gives none, use 300.');
  const [w, h] = [toPixels(width.valueAsNumber), toPixels(height.valueAsNumber)];
  if (!(w >= 10 && h >= 10)) throw new UserError('Enter the width and height your form asks for.');
  if (w > 5000 || h > 5000 || w * h > MAX_PIXELS) throw new UserError(`${w} × ${h} pixels is too large. Check the unit and the DPI.`);
  return { w, h };
}

const frame = () => [size.w, pictureHeight(size.h, lines().length)] as const;

function draw() {
  if (!full) return;
  const [w, h] = frame();
  view = fit(small, whole ? { ...view, zoom: 0 } : view, w, h);
  zoom.min = String(Math.log2(minZoom(small, view.turns, w, h)));
  zoom.max = String(Math.log2(MAX_ZOOM));
  zoom.value = String(Math.log2(view.zoom));
  const k = STAGE / Math.max(size.w, size.h);
  const { canvas } = compose(small, view, Math.max(1, Math.round(size.w * k)), Math.max(1, Math.round(size.h * k)), lines());
  stage.width = canvas.width;
  stage.height = canvas.height;
  stage.getContext('2d')!.drawImage(canvas, 0, 0);
  stage.style.maxWidth = `${canvas.width / 2}px`;
}

let queued = 0;
function changed() {
  version++;
  clearResults();
  setStatus('');
  cancelAnimationFrame(queued);
  queued = requestAnimationFrame(draw);
}

function settingsChanged() {
  const metric = unit.value !== 'px';
  $('#dpi-field').hidden = !metric;
  presets.forEach((p) => p.setAttribute('aria-pressed', String(p.dataset.unit === unit.value && +p.dataset.w! === width.valueAsNumber && +p.dataset.h! === height.valueAsNumber)));
  let text = '';
  try {
    size = readSize();
    if (metric) text = `That is ${size.w} × ${size.h} pixels.`;
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    text = e.message;
  }
  $('#pixels').textContent = text;
  changed();
}

presets.forEach((p) => p.addEventListener('click', () => {
  unit.value = lastUnit = p.dataset.unit!;
  width.value = p.dataset.w!;
  height.value = p.dataset.h!;
  settingsChanged();
}));
let lastUnit = unit.value;
unit.addEventListener('change', () => {
  // Keep the same picture size and show it in the new unit.
  const perInch = (u: string) => (u === 'px' ? dpi.valueAsNumber || 300 : 1 / inches(u));
  for (const el of [width, height]) {
    const v = (el.valueAsNumber / perInch(lastUnit)) * perInch(unit.value);
    if (v > 0) el.value = String(unit.value === 'px' ? Math.round(v) : +v.toFixed(2));
  }
  lastUnit = unit.value;
  settingsChanged();
});
for (const el of [width, height, dpi]) el.addEventListener('input', settingsChanged);
for (const el of [max, min, name, date]) el.addEventListener('input', changed);
caption.addEventListener('change', () => {
  $('#caption-fields').hidden = !caption.checked;
  if (caption.checked && !date.value) {
    const d = new Date();
    date.value = [d.getDate(), d.getMonth() + 1, d.getFullYear()].map((n) => String(n).padStart(2, '0')).join('-');
  }
  changed();
});

// ---------- moving the picture ----------
const setZoom = (value: number) => { whole = false; view = fit(small, { ...view, zoom: value }, ...frame()); changed(); };
const move = (dx: number, dy: number) => { view = pan(small, view, ...frame(), dx, dy); changed(); };
zoom.addEventListener('input', () => setZoom(2 ** zoom.valueAsNumber));
$('#rotate').addEventListener('click', () => { view = turn(view); changed(); });

const fingers = new Map<number, { x: number; y: number }>();
const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
stage.addEventListener('pointerdown', (e) => {
  if (e.button || fingers.size === 2) return;
  stage.setPointerCapture(e.pointerId);
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
});
stage.addEventListener('pointermove', (e) => {
  const last = fingers.get(e.pointerId);
  if (!last) return;
  const before = fingers.size === 2 ? spread() : 0;
  const box = stage.getBoundingClientRect();
  const [, h] = frame();
  const [dx, dy] = [(e.clientX - last.x) / fingers.size, (e.clientY - last.y) / fingers.size];
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  move(dx / box.width, dy / (box.height * (h / size.h)));
  if (before > 0) setZoom((view.zoom * spread()) / before);
});
stage.addEventListener('lostpointercapture', (e) => fingers.delete(e.pointerId));
stage.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 0.1 : 0.02;
  const keys: Record<string, () => void> = {
    ArrowLeft: () => move(-step, 0), ArrowRight: () => move(step, 0), ArrowUp: () => move(0, -step), ArrowDown: () => move(0, step),
    '+': () => setZoom(view.zoom * 1.1), '=': () => setZoom(view.zoom * 1.1), '-': () => setZoom(view.zoom / 1.1),
  };
  if (!keys[e.key]) return;
  e.preventDefault();
  keys[e.key]();
});

// ---------- cleaning up a signature ----------
function showPhoto() {
  if (signature) { view = signature.before; signature.canvas.width = 0; }
  signature = null;
  whole = false;
  full = photo;
  small = copy;
  clean.checked = false;
  $('#ink-field').hidden = true;
  changed();
}

function cleanUp() {
  const { canvas, ctx } = makeCanvas(copy.width, copy.height);
  ctx.drawImage(copy, 0, 0);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  removePaper(pixels);
  const box = inkBounds(pixels);
  if (!box) {
    showPhoto();
    throw new UserError("Couldn't find a signature in this picture. Use a dark pen on plain white paper.");
  }
  ctx.putImageData(pixels, 0, 0);
  const done = inkOnWhite(canvas, box, ink.value === 'black');
  canvas.width = 0; // frees memory on phones
  if (signature) signature.canvas.width = 0;
  else { signature = { canvas: done, before: view }; view = { ...START, turns: view.turns }; whole = true; }
  signature.canvas = done;
  full = small = done;
  $('#ink-field').hidden = false;
  changed();
}

const startCleaning = () => run(null, async () => {
  const load = loads;
  changed();
  setStatus('Cleaning up the signature…');
  await new Promise((ok) => setTimeout(ok, 30)); // lets the message appear first
  if (load === loads && clean.checked) cleanUp();
});
clean.addEventListener('change', () => { if (clean.checked) void startCleaning(); else showPhoto(); });
ink.addEventListener('change', () => void startCleaning());

// ---------- opening and saving ----------
onFiles(([chosen]) => run(null, async () => {
  const load = ++loads;
  setStatus(`Opening ${chosen.name}…`);
  let bitmap: ImageBitmap;
  try {
    bitmap = await loadImage(chosen);
  } catch (e) {
    if (load !== loads) return;
    throw e;
  }
  if (load !== loads) return bitmap.close();
  photo?.close();
  photo = bitmap;
  file = chosen;
  const k = Math.min(1, PREVIEW / Math.max(bitmap.width, bitmap.height));
  const smaller = makeCanvas(bitmap.width * k, bitmap.height * k, '#fff');
  smaller.ctx.imageSmoothingQuality = 'high';
  smaller.ctx.drawImage(bitmap, 0, 0, smaller.canvas.width, smaller.canvas.height);
  copy = smaller.canvas;
  showPhoto();
  view = START;
  $('#editor').hidden = false;
  settingsChanged();
}));

make.addEventListener('click', () => run(make, async () => {
  clearResults();
  const { w, h } = readSize();
  if (!(max.valueAsNumber > 0)) throw new UserError('Enter the largest size in KB, for example 50.');
  if (min.validity.badInput || min.valueAsNumber < 0) throw new UserError('Enter the smallest size in KB, or leave it empty.');
  const limit = Math.floor(max.valueAsNumber * KB);
  // Counting 1024 here and 1000 above satisfies forms that count either way.
  const least = Math.ceil((min.valueAsNumber || 0) * 1024);
  if (least > limit - 4) throw new UserError('The smallest KB must be clearly below the largest, for example 20 and 50.');
  setStatus('Making your picture…');
  const mine = version;
  const text = lines();
  const { canvas, scale, textSize, edges } = compose(full!, view, w, h, text);
  const r = await compressExact(canvas, { limit, min: least, dpi: unit.value === 'px' ? undefined : Math.round(dpi.valueAsNumber) });
  if (mine !== version) return;
  const notes = [`${w} × ${h} pixels.`];
  if (r.padded) notes.push('Blank data was added to reach the smallest size. It does not change the picture.');
  if (edges && !signature) notes.push('The picture does not fill the frame, so the edges are white.');
  const warnings: string[] = [];
  if (scale > 1.2) warnings.push('This part of the picture had to be enlarged, so it may look soft. Use a larger photo or zoom out if you can.');
  if (r.quality < 0.5) warnings.push('Quality is low at this KB limit, so check that the picture is still clear.');
  if (text.length && textSize < 9) warnings.push('The name or date is very small. Check that it can be read.');
  addResult({ blob: r.blob, preview: r.blob, before: file.size, limit, name: `${baseName(file.name)}-${w}x${h}.jpg`, note: [...notes, ...warnings].join(' '), warn: warnings.length > 0 });
  setStatus('Done. Your picture is ready to download.');
}));

settingsChanged();
