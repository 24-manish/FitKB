// Drives the real Photo for form page. Needs the site running: BASE=http://… node tests/photo.mjs
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

const BASE = process.env.BASE || 'http://localhost:4321';
const dir = await mkdtemp(path.join(os.tmpdir(), 'fitkb-photo-'));
const started = Date.now();
const put = async (name, data) => { const p = path.join(dir, name); await writeFile(p, data); return p; };

// ---------- fixtures ----------
const COLOURS = { red: [220, 30, 30], green: [30, 160, 30], blue: [30, 30, 220], yellow: [230, 220, 30] };
/** Four coloured quarters: red, green on top; blue, yellow below. */
const quarters = (w, h) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${
  Object.values(COLOURS).map((c, i) => `<rect x="${(i % 2) * w / 2}" y="${(i >> 1) * h / 2}" width="${w / 2}" height="${h / 2}" fill="rgb(${c})"/>`).join('')}</svg>`));
const noise = Buffer.alloc(1600 * 2000 * 3);
for (let i = 0, seed = 7; i < noise.length; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; noise[i] = 60 + ((seed >> 16) % 140); }
async function paper(marks) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><linearGradient id="g" x2="1" y2="1"><stop stop-color="#f6f1e2"/><stop offset="1" stop-color="#9c978a"/></linearGradient><rect width="1600" height="1200" fill="url(#g)"/>${marks}</svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0, s = 7; i < data.length; i++) { s = (s * 16807) % 2147483647; data[i] = Math.max(0, Math.min(255, data[i] + (s % 17) - 8)); }
  return sharp(data, { raw: info }).jpeg({ quality: 85 }).toBuffer();
}
const f = {
  quarters: await put('quarters.jpg', await quarters(1200, 1200).jpeg({ quality: 95 }).toBuffer()),
  wide: await put('wide.png', await quarters(1600, 400).png().toBuffer()),
  // Stored on its side; shown upright it is 800x1200 with blue at the top left.
  sideways: await put('sideways.jpg', await sharp(await quarters(1200, 800).jpeg({ quality: 95 }).toBuffer()).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer()),
  noisy: await put('noisy.jpg', await sharp(noise, { raw: { width: 1600, height: 2000, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()),
  tiny: await put('tiny.jpg', await quarters(60, 80).jpeg().toBuffer()),
  ink: await put('ink.png', await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="600"><path d="M200 400 C400 0 500 700 700 250 S1000 500 1200 200" stroke="#113" stroke-width="14" fill="none"/></svg>')).png().toBuffer()),
  blank: await put('blank.jpg', await paper('')),
  // Small, off-centre signature on yellowish paper with a shadow across it.
  signed: await put('signed.jpg', await paper('<path d="M300 300 L900 300 L900 500 L300 500 Z M300 300 L900 500" stroke="#223a8c" stroke-width="14" fill="none"/>')),
  broken: await put('broken.jpg', Buffer.from('not a picture')),
};

// ---------- helpers ----------
const problems = [];
async function open(browser, file, viewport = { width: 1100, height: 1000 }) {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport(viewport);
  page.on('request', (r) => {
    const local = /^(blob|data):/.test(r.url()) || new URL(r.url()).origin === new URL(BASE).origin;
    if (r.method() !== 'GET' || !local) problems.push(`request: ${r.method()} ${r.url().slice(0, 120)}`);
  });
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  await page.goto(`${BASE}/photo-for-form`, { waitUntil: 'networkidle0' });
  if (file) await choose(page, file);
  return page;
}
const settle = (page) => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
async function choose(page, file) {
  await (await page.$('#file')).uploadFile(file);
  await page.waitForFunction(() => !document.querySelector('#editor').hidden && !document.querySelector('#status').textContent);
  await settle(page);
}
async function set(page, values) {
  for (const [id, v] of Object.entries(values)) await page.$eval(`#${id}`, (el, v) => {
    el.value = v; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }, String(v));
  await settle(page);
}
const px = (page, width, height, max, min = '') => set(page, { unit: 'px', width, height, max, min });
async function make(page) {
  await page.click('#make');
  await page.waitForFunction(() => !document.querySelector('#make').disabled);
  const r = await page.evaluate(async () => {
    const a = document.querySelector('.result a[download]');
    return {
      status: document.querySelector('#status').textContent, kind: document.querySelector('#status').dataset.kind,
      note: document.querySelector('.result .note')?.textContent, warn: !!document.querySelector('.result .note.warn'), name: a?.download,
      data: a && [...new Uint8Array(await (await fetch(a.href)).arrayBuffer())],
    };
  });
  if (!r.data) return r;
  r.bytes = Buffer.from(r.data);
  r.meta = await sharp(r.bytes).metadata();
  const { data, info } = await sharp(r.bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  r.at = (x, y) => { const i = (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels; return [...data.subarray(i, i + 3)]; };
  return r;
}
const near = (got, want, label) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 40), `${label}: got ${got}, want ${want}`);
const corners = (r, names) => [[0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]].forEach(([x, y], i) => near(r.at(x, y), COLOURS[names[i]], `corner ${i}`));
const WHITE = [255, 255, 255];

