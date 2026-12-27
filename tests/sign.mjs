// Drives /sign-pdf in Chrome. Run: node tests/sign.mjs (needs a running site; set BASE to change the address).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://localhost:4321';
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fitkb-sign-'));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ---------- Fixtures ----------
async function makePdf(name, pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach(({ size = [595, 842], origin, crop, rotate = 0, userUnit }, i) => {
    const p = doc.addPage(size);
    const [ox, oy] = origin ?? [0, 0];
    if (origin) p.setMediaBox(ox, oy, ...size);
    if (crop) p.setCropBox(...crop);
    if (userUnit) p.node.set(PDFName.of('UserUnit'), doc.context.obj(userUnit));
    const [cx, cy, cw, ch] = crop ?? [ox, oy, ...size];
    p.drawRectangle({ x: cx + 5, y: cy + 5, width: cw - 10, height: ch - 10, borderColor: rgb(0, 0.6, 0.3), borderWidth: 3 });
    p.drawText(`Original page ${i + 1}`, { x: cx + 30, y: cy + 30, size: 14, font });
    p.setRotation(degrees(rotate));
  });
  const file = path.join(dir, name);
  await fs.writeFile(file, await doc.save());
  return file;
}
const crop = [70, 90, 400, 560];
const cases = {
  'rotate 0': [{}],
  'rotate 90': [{ rotate: 90 }],
  'rotate 180': [{ rotate: 180 }],
  'rotate 270': [{ rotate: 270 }],
  'crop box': [{ crop }],
  'crop box, rotate 90': [{ crop, rotate: 90 }],
  'media box origin, rotate 270': [{ origin: [-120, 200], rotate: 270 }],
  'user unit 2, rotate 180': [{ size: [300, 420], userUnit: 2, rotate: 180 }],
};

// ---------- Browser helpers ----------
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'],
});

