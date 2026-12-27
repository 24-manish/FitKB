// Browser tests for Images to PDF, PDF to JPG and Merge PDF. Needs the site running: BASE=http://… node tests/pages.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { degrees, PDFDocument, PDFName, PDFRawStream, rgb } from 'pdf-lib';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://localhost:4321';
const dir = mkdtempSync(join(tmpdir(), 'fitkb-pages-'));
const save = (name, bytes) => { const p = join(dir, name); writeFileSync(p, bytes); return p; };
const browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });

// ---------- fixtures ----------
const maker = await browser.newPage();
/** Left half one colour, right half the other. */
const picture = async (w, h, left, right, type = 'image/jpeg') => Buffer.from(await maker.evaluate((w, h, left, right, type) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d');
  if (left) { x.fillStyle = left; x.fillRect(0, 0, w / 2, h); }
  if (right) { x.fillStyle = right; x.fillRect(w / 2, 0, w / 2, h); }
  return c.toDataURL(type, 0.95).split(',')[1];
}, w, h, left, right, type), 'base64');
const withOrientation = (jpg, value) => {
  const tiff = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const len = body.length + 2;
  return Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1, len >> 8, len & 255]), body, jpg.subarray(2)]);
};
const makePdf = async (pages) => {
  const pdf = await PDFDocument.create();
  for (const [w, h, rot = 0] of pages) {
    const p = pdf.addPage([w, h]);
    p.drawRectangle({ x: 0, y: h / 2, width: w, height: h / 2, color: rgb(1, 0, 0) });
    p.setRotation(degrees(rot));
  }
  return pdf;
};
const lockedPdf = async () => {
  const pdf = await makePdf([[100, 100]]);
  const bytes = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1');
  const id = '00112233445566778899aabbccddeeff';
  return Buffer.from(bytes.replace(/trailer\s*<</, `trailer\n<<\n/ID [<${id}> <${id}>]\n/Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${'ab'.repeat(32)}> /U <${'cd'.repeat(32)}> >>`), 'latin1');
};
const F = {
  wide: save('wide.jpg', await picture(400, 200, '#f00', '#00f')),
  tall: save('tall.png', await picture(150, 300, null, '#0a0', 'image/png')), // left half see-through
  phone: save('phone.jpg', withOrientation(await picture(400, 200, '#f00', '#00f'), 6)),
  huge: save('huge.jpg', await picture(4000, 1000, '#fa0', '#0af')),
  a: save('a.pdf', await (await makePdf([[200, 300], [210, 310, 90], [220, 320]])).save()),
  b: save('b _b_x.pdf', await (await makePdf([[400, 500], [410, 510]])).save()),
  poster: save('poster.pdf', await (await makePdf([[3000, 2000]])).save()),
  docs: save('docs.pdf', await (await makePdf([[595.28, 841.89], [841.89, 595.28], [300, 300, 90], [288, 144, 90], [72, 72]])).save()),
  bad: save('bad.pdf', Buffer.from('%PDF-1.7\nthis is not really a pdf')),
  badImage: save('bad.jpg', Buffer.from('not a picture')),
  locked: save('locked.pdf', await lockedPdf()),
};

