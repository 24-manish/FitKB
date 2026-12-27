import { compressImage } from '../lib/compress-image';
import { $, addResult, baseName, clearResults, formatSize, KB, onFiles, run, setStatus, UserError } from '../lib/ui';

const button = $<HTMLButtonElement>('#go');
const target = $<HTMLInputElement>('#target');
const presets = [...document.querySelectorAll<HTMLButtonElement>('[data-kb]')];
let files: File[] = [];
let busy = false;

const showPreset = () => presets.forEach((p) => p.setAttribute('aria-pressed', String(p.dataset.kb === target.value)));
presets.forEach((p) => p.addEventListener('click', () => { target.value = p.dataset.kb!; showPreset(); }));
target.addEventListener('input', showPreset);
target.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) button.click(); });
showPreset();

onFiles((chosen) => {
  if (busy) return;
  files = chosen;
  clearResults();
  button.disabled = false;
  setStatus(files.length === 1 ? `${files[0].name} (${formatSize(files[0].size)}) is ready.` : `${files.length} pictures are ready.`);
});

function addFailure(name: string, message: string) {
  const el = document.createElement('article');
  el.className = 'result failed';
  const body = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = name;
  const note = document.createElement('p');
  note.className = 'note warn';
  note.textContent = message;
  body.append(title, note);
  el.append(body);
  $('#results').append(el);
}

button.addEventListener('click', () => run(button, async () => {
  const kb = target.valueAsNumber;
  if (!(kb > 0)) throw new UserError('Enter the size limit in KB, for example 50.');
  const limit = Math.floor(kb * KB);
  busy = true;
  clearResults();
  const failures: string[] = [];
  try {
    for (const [i, file] of files.entries()) {
      setStatus(files.length === 1 ? `Compressing ${file.name}…` : `Compressing ${i + 1} of ${files.length}: ${file.name}…`);
      try {
        const r = await compressImage(file, limit);
        const size = `${r.width} × ${r.height} pixels`;
        const unchanged = r.quality === null;
        const shrunk = r.width < r.originalWidth;
        const small = r.width < r.originalWidth / 2;
        const poor = !unchanged && r.quality! < 0.5;
        addResult({
          blob: r.blob, limit, preview: r.blob, before: unchanged ? undefined : file.size,
          name: unchanged ? file.name : `${baseName(file.name)}-compressed.jpg`,
          warn: small || poor,
          note: unchanged ? `Already under the limit, so nothing was changed. ${size}.`
            : `${size}${shrunk ? `, reduced from ${r.originalWidth} × ${r.originalHeight}` : ', same as the original'}.`
              + (small || poor ? ' That is a big reduction, so open it and check that faces and text are still clear.' : ''),
        });
      } catch (e) {
        if (!(e instanceof UserError)) console.error(e);
        const message = e instanceof UserError ? e.message : "Something went wrong with this picture. Try another copy of it.";
        failures.push(message);
        addFailure(file.name, message);
      }
    }
  } finally {
    busy = false;
  }
  const done = files.length - failures.length;
  if (!failures.length) setStatus(done === 1 ? 'Done. Your picture is ready to download.' : `Done. All ${done} pictures are ready to download.`);
  else if (files.length === 1) setStatus("This picture couldn't be compressed.", 'error');
  else setStatus(`${done} of ${files.length} pictures are ready. See below for what went wrong with the rest.`, 'error');
}));