async function open(viewport = { width: 1000, height: 1100 }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('request', (r) => {
    const url = r.url();
    if (r.method() !== 'GET') problems.push(`${r.method()} ${url}`);
    if (!/^(data|blob):/.test(url) && new URL(url).origin !== new URL(BASE).origin) problems.push(`cross-origin ${url}`);
  });
  await page.goto(`${BASE}/sign-pdf`, { waitUntil: 'networkidle0', timeout: 60000 });
  return { page, problems, close: () => context.close() };
}
const load = async (page, file) => {
  await (await page.$('#file')).uploadFile(file);
  await page.waitForSelector('#stage canvas', { timeout: 30000 });
};
const status = (page) => page.$eval('#status', (e) => e.textContent);
const until = (page, text) => page.waitForFunction((t) => document.querySelector('#status').textContent.includes(t), { timeout: 30000 }, text);
const click = (page, sel) => page.$eval(sel, (e) => e.click());
const center = (page, sel) => page.$eval(sel, (e) => {
  e.scrollIntoView({ block: 'center' });
  const r = e.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
});
/** Boxes of the items on the page, as fractions of it. */
const boxes = (page) => page.$$eval('#stage .item', (els) => {
  const s = document.querySelector('#stage').getBoundingClientRect();
  return els.map((e) => { const r = e.getBoundingClientRect(); return { x: (r.x - s.x) / s.width, y: (r.y - s.y) / s.height, w: r.width / s.width, h: r.height / s.height, aspect: r.width / r.height }; });
});
async function drag(page, sel, dx, dy) {
  const { x, y } = await center(page, sel);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 });
  await page.mouse.move(x + dx, y + dy, { steps: 3 });
  await page.mouse.up();
}
/** Draws a letter F: no rotation or mirror image of it looks the same. */
async function drawF(page) {
  await page.$eval('#pad', (e) => e.scrollIntoView({ block: 'center' }));
  const r = await (await page.$('#pad')).boundingBox();
  const at = (x, y) => [r.x + r.width * x, r.y + r.height * y];
  for (const [a, b] of [[[0.3, 0.2], [0.3, 0.8]], [[0.3, 0.2], [0.65, 0.2]], [[0.3, 0.45], [0.5, 0.45]]]) {
    await page.mouse.move(...at(...a)); await page.mouse.down();
    await page.mouse.move(...at(...b), { steps: 6 }); await page.mouse.up();
  }
}
const tab = (page, name) => click(page, `[data-tab=${name}]`);
async function addItem(page, button) {
  const before = (await boxes(page)).length;
  await click(page, button);
  await page.waitForFunction((n) => document.querySelectorAll('#stage .item').length > n && [...document.querySelectorAll('#stage .item img')].every((i) => i.complete && i.naturalWidth), {}, before);
}
async function addText(page, text) {
  await tab(page, 'text');
  await page.$eval('#text', (e) => { e.value = ''; });
  await page.type('#text', text);
  await addItem(page, '#text-add');
}
/** What the user sees now: the page picture with the items over it, scaled to a fixed width. */
const picture = (page, withItems) => page.evaluate((withItems) => {
  const src = document.querySelector('#stage canvas');
  const c = document.createElement('canvas');
  c.width = 900; c.height = Math.round((900 * src.height) / src.width);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  if (withItems) for (const el of document.querySelectorAll('#stage .item')) {
    const s = document.querySelector('#stage').getBoundingClientRect(), r = el.getBoundingClientRect();
    ctx.drawImage(el.querySelector('img'), ((r.x - s.x) / s.width) * c.width, ((r.y - s.y) / s.height) * c.height, (r.width / s.width) * c.width, (r.height / s.height) * c.height);
  }
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  const grey = [];
  for (let i = 0; i < d.length; i += 4) grey.push(Math.round((d[i] + d[i + 1] + d[i + 2]) / 3));
  return { w: c.width, h: c.height, grey };
}, withItems);
/** Pixels that are dark in one picture with nothing dark within 1 px in the other, as a share of the ink in `ink`. */
function mismatch(a, b, ink) {
  assert.deepEqual([a.w, a.h], [b.w, b.h], 'page size changed');
  const near = (p, x, y) => { for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (p.grey[(y + j) * p.w + x + i] < 225) return true; return false; };
  let bad = 0;
  for (let y = 1; y < a.h - 1; y++) for (let x = 1; x < a.w - 1; x++) {
    const i = y * a.w + x;
    if ((a.grey[i] < 150 && !near(b, x, y)) || (b.grey[i] < 150 && !near(a, x, y))) bad++;
  }
  return bad / ink;
}
const darkCount = (p) => p.grey.filter((v) => v < 150).length;
async function save(page, name) {
  await click(page, '#save');
  await page.waitForSelector('#results a[download]', { timeout: 30000 });
  const out = await page.$eval('#results a[download]', async (a) => {
    const b = new Uint8Array(await (await fetch(a.href)).arrayBuffer());
    let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
    return { name: a.download, data: btoa(s) };
  });
  const bytes = Buffer.from(out.data, 'base64');
  const file = path.join(dir, name);
  await fs.writeFile(file, bytes);
  return { file, bytes, name: out.name };
}
async function textOf(bytes, n) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const t = (await (await doc.getPage(n)).getTextContent()).items.map((i) => i.str).join(' ');
  await doc.destroy();
  return t;
}

// ---------- Tests ----------
const tests = {};

