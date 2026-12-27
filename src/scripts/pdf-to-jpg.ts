import { Zip, ZipPassThrough } from 'fflate';
import { makeCanvas, toBlob } from '../lib/canvas';
import { openForView, renderPage, type PDFDocumentProxy } from '../lib/pdf';
import { $, addResult, baseName, clearResults, onFiles, run, setStatus, UserError } from '../lib/ui';

const MAX_PIXELS = 16e6; // more than this fails on many phones

const form = $<HTMLFormElement>('#options');
const range = $<HTMLInputElement>('#range');
const convert = $<HTMLButtonElement>('#convert');

let current: { doc: PDFDocumentProxy; name: string } | undefined;
let version = 0; // goes up with every change, so running work can tell it is out of date

/** Turns "1-3, 5" into page numbers in order. Empty means every page. */
function parseRange(text: string, total: number) {
  const have = `This PDF has ${total} page${total === 1 ? '' : 's'}.`;
  if (!text.trim()) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = new Set<number>();
  for (const part of text.split(',').map((p) => p.trim()).filter(Boolean)) {
    const match = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(part);
    if (!match) throw new UserError(`"${part}" isn't a page number. Write pages like 1-3, 5.`);
    const from = Number(match[1]), to = Number(match[2] ?? match[1]);
    if (from < 1) throw new UserError('Page numbers start at 1.');
    if (to < from) throw new UserError(`"${part}" is back to front. Write the smaller page number first.`);
    if (to > total) throw new UserError(`There is no page ${to}. ${have}`);
    for (let n = from; n <= to; n++) pages.add(n);
  }
  if (!pages.size) throw new UserError('Write pages like 1-3, 5, or leave the box empty for all pages.');
  return [...pages].sort((a, b) => a - b);
}

async function pageToJpg(doc: PDFDocumentProxy, pageNumber: number, dpi: number) {
  const { width, height } = (await doc.getPage(pageNumber)).getViewport({ scale: 1 });
  const wanted = dpi / 72, limit = Math.sqrt(MAX_PIXELS / (width * height));
  const { canvas } = await renderPage(doc, pageNumber, Math.min(wanted, limit));
  const blob = await toBlob(canvas, 'image/jpeg', 0.92);
  const shrink = 240 / Math.max(canvas.width, canvas.height);
  const small = makeCanvas(canvas.width * shrink, canvas.height * shrink, '#fff');
  small.ctx.imageSmoothingQuality = 'high';
  small.ctx.drawImage(canvas, 0, 0, small.canvas.width, small.canvas.height);
  const preview = await toBlob(small.canvas, 'image/jpeg', 0.8);
  const note = `${canvas.width} × ${canvas.height} pixels${limit < wanted ? '. Made a little smaller because this page is very large.' : ''}`;
  canvas.width = canvas.height = small.canvas.width = small.canvas.height = 0;
  return { blob, preview, note };
}

/** Packs files without compressing them again; JPGs don't get smaller. */
async function zip(files: { name: string; blob: Blob }[]) {
  const parts: Blob[] = [];
  let failed: Error | null = null;
  const archive = new Zip((err, chunk) => { if (err) failed = err; else parts.push(new Blob([chunk as BlobPart])); });
  for (const { name, blob } of files) {
    const entry = new ZipPassThrough(name);
    archive.add(entry);
    entry.push(new Uint8Array(await blob.arrayBuffer()), true);
  }
  archive.end();
  if (failed) throw failed;
  return new Blob(parts, { type: 'application/zip' });
}

function changed() {
  version++;
  clearResults();
  range.removeAttribute('aria-invalid');
}

onFiles(([file]) => {
  changed();
  const mine = version;
  const old = current;
  current = undefined;
  form.hidden = true;
  range.value = '';
  setStatus(`Opening ${file.name}…`);
  void run(null, async () => {
    await old?.doc.destroy();
    let doc: PDFDocumentProxy;
    try {
      doc = await openForView(new Uint8Array(await file.arrayBuffer()));
    } catch (e) {
      if (mine === version) throw e;
      return;
    }
    if (mine !== version) return doc.destroy();
    current = { doc, name: baseName(file.name) };
    $('#file-name').textContent = file.name;
    $('#page-count').textContent = `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`;
    form.hidden = false;
    setStatus('');
  });
});

form.addEventListener('input', () => { changed(); setStatus(''); });
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!current || convert.disabled) return;
  const { doc, name } = current;
  changed();
  const mine = version;
  await run(convert, async () => {
    let pages: number[];
    try {
      pages = parseRange(range.value, doc.numPages);
    } catch (e) {
      range.setAttribute('aria-invalid', 'true');
      range.focus();
      throw e;
    }
    const dpi = Number($<HTMLSelectElement>('#quality').value);
    const digits = String(doc.numPages).length;
    const files: { name: string; blob: Blob }[] = [];
    try {
      for (const [i, n] of pages.entries()) {
        setStatus(`Making picture ${i + 1} of ${pages.length}…`);
        const picture = await pageToJpg(doc, n, dpi);
        if (mine !== version) return;
        const file = { name: `${name}-page-${String(n).padStart(digits, '0')}.jpg`, blob: picture.blob };
        files.push(file);
        addResult({ ...file, preview: picture.preview, note: picture.note });
      }
      if (files.length > 1) {
        setStatus('Making the ZIP…');
        const blob = await zip(files);
        if (mine !== version) return;
        addResult({ blob, name: `${name}-jpg.zip`, note: `All ${files.length} pictures in one file` });
        const card = $('#results').lastElementChild!;
        card.querySelector('a')!.textContent = 'Download all (ZIP)';
        $('#results').prepend(card);
      }
    } catch (e) {
      if (mine !== version) return; // the PDF was closed under us because another was chosen
      throw e;
    }
    setStatus(files.length === 1 ? 'Your picture is ready.' : `${files.length} pictures are ready.`);
  });
  if (document.activeElement === document.body) convert.focus();
});
