import { UserError } from './ui';

export function makeCanvas(w: number, h: number, background?: string) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d')!;
  if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, c.width, c.height); }
  return { canvas: c, ctx };
}
export const toBlob = (c: HTMLCanvasElement, type = 'image/jpeg', quality?: number) =>
  new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Canvas export failed'))), type, quality));

/** Decodes a picture, applying the camera's rotation. */
export async function loadImage(file: Blob & { name?: string }) {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new UserError(/\.hei[cf]$/i.test(file.name ?? '')
      ? "This browser can't open HEIC photos. Open this page in Safari, or save the photo as JPG first."
      : `Couldn't open ${file.name ?? 'this picture'}. Use a JPG, PNG or WebP file.`);
  }
}
