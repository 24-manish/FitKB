// Drives the real Compress image / Compress PDF pages. Needs the site running at BASE.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import { degrees, PDFDocument, PDFHexString, PDFName, PDFRawStream, StandardFonts, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const BASE = process.env.BASE || 'http://localhost:4321';
const dir = await mkdtemp(path.join(os.tmpdir(), 'fitkb-compress-'));
const started = Date.now();
const N = (s) => PDFName.of(s);

// ---------- fixtures ----------
/** Gradient plus noise, so it compresses like a real photo. */
function pixels(w, h, noise, channels = 3) {
  const b = Buffer.alloc(w * h * channels);
  let seed = 7;
  for (let i = 0, y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const n = ((seed >> 16) % 256 / 255 - 0.5) * noise;
    for (let c = 0; c < channels; c++) b[i++] = Math.max(0, Math.min(255, 128 + 90 * Math.sin(x / 170 + c) * Math.cos(y / 130) + n));
  }
  return b;
}
const jpeg = (w, h, noise, q = 92) => sharp(pixels(w, h, noise), { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: q }).toBuffer();
const put = async (name, data) => { const p = path.join(dir, name); await writeFile(p, data); return p; };

async function makeFixtures() {
  const f = {};
  f.photo = await put('photo.jpg', await jpeg(3000, 2000, 60));
  f.small = await put('small.jpg', await jpeg(300, 200, 10));
  f.huge = await put('huge.jpg', await jpeg(6000, 4000, 0));
  // Taken with the phone on its side: stored 1200x800, shown 800x1200.
  f.sideways = await put('sideways.jpg', await sharp(await jpeg(1200, 800, 50)).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer());
  const ink = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><path d="M200 400 C400 0 500 700 700 250 S1000 500 1050 200" stroke="#113" stroke-width="14" fill="none"/></svg>');
  f.clear = await put('signature.png', await sharp(ink).png().toBuffer());
  f.corrupt = await put('broken.jpg', Buffer.from('this is not a picture'));
  f.corruptPdf = await put('broken.pdf', Buffer.from('%PDF-1.4\nnothing useful here'));

  const text = await PDFDocument.create();
  const font = await text.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 400; i++) text.addPage([595, 842]).drawText(`Text page ${i} marksheet`, { x: 50, y: 700, size: 18, font });
  f.text = await put('text.pdf', await text.save({ useObjectStreams: false }));

  // JPEG pictures with real text, one of them with an SMask that is itself a JPEG.
  const mixed = await PDFDocument.create();
  const font2 = await mixed.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= 2; i++) {
    const img = await mixed.embedJpg(await jpeg(1800, 1300, 40 + i));
    const page = mixed.addPage([595, 842]);
    page.drawText(`Selectable line ${i}`, { x: 50, y: 780, size: 20, font: font2 });
    page.drawImage(img, { x: 50, y: 300, width: 495, height: 360 });
    await img.embed();
    if (i === 1) {
      const mask = await sharp(pixels(900, 650, 80, 1), { raw: { width: 900, height: 650, channels: 1 } }).toColourspace('b-w').jpeg({ quality: 60 }).toBuffer();
      f.maskBytes = mask;
      const ref = mixed.context.register(mixed.context.stream(mask, { Type: 'XObject', Subtype: 'Image', Width: 900, Height: 650, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'DCTDecode' }));
      mixed.context.lookup(img.ref).dict.set(N('SMask'), ref);
    }
  }
  mixed.context.register(mixed.context.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3] })); // looks digitally signed
  f.mixed = await put('mixed.pdf', await mixed.save());

  // Lossless pictures, so only redrawing the pages helps. Page 2 is rotated, page 3 is landscape.
  const scan = await PDFDocument.create();
  for (const [i, size] of [[595, 842], [595, 842], [842, 595]].entries()) {
    const page = scan.addPage(size);
    const [w, h] = size.map((v) => Math.round(v * 1.2));
    const ref = scan.context.register(scan.context.stream(deflateSync(pixels(w, h, 40)), { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode' }));
    page.node.setXObject(N('Pic'), ref);
    page.node.set(N('Contents'), scan.context.obj([scan.context.register(scan.context.stream(`q ${size[0]} 0 0 ${size[1]} 0 0 cm /Pic Do Q`))]));
    // Red corner at the stored bottom left; a 90 degree turn shows it at the top left.
    page.drawRectangle({ x: 0, y: 0, width: 120, height: 120, color: rgb(1, 0, 0) });
    if (i === 1) page.setRotation(degrees(90));
  }
  f.scan = await put('scan.pdf', await scan.save());

  // Standard encryption with a key nobody knows: viewers must ask for a password.
  const locked = await PDFDocument.create();
  locked.addPage();
  const junk = (n) => PDFHexString.of('5a'.repeat(n));
  locked.context.trailerInfo.Encrypt = locked.context.register(locked.context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4, O: junk(32), U: junk(32) }));
  locked.context.trailerInfo.ID = locked.context.obj([junk(16), junk(16)]);
  f.locked = await put('locked.pdf', await locked.save({ useObjectStreams: false }));
  return f;
}

