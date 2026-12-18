/**
 * Notes beside the agents: Markdown with screenshots and files in it, styled as it is typed (scratchpad/markdown.js), filling its
 * window. Each new Notes window starts its own pad, named by its first line; its head finds any pad by title or words, starts another or deletes this one.
 */
import { button, carriesFiles, el, iconButton } from '../ui/dom.js';
import { openPicker } from '../ui/picker.js';
import { crossIcon, fileIcon } from '../ui/icons.js';
import { binIcon, notesIcon, plusIcon } from '../ui/icons.js';
import { askConfirm } from '../ui/dialog.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { autosize } from '../ui/autosize.js';
import { tabIndent } from '../ui/indent.js';
import { onZoom } from '../ui/zoom.js';
import { getDaemon } from '../daemon/client.js';
import { getScratchpad } from '../scratchpad/store.js';
import { IMAGE_TYPES, DEFAULT_PAD, PAD_ID, assetUrl, insertAsset, parseBlocks, serializeBlocks, titleOf, withGaps } from '../scratchpad/blocks.js';
import { listEnter, markLines } from '../scratchpad/markdown.js';
import { opensInViewer } from '../ui/image-viewer.js';
import { relativeTime } from '../sessions/order.js';
import { delimitedTable, tableDelimiter } from '../files/csv.js';
import { renderTable } from '../omp/markdown-dom.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { ScratchpadStore } from '../scratchpad/store.js' */
/** @import { Block } from '../scratchpad/blocks.js' */
/** @import { MarkedLine } from '../scratchpad/markdown.js' */
/** @import { PickerItem } from '../ui/picker.js' */

const INLINE_IMAGES = /** @type {Record<string, string>} */ (
  Object.fromEntries(Object.entries(IMAGE_TYPES).reverse().map(([ext, type]) => [type, ext]))
);

const newPadId = () => crypto.randomUUID().slice(0, 8);

export default {
  type: 'scratchpad',
  title: 'Notes',
  glyph: '✎',
  description: 'A page for screenshots and files',
  newParams: () => ({ pad: newPadId() }),
  newTab: () => ({ pad: newPadId() }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createScratchpadWindow(body, ctx, getDaemon());
  },
};

const TABLE_ROWS = 200;
/** A file's name never changes what it holds, so each is fetched once. @type {Map<string, Promise<string>>} */
const tableTexts = new Map();

/** A CSV or TSV in a note, shown as the table it is. @param {string} url @param {string} delimiter */
function tablePreview(url, delimiter) {
  const node = el('div', 'pad-table omp-md');
  let text = tableTexts.get(url);
  if (!text) {
    text = fetch(url).then((res) => (res.ok ? res.text() : Promise.reject(new Error(`the daemon answered ${res.status}`))));
    tableTexts.set(url, text);
  }
  text.then(
    (source) => {
      const table = delimitedTable(source, delimiter, TABLE_ROWS);
      if (!table) return;
      node.append(renderTable(table.block));
      if (table.shown < table.total) node.append(el('p', 'pad-table-more', `The first ${table.shown} of ${table.total.toLocaleString()} rows`));
    },
    (err) => {
      tableTexts.delete(url);
      node.append(el('p', 'pad-table-more', `Cannot show the table: ${errorMessage(err)}`));
    },
  );
  return node;
}

/** @param {File} file */
function fileName(file) {
  const ext = INLINE_IMAGES[file.type];
  const name = file.name || (ext ? 'screenshot' : 'file');
  return ext && !name.toLowerCase().endsWith(ext) && !(ext === '.jpg' && /\.jpe?g$/i.test(name)) ? `${name}${ext}` : name;
}

/** The lines each marks layer last drew. @type {WeakMap<Element, MarkedLine[]>} */
const drawnLines = new WeakMap();

/** @param {MarkedLine} line */
function lineNode(line) {
  const node = el('div', line.cls ? `pad-line ${line.cls}` : 'pad-line');
  for (const part of line.parts) node.append(part.cls ? el('span', part.cls, part.text) : part.text);
  return node;
}

/**
 * Draws `text`'s Markdown into a block's marks layer, redrawing only the lines between the
 * unchanged ones at its start and end: a keystroke changes one line of what may be many.
 * @param {Element} layer @param {string} text
 */
