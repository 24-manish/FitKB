import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { makeCanvas, toBlob } from './canvas';
import { openForEdit, openForView, renderPage, type PDFDocumentProxy } from './pdf';
import { formatSize, UserError } from './ui';

export interface CompressedPdf {
  bytes: Uint8Array; pages: number;
  method: 'unchanged' | 'lossless' | 'images' | 'pages';
  /** Quality is low enough that small print may be hard to read. */ poor: boolean;
  /** The original carried a digital signature, which any change breaks. */ signed: boolean;
}
type Progress = (message: string) => void;

/** Longest side in pixels and JPEG quality for embedded pictures, best first. */
const IMAGE_LADDER = [[2400, .8], [2000, .75], [1700, .7], [1400, .65], [1200, .6], [1000, .55], [800, .5], [600, .45]] as const;
/** Dots per inch and JPEG quality for whole pages, best first. */
const PAGE_LADDER = [[200, .8], [175, .75], [150, .7], [130, .65], [110, .6], [95, .55], [80, .5], [65, .42], [50, .35]] as const;
const POOR_IMAGE_SIDE = 1000;
const POOR_DPI = 95;
/** Longest page side, in points, to take literally. Some scanners store pages as 1 pixel = 1 point. */
const MAX_POINTS = 1190;

const N = (name: string) => PDFName.of(name);

function hasPlainColour(dict: PDFDict) {
  const space = dict.lookup(N('ColorSpace'));
  if (space === N('DeviceRGB') || space === N('DeviceGray')) return true;
  if (!(space instanceof PDFArray) || space.size() < 2 || space.lookup(0) !== N('ICCBased')) return false;
  const profile = space.lookup(1);
  const n = profile instanceof PDFRawStream ? profile.dict.lookup(N('N')) : undefined;
  return n instanceof PDFNumber && (n.asNumber() === 1 || n.asNumber() === 3);
}

function isJpegStream(dict: PDFDict) {
  const filter = dict.lookup(N('Filter'));
  if (filter instanceof PDFArray) return filter.size() === 1 && filter.lookup(0) === N('DCTDecode');
  return filter === N('DCTDecode');
}

/** Embedded JPEG pictures that can be swapped for smaller ones without changing how they are drawn. */
function findImages(doc: PDFDocument) {
  const images: [PDFRef, PDFRawStream][] = [];
  const masks = new Set<PDFRef>();
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream) || object.dict.lookup(N('Subtype')) !== N('Image')) continue;
    const { dict } = object;
    const maskRef = dict.get(N('SMask'));
    if (maskRef instanceof PDFRef) masks.add(maskRef); // refs are interned, so identity works
    const mask = dict.lookup(N('SMask'));
    // A mask with a Matte must keep the same pixel size as its picture.
    if (mask instanceof PDFRawStream && mask.dict.has(N('Matte'))) continue;
    if (['Decode', 'Mask', 'ImageMask'].some((key) => dict.has(N(key)))) continue;
    if (isJpegStream(dict) && hasPlainColour(dict)) images.push([ref, object]);
  }
  return images.filter(([ref]) => !masks.has(ref));
}

const isSigned = (doc: PDFDocument) =>
  doc.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFDict && o.has(N('ByteRange')));

const save = (doc: PDFDocument) => doc.save({ useObjectStreams: true, updateFieldAppearances: false });

