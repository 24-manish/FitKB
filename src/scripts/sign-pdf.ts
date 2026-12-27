import { degrees, type PDFImage } from 'pdf-lib';
import { $, UserError, addResult, baseName, clearResults, onFiles, run, setStatus } from '../lib/ui';
import { loadImage, makeCanvas, toBlob } from '../lib/canvas';
import { openForEdit, openForView, renderPage, type PDFDocumentProxy } from '../lib/pdf';
import {
  copyBox, fitBox, hasTransparency, inkBounds, moveBox, pdfPlacement, removePaper, resizeBox,
  type Box, type Size, type View,
} from '../lib/sign-pdf';

/** A picture that can be placed any number of times. */
interface Asset { blob: Blob; url: string; width: number; height: number; label: string; /** Set for text: picture pixels per em. */ em?: number }
/** `group` ties together the copies made by "Copy to all pages". */
interface Item { asset: Asset; page: number; box: Box; group: number }

const BLANK = { file: '', bytes: new Uint8Array(), doc: null as PDFDocumentProxy | null };
let pdf = { ...BLANK };
let items: Item[] = [];
let selected: Item | null = null;
let page = 1;
let size: Size | null = null; // current page, in points as displayed
let loadId = 0, drawId = 0, groupId = 0;
/** Goes up on every edit, so a save that was overtaken by an edit is thrown away. */
let edits = 0;
const nodes = new Map<Item, HTMLElement>();

const stage = $('#stage');
const note = (text: string) => { $('#note').textContent = text; };
const free = (c: HTMLCanvasElement) => { c.width = c.height = 0; };
const viewOf = async (doc: PDFDocumentProxy, n: number): Promise<View> => (await doc.getPage(n)).getViewport({ scale: 1 });

function changed() {
  edits++;
  clearResults();
  setStatus('');
  note('');
}

// ---------- Opening a file ----------

function reset() {
  changed();
  void pdf.doc?.destroy();
  pdf = { ...BLANK };
  new Set(items.map((i) => i.asset)).forEach((a) => URL.revokeObjectURL(a.url));
  items = []; selected = null; size = null; page = 1; drawId++;
  nodes.clear();
  stage.querySelectorAll('canvas').forEach(free);
  stage.replaceChildren();
  $('#editor').hidden = true;
}

onFiles(([file]) => run(null, async () => {
  const id = ++loadId;
  reset();
  setStatus('Opening the PDF…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const doc = await openForView(bytes);
    // Find out now, not after the user has placed everything, if the file can't be edited.
    try { await openForEdit(bytes); } catch (e) { void doc.destroy(); throw e; }
    if (id !== loadId) { void doc.destroy(); return; }
    pdf = { file: file.name, bytes, doc };
  } catch (e) {
    if (id !== loadId) return;
    throw e;
  }
  $('#doc-name').textContent = file.name;
  const many = pdf.doc!.numPages > 1;
  $('#prev').hidden = $('#next').hidden = $('#copy-all').hidden = !many;
  $('#editor').hidden = false;
  await showPage(1);
  setStatus('');
}));

// ---------- Page viewer ----------

async function showPage(n: number) {
  const doc = pdf.doc;
  if (!doc) return;
  const id = ++drawId;
  page = n;
  size = null;
  select(null);
  $('#page-label').textContent = `Page ${n} of ${doc.numPages}`;
  $<HTMLButtonElement>('#prev').disabled = n === 1;
  $<HTMLButtonElement>('#next').disabled = n === doc.numPages;
  try {
    const { width, height } = await viewOf(doc, n);
    if (id !== drawId) return;
    size = { width, height };
    stage.style.aspectRatio = `${width} / ${height}`;
    stage.querySelectorAll('canvas').forEach(free);
    stage.replaceChildren();
    nodes.clear();
    items.filter((i) => i.page === n).forEach(addNode);
    await paint(id);
  } catch (e) {
    if (id === drawId) throw e; // a closed document also ends up here
  }
}

