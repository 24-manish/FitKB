import { PDFDocument } from 'pdf-lib';
import { loadImage, makeCanvas, toBlob } from '../lib/canvas';
import { pageGrid, THUMB } from '../lib/page-grid';
import { $, baseName } from '../lib/ui';

const A4 = [595.28, 841.89];
const MARGIN = 24; // points, about 8 mm
const MAX_SIDE = 3000;

/** Draws a picture upright on white, turned clockwise by `rotation`, no longer than `maxSide`. */
async function draw(file: File, rotation: number, maxSide: number) {
  const bitmap = await loadImage(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = bitmap.width * scale, h = bitmap.height * scale;
  const { canvas, ctx } = rotation % 180 ? makeCanvas(h, w, '#fff') : makeCanvas(w, h, '#fff');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(bitmap, -w / 2, -h / 2, w, h);
  bitmap.close();
  return canvas;
}
async function toJpeg(canvas: HTMLCanvasElement, quality: number) {
  const blob = await toBlob(canvas, 'image/jpeg', quality);
  const size = { width: canvas.width, height: canvas.height };
  canvas.width = canvas.height = 0; // frees the memory now; Safari is slow to do it
  return { blob, ...size };
}

pageGrid<File>({
  unit: 'picture',
  async addFile(file, add) {
    const { blob } = await toJpeg(await draw(file, 0, THUMB), 0.8);
    add(file, file.name, '', blob);
  },
  async build(items, step) {
    const a4 = $<HTMLSelectElement>('#page-size').value === 'a4';
    const margin = $<HTMLSelectElement>('#margin').value === 'small' ? MARGIN : 0;
    const pdf = await PDFDocument.create();
    for (const [i, { data: file, rotation }] of items.entries()) {
      await step(`Adding picture ${i + 1} of ${items.length}…`);
      const { blob, width, height } = await toJpeg(await draw(file, rotation, MAX_SIDE), 0.9);
      const image = await pdf.embedJpg(await blob.arrayBuffer());
      let pageW: number, pageH: number, scale: number;
      if (a4) {
        [pageW, pageH] = width > height ? [A4[1], A4[0]] : A4;
        scale = Math.min((pageW - 2 * margin) / width, (pageH - 2 * margin) / height);
      } else {
        scale = Math.min(0.75, A4[1] / Math.max(width, height)); // 96 dpi, but never longer than A4
        pageW = width * scale + 2 * margin;
        pageH = height * scale + 2 * margin;
      }
      const w = width * scale, h = height * scale;
      pdf.addPage([pageW, pageH]).drawImage(image, { x: (pageW - w) / 2, y: (pageH - h) / 2, width: w, height: h });
    }
    await step('Saving the PDF…');
    const bytes = await pdf.save();
    return {
      blob: new Blob([bytes as BlobPart], { type: 'application/pdf' }),
      name: items.length === 1 ? `${baseName(items[0].data.name)}.pdf` : 'pictures.pdf',
      note: `${items.length} page${items.length === 1 ? '' : 's'}`,
    };
  },
});