for (const [name, pages] of Object.entries(cases)) tests[`placement: ${name}`] = async () => {
  const slug = name.replace(/\W+/g, '-');
  const source = await makePdf(`${slug}.pdf`, pages);
  const { page, problems, close } = await open();
  await load(page, source);
  await drawF(page);
  await addItem(page, '#pad-add');
  await drag(page, '#stage .item.on', 130, -90);
  await addText(page, 'नमस्ते क्षत्रिय');
  await drag(page, '#stage .item.on', -110, 70);
  const plain = await picture(page, false), shown = await picture(page, true);
  const ink = darkCount(shown) - darkCount(plain);
  assert(ink > 300, `items add visible ink (${ink})`);
  const out = await save(page, `${slug}-out.pdf`);
  assert.equal(out.name, `${slug}-signed.pdf`);
  assert.match(await textOf(out.bytes, 1), /Original page 1/);
  await load(page, out.file);
  await page.waitForFunction(() => !document.querySelector('#stage .item'));
  const result = await picture(page, false);
  const off = mismatch(shown, result, ink), control = mismatch(shown, plain, ink);
  assert(control > 0.3, `the comparison can see missing items (${control})`);
  assert(off < 0.01, `ink lands where it was shown (${(off * 100).toFixed(1)}% off)`);
  assert.deepEqual(problems, []);
  await close();
  return `${(off * 100).toFixed(2)}% of ink off, control ${(control * 100).toFixed(0)}%`;
};

tests['editing: drag, resize, keyboard, limits, delete'] = async () => {
  const { page, problems, close } = await open();
  await load(page, await makePdf('edit.pdf', [{}]));
  await click(page, '#save');
  await until(page, 'Nothing has been added yet').catch(async () => assert.fail(await status(page)));
  problems.length = 0; // that refusal is logged on purpose
  await click(page, '#pad-add');
  await page.waitForFunction(() => document.querySelector('#note').textContent.includes('Draw your signature'));
  await drawF(page);
  await addItem(page, '#pad-add');
  const [a] = await boxes(page);
  assert(a.x > 0 && a.y > 0 && a.x + a.w < 1 && a.y + a.h < 1);
  await drag(page, '#stage .on .grip', 90, 90);
  const [b] = await boxes(page);
  assert(b.w > a.w * 1.2, 'resize makes it bigger');
  assert(Math.abs(b.aspect / a.aspect - 1) < 0.02, 'shape is kept');
  assert(Math.abs(b.x - a.x) < 0.002 && Math.abs(b.y - a.y) < 0.002, 'top-left stays put');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown');
  const [c] = await boxes(page);
  assert(c.x > b.x && c.y > b.y, 'arrow keys move it');
  await page.keyboard.press('-');
  assert((await boxes(page))[0].w < c.w, 'minus key shrinks it');
  await drag(page, '#stage .on .grip', 3000, 3000);
  await drag(page, '#stage .item.on', 3000, 3000);
  const [d] = await boxes(page);
  assert(d.x + d.w < 1.002 && d.y + d.h < 1.002, 'stays inside the page');
  await drag(page, '#stage .on .grip', -3000, -3000);
  const [e] = await boxes(page);
  assert(e.w > 0.01 && Math.abs(e.aspect / a.aspect - 1) < 0.1, 'smallest size is still usable');

  await save(page, 'edit-out.pdf');
  await page.focus('#stage .item');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.$$eval('#results > *', (r) => r.length), 0, 'an edit clears the old result');

  const [w1] = await boxes(page);
  await page.setViewport({ width: 420, height: 800 });
  await sleep(100);
  const [w2] = await boxes(page);
  assert(Math.abs(w1.x - w2.x) < 0.005 && Math.abs(w1.w - w2.w) < 0.005, 'window resize keeps the place');

  await page.focus('#stage .item');
  await page.keyboard.press('Delete');
  assert.equal((await boxes(page)).length, 0, 'Delete key removes it');
  await tab(page, 'text');
  await click(page, '#today');
  const now = new Date(), two = (n) => String(n).padStart(2, '0');
  assert.equal(await page.$eval('#text', (t) => t.value), `${two(now.getDate())}/${two(now.getMonth() + 1)}/${now.getFullYear()}`);
  await addItem(page, '#text-add');
  await click(page, '#delete');
  assert.equal((await boxes(page)).length, 0, 'Delete button removes it');
  assert.deepEqual(problems, []);
  await close();
};