/** Draws the page picture sharp enough for the current screen, within phone memory limits. */
async function paint(id: number) {
  const s = size!;
  const px = stage.clientWidth * Math.min(window.devicePixelRatio || 1, 3);
  const scale = Math.min(px / s.width, Math.sqrt(12e6 / (s.width * s.height)), 8000 / Math.max(s.width, s.height));
  const { canvas } = await renderPage(pdf.doc!, page, scale);
  if (id !== drawId) return free(canvas);
  stage.querySelectorAll('canvas').forEach((c) => { free(c); c.remove(); });
  canvas.dataset.page = String(page);
  canvas.dataset.px = String(px);
  stage.prepend(canvas);
}

let resizeTimer = 0;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    const canvas = stage.querySelector('canvas');
    const px = stage.clientWidth * Math.min(window.devicePixelRatio || 1, 3);
    if (!canvas || !size || px < Number(canvas.dataset.px) * 1.15) return;
    const id = ++drawId;
    paint(id).catch((e) => { if (id === drawId) console.error(e); });
  }, 250);
}).observe(stage);

$('#prev').addEventListener('click', () => { if (page > 1) void run(null, () => showPage(page - 1)); });
$('#next').addEventListener('click', () => { if (page < (pdf.doc?.numPages ?? 0)) void run(null, () => showPage(page + 1)); });

// ---------- Items on the page ----------

function select(item: Item | null) {
  if (selected) nodes.get(selected)?.classList.remove('on');
  selected = item;
  if (item) nodes.get(item)?.classList.add('on');
  $<HTMLButtonElement>('#copy-all').disabled = $<HTMLButtonElement>('#delete').disabled = !item;
  $('#delete-all').hidden = !item || items.filter((i) => i.group === item.group).length < 2;
}

function place(item: Item) {
  const s = nodes.get(item)?.style;
  if (!s) return;
  const { x, y, w, h } = item.box;
  s.left = `${x * 100}%`; s.top = `${y * 100}%`; s.width = `${w * 100}%`; s.height = `${h * 100}%`;
}

function setBox(item: Item, box: Box) {
  item.box = box;
  place(item);
  changed();
}

function addNode(item: Item) {
  const el = document.createElement('div');
  el.className = 'item';
  el.tabIndex = 0;
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', item.asset.label);
  el.setAttribute('aria-describedby', 'keys');
  const img = document.createElement('img');
  img.src = item.asset.url; img.alt = ''; img.draggable = false;
  const grip = document.createElement('span');
  grip.className = 'grip';
  el.append(img, grip);
  nodes.set(item, el);
  place(item);
  stage.append(el);

  el.addEventListener('focus', () => select(item));
  el.addEventListener('pointerdown', (e) => {
    if (e.button || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    el.focus({ preventScroll: true });
    select(item);
    const from = item.box, change = e.target === grip ? resizeBox : moveBox;
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      const r = stage.getBoundingClientRect();
      setBox(item, change(from, (m.clientX - e.clientX) / r.width, (m.clientY - e.clientY) / r.height));
    };
    const end = (m: PointerEvent) => {
      if (m.pointerId !== e.pointerId) return;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', end);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', end);
  });
  el.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !size) return;
    const step = e.shiftKey ? 0.03 : 0.004;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const { box } = item;
    if (arrows[e.key]) setBox(item, moveBox(box, arrows[e.key][0] * step, (arrows[e.key][1] * step * size.width) / size.height));
    else if (e.key === '+' || e.key === '=') setBox(item, resizeBox(box, box.w * 0.05, box.h * 0.05));
    else if (e.key === '-' || e.key === '_') setBox(item, resizeBox(box, box.w * -0.05, box.h * -0.05));
    else if (e.key === 'Delete' || e.key === 'Backspace') remove([item]);
    else if (e.key === 'Escape') { el.blur(); select(null); }
    else return;
    e.preventDefault();
  });
}

