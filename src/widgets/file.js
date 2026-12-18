/** A text file to read, and edit, beside the agents. */
import { button, el, setText } from '../ui/dom.js';
import { fileIcon } from '../ui/icons.js';
import { errorMessage } from '../ui/format.js';
import { autosize } from '../ui/autosize.js';
import { onZoom } from '../ui/zoom.js';
import { tabIndent } from '../ui/indent.js';
import { getDaemon } from '../daemon/client.js';
import { renderMarkdown, renderTable } from '../omp/markdown-dom.js';
import { delimitedTable, tableDelimiter } from '../files/csv.js';
import { attachFileRefs } from '../files/file-window.js';
import { withMentions } from '../omp/file-suggest.js';
import { PLAIN_PATH } from '../omp/file-mention.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { TextFile } from '../../daemon/wire.js' */

export default {
  type: 'file',
  title: 'File',
  icon: fileIcon,
  description: 'Read and edit a text file',

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createFileWindow(body, ctx, getDaemon());
  },
};

/** @typedef {{ text: string, base: string }} Draft @type {Map<string, Draft>} */
const drafts = new Map();
addEventListener('beforeunload', (event) => {
  if (drafts.size) event.preventDefault();
});

/** @param {string} path */
const renders = (path) => /\.(md|markdown|mdx)$/i.test(path) || tableDelimiter(path) !== null;
/** @param {number} bytes */
const sizeText = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
/** @param {TextFile} file */
const boxText = (file) => file.text.replace(/\r\n/g, '\n');
/** @param {string} text @param {TextFile} file */
const savedText = (text, file) => (file.text.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text);
/** @param {string} text */
const lineCount = (text) => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n').length;

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createFileWindow(body, ctx, daemon) {
  const params = () => {
    const line = Number(ctx.params.line);
    return {
      path: typeof ctx.params.path === 'string' && ctx.params.path ? ctx.params.path : null,
      line: Number.isInteger(line) && line > 0 ? line : null,
      rendered: typeof ctx.params.rendered === 'boolean' ? ctx.params.rendered : null,
      wiki: typeof ctx.params.wiki === 'string' && ctx.params.wiki ? ctx.params.wiki : null,
      from: typeof ctx.params.from === 'string' ? ctx.params.from : '',
    };
  };

  const root = el('div', 'fv');
  body.append(root);
  tabIndent(root);
  const offFileRefs = attachFileRefs({ root, ctx, cwd: () => (file ? file.path.slice(0, file.path.lastIndexOf('/')) || '/' : null) });
  const saveBtn = button('btn btn-quiet', 'Save', () => void save());
  const revertBtn = button('btn btn-quiet', 'Revert', () => {
    if (file) drafts.delete(file.path);
    draw();
  });
  const reloadBtn = button('btn btn-quiet', 'Reload', () => void load());
  const viewBtn = button('btn btn-quiet', '', () => ctx.setParams({ rendered: !rendered() }));
  ctx.headActions.append(saveBtn, revertBtn, viewBtn, reloadBtn);

  root.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void save();
    }
  });

  /** @type {TextFile | null} */
  let file = null;
  let shownPath = '';
  let loads = 0;
  let destroyed = false;
  let saving = false;
  /** @type {string | null} */
  let saveError = null;
  /** @type {{ key: string, text: string } | null} */
  let drawn = null;
  /** @type {HTMLTextAreaElement | null} */
  let area = null;
  const resize = new ResizeObserver(() => fit());
  const offZoom = onZoom(() => fit());

  const rendered = () => {
    const p = params();
    return Boolean(p.path && renders(p.path)) && (p.rendered ?? p.line === null);
  };
  const draft = () => (file ? drafts.get(file.path) : undefined);
  const conflicted = () => Boolean(file && draft() && draft()?.base !== file.rev);
  /** @param {TextFile} file */
  const viewKey = (file) => JSON.stringify([file.path, rendered(), params().line, file.editable]);

  async function load() {
    const { path, wiki, from } = params();
    if (!path && wiki) return findWiki(wiki, from);
    if (!path) return draw();
    const mine = ++loads;
    shownPath = path;
    reloadBtn.disabled = true;
    try {
      const read = await daemon.textFile(path);
      if (mine !== loads || destroyed) return;
      file = read;
      if (draft()?.text === boxText(read)) drafts.delete(read.path);
      draw();
    } catch (err) {
      if (mine !== loads || destroyed) return;
      file = null;
      drawn = null;
      area = null;
      root.replaceChildren(el('p', 'omp-error fv-message', `Cannot show ${path}: ${errorMessage(err)}`));
    } finally {
      if (mine === loads && !destroyed) reloadBtn.disabled = false;
    }
  }

  async function save() {
    const edit = draft();
    if (!file || !edit || saving || !file.editable) return;
    const path = file.path;
    saving = true;
    saveError = null;
    showState();
    try {
      const result = await daemon.saveTextFile(path, savedText(edit.text, file), edit.base);
      if (destroyed) return;
      if (result.ok) {
        const now = drafts.get(path);
        if (now === edit) drafts.delete(path);
        else if (now) drafts.set(path, { text: now.text, base: result.file.rev });
        file = result.file;
      } else {
        file = result.current;
      }
    } catch (err) {
      if (destroyed) return;
      saveError = errorMessage(err);
    } finally {
      saving = false;
    }
    draw();
  }

  function keepMine() {
    const edit = draft();
    if (!file || !edit) return;
    drafts.set(file.path, { text: edit.text, base: file.rev });
    void save();
  }

  function useTheirs() {
    if (file) drafts.delete(file.path);
    draw();
  }

  function draw() {
    const p = params();
    if (!p.path) {
      drawn = null;
      area = null;
      showState();
      return root.replaceChildren(pathForm());
    }
    if (!file) return showState();
    const text = draft()?.text ?? boxText(file);
    const asRendered = rendered();
    const key = viewKey(file);
    if (key !== drawn?.key || text !== drawn.text) {
      const scrolled = root.querySelector('.fv-body')?.scrollTop ?? 0;
      resize.disconnect();
      area = null;
      const view = asRendered ? renderedView(file.path, text) : sourceView(text, file.editable, p.line);
      root.replaceChildren(el('div', 'fv-head'), conflictBar(), view);
      resize.observe(view);
      if (p.line === null) view.scrollTop = scrolled;
      drawn = { key, text };
    }
    showState();
  }

  function showState() {
    const p = params();
    const edit = draft();
    const name = p.path ? p.path.slice(p.path.lastIndexOf('/') + 1) : null;
    ctx.setLabel(name && edit ? `${name} •` : name);
    viewBtn.hidden = !p.path || !renders(p.path);
    setText(viewBtn, rendered() ? 'Source' : 'Rendered');
    reloadBtn.hidden = !p.path;
    saveBtn.hidden = revertBtn.hidden = !edit || !file?.editable;
    saveBtn.disabled = revertBtn.disabled = saving || conflicted();
    const head = root.querySelector('.fv-head');
    if (!file || !head) return;
    const where = el('span', 'fv-path', file.path);
    const facts = [file.truncated ? `${sizeText(file.size)}, shown cut short` : sizeText(file.size)];
    if (!file.editable && !file.truncated) facts.push('read only: not plain UTF-8');
    const state = saving ? 'Saving…' : saveError ? `Not saved: ${saveError}` : edit ? 'Unsaved edits' : '';
    const status = el('span', saveError ? 'omp-error fv-status' : 'omp-muted fv-status', state);
    head.replaceChildren(where, el('span', 'omp-muted', facts.join(', ')), status);
    const bar = /** @type {HTMLElement | null} */ (root.querySelector('.fv-conflict'));
    if (bar) bar.hidden = !conflicted();
  }

  function conflictBar() {
    const bar = el('div', 'fv-conflict');
    bar.setAttribute('role', 'alert');
    const mine = button('btn btn-accent', 'Keep mine', keepMine);
    const theirs = button('btn', 'Use the file', useTheirs);
    const row = el('div', 'omp-row');
    row.append(mine, theirs);
    bar.append(el('p', '', 'The file changed since you began editing it (an agent, or another editor). Your edits are not saved.'), row);
    bar.hidden = true;
    return bar;
  }

  /** @param {string} wiki @param {string} from */
  async function findWiki(wiki, from) {
    const mine = ++loads;
    try {
      const { path } = await daemon.wikiTarget(wiki, from);
      if (mine === loads && !destroyed) ctx.setParams({ path, line: null, wiki: null, from: null });
    } catch (err) {
      if (mine === loads && !destroyed) root.replaceChildren(el('p', 'omp-error fv-message', `Cannot show [[${wiki}]]: ${errorMessage(err)}`));
    }
  }

  /** @param {string} path @param {string} text */
  function renderedView(path, text) {
    const node = el('div', 'fv-body fv-rendered omp-md');
    const delimiter = tableDelimiter(path);
    if (delimiter === null) {
      node.append(renderMarkdown(text, { files: true }));
      return node;
    }
    const table = delimitedTable(text, delimiter);
    if (!table) {
      node.append(el('p', 'omp-muted', 'No rows.'));
      return node;
    }
    if (table.shown < table.total) {
      node.append(el('p', 'omp-muted', `The first ${table.shown.toLocaleString()} of ${table.total.toLocaleString()} rows; Source shows them all.`));
    }
    node.append(renderTable(table.block));
    return node;
  }

  /** @param {string} text @param {boolean} editable @param {number | null} line */
  function sourceView(text, editable, line) {
    const node = el('div', 'fv-body fv-source');
    let lines = lineCount(text);
    const numbers = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => i + 1).join('\n');
    const gutter = el('pre', 'fv-gutter', numbers(lines));
    gutter.setAttribute('aria-hidden', 'true');
    const box = el('textarea', 'fv-text');
    box.value = text;
    box.wrap = 'off';
    box.spellcheck = false;
    box.readOnly = !editable;
    box.setAttribute('aria-label', editable ? 'File text' : 'File text, read only');
    node.append(gutter, box);
    area = box;
    /** @type {HTMLElement | null} */
    let mark = null;
    box.addEventListener('input', () => {
      if (!file) return;
      const now = box.value;
      if (now === boxText(file)) drafts.delete(file.path);
      else drafts.set(file.path, { text: now, base: draft()?.base ?? file.rev });
      drawn = { key: viewKey(file), text: now };
      saveError = null;
      if (lineCount(now) !== lines) gutter.textContent = numbers((lines = lineCount(now)));
      mark?.remove();
      mark = null;
      fit();
      showState();
    });
    if (line !== null && line <= lines) {
      const lineMark = el('div', 'fv-line-mark');
      mark = lineMark;
      node.append(lineMark);
      requestAnimationFrame(() => {
        fit();
        const style = getComputedStyle(box);
        const height = parseFloat(style.lineHeight);
        const top = box.offsetTop + parseFloat(style.paddingTop) + (line - 1) * height;
        lineMark.style.top = `${top}px`;
        lineMark.style.height = `${height}px`;
        node.scrollTop = Math.max(0, top - node.clientHeight / 3);
      });
    }
    return node;
  }

  function fit() {
    const scroller = area?.parentElement;
    if (area && scroller?.isConnected) autosize(area, { scroller });
  }

  function pathForm() {
    const form = el('form', 'fv-pick');
    const input = el('input', 'field');
    input.type = 'text';
    input.spellcheck = false;
    input.placeholder = '~/notes/plan.md';
    input.setAttribute('aria-label', 'File');
    const open = el('button', 'btn btn-accent', 'Open');
    open.type = 'submit';
    const row = el('div', 'omp-row');
    row.append(withMentions(input, (dir) => daemon.listFiles(dir), { syntax: PLAIN_PATH, enter: 'moved' }), open);
    form.append(el('p', 'omp-setup-title', 'Read a file'), row);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (input.value.trim()) ctx.setParams({ path: input.value.trim(), line: null, rendered: null });
    });
    return form;
  }

  void load();
  return {
    paramsChanged() {
      if (params().path !== shownPath) {
        file = null;
        saveError = null;
        drawn = null;
        area = null;
        resize.disconnect();
        root.replaceChildren();
      }
      void load();
    },
    destroy() {
      destroyed = true;
      offFileRefs();
      resize.disconnect();
      offZoom();
      ctx.headActions.replaceChildren();
      root.remove();
    },
  };
}