// ---------- helpers ----------
async function open(slug, { allowErrors = 0, width = 1280 } = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 900 });
  const problems = [], errors = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('request', (r) => {
    if (/^(blob|data):/.test(r.url())) return;
    if (r.method() !== 'GET') problems.push(`${r.method()} ${r.url()}`);
    if (new URL(r.url()).origin !== new URL(BASE).origin) problems.push(`cross-origin ${r.url()}`);
  });
  await page.goto(`${BASE}/${slug}`, { waitUntil: 'networkidle0' });
  const t = {
    page,
    add: async (...files) => (await page.$('#file')).uploadFile(...files),
    status: () => page.$eval('#status', (e) => e.textContent),
    until: (text) => page.waitForFunction((t) => document.querySelector('#status').textContent.includes(t), { timeout: 20000 }, text)
      .catch(async () => { throw new Error(`Waited for "${text}", status is "${await t.status()}"`); }),
    act: (i, act) => page.evaluate((i, act) => {
      const b = document.querySelectorAll('.tile')[i].querySelector(`[data-act=${act}]`); b.focus(); b.click();
    }, i, act),
    focus: () => page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id),
    tiles: () => page.$$eval('.tile', (els) => els.map((e) => [...e.querySelectorAll('p')].map((p) => p.textContent).filter(Boolean).join(' '))),
    results: () => page.$$eval('.result a', (els) => els.map((a) => ({ name: a.download, text: a.textContent }))),
    file: async (i = 0) => Buffer.from(await page.evaluate(async (i) => {
      const blob = await (await fetch(document.querySelectorAll('.result a')[i].href)).blob();
      return new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1] ?? ''); r.readAsDataURL(blob); });
    }, i), 'base64'),
    make: async () => { await page.click('#make'); await t.until('Your PDF is ready'); return PDFDocument.load(await t.file()); },
    done: async () => {
      assert.deepEqual(problems, []);
      assert.equal(errors.length, allowErrors, `console errors: ${errors.join(' | ')}`);
      await ctx.close();
    },
  };
  return t;
}
const sizes = (pdf) => pdf.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);
const angles = (pdf) => pdf.getPages().map((p) => p.getRotation().angle);
const embedded = (pdf) => pdf.getPages().map((p) => {
  const xo = p.node.Resources().lookup(PDFName.of('XObject'));
  const img = xo.lookup(xo.keys()[0]);
  assert.ok(img instanceof PDFRawStream);
  return { w: img.dict.get(PDFName.of('Width')).asNumber(), h: img.dict.get(PDFName.of('Height')).asNumber(), bytes: Buffer.from(img.contents) };
});
/** Decodes a JPG in Chrome and names the colour at each point, given as fractions. */
const look = (bytes, ...points) => maker.evaluate(async (b64, points) => {
  const img = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const at = points.map(([px, py]) => {
    const [r, g, b] = x.getImageData(px * img.width, py * img.height, 1, 1).data;
    return r > 200 && g > 200 && b > 200 ? 'white' : r > 200 && g < 60 ? 'red' : b > 200 && g < 60 ? 'blue' : g > 130 && r < 60 ? 'green' : `${r},${g},${b}`;
  });
  return { size: [img.width, img.height], at };
}, bytes.toString('base64'), points);