tests['copy to all pages'] = async () => {
  const { page, problems, close } = await open();
  await load(page, await makePdf('many.pdf', [{}, { rotate: 90 }, { crop }, { size: [842, 595] }, { rotate: 270 }]));
  assert.equal(await page.$eval('#page-label', (e) => e.textContent), 'Page 1 of 5');
  await drawF(page);
  await addItem(page, '#pad-add');
  await drag(page, '#stage .item.on', 150, 60);
  await click(page, '#copy-all');
  await until(page, 'Copied to all 5 pages');
  await click(page, '#copy-all');
  await sleep(200);
  const go = async (sel, n) => {
    await click(page, sel);
    await page.waitForFunction((k) => document.querySelector('#stage canvas')?.dataset.page === String(k), {}, n);
  };
  const shown = [await picture(page, true)], plain = [await picture(page, false)];
  for (let n = 2; n <= 5; n++) {
    await go('#next', n);
    assert.equal(await page.$eval('#page-label', (e) => e.textContent), `Page ${n} of 5`);
    assert.equal((await boxes(page)).length, 1, 'copying twice does not stack');
    await page.waitForFunction(() => [...document.querySelectorAll('#stage .item img')].every((i) => i.complete && i.naturalWidth));
    shown.push(await picture(page, true)); plain.push(await picture(page, false));
  }
  const out = await save(page, 'many-out.pdf');
  const doc = await PDFDocument.load(out.bytes);
  const images = doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') && o.dict.has(PDFName.of('SMask')));
  assert.equal(images.length, 1, 'the picture is stored once');
  assert.deepEqual(doc.getPages().map((p) => p.getRotation().angle), [0, 90, 0, 0, 270]);
  await load(page, out.file);
  const offs = [];
  for (let n = 1; n <= 5; n++) {
    if (n > 1) await go('#next', n);
    assert.match(await textOf(out.bytes, n), new RegExp(`Original page ${n}`));
    offs.push(mismatch(shown[n - 1], await picture(page, false), darkCount(shown[n - 1]) - darkCount(plain[n - 1])));
  }
  assert(Math.max(...offs) < 0.01, `ink off per page: ${offs}`);
  // Loading a file drops the old items; "Delete from all pages" clears every copy.
  await addItem(page, '#pad-add');
  await click(page, '#copy-all');
  await until(page, 'Copied');
  await click(page, '#delete-all');
  await go('#prev', 4);
  assert.equal((await boxes(page)).length, 0);
  assert.deepEqual(problems, []);
  await close();
};

tests['signature photo'] = async () => {
  const { page, problems, close } = await open();
  await load(page, await makePdf('photo.pdf', [{}]));
  // Shadowed, slightly yellow, noisy paper with blue ink.
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 800;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 1600, 800); g.addColorStop(0, '#f6f1e2'); g.addColorStop(1, '#9c978a');
    x.fillStyle = g; x.fillRect(0, 0, 1600, 800);
    x.strokeStyle = '#223a8c'; x.lineWidth = 12; x.strokeRect(500, 250, 600, 300);
    const d = x.getImageData(0, 0, 1600, 800);
    let s = 7;
    for (let i = 0; i < d.data.length; i += 4) { s = (s * 16807) % 2147483647; const k = (s % 17) - 8; for (let j = 0; j < 3; j++) d.data[i + j] += k; }
    x.putImageData(d, 0, 0);
    return c.toDataURL('image/jpeg', 0.85);
  });
  const file = path.join(dir, 'signature.jpg');
  await fs.writeFile(file, Buffer.from(url.split(',')[1], 'base64'));
  await tab(page, 'photo');
  await (await page.$('#photo')).uploadFile(file);
  await page.waitForSelector('#photo-preview:not([hidden])');
  const look = () => page.$eval('#photo-preview', async (i) => {
    await i.decode();
    const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const px = (fx, fy) => [...x.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data];
    return { w: c.width, h: c.height, middle: px(0.5, 0.5), edge: px(0.5, 0.017) };
  });
  const cut = await look();
  assert(Math.abs(cut.w - 612 * 0.875) < 8 && Math.abs(cut.h - 312 * 0.875) < 8, `trimmed to the ink (${cut.w}x${cut.h})`);
  assert.equal(cut.middle[3], 0, 'paper is transparent');
  assert(cut.edge[3] > 230 && cut.edge[2] > cut.edge[0] + 40, `ink stays solid and blue (${cut.edge})`);
  await addItem(page, '#photo-add');
  await click(page, '#photo-clear');
  await page.waitForFunction(() => document.querySelector('#photo-preview').naturalWidth === 1400);
  assert.equal((await look()).middle[3], 255, 'option off keeps the paper');
  assert(await page.$eval('#stage .item img', async (i) => { await i.decode(); return i.naturalWidth > 0; }), 'placed item survives');
  assert.deepEqual(problems, []);
  await close();
};