// ---------- helpers ----------
const requests = [];
const problems = [];
async function openPage(browser, slug) {
  const page = await (await browser.createBrowserContext()).newPage();
  page.on('request', (r) => {
    const local = /^(blob|data):/.test(r.url()) || new URL(r.url()).origin === new URL(BASE).origin;
    if (r.method() !== 'GET' || !local) requests.push(`${r.method()} ${r.url().slice(0, 120)}`);
  });
  page.expected = [];
  page.on('console', async (m) => {
    if (m.type() !== 'error') return;
    const parts = await Promise.all(m.args().map((a) => a.evaluate((v) => (v instanceof Error ? v.message : String(v))).catch(() => '')));
    const text = `${m.text()} ${parts.join(' ')}`;
    if (!page.expected.some((e) => text.includes(e))) problems.push(`${slug}: ${text.slice(0, 300)}`);
  });
  page.on('pageerror', (e) => problems.push(`${slug}: ${e.message}`));
  await page.goto(`${BASE}/${slug}`, { waitUntil: 'networkidle0' });
  return page;
}

/** Picks files, sets the limit, presses Compress and returns what the user would get. */
async function compress(page, files, kb) {
  await (await page.$('#file')).uploadFile(...files);
  await page.waitForFunction(() => /ready/.test(document.querySelector('#status').textContent));
  const preset = await page.$(`[data-kb="${kb}"]`);
  if (preset) await preset.click();
  else await page.$eval('#target', (el, v) => { el.value = v; el.dispatchEvent(new Event('input')); }, String(kb));
  await page.click('#go');
  await page.waitForFunction(() => !document.querySelector('#go').disabled, { timeout: 50_000 });
  const out = await page.evaluate(async () => ({
    status: document.querySelector('#status').textContent,
    kind: document.querySelector('#status').dataset.kind,
    results: await Promise.all([...document.querySelectorAll('.result')].map(async (el) => {
      const a = el.querySelector('a[download]');
      const img = el.querySelector('img');
      if (img) await img.decode();
      let data = '';
      if (a) {
        const bytes = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
        for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return { name: el.querySelector('strong').textContent, note: el.querySelector('.note')?.textContent, warn: !!el.querySelector('.note.warn'), download: a?.download, preview: img?.naturalWidth ?? 0, data: btoa(data) };
    })),
  }));
  for (const r of out.results) r.bytes = Buffer.from(r.data, 'base64');
  return out;
}

async function readPdf(bytes) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { width, height } = page.getViewport({ scale: 1 });
    pages.push({ width, height, text: (await page.getTextContent()).items.map((t) => t.str).join(' ') });
  }
  await doc.destroy();
  return pages;
}
const jpegsIn = async (bytes) => (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()
  .filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N('Filter')) === N('DCTDecode')).map(([, o]) => o);

