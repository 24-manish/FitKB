export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** 1 KB = 1000 bytes, so a file that fits here also fits portals that count 1024. */
export const KB = 1000;
export const formatSize = (bytes: number) =>
  bytes < KB * KB ? `${(bytes / KB).toFixed(1)}\u00a0KB` : `${(bytes / KB / KB).toFixed(2)}\u00a0MB`; // non-breaking space

export const baseName = (name: string) => name.replace(/\.[^.]+$/, '');

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {}

export function setStatus(message: string, kind: 'info' | 'error' = 'info') {
  const el = $('#status');
  el.textContent = message;
  el.dataset.kind = kind;
}

/** Wires up the Dropzone component (one per page). */
export function onFiles(cb: (files: File[]) => void) {
  const input = $<HTMLInputElement>('#file');
  const zone = $('#dropzone');
  input.addEventListener('change', () => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length) cb(files);
  });
  for (const t of ['dragenter', 'dragover']) zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.add('over'); });
  for (const t of ['dragleave', 'drop']) zone.addEventListener(t, (e) => { e.preventDefault(); zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => {
    const files = [...((e as DragEvent).dataTransfer?.files ?? [])];
    if (files.length) cb(input.multiple ? files : files.slice(0, 1));
  });
}

/** Runs a job with the button disabled and failures shown in the status line. */
export async function run(button: HTMLButtonElement | null, job: () => Promise<void>) {
  if (button) button.disabled = true;
  try {
    await job();
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    setStatus(e instanceof UserError ? e.message : 'Something went wrong with this file. Try another copy of it.', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

const urls: string[] = [];
export function clearResults() {
  $('#results').replaceChildren();
  urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
}

export interface Result {
  blob: Blob; name: string;
  /** Original size in bytes. */ before?: number;
  /** Size limit in bytes; draws the gauge. */ limit?: number;
  note?: string; warn?: boolean;
  /** Preview picture. */ preview?: Blob;
}
export function addResult(r: Result) {
  const url = URL.createObjectURL(r.blob); urls.push(url);
  const el = document.createElement('article');
  el.className = 'result';
  if (r.preview) {
    const img = document.createElement('img');
    img.src = URL.createObjectURL(r.preview); urls.push(img.src);
    img.alt = `Preview of ${r.name}`;
    el.append(img);
  }
  const body = document.createElement('div');
  const title = document.createElement('strong'); title.textContent = r.name;
  const size = document.createElement('p'); size.className = 'size';
  size.textContent = (r.before ? `${formatSize(r.before)} → ` : '') + formatSize(r.blob.size);
  body.append(title, size);
  if (r.limit) {
    const g = document.createElement('div'); g.className = 'gauge';
    g.style.setProperty('--fill', `${Math.min(100, (r.blob.size / r.limit) * 100)}%`);
    const cap = document.createElement('p'); cap.className = 'hint'; cap.textContent = `Limit ${formatSize(r.limit)}`;
    body.append(g, cap);
  }
  if (r.note) {
    const n = document.createElement('p'); n.className = r.warn ? 'note warn' : 'note'; n.textContent = r.note; body.append(n);
  }
  const a = document.createElement('a'); a.className = 'btn'; a.href = url; a.download = r.name; a.textContent = 'Download';
  body.append(a); el.append(body); $('#results').append(el);
}