// ---------- tests ----------
const tests = {
  async 'images: order, camera rotation, page sizes, margins'() {
    const t = await open('images-to-pdf');
    await t.add(F.wide, F.tall);
    await t.until('2 pictures ready');
    await t.add(F.phone, F.huge);
    await t.until('4 pictures ready');
    assert.deepEqual(await t.tiles(), ['wide.jpg', 'tall.png', 'phone.jpg', 'huge.jpg']);
    let pdf = await t.make();
    assert.deepEqual(sizes(pdf), [[842, 595], [595, 842], [595, 842], [842, 595]]);
    const imgs = embedded(pdf);
    assert.deepEqual(imgs.map((i) => [i.w, i.h]), [[400, 200], [150, 300], [200, 400], [3000, 750]]);
    assert.deepEqual((await look(imgs[1].bytes, [0.2, 0.5], [0.8, 0.5])).at, ['white', 'green']);
    assert.deepEqual((await look(imgs[2].bytes, [0.5, 0.2], [0.5, 0.8])).at, ['red', 'blue']);

    await t.act(0, 'rotate'); // left (red) goes to the top
    assert.deepEqual(await t.results(), [], 'old result cleared');
    await t.act(3, 'earlier');
    await t.act(1, 'remove');
    assert.deepEqual(await t.tiles(), ['wide.jpg', 'huge.jpg', 'phone.jpg']);
    await t.page.select('#page-size', 'picture');
    pdf = await t.make();
    assert.deepEqual(sizes(pdf), [[150, 300], [842, 210], [150, 300]]);
    assert.deepEqual((await look(embedded(pdf)[0].bytes, [0.5, 0.2], [0.5, 0.8])), { size: [200, 400], at: ['red', 'blue'] });
    await t.page.select('#margin', 'small');
    assert.deepEqual(await t.results(), []);
    assert.deepEqual(sizes(await t.make()), [[198, 348], [890, 258], [198, 348]]);
    await t.done();
  },
  async 'images: a bad picture is skipped, single picture keeps its name'() {
    const t = await open('images-to-pdf');
    await t.add(F.badImage, F.wide);
    await t.until("Couldn't open bad.jpg");
    assert.match(await t.status(), /1 picture ready/);
    await t.make();
    assert.equal((await t.results())[0].name, 'wide.pdf');
    await t.page.click('#clear');
    assert.equal(await t.page.$eval('#workspace', (e) => e.hidden), true);
    assert.equal(await t.focus(), 'file');
    assert.deepEqual(await t.results(), []);
    await t.done();
  },
  async 'merge: order, rotation, remove, stale results'() {
    const t = await open('merge-pdf');
    await t.add(F.a);
    await t.until('3 pages ready');
    await t.add(F.b);
    await t.until('5 pages ready');
    assert.deepEqual(await t.tiles(), ['a.pdf page 1', 'a.pdf page 2', 'a.pdf page 3', 'b _b_x.pdf page 1', 'b _b_x.pdf page 2']);
    let pdf = await t.make();
    assert.deepEqual(sizes(pdf), [[200, 300], [210, 310], [220, 320], [400, 500], [410, 510]]);
    assert.deepEqual(angles(pdf), [0, 90, 0, 0, 0]);
    assert.equal((await t.results())[0].name, 'merged.pdf');
    await t.act(3, 'earlier');
    assert.deepEqual(await t.results(), [], 'old result cleared');
    await t.act(1, 'rotate');
    await t.act(1, 'rotate');
    await t.act(1, 'rotate'); // 90 already on the page + 270 = 0
    await t.act(0, 'rotate');
    await t.act(4, 'remove');
    pdf = await t.make();
    assert.deepEqual(sizes(pdf), [[200, 300], [210, 310], [400, 500], [220, 320]]);
    assert.deepEqual(angles(pdf), [90, 0, 0, 0]);
    await t.done();
  },
  async 'merge: bad and locked files are skipped, focus, drag, one file'() {
    const t = await open('merge-pdf');
    await t.add(F.bad, F.a, F.locked);
    await t.until('3 pages ready');
    const status = await t.status();
    assert.match(status, /Skipped bad\.pdf: This file isn't a PDF/);
    assert.match(status, /Skipped locked\.pdf: This PDF is locked/);
    await t.act(1, 'earlier');
    assert.equal(await t.focus(), 'Move a.pdf, page 2 later', 'first tile: focus goes to the other arrow');
    await t.act(1, 'later');
    assert.equal(await t.focus(), 'Move a.pdf, page 1 earlier', 'last tile: focus goes to the other arrow');
    assert.deepEqual(await t.tiles(), ['a.pdf page 2', 'a.pdf page 3', 'a.pdf page 1']);
    // drag the last tile onto the first
    const [from, to] = await t.page.$$eval('.thumb', (els) => [els[2], els[0]].map((e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
    await t.page.mouse.move(...from);
    await t.page.mouse.down();
    await t.page.mouse.move(...to, { steps: 12 });
    await t.page.waitForFunction(() => document.querySelector('.tile .hint').textContent === 'page 1');
    await t.page.mouse.up();
    await t.until('Moved to position 1 of 3');
    assert.deepEqual(sizes(await t.make()), [[200, 300], [210, 310], [220, 320]]);
    assert.equal((await t.results())[0].name, 'a-edited.pdf');
    await t.act(1, 'remove');
    assert.equal(await t.focus(), 'Remove a.pdf, page 3');
    await t.act(1, 'remove');
    await t.act(0, 'remove');
    assert.equal(await t.focus(), 'file');
    await t.done();
  },
  async 'jpg: sizes, zip, quality, stale results'() {
    const t = await open('pdf-to-jpg');
    await t.add(F.docs);
    await t.page.waitForSelector('#convert', { visible: true });
    assert.equal(await t.page.$eval('#page-count', (e) => e.textContent), '5 pages');
    await t.page.click('#convert');
    await t.until('5 pictures are ready');
    const results = await t.results();
    assert.deepEqual(results.map((r) => r.name), ['docs-jpg.zip', ...[1, 2, 3, 4, 5].map((n) => `docs-page-${n}.jpg`)]);
    assert.equal(results[0].text, 'Download all (ZIP)');
    const files = unzipSync(await t.file(0));
    assert.deepEqual(Object.keys(files), results.slice(1).map((r) => r.name));
    const expected = [[1240, 1754], [1754, 1240], [625, 625], [300, 600], [150, 150]];
    for (let i = 0; i < 5; i++) {
      const jpg = await t.file(i + 1);
      assert.ok(jpg.equals(Buffer.from(files[results[i + 1].name])), 'same bytes in the ZIP');
      assert.deepEqual((await look(jpg)).size, expected[i]);
    }
    assert.deepEqual((await look(await t.file(1), [0.5, 0.2], [0.5, 0.8])).at, ['red', 'white']);
    assert.deepEqual((await look(await t.file(4), [0.8, 0.5], [0.2, 0.5])).at, ['red', 'white'], 'page turned 90 degrees');
    await t.page.select('#quality', '250');
    assert.deepEqual(await t.results(), [], 'old results cleared');
    await t.page.type('#range', ' 5, 1-1 ');
    await t.page.keyboard.press('Enter');
    await t.until('2 pictures are ready');
    assert.deepEqual((await t.results()).map((r) => r.name), ['docs-jpg.zip', 'docs-page-1.jpg', 'docs-page-5.jpg']);
    assert.deepEqual((await look(await t.file(1))).size, [2067, 2923]);
    await t.add(F.poster);
    await t.page.waitForFunction(() => document.querySelector('#page-count').textContent === '1 page' && !document.querySelector('#options').hidden);
    assert.deepEqual(await t.results(), []);
    await t.page.click('#convert');
    await t.until('Your picture is ready');
    assert.equal((await t.results()).length, 1, 'no ZIP for one page');
    const [w, h] = (await look(await t.file())).size;
    assert.ok(w * h <= 16.01e6 && w * h > 15.9e6 && Math.abs(w / h - 1.5) < 0.01, `${w}x${h}`);
    await t.done();
  },
  async 'jpg: page range and file errors'() {
    const cases = { '1-9': 'There is no page 9', '0': 'start at 1', '3-2': 'back to front', 'abc': '"abc" isn\'t a page number', '1-': "isn't a page number", ',': 'Write pages like' };
    const t = await open('pdf-to-jpg', {});
    await t.add(F.docs);
    await t.page.waitForSelector('#convert', { visible: true });
    for (const [text, message] of Object.entries(cases)) {
      await t.page.$eval('#range', (e) => { e.value = ''; });
      await t.page.type('#range', text);
      await t.page.click('#convert');
      await t.until(message);
      assert.equal(await t.focus(), 'range');
      assert.deepEqual(await t.results(), []);
    }
    await t.add(F.bad);
    await t.until("isn't a PDF we can read");
    assert.equal(await t.page.$eval('#options', (e) => e.hidden), true);
    await t.add(F.locked);
    await t.until('locked with a password');
    await t.done();
  },
  async 'layout: no sideways scroll, big enough buttons, screenshots'() {
    const jobs = { 'images-to-pdf': [F.wide, F.tall, F.phone, F.huge], 'merge-pdf': [F.a, F.b], 'pdf-to-jpg': [F.docs] };
    await Promise.all(Object.entries(jobs).flatMap(([slug, files]) => [375, 1280].map(async (width) => {
      const t = await open(slug, { width });
      await t.add(...files);
      if (slug === 'pdf-to-jpg') { await t.page.waitForSelector('#convert', { visible: true }); await t.page.click('#convert'); await t.until('ready'); }
      else { await t.until('ready'); await t.act(0, 'rotate'); await t.make(); }
      const small = await t.page.$$eval('.tool :is(button,select,a.btn,input:not([type=file]))', (els) => els.map((e) => [e.outerHTML.slice(0, 80), e.getBoundingClientRect()]).filter(([, r]) => r.width && (r.width < 40 || r.height < 40)).map(([h]) => h));
      assert.deepEqual(small, []);
      const over = await t.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, `${slug} at ${width}px overflows by ${over}px`);
      await t.page.screenshot({ path: join(dir, `${slug}-${width}.png`), fullPage: true });
      await t.done();
    })));
  },
};

const started = Date.now();
const outcome = await Promise.all(Object.entries(tests).map(async ([name, test]) => {
  try { await test(); console.log(`ok    ${name}`); return true; }
  catch (e) { console.log(`FAIL  ${name}\n${e.stack}`); return false; }
}));
await browser.close();
console.log(`${outcome.filter(Boolean).length}/${outcome.length} passed in ${((Date.now() - started) / 1000).toFixed(1)}s. Files and screenshots: ${dir}`);
process.exit(outcome.every(Boolean) ? 0 : 1);