tests['bad files'] = async () => {
  const { page, problems, close } = await open();
  const bad = path.join(dir, 'corrupt.pdf');
  await fs.writeFile(bad, '%PDF-1.7\nnot really a pdf');
  await load(page, await makePdf('<img src=x onerror=alert(1)>.pdf'.replace(/[<>]/g, '_'), [{}]));
  await (await page.$('#file')).uploadFile(bad);
  await until(page, "isn't a PDF we can read");
  assert(await page.$eval('#editor', (e) => e.hidden), 'the previous file is gone');
  assert(problems.every((p) => p.startsWith('console:')), problems.join('\n'));
  problems.length = 0;
  await load(page, await makePdf('good.pdf', [{}]));
  assert.equal(await status(page), '');
  assert.deepEqual(problems, []);
  await close();
};

tests['touch and layout'] = async () => {
  const shots = [];
  for (const [width, height, mobile] of [[375, 740, true], [1280, 900, false]]) {
    const { page, problems, close } = await open({ width, height, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
    await load(page, await makePdf(`layout-${width}.pdf`, [{}, {}, {}]));
    await drawF(page);
    await addItem(page, '#pad-add');
    if (mobile) {
      const [a] = await boxes(page), { x, y } = await center(page, '#stage .item');
      const scroll = await page.evaluate(() => scrollY);
      await page.touchscreen.touchStart(x, y);
      for (let k = 1; k <= 5; k++) await page.touchscreen.touchMove(x + 40 * k, y + 14 * k);
      await page.touchscreen.touchEnd();
      const [b] = await boxes(page);
      assert(b.x > a.x + 0.1 && b.y > a.y + 0.05, 'touch drag moves the item');
      assert.equal(await page.evaluate(() => scrollY), scroll, 'and does not scroll the page');
    }
    await addText(page, 'राम कुमार 26/12/2026');
    for (const t of ['photo', 'text', 'draw']) {
      await tab(page, t);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(wide <= 0, `no sideways scrolling at ${width}px (${t}: ${wide})`);
    }
    const shot = path.join(dir, `layout-${width}.png`);
    await page.screenshot({ path: shot, fullPage: true });
    await page.$eval('#stage', (e) => e.scrollIntoView());
    await page.screenshot({ path: shot.replace('.png', '-view.png') });
    shots.push(shot);
    assert.deepEqual(problems, []);
    await close();
  }
  return shots.join(', ');
};

// ---------- Run, a few pages at a time ----------
const began = Date.now();
const queue = Object.entries(tests).filter(([n]) => !process.argv[2] || n.includes(process.argv[2]));
let failed = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job; (job = queue.shift());) {
    try { const info = await job[1](); console.log(`ok   ${job[0]}${info ? ` (${info})` : ''}`); }
    catch (e) { failed++; console.log(`FAIL ${job[0]}\n${e.stack}`); }
  }
}));
await browser.close();
console.log(`${failed ? `${failed} failed` : 'All passed'} in ${((Date.now() - began) / 1000).toFixed(1)} s. Files: ${dir}`);
process.exitCode = failed ? 1 : 0;
