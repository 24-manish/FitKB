import { degrees, PDFDocument, type PDFPage } from 'pdf-lib';
import { makeCanvas, toBlob } from '../lib/canvas';
import { pageGrid, THUMB, type GridItem } from '../lib/page-grid';
import { openForEdit, openForView, renderPage, type PDFDocumentProxy } from '../lib/pdf';
import { baseName, setStatus, UserError } from '../lib/ui';

interface Source { pdf: PDFDocument; name: string }
interface Page { source: Source; index: number }

async function thumbnail(view: PDFDocumentProxy, pageNumber: number) {
  let canvas: HTMLCanvasElement;
  try {
    const { width, height } = (await view.getPage(pageNumber)).getViewport({ scale: 1 });
    ({ canvas } = await renderPage(view, pageNumber, THUMB / Math.max(width, height)));
  } catch {
    // The page can still be copied even when it can't be drawn.
    const blank = makeCanvas(200, THUMB, '#fff');
    blank.ctx.fillStyle = '#566079';
    blank.ctx.font = '24px sans-serif';
    blank.ctx.textAlign = 'center';
    blank.ctx.fillText('No preview', 100, THUMB / 2);
    canvas = blank.canvas;
  }
  const blob = await toBlob(canvas, 'image/jpeg', 0.8);
  canvas.width = canvas.height = 0;
  return blob;
}

pageGrid<Page>({
  unit: 'page',
  async addFile(file, add) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const view = await openForView(bytes);
    try {
      const source = { pdf: await openForEdit(bytes), name: file.name };
      let pages = -1;
      try { pages = source.pdf.getPageCount(); } catch { /* reported below */ }
      if (pages !== view.numPages) throw new UserError('Its pages could not be read. It may be damaged.');
      for (let n = 1; n <= pages; n++) {
        setStatus(`Opening ${file.name}: page ${n} of ${pages}…`);
        add({ source, index: n - 1 }, file.name, `page ${n}`, await thumbnail(view, n));
      }
    } finally {
      await view.destroy();
    }
  },
  async build(items, step) {
    const bySource = new Map<Source, GridItem<Page>[]>();
    for (const item of items) {
      const group = bySource.get(item.data.source);
      if (group) group.push(item); else bySource.set(item.data.source, [item]);
    }
    const out = await PDFDocument.create();
    const copies = new Map<GridItem<Page>, PDFPage>();
    let done = 0;
    for (const [source, group] of bySource) {
      await step(`Copying file ${++done} of ${bySource.size}…`);
      // One call per file, so fonts and pictures shared by its pages are stored once.
      const pages = await out.copyPages(source.pdf, group.map((item) => item.data.index));
      group.forEach((item, i) => copies.set(item, pages[i]));
    }
    for (const item of items) {
      const page = copies.get(item)!;
      if (item.rotation) page.setRotation(degrees((((page.getRotation().angle + item.rotation) % 360) + 360) % 360));
      out.addPage(page);
    }
    await step('Saving the PDF…');
    const saved = await out.save();
    const [first] = bySource.keys();
    return {
      blob: new Blob([saved as BlobPart], { type: 'application/pdf' }),
      name: bySource.size === 1 ? `${baseName(first.name)}-edited.pdf` : 'merged.pdf',
      note: `${items.length} page${items.length === 1 ? '' : 's'}`,
    };
  },
});