// ---------- cases ----------
const f = await makeFixtures();
const sizeOf = async (p) => (await readFile(p)).length;

const cases = {
  async 'image: batch with one broken file'(b) {
    const page = await openPage(b, 'compress-image');
    const { results, status, kind } = await compress(page, [f.photo, f.clear, f.corrupt, f.small], 50);
    assert.equal(results.length, 4);
    const [photo, clear, broken, small] = results;
    assert.ok(photo.bytes.length <= 50_000 && photo.bytes.length > 45_000, `photo is ${photo.bytes.length}`);
    const meta = await sharp(photo.bytes).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.ok(Math.abs(meta.width / meta.height - 1.5) < 0.01);
    assert.ok(photo.note.includes(`${meta.width} × ${meta.height}`) && photo.warn, photo.note);
    assert.ok(clear.bytes.length <= 50_000);
    const { data, info } = await sharp(clear.bytes).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [1200, 600]);
    assert.ok(data[0] > 250 && data[1] > 250 && data[2] > 250, 'transparent area should be white');
    assert.equal(broken.download, undefined);
    assert.match(broken.note, /Couldn't open broken\.jpg/);
    assert.deepEqual(small.bytes, await readFile(f.small));
    assert.equal(small.download, 'small.jpg');
    assert.match(status, /3 of 4/); assert.equal(kind, 'error');
    return `photo ${photo.bytes.length} B at ${meta.width}x${meta.height}`;
  },
  async 'image: 24 megapixel photo and camera rotation'(b) {
    const page = await openPage(b, 'compress-image');
    const { results } = await compress(page, [f.huge, f.sideways], 200);
    const [huge, side] = await Promise.all(results.map((r) => sharp(r.bytes).metadata()));
    assert.ok(results.every((r) => r.bytes.length <= 200_000));
    assert.ok(huge.width * huge.height <= 16_000_000);
    assert.ok(side.height > side.width && !(side.orientation > 1), `${side.width}x${side.height}`);
    return `24 MP -> ${huge.width}x${huge.height}, ${results[0].bytes.length} B; rotated ${side.width}x${side.height}, ${results[1].bytes.length} B`;
  },
  async 'image: impossible and empty limits'(b) {
    const page = await openPage(b, 'compress-image');
    const { results, kind } = await compress(page, [f.photo], 1);
    assert.equal(results[0].download, undefined);
    assert.match(results[0].note, /smallest we could make it is [\d.]+\sKB/);
    assert.equal(kind, 'error');
    page.expected.push('Enter the size limit');
    const empty = await compress(page, [f.photo], '');
    assert.match(empty.status, /Enter the size limit/);
    return results[0].note;
  },
  async 'pdf: already under the limit'(b) {
    const page = await openPage(b, 'compress-pdf');
    const { results: [r] } = await compress(page, [f.text], 1000);
    assert.deepEqual(r.bytes, await readFile(f.text));
    assert.match(r.note, /nothing was changed/);
    assert.ok(r.preview > 0);
    return r.note;
  },
  async 'pdf: lossless save'(b) {
    const page = await openPage(b, 'compress-pdf');
    const before = await sizeOf(f.text);
    assert.ok(before > 105_000, `fixture is ${before}`);
    const { results: [r] } = await compress(page, [f.text], 100);
    assert.match(r.note, /no loss of quality/);
    assert.ok(r.bytes.length <= 100_000 && !r.warn);
    const pages = await readPdf(r.bytes);
    assert.equal(pages.length, 400);
    assert.match(pages[399].text, /Text page 400 marksheet/);
    return `${before} -> ${r.bytes.length} B`;
  },
  async 'pdf: compresses pictures, keeps text and mask'(b) {
    const page = await openPage(b, 'compress-pdf');
    const { results: [r] } = await compress(page, [f.mixed], 300);
    assert.match(r.note, /still selectable/);
    assert.match(r.note, /digital signature/);
    assert.ok(r.bytes.length <= 300_000 && r.preview > 0, `${r.bytes.length}`);
    const pages = await readPdf(r.bytes);
    assert.deepEqual(pages.map((p) => p.text), ['Selectable line 1', 'Selectable line 2']);
    const jpegs = await jpegsIn(r.bytes);
    assert.equal(jpegs.length, 3);
    assert.ok(jpegs.some((o) => Buffer.from(o.contents).equals(f.maskBytes)), 'mask must be untouched');
    assert.equal(jpegs.filter((o) => o.dict.has(N('SMask'))).length, 1);
    for (const o of jpegs) {
      const m = await sharp(o.contents).metadata();
      assert.deepEqual([o.dict.get(N('Width')).asNumber(), o.dict.get(N('Height')).asNumber()], [m.width, m.height]);
    }
    return `${await sizeOf(f.mixed)} -> ${r.bytes.length} B`;
  },
  async 'pdf: redraws pages, keeps sizes and rotation'(b) {
    const page = await openPage(b, 'compress-pdf');
    const { results: [r] } = await compress(page, [f.scan], 300);
    assert.match(r.note, /can no longer be selected/);
    assert.ok(r.warn && r.bytes.length <= 300_000, `${r.bytes.length}`);
    const pages = await readPdf(r.bytes);
    assert.deepEqual(pages.map((p) => [Math.round(p.width), Math.round(p.height)]), [[595, 842], [842, 595], [842, 595]]);
    const { data } = await sharp((await jpegsIn(r.bytes))[1].contents).extract({ left: 5, top: 5, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data[0] > 200 && data[1] < 80, `rotated page corner is ${[...data]}`);
    return `${await sizeOf(f.scan)} -> ${r.bytes.length} B. ${r.note}`;
  },
  async 'pdf: broken, locked and impossible'(b) {
    const page = await openPage(b, 'compress-pdf');
    page.expected.push("isn't a PDF", 'locked with a password', "Couldn't get this PDF");
    const broken = await compress(page, [f.corruptPdf], 200);
    assert.match(broken.status, /isn't a PDF we can read/);
    const locked = await compress(page, [f.locked], 200);
    assert.match(locked.status, /locked with a password/);
    const tiny = await compress(page, [f.mixed], 3);
    assert.match(tiny.status, /smallest we could make it is [\d.]+\sKB/);
    for (const r of [broken, locked, tiny]) assert.ok(r.kind === 'error' && !r.results.length);
    return tiny.status;
  },
  async 'layout: no sideways scrolling, screenshots'(b) {
    for (const [slug, file, kb] of [['compress-image', f.photo, 50], ['compress-pdf', f.mixed, 300]]) {
      const page = await openPage(b, slug);
      await compress(page, [file], kb);
      for (const width of [375, 1280]) {
        await page.setViewport({ width, height: 800 });
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.equal(wide, 0, `${slug} overflows by ${wide}px at ${width}px`);
        await page.screenshot({ path: path.join(dir, `${slug}-${width}.png`), fullPage: true });
      }
    }
    return dir;
  },
};

const browser = await puppeteer.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });
let failed = 0;
try {
  await Promise.all(Object.entries(cases).map(async ([name, test]) => {
    const t = Date.now();
    try { const detail = await test(browser); console.log(`ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)  ${detail}`); }
    catch (e) { failed++; console.log(`FAIL  ${name}  ${e.stack}`); }
  }));
} finally {
  await browser.close();
}
if (problems.length) { failed++; console.log('FAIL  unexpected console errors:\n  ' + problems.join('\n  ')); }
if (requests.length) { failed++; console.log('FAIL  network requests that could carry data out:\n  ' + requests.join('\n  ')); }
console.log(`${failed ? 'FAILED' : 'PASSED'} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
