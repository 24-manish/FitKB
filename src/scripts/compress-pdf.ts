import { compressPdf, previewPdf, type CompressedPdf } from '../lib/compress-pdf';
import { $, addResult, baseName, clearResults, formatSize, KB, onFiles, run, setStatus, UserError } from '../lib/ui';

const button = $<HTMLButtonElement>('#go');
const target = $<HTMLInputElement>('#target');
const presets = [...document.querySelectorAll<HTMLButtonElement>('[data-kb]')];
let file: File | null = null;
let busy = false;

const showPreset = () => presets.forEach((p) => p.setAttribute('aria-pressed', String(p.dataset.kb === target.value)));
presets.forEach((p) => p.addEventListener('click', () => { target.value = p.dataset.kb!; showPreset(); }));
target.addEventListener('input', showPreset);
target.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) button.click(); });
showPreset();

onFiles(([chosen]) => {
  if (busy) return;
  file = chosen;
  clearResults();
  button.disabled = false;
  setStatus(`${file.name} (${formatSize(file.size)}) is ready.`);
});

const METHOD: Record<CompressedPdf['method'], string> = {
  unchanged: 'Already under the limit, so nothing was changed.',
  lossless: 'Made smaller with no loss of quality.',
  images: 'Pictures inside the PDF were compressed. Any text is still selectable.',
  pages: 'Each page is now a picture, so text can no longer be selected or searched, and links and form fields no longer work.',
};

button.addEventListener('click', () => run(button, async () => {
  if (!file) return;
  const kb = target.valueAsNumber;
  if (!(kb > 0)) throw new UserError('Enter the size limit in KB, for example 200.');
  const limit = Math.floor(kb * KB);
  busy = true;
  clearResults();
  try {
    const source = file;
    const r = await compressPdf(new Uint8Array(await source.arrayBuffer()), limit, setStatus);
    setStatus('Making a preview…');
    const preview = await previewPdf(r.bytes);
    const unchanged = r.method === 'unchanged';
    addResult({
      blob: unchanged ? source : new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }),
      name: unchanged ? source.name : `${baseName(source.name)}-compressed.pdf`,
      before: unchanged ? undefined : source.size,
      limit, preview,
      warn: r.method === 'pages' || r.poor || r.signed,
      note: [
        `${r.pages} ${r.pages === 1 ? 'page' : 'pages'}.`,
        METHOD[r.method],
        r.poor && 'Quality is low at this size. Open it and check that small print can be read.',
        r.signed && 'The original has a digital signature, which will not verify in this copy.',
      ].filter(Boolean).join(' '),
    });
    setStatus('Done. Your PDF is ready to download.');
  } finally {
    busy = false;
  }
}));
