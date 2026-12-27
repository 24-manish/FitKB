import { $, addResult, clearResults, onFiles, run, setStatus, UserError, type Result } from './ui';

/** Longest side of a thumbnail in pixels (about twice its size on screen). */
export const THUMB = 280;

export interface GridItem<T> { data: T; /** Clockwise degrees added by the user: 0, 90, 180 or 270. */ rotation: number }

interface Options<T> {
  /** What one tile is called, e.g. "page". */
  unit: string;
  /** Reads one file and calls `add` for each tile it gives. Errors skip the file, not the others. */
  addFile(file: File, add: (data: T, name: string, detail: string, thumb: Blob) => void): Promise<void>;
  /** Makes the result from the tiles in their current order. `step` shows progress and stops the job if the tiles changed. */
  build(items: GridItem<T>[], step: (message: string) => Promise<void>): Promise<Result>;
}

/** Thrown to abandon work whose inputs have changed. Never shown as an error. */
class Stopped extends Error {}

/**
 * Runs a page made of: Dropzone, #workspace (hidden while empty) holding ol#grid, button#clear,
 * optional #options, and button#make.
 */
export function pageGrid<T>({ unit, addFile, build }: Options<T>) {
  const list = $('#grid');
  const make = $<HTMLButtonElement>('#make');
  const entries = new Map<Element, GridItem<T> & { free(): void }>();
  const tiles = () => [...list.children] as HTMLElement[]; // DOM order is the page order
  const count = (n: number) => `${n} ${unit}${n === 1 ? '' : 's'}`;

  let version = 0; // goes up with every change, so a running build can tell it is out of date
  let batch = 0; // goes up on "remove all", so files still loading are dropped
  let loading = 0;
  let building = false;
  let problems: string[] = [];

  function refresh() {
    const all = tiles();
    $('#workspace').hidden = !all.length;
    make.disabled = !all.length || loading > 0 || building;
    all.forEach((el, i) => {
      el.querySelector<HTMLButtonElement>('[data-act=earlier]')!.disabled = i === 0;
      el.querySelector<HTMLButtonElement>('[data-act=later]')!.disabled = i === all.length - 1;
    });
  }
  function changed() {
    version++;
    clearResults();
    refresh();
  }

  function addTile(data: T, name: string, detail: string, thumb: Blob) {
    const url = URL.createObjectURL(thumb);
    const el = document.createElement('li');
    el.className = 'tile';
    const box = document.createElement('div'); box.className = 'thumb';
    const img = document.createElement('img'); img.src = url; img.alt = ''; img.draggable = false;
    box.append(img);
    const title = document.createElement('p'); title.className = 'name'; title.textContent = name; title.title = name;
    const sub = document.createElement('p'); sub.className = 'hint'; sub.textContent = detail;
    const buttons = document.createElement('div'); buttons.className = 'acts';
    const what = detail ? `${name}, ${detail}` : name;
    for (const [act, icon, label, tip] of [
      ['earlier', '←', `Move ${what} earlier`, 'Move earlier'], ['later', '→', `Move ${what} later`, 'Move later'],
      ['rotate', '↻', `Rotate ${what}`, 'Rotate'], ['remove', '✕', `Remove ${what}`, 'Remove'],
    ]) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'quiet'; b.dataset.act = act; b.textContent = icon; b.title = tip;
      b.setAttribute('aria-label', label);
      buttons.append(b);
    }
    el.append(box, title, sub, buttons);
    entries.set(el, { data, rotation: 0, free: () => URL.revokeObjectURL(url) });
    list.append(el);
    changed();
  }
  function drop(el: Element) {
    entries.get(el)?.free();
    entries.delete(el);
    el.remove();
  }
  const sayPosition = (el: HTMLElement) => setStatus(`Moved to position ${tiles().indexOf(el) + 1} of ${tiles().length}.`);

  list.addEventListener('click', (e) => {
    const button = (e.target as Element).closest<HTMLButtonElement>('button[data-act]');
    const el = button?.closest<HTMLElement>('.tile');
    if (!button || !el) return;
    const act = button.dataset.act;
    if (act === 'remove') {
      const next = (el.nextElementSibling ?? el.previousElementSibling)?.querySelector<HTMLElement>('[data-act=remove]');
      drop(el);
      changed();
      (next ?? $('#file')).focus();
      setStatus(`Removed. ${count(tiles().length)} left.`);
    } else if (act === 'rotate') {
      const item = entries.get(el)!;
      item.rotation = (item.rotation + 90) % 360;
      el.querySelector('img')!.style.transform = `rotate(${item.rotation}deg)`;
      changed();
      setStatus(item.rotation ? `Rotated ${item.rotation}° clockwise.` : 'Back to the original rotation.');
    } else {
      if (act === 'earlier') el.previousElementSibling?.before(el); else el.nextElementSibling?.after(el);
      changed();
      // Moving a tile drops focus; at either end the same button is off, so use its neighbour.
      (button.disabled ? el.querySelector<HTMLElement>('.acts button:not(:disabled)')! : button).focus();
      sayPosition(el);
    }
  });

  // Mouse drag. Touch keeps its normal scrolling and uses the buttons.
  list.addEventListener('pointerdown', (e) => {
    const el = (e.target as Element).closest('.thumb')?.closest<HTMLElement>('.tile');
    if (!el || e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    let { clientX: x, clientY: y } = e;
    const start = { x, y, index: tiles().indexOf(el) };
    let dragging = false;
    const frame = () => {
      if (!dragging) return;
      const edge = 60;
      if (y < edge) scrollBy(0, -12); else if (y > innerHeight - edge) scrollBy(0, 12);
      const over = document.elementFromPoint(x, y)?.closest<HTMLElement>('.tile');
      if (over && over !== el && over.parentElement === list) {
        const all = tiles();
        if (all.indexOf(over) > all.indexOf(el)) over.after(el); else over.before(el);
      }
      requestAnimationFrame(frame);
    };
    const move = (m: PointerEvent) => {
      ({ clientX: x, clientY: y } = m);
      if (!dragging && Math.hypot(x - start.x, y - start.y) > 5) {
        dragging = true;
        el.classList.add('dragging');
        requestAnimationFrame(frame);
      }
    };
    const end = () => {
      dragging = false;
      el.classList.remove('dragging');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      if (el.isConnected && tiles().indexOf(el) !== start.index) { changed(); sayPosition(el); }
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });

  async function load(files: File[], mine: number) {
    for (const [i, file] of files.entries()) {
      if (mine !== batch) return;
      setStatus(`Opening ${file.name}${files.length > 1 ? ` (${i + 1} of ${files.length})` : ''}…`);
      try {
        await addFile(file, (...tile) => {
          if (mine !== batch) throw new Stopped();
          addTile(...tile);
        });
      } catch (e) {
        if (e instanceof Stopped) return;
        const why = e instanceof UserError ? e.message : 'Something went wrong with this file. Try another copy of it.';
        problems.push(why.includes(file.name) ? why : `Skipped ${file.name}: ${why}`);
      }
    }
  }
  let queue = Promise.resolve();
  onFiles((files) => {
    if (!loading++) problems = [];
    changed();
    const mine = batch;
    queue = queue.then(() => load(files, mine)).finally(() => {
      loading--;
      refresh();
      if (loading) return;
      const n = tiles().length;
      if (problems.length) setStatus(`${problems.join(' ')}${n ? ` ${count(n)} ready.` : ''}`, 'error');
      else setStatus(n ? `${count(n)} ready.` : '');
    });
  });

  $('#clear').addEventListener('click', () => {
    batch++;
    problems = [];
    tiles().forEach(drop);
    changed();
    $('#file').focus();
    setStatus(`All ${unit}s removed.`);
  });
  document.querySelector('#options')?.addEventListener('change', () => { changed(); setStatus(''); });

  make.addEventListener('click', async () => {
    building = true;
    clearResults();
    const mine = version;
    const check = () => { if (mine !== version) throw new Stopped(); };
    await run(make, async () => {
      try {
        const result = await build(tiles().map((el) => ({ ...entries.get(el)! })), async (message) => {
          check();
          setStatus(message);
          await new Promise((r) => setTimeout(r)); // lets the message appear before heavy work
          check();
        });
        check();
        addResult(result);
        setStatus('Your PDF is ready.');
      } catch (e) {
        if (!(e instanceof Stopped)) throw e;
        if (!loading) setStatus('Stopped because you made a change. Press the button again when you are ready.');
      }
    });
    building = false;
    refresh();
    if (document.activeElement === document.body && !make.disabled) make.focus();
  });
}