stage.addEventListener('pointerdown', () => select(null));

function remove(gone: Item[]) {
  items = items.filter((i) => !gone.includes(i));
  for (const item of gone) {
    nodes.get(item)?.remove();
    nodes.delete(item);
    if (!items.some((i) => i.asset === item.asset)) URL.revokeObjectURL(item.asset.url);
  }
  select(null);
  changed();
  stage.focus({ preventScroll: true });
}

/** Puts a new picture in the middle of the part of the page the user can see. */
function add(asset: Asset) {
  if (!size) { URL.revokeObjectURL(asset.url); return note('Wait for the page to load, then try again.'); }
  const aspect = asset.width / asset.height;
  const short = Math.min(size.width, size.height);
  // Text starts at 12 points on A4; signatures at about a quarter of the page width.
  const points = asset.em
    ? Math.min((asset.width / asset.em) * 12 * (short / 595), size.width * 0.9)
    : Math.min(short * 0.28, short * 0.12 * aspect);
  const r = stage.getBoundingClientRect();
  const top = Math.max(r.top, $('.bar').getBoundingClientRect().bottom), bottom = Math.min(r.bottom, window.innerHeight);
  const midY = bottom - top > 80 ? ((top + bottom) / 2 - r.top) / r.height : 0.2;
  const w = points / size.width;
  let box = fitBox(0.5 - w / 2, 0, w, aspect, size);
  box = moveBox(box, 0, midY - box.h / 2);
  // Don't hide an item that is already there.
  const taken = (b: Box) => items.some((i) => i.page === page && Math.abs(i.box.x + i.box.w / 2 - b.x - b.w / 2) < 0.02 && Math.abs(i.box.y + i.box.h / 2 - b.y - b.h / 2) < 0.02);
  for (let k = 0; k < 12 && taken(box); k++) box = moveBox(box, 0.03, 0.04);
  const item: Item = { asset, page, box, group: ++groupId };
  items.push(item);
  addNode(item);
  changed();
  const el = nodes.get(item)!;
  el.focus({ preventScroll: true });
  if (bottom - top <= 80) el.scrollIntoView({ block: 'center' });
}

$('#delete').addEventListener('click', () => { if (selected) remove([selected]); });
$('#delete-all').addEventListener('click', () => { if (selected) remove(items.filter((i) => i.group === selected!.group)); });
$('#copy-all').addEventListener('click', (e) => run(e.currentTarget as HTMLButtonElement, async () => {
  const item = selected, doc = pdf.doc, from = size;
  if (!item || !doc || !from) return;
  const { box, asset, group } = item, start = edits;
  const copies: Item[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    if (n !== item.page) copies.push({ asset, group, page: n, box: copyBox(box, asset.width / asset.height, from, await viewOf(doc, n)) });
  }
  if (doc !== pdf.doc || start !== edits) return;
  // Copying again replaces the earlier copies instead of stacking on them.
  items = items.filter((i) => i === item || i.group !== group).concat(copies);
  changed();
  if (selected === item) select(item);
  setStatus(`Copied to all ${doc.numPages} pages. You can still move each copy on its own.`);
}));

// ---------- Making pictures ----------

/** Cuts a canvas down to its ink and frees it. Returns null if there is no ink. */
async function toAsset(canvas: HTMLCanvasElement, label: string, em?: number): Promise<Asset | null> {
  const b = inkBounds(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height));
  if (!b) { free(canvas); return null; }
  const out = makeCanvas(b.width, b.height);
  out.ctx.drawImage(canvas, -b.x, -b.y);
  free(canvas);
  const blob = await toBlob(out.canvas, 'image/png');
  free(out.canvas);
  return { blob, url: URL.createObjectURL(blob), width: b.width, height: b.height, label, em };
}

for (const tab of document.querySelectorAll<HTMLElement>('[data-tab]')) tab.addEventListener('click', () => {
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach((t) => t.setAttribute('aria-pressed', String(t === tab)));
  document.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== tab.dataset.tab; });
  note('');
});