function paintMarks(layer, text) {
  const next = markLines(text);
  const prev = drawnLines.get(layer) ?? [];
  /** @param {MarkedLine} a @param {MarkedLine} b */
  const same = (a, b) => a.text === b.text && a.cls === b.cls;
  let head = 0;
  while (head < prev.length && head < next.length && same(prev[head], next[head])) head++;
  let tail = 0;
  while (tail < prev.length - head && tail < next.length - head && same(prev[prev.length - 1 - tail], next[next.length - 1 - tail])) tail++;
  const after = layer.children[prev.length - tail] ?? null;
  for (const node of [...layer.children].slice(head, prev.length - tail)) node.remove();
  const fresh = document.createDocumentFragment();
  fresh.append(...next.slice(head, next.length - tail).map(lineNode));
  layer.insertBefore(fresh, after);
  drawnLines.set(layer, next);
}

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createScratchpadWindow(body, ctx, daemon) {
  const padId = () => (typeof ctx.params.pad === 'string' && PAD_ID.test(ctx.params.pad) ? ctx.params.pad : DEFAULT_PAD);

  const root = el('div', 'scratchpad');

  const switcher = iconButton(notesIcon(), 'Find notes', () => openPicker(switcher, noteItems, { placeholder: 'Find notes', search: true, className: 'notes-picker' }));
  switcher.setAttribute('aria-haspopup', 'listbox');
  const newBtn = iconButton(plusIcon(), 'New notes', () => showPad(newPadId()));
  newBtn.classList.add('scratchpad-new');
  const deleteBtn = iconButton(binIcon(), 'Delete these notes', () => void confirmDelete());
  ctx.headActions.append(switcher, newBtn, deleteBtn);

  const conflict = el('div', 'scratchpad-conflict');
  conflict.setAttribute('role', 'alert');
  const keepMine = button('btn btn-accent', 'Keep mine');
  const takeTheirs = button('btn', 'Use theirs');
  const conflictActions = el('div', 'scratchpad-row');
  conflictActions.append(keepMine, takeTheirs);
  const theirsView = el('details', 'scratchpad-theirs');
  const theirsText = el('pre', '');
  theirsView.append(el('summary', '', 'Show their version'), theirsText);
  conflict.append(
    el('p', '', 'These notes were changed somewhere else (another tab, or the file itself) while you were typing.'),
    theirsView,
    conflictActions,
  );

  const doc = el('div', 'pad-doc');
  const footer = el('div', 'scratchpad-footer');
  const status = el('span', 'scratchpad-status');
  status.setAttribute('aria-live', 'polite');
  footer.append(status);
  root.append(conflict, doc, footer);
  body.append(root);

  /** @type {ScratchpadStore} */
  let store = getScratchpad(padId());
  let off = store.subscribe(draw);
  /** @type {Block[]} */
  let blocks = [];
  /** @type {string | null} */
  let rendered = null;
  /** @type {string | null} */
  let busy = null;
  /** @type {{ dir: string, home: string } | null} */
  let paths = null;

  daemon
    .config()
    .then(({ scratchpadDir, home }) => {
      paths = { dir: scratchpadDir, home };
    })
    .catch(() => {});

  /** @param {Block} block @param {number} index @param {boolean} onlyBlock */
  function renderBlock(block, index, onlyBlock) {
    if (block.kind === 'text') {
      const area = el('textarea', 'pad-text');
      area.rows = 1;
      area.spellcheck = false;
      area.value = block.text;
      area.dataset.index = String(index);
      area.setAttribute('aria-label', 'Notes text');
      if (onlyBlock) area.placeholder = 'Notes, links, commands… Paste a screenshot or drop a file to add it.';
      const marks = el('div', 'pad-marks');
      marks.setAttribute('aria-hidden', 'true');
      paintMarks(marks, block.text);
      const box = el('div', 'pad-block');
      box.append(marks, area);
      return box;
    }
    const url = assetUrl(block.path);
    const box = el('div', block.kind === 'image' ? 'pad-image' : 'pad-file');
    box.dataset.index = String(index);
    const link = el('a', block.kind === 'image' ? '' : 'chip');
    link.href = url;
    if (block.kind === 'image') {
      link.target = '_blank';
      link.rel = 'noopener';
      const img = el('img', '');
      img.src = url;
      img.alt = block.name;
      img.loading = 'lazy';
      link.append(img);
      opensInViewer(/** @type {HTMLAnchorElement} */ (link), block.name);
    } else {
      link.download = block.name;
      link.append(fileIcon(), block.name);
    }
    const remove = iconButton(crossIcon(), `Remove ${block.name}`);
    remove.classList.add('pad-remove');
    box.append(link, remove);
    const delimiter = block.kind === 'file' ? tableDelimiter(block.path) : null;
    if (delimiter) box.append(tablePreview(url, delimiter));
    return box;
  }

  const textAreas = () => /** @type {HTMLTextAreaElement[]} */ ([...doc.querySelectorAll('textarea.pad-text')]);
  const sizeAll = () => {
    for (const area of textAreas()) autosize(area, { scroller: doc });
  };

  /** @param {string} text */
  function renderDoc(text) {
    const active = /** @type {HTMLTextAreaElement | null} */ (doc.contains(document.activeElement) ? document.activeElement : null);
    const caret = active?.classList.contains('pad-text')
      ? { index: Number(active.dataset.index), start: active.selectionStart, end: active.selectionEnd }
      : null;
    blocks = withGaps(parseBlocks(text));
    doc.replaceChildren(...blocks.map((b, i) => renderBlock(b, i, blocks.length === 1)));
    rendered = text;
    sizeAll();
    if (caret) {
      const area = /** @type {HTMLTextAreaElement | undefined} */ (textAreas().find((a) => Number(a.dataset.index) >= caret.index) ?? textAreas().at(-1));
      area?.focus();
      area?.setSelectionRange(Math.min(caret.start, area.value.length), Math.min(caret.end, area.value.length));
    }
  }

  /** @param {Block[]} next */
  function commit(next) {
    const text = serializeBlocks(next);
    rendered = null; // the structure changed: render it from the store's text
    store.edit(text);
    if (rendered === null) renderDoc(text); // the store had this text already: nothing redrew
  }

  function draw() {
    const s = store.state();
    deleteBtn.disabled = !s.text;
    if (s.text !== rendered) renderDoc(s.text);
    for (const area of textAreas()) area.readOnly = s.phase === 'loading';
    ctx.setLabel(titleOf(s.text) || null);
    conflict.hidden = s.phase !== 'conflict';
    theirsText.textContent = s.theirs ? s.theirs.text || '(empty)' : '';
    status.classList.toggle('is-error', !busy && s.phase === 'error');
    status.textContent =
      busy ??
      {
        loading: s.error ? `Waiting for the daemon: ${s.error}` : 'Loading…',
        saved: 'Saved',
        saving: 'Saving…',
        error: `Not saved: ${s.error}. Retrying when the daemon is back.`,
        conflict: 'Not saved: choose a version above',
      }[s.phase];
  }

  ctx.setHoverCard((card) => {
    const title = titleOf(store.state().text) || 'Untitled';
    card.replaceChildren(el('p', 'scratchpad-card-title', title));
    if (paths) card.append(el('p', 'scratchpad-card-path', tildeHome(`${paths.dir}/${padId()}.md`, paths.home)));
  });

  /** @param {string} id */
  function showPad(id) {
    if (id === padId()) return;
    ctx.setParams({ pad: id });
    off();
    store = getScratchpad(padId());
    off = store.subscribe(draw);
    rendered = null;
    draw();
  }

  /** @param {File[]} files @param {number} index @param {number} caret */
  async function addFiles(files, index, caret) {
    const pad = padId();
    let at = { index, caret };
    for (const file of files) {
      const name = fileName(file);
      busy = `Adding ${name}…`;
      draw();
      try {
        const path = await daemon.uploadScratchpadFile(pad, file, name);
        if (padId() !== pad) break; // the window moved on to another pad meanwhile
        const kind = INLINE_IMAGES[file.type] ? 'image' : 'file';
        blocks = insertAsset(blocks, at.index, at.caret, { kind, name, path });
        at = { index: at.index + 2, caret: 0 }; // the text after the file just added
        busy = null;
        commit(blocks);
      } catch (err) {
        busy = `Could not add ${name}: ${errorMessage(err)}`;
        draw();
        return;
      }
    }
    busy = null;
    draw();
  }

  function insertionPoint() {
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && doc.contains(active)) {
      return { index: Number(active.dataset.index), caret: active.selectionStart };
    }
    const last = blocks.length - 1;
    const lastBlock = blocks[last];
    return { index: last, caret: lastBlock?.kind === 'text' ? lastBlock.text.length : 0 };
  }

  doc.addEventListener('input', (event) => {
    const area = /** @type {HTMLTextAreaElement} */ (event.target);
    if (!area.classList.contains('pad-text')) return;
    blocks[Number(area.dataset.index)] = { kind: 'text', text: area.value };
    paintMarks(/** @type {Element} */ (area.previousElementSibling), area.value);
    autosize(area, { scroller: doc });
    rendered = serializeBlocks(blocks);
    store.edit(rendered);
  });
  doc.addEventListener('paste', (event) => {
    const area = /** @type {HTMLElement} */ (event.target);
    const files = [...(event.clipboardData?.files ?? [])];
    if (!area.classList.contains('pad-text') || files.length === 0) return;
    event.preventDefault();
    void addFiles(files, Number(area.dataset.index), /** @type {HTMLTextAreaElement} */ (area).selectionStart);
  });
  let pressedOnPad = false;
  doc.addEventListener('pointerdown', (event) => {
    pressedOnPad = event.target === doc;
  });
  doc.addEventListener('click', (event) => {
    if (event.target === doc) {
      if (!pressedOnPad) return;
      const last = textAreas().at(-1);
      last?.focus();
      last?.setSelectionRange(last.value.length, last.value.length);
      return;
    }
    const remove = /** @type {Element} */ (event.target).closest('.pad-remove');
    const box = /** @type {HTMLElement | null} */ (remove?.parentElement ?? null);
    if (!box) return;
    commit(blocks.filter((_, i) => i !== Number(box.dataset.index)));
  });
  // Enter on a list item or a quote starts the next one.
  doc.addEventListener('keydown', (event) => {
    const area = event.target;
    if (!(area instanceof HTMLTextAreaElement) || event.key !== 'Enter' || area.readOnly) return;
    if (event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (area.selectionStart !== area.selectionEnd) return;
    const edit = listEnter(area.value, area.selectionStart);
    if (!edit) return;
    event.preventDefault();
    // Through execCommand, as indent.js explains: on the textarea's own undo stack, firing `input`.
    area.setSelectionRange(edit.from, edit.to);
    document.execCommand(edit.text ? 'insertText' : 'delete', false, edit.text);
    area.setSelectionRange(edit.caret, edit.caret);
  });
  tabIndent(doc);
  root.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 's') {
      event.preventDefault();
      void store.flush();
    }
  });

  root.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    root.classList.add('is-drop-target');
  });
  root.addEventListener('dragleave', (event) => {
    if (!root.contains(/** @type {Node | null} */ (event.relatedTarget))) root.classList.remove('is-drop-target');
  });
  root.addEventListener('drop', (event) => {
    root.classList.remove('is-drop-target');
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    const { index, caret } = insertionPoint();
    void addFiles(files, index, caret);
  });

  keepMine.addEventListener('click', () => store.keepMine());
  takeTheirs.addEventListener('click', () => store.takeTheirs());

  /** @returns {Promise<PickerItem[]>} */
  async function noteItems() {
    const pads = await daemon.scratchpads();
    const current = padId();
    const now = Date.now();
    const unsaved = pads.some((p) => p.id === current) ? [] : [{ id: current, title: titleOf(store.state().text), modifiedAt: null, text: store.state().text }];
    return [...unsaved, ...pads].map((pad) => ({
      label: pad.title || 'Untitled',
      detail: pad.modifiedAt === null ? 'not saved yet' : `edited ${relativeTime(pad.modifiedAt, now)}`,
      match: pad.text,
      current: pad.id === current,
      pick: () => showPad(pad.id),
    }));
  }

  /** @param {string} what */
  const failed = (what) => (/** @type {unknown} */ err) => {
    busy = `${what}: ${errorMessage(err)}`;
    draw();
  };

  async function confirmDelete() {
    const id = padId();
    const title = titleOf(store.state().text) || 'Untitled';
    if (!(await askConfirm(`Delete “${title}” and its files, for every window showing it?`, 'Delete'))) return;
    daemon
      .deleteScratchpad(id)
      .then(() => padId() === id && showPad(newPadId()))
      .catch(failed('Could not delete'));
  }

  const resize = new ResizeObserver(sizeAll);
  resize.observe(doc);
  const offZoom = onZoom(sizeAll);
  draw();

  return {
    destroy() {
      off();
      resize.disconnect();
      offZoom();
      ctx.headActions.replaceChildren();
      ctx.setHoverCard(null);
      root.remove();
    },
  };
}