async function shrinkJpeg(stream: PDFRawStream, maxSide: number, quality: number) {
  let bitmap: ImageBitmap;
  try {
    // PDF viewers ignore the camera's rotation flag, so ignore it here too.
    bitmap = await createImageBitmap(new Blob([stream.getContents() as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), { imageOrientation: 'none' });
  } catch {
    return null; // leave a picture the browser can't decode as it is
  }
  const size = (key: string) => { const v = stream.dict.lookup(N(key)); return v instanceof PDFNumber ? v.asNumber() : 0; };
  if (bitmap.width !== size('Width') || bitmap.height !== size('Height')) { bitmap.close(); return null; }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const { canvas, ctx } = makeCanvas(bitmap.width * scale, bitmap.height * scale, '#fff');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await toBlob(canvas, 'image/jpeg', quality);
  const result = { bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
  canvas.width = canvas.height = 0;
  return result;
}

async function shrinkImages(bytes: Uint8Array, [maxSide, quality]: readonly [number, number], progress: Progress) {
  const doc = await openForEdit(bytes);
  const images = findImages(doc);
  for (const [i, [ref, stream]] of images.entries()) {
    progress(`Compressing picture ${i + 1} of ${images.length}…`);
    const smaller = await shrinkJpeg(stream, maxSide, quality);
    if (!smaller || smaller.bytes.length >= stream.getContents().length) continue;
    const { dict } = stream;
    dict.set(N('Width'), PDFNumber.of(smaller.width));
    dict.set(N('Height'), PDFNumber.of(smaller.height));
    dict.set(N('BitsPerComponent'), PDFNumber.of(8));
    dict.set(N('ColorSpace'), N('DeviceRGB'));
    dict.set(N('Filter'), N('DCTDecode'));
    dict.delete(N('DecodeParms'));
    doc.context.assign(ref, PDFRawStream.of(dict, smaller.bytes));
  }
  return save(doc);
}

/** Redraws every page as a JPEG. Gives up early, returning null, once past `stopAt` bytes. */
async function rasterise(view: PDFDocumentProxy, [dpi, quality]: readonly [number, number], stopAt: number, progress: Progress) {
  const out = await PDFDocument.create();
  let total = 0;
  for (let n = 1; n <= view.numPages; n++) {
    progress(`Redrawing page ${n} of ${view.numPages} at ${dpi} dpi…`);
    // The viewport already includes /Rotate, so this is the size the reader sees.
    const { width, height } = (await view.getPage(n)).getViewport({ scale: 1 });
    const scale = (dpi / 72) * Math.min(1, MAX_POINTS / Math.max(width, height));
    const { canvas } = await renderPage(view, n, scale);
    const blob = await toBlob(canvas, 'image/jpeg', quality);
    canvas.width = canvas.height = 0;
    total += blob.size;
    if (total > stopAt) return null;
    const image = await out.embedJpg(await blob.arrayBuffer());
    out.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
  }
  return save(out);
}

/** Finds the first (best) rung whose result fits, assuming sizes fall along the ladder. */
async function bestRung<R>(rungs: readonly R[], limit: number, attempt: (rung: R) => Promise<Uint8Array | null>) {
  let found: { bytes: Uint8Array; rung: R } | null = null;
  let [low, high] = [0, rungs.length - 1];
  while (low <= high) {
    const mid = (low + high) >> 1;
    const bytes = await attempt(rungs[mid]);
    if (bytes && bytes.length <= limit) { found = { bytes, rung: rungs[mid] }; high = mid - 1; } else low = mid + 1;
  }
  return found;
}

/** Gets a PDF to at most `limit` bytes, using the gentlest method that works. */
export async function compressPdf(bytes: Uint8Array, limit: number, progress: Progress): Promise<CompressedPdf> {
  progress('Opening the PDF…');
  const view = await openForView(bytes);
  try {
    const pages = view.numPages;
    const base = { pages, poor: false, signed: false };
    if (bytes.length <= limit) return { ...base, bytes, method: 'unchanged' };

    let smallest = bytes.length;
    const track = (result: Uint8Array | null) => { if (result) smallest = Math.min(smallest, result.length); return result; };

    // Some damaged files can be viewed but not edited. Those can still be redrawn below.
    const doc = await openForEdit(bytes).catch((e: Error) => { if (/locked/.test(e.message)) throw e; return null; });
    const signed = !!doc && isSigned(doc);
    if (doc) {
      const hasImages = findImages(doc).length > 0;
      progress('Tidying up the file…');
      const lossless = await save(doc);
      track(lossless);
      if (lossless.length <= limit) return { ...base, signed, bytes: lossless, method: 'lossless' };

      if (hasImages) {
        const found = await bestRung(IMAGE_LADDER, limit, async (rung) => track(await shrinkImages(bytes, rung, progress)));
        if (found) return { ...base, signed, bytes: found.bytes, method: 'images', poor: found.rung[0] <= POOR_IMAGE_SIDE };
      }
    }

    // Try the lowest rung first: if even that is too big, say so without redrawing everything again.
    const last = PAGE_LADDER[PAGE_LADDER.length - 1];
    const floor = await rasterise(view, last, Infinity, progress);
    track(floor);
    if (!floor || floor.length > limit) {
      throw new UserError(`Couldn't get this PDF under ${formatSize(limit)}. The smallest we could make it is ${formatSize(smallest)}. Try a higher limit, or remove pages you don't need.`);
    }
    const found = await bestRung(PAGE_LADDER.slice(0, -1), limit, (rung) => rasterise(view, rung, limit, progress))
      ?? { bytes: floor, rung: last };
    return { ...base, signed, bytes: found.bytes, method: 'pages', poor: found.rung[0] <= POOR_DPI };
  } finally {
    await view.destroy();
  }
}

/** A small picture of page 1. */
export async function previewPdf(bytes: Uint8Array) {
  const view = await openForView(bytes);
  try {
    const { width } = (await view.getPage(1)).getViewport({ scale: 1 });
    const { canvas } = await renderPage(view, 1, 360 / width);
    const blob = await toBlob(canvas, 'image/png');
    canvas.width = canvas.height = 0;
    return blob;
  } finally {
    await view.destroy();
  }
}