/** Runs an "Add to page" job and shows problems next to the controls. */
const adding = (sel: string, job: () => Promise<Asset | null | undefined>) =>
  $(sel).addEventListener('click', async () => {
    const button = $<HTMLButtonElement>(sel), id = loadId;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const asset = await job();
      if (asset && id === loadId) add(asset);
      else if (asset) URL.revokeObjectURL(asset.url);
    } catch (e) {
      console.error(e);
      note("Couldn't add that. Please try again.");
    } finally {
      button.disabled = false;
    }
  });

// Draw
type Point = [number, number];
const pad = $<HTMLCanvasElement>('#pad');
const padCtx = pad.getContext('2d')!;
const padInk = $<HTMLSelectElement>('#pad-ink');
let strokes: Point[][] = [];

function drawPad() {
  padCtx.clearRect(0, 0, pad.width, pad.height);
  padCtx.strokeStyle = padCtx.fillStyle = padInk.value;
  padCtx.lineWidth = 9; padCtx.lineCap = padCtx.lineJoin = 'round';
  for (const s of strokes) {
    padCtx.beginPath();
    if (s.length === 1) { padCtx.arc(s[0][0], s[0][1], 6, 0, 7); padCtx.fill(); continue; }
    padCtx.moveTo(...s[0]);
    // Curves through the midpoints hide the corners between pointer samples.
    for (let i = 1; i < s.length - 1; i++) padCtx.quadraticCurveTo(...s[i], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
    padCtx.lineTo(...s[s.length - 1]);
    padCtx.stroke();
  }
}
let pen: number | null = null;
const padPoint = (e: PointerEvent): Point => {
  const r = pad.getBoundingClientRect();
  return [((e.clientX - r.left - 1) / (r.width - 2)) * pad.width, ((e.clientY - r.top - 1) / (r.height - 2)) * pad.height];
};
pad.addEventListener('pointerdown', (e) => {
  if (e.button || pen !== null) return;
  e.preventDefault();
  pen = e.pointerId;
  pad.setPointerCapture(pen);
  strokes.push([padPoint(e)]);
  note('');
  drawPad();
});
pad.addEventListener('pointermove', (e) => {
  if (e.pointerId !== pen) return;
  const s = strokes[strokes.length - 1];
  const batch = e.getCoalescedEvents?.() ?? [];
  for (const p of batch.length ? batch : [e]) {
    const q = padPoint(p), last = s[s.length - 1];
    if (Math.hypot(q[0] - last[0], q[1] - last[1]) > 3) s.push(q);
  }
  drawPad();
});
pad.addEventListener('lostpointercapture', (e) => { if (e.pointerId === pen) pen = null; });
padInk.addEventListener('change', drawPad);
$('#pad-clear').addEventListener('click', () => { if (pen === null) { strokes = []; drawPad(); } });
adding('#pad-add', async () => {
  const copy = makeCanvas(pad.width, pad.height);
  copy.ctx.drawImage(pad, 0, 0);
  const asset = await toAsset(copy.canvas, 'Signature');
  if (!asset) note('Draw your signature in the box first.');
  return asset;
});

// Photo
const photo = $<HTMLInputElement>('#photo');
const photoClear = $<HTMLInputElement>('#photo-clear');
const preview = $<HTMLImageElement>('#photo-preview');
let photoFile: File | null = null;
let photoAsset: Asset | null = null;
let photoId = 0;

async function readPhoto() {
  const id = ++photoId;
  if (photoAsset) URL.revokeObjectURL(photoAsset.url);
  photoAsset = null;
  preview.hidden = true;
  preview.removeAttribute('src');
  if (!photoFile) return;
  note('');
  try {
    const bitmap = await loadImage(photoFile);
    const k = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const { canvas, ctx } = makeCanvas(bitmap.width * k, bitmap.height * k);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    if (photoClear.checked) {
      const px = ctx.getImageData(0, 0, canvas.width, canvas.height);
      if (!hasTransparency(px)) { removePaper(px); ctx.putImageData(px, 0, 0); }
    }
    const asset = await toAsset(canvas, 'Signature');
    if (id !== photoId) { if (asset) URL.revokeObjectURL(asset.url); return; }
    if (!asset) throw new UserError("Couldn't find a signature in this photo. Use a dark pen on plain white paper, or untick “Remove the paper background”.");
    photoAsset = asset;
    preview.src = asset.url;
    preview.hidden = false;
  } catch (e) {
    if (id !== photoId) return;
    if (!(e instanceof UserError)) console.error(e);
    note(e instanceof UserError ? e.message : "Couldn't open this photo. Try another one.");
  }
}
photo.addEventListener('change', () => {
  photoFile = photo.files?.[0] ?? photoFile;
  photo.value = '';
  void readPhoto();
});
photoClear.addEventListener('change', () => void readPhoto());
adding('#photo-add', async () => {
  if (!photoAsset) { note('Choose a photo of your signature first.'); return null; }
  // The page gets its own link, so choosing another photo doesn't break placed items.
  return { ...photoAsset, url: URL.createObjectURL(photoAsset.blob) };
});

// Text
const text = $<HTMLInputElement>('#text');
$('#today').addEventListener('click', () => {
  const d = new Date(), two = (n: number) => String(n).padStart(2, '0');
  text.setRangeText(`${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}`, text.selectionStart ?? text.value.length, text.selectionEnd ?? text.value.length, 'end');
  text.focus();
});
text.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#text-add').click(); }
});
adding('#text-add', async () => {
  const value = text.value.trim();
  const font = (px: number) => `${px}px system-ui, "Segoe UI", Roboto, "Noto Sans Devanagari", "Nirmala UI", sans-serif`;
  const probe = makeCanvas(1, 1);
  probe.ctx.font = font(96);
  // 96 px per em, less for very long text so the canvas stays within browser limits.
  const em = Math.min(96, (96 * 7500) / Math.max(1, probe.ctx.measureText(value).width));
  probe.ctx.font = font(em);
  const { canvas, ctx } = makeCanvas(probe.ctx.measureText(value).width + em * 2, em * 4);
  free(probe.canvas);
  ctx.font = font(em);
  ctx.fillStyle = $<HTMLSelectElement>('#text-ink').value;
  ctx.fillText(value, em, em * 2.4);
  const asset = await toAsset(canvas, `Text: ${value}`, em);
  if (!asset) note('Type some text first.');
  return asset;
});

// ---------- Saving ----------

$('#save').addEventListener('click', (e) => run(e.currentTarget as HTMLButtonElement, async () => {
  clearResults();
  const { doc, bytes, file } = pdf;
  if (!doc) return;
  if (!items.length) throw new UserError('Nothing has been added yet. Add a signature, text or a date to a page first.');
  const start = edits;
  const list = items.map((i) => ({ ...i }));
  setStatus('Creating your PDF…');
  try {
    const out = await openForEdit(bytes);
    const pages = out.getPages();
    const embedded = new Map<Asset, PDFImage>();
    for (const { asset, page: n, box } of list) {
      let image = embedded.get(asset);
      if (!image) embedded.set(asset, (image = await out.embedPng(await asset.blob.arrayBuffer())));
      const { angle, ...at } = pdfPlacement(box, await viewOf(doc, n));
      pages[n - 1].drawImage(image, { ...at, rotate: degrees(angle) });
    }
    const saved = await out.save({ updateFieldAppearances: false });
    if (start !== edits) return;
    addResult({ blob: new Blob([saved as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }), name: `${baseName(file)}-signed.pdf` });
    setStatus('Your signed PDF is ready.');
  } catch (err) {
    if (start === edits) throw err; // otherwise the user has already moved on
  }
}));
