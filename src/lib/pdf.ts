import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';
import { makeCanvas } from './canvas';
import { UserError } from './ui';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
export type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

const LOCKED = 'This PDF is locked with a password. Remove the password first, then try again.';

/** Opens a PDF for viewing. Call `.destroy()` on the result when finished. */
export async function openForView(bytes: Uint8Array) {
  try {
    return await pdfjs.getDocument({
      data: bytes.slice(), // PDF.js takes ownership of the buffer
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/',
    }).promise;
  } catch (e) {
    throw new UserError((e as Error).name === 'PasswordException' ? LOCKED : "This file isn't a PDF we can read. It may be damaged.");
  }
}

/** Opens a PDF for editing. */
export async function openForEdit(bytes: Uint8Array) {
  try {
    return await PDFDocument.load(bytes);
  } catch (e) {
    throw new UserError(/encrypted/i.test((e as Error).message) ? LOCKED : "This file isn't a PDF we can read. It may be damaged.");
  }
}

/** Draws a page (1-based) on a white canvas. Scale 1 = 72 dpi. */
export async function renderPage(doc: pdfjs.PDFDocumentProxy, pageNumber: number, scale: number) {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const { canvas, ctx } = makeCanvas(viewport.width, viewport.height, '#fff');
  // 'print' keeps drawing in background tabs; the default waits for animation frames, which pause there.
  await page.render({ canvasContext: ctx, viewport, intent: 'print' }).promise;
  page.cleanup();
  return { canvas, viewport };
}