// ---------- cases ----------
const cases = {
  async 'exact pixels under the limit'(b) {
    const page = await open(b, f.noisy);
    await px(page, 200, 230, 10); // tight enough that quality has to drop
    const r = await make(page);
    assert.deepEqual([r.meta.format, r.meta.width, r.meta.height], ['jpeg', 200, 230]);
    assert.ok(r.bytes.length <= 10_000 && r.bytes.length > 9_000, `${r.bytes.length}`);
    assert.equal(r.name, 'noisy-200x230.jpg');
    return `${r.bytes.length} B`;
  },
  async 'cm, DPI and unit changes'(b) {
    const page = await open(b, f.quarters);
    const r = await make(page);
    assert.deepEqual([r.meta.width, r.meta.height, r.meta.density], [413, 531, 300]);
    await set(page, { unit: 'mm' });
    assert.equal(await page.$eval('#width', (e) => e.value), '35');
    await set(page, { dpi: 200 });
    const s = await make(page);
    assert.deepEqual([s.meta.width, s.meta.height, s.meta.density], [276, 354, 200]);
    await set(page, { unit: 'px' });
    assert.deepEqual(await page.$$eval('#width,#height', (e) => e.map((x) => x.value)), ['276', '354']);
    await page.click('[data-w="140"]');
    const t = await make(page);
    assert.deepEqual([t.meta.width, t.meta.height], [140, 60]);
  },
  async 'smallest size'(b) {
    const page = await open(b, f.ink);
    await px(page, 140, 60, 20, 10);
    const r = await make(page);
    assert.ok(r.bytes.length >= 10_240 && r.bytes.length <= 20_000, `${r.bytes.length}`);
    assert.match(r.note, /Blank data/);
    near(r.at(0.02, 0.05), WHITE, 'clear areas become white');
    await px(page, 140, 60, 300, 200); // needs several comment blocks
    const big = await make(page);
    assert.ok(big.bytes.length >= 204_800 && big.bytes.length <= 300_000, `${big.bytes.length}`);
    assert.equal(big.meta.width, 140);
    await choose(page, f.noisy);
    await px(page, 200, 230, 50, 20);
    const full = await make(page);
    assert.ok(full.bytes.length >= 20_480 && full.bytes.length <= 50_000);
    assert.doesNotMatch(full.note, /Blank data/);
    return `${r.bytes.length} B, ${big.bytes.length} B, ${full.bytes.length} B`;
  },
  async 'rotate, camera rotation'(b) {
    const page = await open(b, f.quarters);
    await px(page, 300, 300, 100);
    corners(await make(page), ['red', 'green', 'blue', 'yellow']);
    await page.click('#rotate');
    corners(await make(page), ['blue', 'red', 'yellow', 'green']);
    await choose(page, f.sideways);
    await px(page, 200, 300, 100);
    corners(await make(page), ['blue', 'red', 'yellow', 'green']);
    await page.click('#rotate');
    corners(await make(page), ['yellow', 'blue', 'green', 'red']);
  },
  async 'drag, zoom and keyboard match the preview'(b) {
    const page = await open(b, f.quarters);
    await px(page, 300, 300, 100);
    await set(page, { zoom: 1 }); // twice as large: half the picture is visible
    const drag = async (dx, dy) => {
      await page.$eval('#stage', (e) => e.scrollIntoView({ block: 'center' })); // pressing Make can scroll it away
      const box = await (await page.$('#stage')).boundingBox();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x + dx * box.width, y + dy * box.height, { steps: 6 });
      await page.mouse.up(); await settle(page);
    };
    // A quarter of the frame to the right moves the colour boundary from 50% to 75%.
    await drag(0.25, 0);
    let r = await make(page);
    near(r.at(0.72, 0.1), COLOURS.red, 'left of boundary'); near(r.at(0.78, 0.1), COLOURS.green, 'right of boundary');
    const shown = await page.$eval('#stage', (c) => [0.72, 0.78].map((x) => [...c.getContext('2d').getImageData(c.width * x, c.height * 0.1, 1, 1).data].slice(0, 3)));
    near(shown[0], COLOURS.red, 'preview left'); near(shown[1], COLOURS.green, 'preview right');
    await drag(0.45, 0.45); await drag(0.45, 0.45); // stops at the edge
    r = await make(page);
    corners(r, ['red', 'red', 'red', 'red']);
    await page.focus('#stage');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft', {});
    for (let i = 0; i < 12; i++) await page.keyboard.press('-');
    corners(await make(page), ['red', 'green', 'blue', 'yellow']);
  },
  async 'pinch'(b) {
    const page = await open(b, f.quarters, { width: 375, height: 800, hasTouch: true, isMobile: true });
    await px(page, 300, 300, 100);
    await page.$eval('#stage', (e) => e.scrollIntoView({ block: 'center' }));
    const box = await (await page.$('#stage')).boundingBox();
    const cdp = await page.createCDPSession();
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
    const at = (d) => [{ x: cx - d, y: cy, id: 0 }, { x: cx + d, y: cy, id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(40) });
    for (const d of [50, 60, 70, 80]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await settle(page);
    const zoom = 2 ** await page.$eval('#zoom', (e) => e.valueAsNumber);
    assert.ok(Math.abs(zoom - 2) < 0.15, `zoom is ${zoom}`);
    corners(await make(page), ['red', 'green', 'blue', 'yellow']);
    return `zoom ${zoom.toFixed(2)}`;
  },
  async 'white edges when zoomed out'(b) {
    const page = await open(b, f.wide);
    await px(page, 300, 300, 100);
    assert.doesNotMatch((await make(page)).note, /edges are white/);
    await set(page, { zoom: -10 });
    const r = await make(page);
    assert.match(r.note, /edges are white/);
    near(r.at(0.5, 0.1), WHITE, 'above'); near(r.at(0.5, 0.9), WHITE, 'below');
    near(r.at(0.05, 0.45), COLOURS.red, 'picture'); near(r.at(0.95, 0.55), COLOURS.yellow, 'picture');
  },
  async 'name and date'(b) {
    const page = await open(b, f.quarters);
    await px(page, 400, 460, 100);
    await page.click('#caption');
    assert.match(await page.$eval('#date', (e) => e.value), /^\d\d-\d\d-\d{4}$/);
    await set(page, { name: 'Asha Example', date: '05-01-2027' });
    const r = await make(page);
    const dark = (from, to) => { let n = 0; for (let y = from; y < to; y += 1 / 460) for (let x = 0; x < 1; x += 1 / 400) if (Math.max(...r.at(x, y)) < 90) n++; return n; };
    assert.ok(dark(0.82, 0.9) > 200 && dark(0.91, 0.985) > 200, 'both lines are printed');
    near(r.at(0.01, 0.84), WHITE, 'strip'); near(r.at(0.01, 0.98), WHITE, 'strip');
    near(r.at(0.1, 0.78), COLOURS.blue, 'picture ends above the strip');
    await writeFile(path.join(dir, 'caption.jpg'), r.bytes);
    await px(page, 100, 120, 100);
    await set(page, { name: 'A very long name that fills the box here' });
    assert.match((await make(page)).note, /very small/);
  },
  async 'signature clean-up'(b) {
    const page = await open(b, f.signed);
    const status = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#status').textContent), {}, re);
    await px(page, 420, 180, 20, 10);
    const before = await make(page);
    assert.ok(Math.max(...before.at(0.97, 0.95)) < 235, 'paper is grey before');
    await page.click('#clean');
    await page.waitForSelector('#ink-field:not([hidden])'); await settle(page);
    // Signature is 614x214 plus a margin, so its height fills the frame and all of it shows.
    const ends = (r) => {
      const xs = [], ys = []; let grey = 0;
      for (let y = 0.5; y < 180; y++) for (let x = 0.5; x < 420; x++) {
        const c = r.at(x / 420, y / 180);
        if (Math.min(...c) < 128) { xs.push(x); ys.push(y); } else if (Math.min(...c) < 235) grey++;
      }
      return { box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(Math.round), grey, ink: xs.length };
    };
    let r = await make(page), e = ends(r);
    assert.deepEqual([r.meta.width, r.meta.height], [420, 180]);
    assert.ok(r.bytes.length >= 10_240 && r.bytes.length <= 20_000, `${r.bytes.length}`);
    const scale = Math.min(420 / 664, 180 / 264), want = [210 - 307 * scale, 90 - 107 * scale, 210 + 307 * scale, 90 + 107 * scale];
    assert.ok(e.box.every((v, i) => Math.abs(v - want[i]) < 4), `ink at ${e.box}, want ${want.map(Math.round)}`);
    assert.ok(e.grey < e.ink, `${e.grey} grey and ${e.ink} ink pixels`);
    near(r.at(0.98, 0.95), WHITE, 'paper'); near(r.at(0.5, 0.2), WHITE, 'inside');
    const left = [(want[0] + 7 * scale) / 420, 0.7];
    let c = r.at(...left);
    assert.ok(c[2] > c[0] + 40, `ink stays blue: ${c}`);
    assert.doesNotMatch(r.note, /edges are white/);
    await writeFile(path.join(dir, 'signature.jpg'), r.bytes);

    await set(page, { ink: 'black' });
    await page.waitForFunction(() => !document.querySelector('#status').textContent); await settle(page);
    c = (r = await make(page)).at(...left);
    assert.ok(Math.max(...c) < 70 && Math.max(...c) - Math.min(...c) < 25, `ink is black: ${c}`);
    await page.screenshot({ path: path.join(dir, 'signature-page.png') });

    // A new shape still shows the whole signature.
    await px(page, 200, 400, 20);
    r = await make(page);
    const row = Array.from({ length: 200 }, (_, x) => x).filter((x) => Math.max(...r.at((x + 0.5) / 200, 0.47)) < 128);
    assert.ok(row[0] > 3 && row[0] < 14 && r.at(0.99, 0.5)[0] > 240, `ink starts at ${row[0]}`);

    await page.click('#clean'); await settle(page);
    await px(page, 420, 180, 20, 10);
    assert.deepEqual((await make(page)).bytes, before.bytes, 'unticking restores the photo');

    await page.click('#clean'); await page.waitForSelector('#ink-field:not([hidden])');
    await choose(page, f.blank);
    assert.equal(await page.$eval('#clean', (x) => x.checked), false, 'off again for a new picture');
    await page.click('#clean');
    await status("Couldn't find a signature");
    assert.equal(await page.$eval('#clean', (x) => x.checked), false);
    assert.ok((await make(page)).data, 'the photo can still be used');
  },
  async 'warnings, errors and stale results'(b) {
    const page = await open(b, f.noisy);
    await px(page, 600, 700, 5);
    let r = await make(page);
    assert.match(r.status, /600 × 700 pixels under 5\.0\sKB.*smallest/); assert.equal(r.kind, 'error');
    for (const [values, want] of [
      [[200, 230, 50, 49], /clearly below/], [[200, 230, ''], /largest size/], [['', 230, 50], /width and height/], [[9000, 230, 50], /too large/],
    ]) { await px(page, ...values); r = await make(page); assert.match(r.status, want); assert.ok(!r.data); }
    await px(page, 200, 230, 50);
    assert.ok((await make(page)).data);
    await set(page, { max: 40 });
    assert.equal(await page.$$eval('.result', (e) => e.length), 0);
    await (await page.$('#file')).uploadFile(f.broken);
    await page.waitForFunction(() => /Couldn't open broken\.jpg/.test(document.querySelector('#status').textContent));
    await choose(page, f.tiny);
    r = await make(page);
    assert.match(r.note, /enlarged/); assert.ok(r.warn);
  },
  async 'layout: no sideways scrolling, screenshots'(b) {
    const page = await open(b, f.quarters);
    await page.click('#caption');
    await make(page);
    for (const width of [320, 375, 959, 960, 1280]) {
      await page.setViewport({ width, height: 800 });
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(wide, 0, `overflows by ${wide}px at ${width}px`);
      const tall = await page.$$eval('nav.wide a', (links) => Math.max(...links.map((a) => a.getBoundingClientRect().height)));
      assert.ok(tall < 50, `menu wraps at ${width}px: a link is ${tall}px tall`);
      await page.screenshot({ path: path.join(dir, `photo-${width}.png`), fullPage: true });
    }
    for (const width of [375, 1280]) {
      await page.setViewport({ width, height: 800 });
      await page.goto(BASE, { waitUntil: 'networkidle0' });
      await page.screenshot({ path: path.join(dir, `home-${width}.png`), fullPage: true });
    }
    return dir;
  },
};

const browser = await puppeteer.launch({ executablePath: process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true,
  args: ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling'] });
let failed = 0;
try {
  await Promise.all(Object.entries(cases).map(async ([name, test]) => {
    try { console.log(`ok    ${name}  ${(await test(browser)) ?? ''}`); }
    catch (e) { failed++; console.log(`FAIL  ${name}  ${e.stack}`); }
  }));
} finally { await browser.close(); }
if (problems.length) { failed++; console.log('FAIL  unexpected errors or requests:\n  ' + [...new Set(problems)].join('\n  ')); }
console.log(`${failed ? 'FAILED' : 'PASSED'} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
