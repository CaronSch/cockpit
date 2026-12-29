/** Renders the safe markdown tree from `markdown.js` as DOM nodes (text nodes only, never HTML). */
import temml from 'temml';
import { el } from '../ui/dom.js';
import { fileIcon, folderIcon, guessIcon, pullIcon } from '../ui/icons.js';
import { withTip } from '../ui/tip.js';
import { parseMarkdown } from './markdown.js';
import { renderCode } from './code-copy.js';
import { tableCopy } from './table-copy.js';
import { renderVisual } from './visuals.js';
import { elsewherePull, pullOfUrl, splitRefs } from '../github/pr-refs.js';
import { fileRefOf, splitFileRefs } from '../files/file-refs.js';
import { opensInViewer } from '../ui/image-viewer.js';
/** @import { Block, Inline, TableBlock } from './markdown.js' */

/**
 * @typedef {{ reply?: string, files?: boolean, dataFiles?: boolean, lastRepo?: { name: string | null }, inLink?: boolean }} RenderOptions
 */

/** @param {string} source @param {RenderOptions} [options] @returns {DocumentFragment} */
export function renderMarkdown(source, options = {}) {
  const scope = { ...options, lastRepo: { name: null } };
  const fragment = document.createDocumentFragment();
  for (const block of parseMarkdown(source)) fragment.append(renderBlock(block, scope));
  return fragment;
}

/** What `growMarkdown` drew into a node, block by block: how the block read, its node, and the repository named last by its end. @type {WeakMap<Element, Array<{ read: string, node: ChildNode, repo: string | null }>>} */
const grown = new WeakMap();

/**
 * Draws `source` into `into` as `renderMarkdown` does, keeping the leading blocks that read as they did the last time:
 * of a reply still coming in, only what changed is built again.
 * @param {Element} into @param {string} source @param {RenderOptions} [options]
 */
export function growMarkdown(into, source, options = {}) {
  const had = grown.get(into) ?? [];
  const blocks = parseMarkdown(source).map((block) => ({ block, read: JSON.stringify(block) }));
  const changed = blocks.findIndex(({ read }, i) => had[i]?.read !== read);
  const kept = had.slice(0, changed === -1 ? blocks.length : changed);
  // Past what is drawn may stand a thread opened by a quote (selection-popup.js).
  const after = had.at(-1)?.node.nextSibling ?? null;
  for (const { node } of had.slice(kept.length)) node.remove();
  const scope = { ...options, lastRepo: { name: kept.at(-1)?.repo ?? null } };
  for (const { block, read } of blocks.slice(kept.length)) {
    const node = renderBlock(block, scope);
    into.insertBefore(node, after);
    kept.push({ read, node, repo: scope.lastRepo.name });
  }
  grown.set(into, kept);
}

/** @param {TableBlock} block @param {RenderOptions} [options] @returns {HTMLElement} */
export function renderTable(block, options = {}) {
  const table = el('table', 'md-table');
  /** @param {'th' | 'td'} tag @param {Inline[][]} cells */
  const row = (tag, cells) => {
    const tr = el('tr');
    cells.forEach((cell, c) => {
      const td = withInline(el(tag), cell, options);
      const align = block.align[c];
      if (align) td.style.textAlign = align;
      tr.append(td);
    });
    return tr;
  };
  const head = el('thead');
  head.append(row('th', block.head));
  const body = el('tbody');
  for (const cells of block.rows) body.append(row('td', cells));
  table.append(head, body);
  const wrap = el('div', 'md-table-wrap');
  wrap.append(table);
  const tableBlock = el('div', 'md-table-block');
  tableBlock.append(tableCopy(block, table), wrap);
  return tableBlock;
}

/** @param {Block} block @param {RenderOptions} options @returns {HTMLElement} */
function renderBlock(block, options) {
  switch (block.type) {
    case 'paragraph':
      return withInline(el('p'), block.children, options);
    case 'heading':
      return withInline(el(/** @type {'h3' | 'h4' | 'h5' | 'h6'} */ (`h${Math.min(6, block.level + 2)}`), 'md-heading'), block.children, options);
    case 'code':
      return renderCode(block.text, block.lang);
    case 'table':
      return renderTable(block, options);
    case 'visual':
      return renderVisual(block.lang, block.source, { dataFiles: options.dataFiles });
    case 'rule':
      return el('hr');
    case 'quote': {
      const quote = el('blockquote');
      for (const child of block.children) quote.append(renderBlock(child, options));
      return quote;
    }
    case 'list': {
      const list = block.ordered ? el('ol') : el('ul');
      if (block.ordered && block.start !== 1 && list instanceof HTMLOListElement) list.start = block.start;
      for (const item of block.items) {
        const li = el('li');
        for (const child of item) li.append(renderBlock(child, options));
        list.append(li);
      }
      return list;
    }
  }
}

/**
 * @template {HTMLElement} E
 * @param {E} parent
 * @param {Inline[]} children
 * @param {RenderOptions} options
 * @returns {E}
 */
function withInline(parent, children, options) {
  for (const child of children) parent.append(renderInline(child, options));
  return parent;
}

/** @param {Inline} node @param {RenderOptions} options @returns {Node} */
function renderInline(node, options) {
  switch (node.type) {
    case 'text':
      return renderText(node.text, options);
    case 'code': {
      const [tag] = node.text.matchAll(UNVERIFIED_TAG);
      if (tag?.[0] === node.text) return unverified(tag[1]);
      const code = el('code', 'md-inline-code', node.text);
      const file = options.files && !options.inLink ? fileRefOf(node.text) : null;
      if (file) fileRef(code, file);
      return code;
    }
    case 'strong':
      return withInline(el('strong'), node.children, options);
    case 'em':
      return withInline(el('em'), node.children, options);
    case 'break':
      return el('br');
    case 'link': {
      // A link's own words stay as written unless they name the pull request it links to by number.
      const a = withInline(el('a'), node.children, { ...options, inLink: true });
      a.href = node.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const pull = pullOfUrl(node.href);
      const other = pull ? null : elsewherePull(node.href);
      if (pull || other) {
        const words = a.textContent ?? '';
        if (words === node.href || new RegExp(`(?<!\\w)${pull?.number ?? other?.number}(?!\\w)`).test(words)) {
          a.textContent = pull ? `${pull.repo}#${pull.number}` : `${other?.host} #${other?.number}`;
        }
        a.classList.add('md-pr-link');
        withIcon(a, pullIcon());
      }
      if (pull) {
        a.dataset.repo = pull.repo;
        if (options.lastRepo) options.lastRepo.name = pull.repo;
        a.dataset.number = String(pull.number);
        a.draggable = false; // dragged out as a pull request window, never as a link
      }
      return a;
    }
    case 'image':
      return renderImage(node.path, node.alt, options);
    case 'wikilink': {
      if (!options.files || !node.target) return document.createTextNode(node.label);
      const link = el('span', 'md-wiki-link', node.label);
      link.dataset.wiki = node.target;
      return link;
    }
    case 'math':
      return renderMath(node.tex, node.display);
  }
}

/**
 * omp's system prompt has agents tag an unverified assumption `[INFERENCE]`; it reads as an icon that says so on
 * hover. Agents also qualify it (`[INFERENCE, untested on mainnet]`), and the qualifier joins the card. Upper case
 * only, so `[INFERENCE_PROFILE]` and a prose `[inference]` stay text.
 */
// A dash separates only after a space, so `[INFERENCE-free: …]` (agents' word for checked) stays text. The
// lookahead fails an unclosed tag at once: without it a run of spaces after one backtracks in n⁴, and files and
// pull request bodies render through here too. Never anchor it with `$`, which brings that back.
const UNVERIFIED_TAG = /\[INFERENCE(?=[^\]\n]*\])(?:(?:[,:;]|\s+[—–-]?)\s*([^\]\n]*?))?\s*\]/g;
/** @param {string} [note] */
function unverified(note) {
  const mark = el('span', 'md-unverified');
  mark.role = 'img'; // a bare span's aria-label is not reliably read, and the note lives only there
  mark.append(guessIcon());
  withTip(mark, note ? `Unverified, not checked: ${note}` : 'Unverified: inferred, not checked');
  return mark;
}

/** @param {string} text @param {RenderOptions} options @returns {Node} */
function renderText(text, options) {
  const fragment = document.createDocumentFragment();
  /** @param {string} piece */
  const plain = (piece) => piece && fragment.append(options.inLink ? piece : renderRefs(piece, options));
  let at = 0;
  for (const tag of text.matchAll(UNVERIFIED_TAG)) {
    plain(text.slice(at, tag.index));
    fragment.append(unverified(tag[1]));
    at = tag.index + tag[0].length;
  }
  plain(text.slice(at));
  return fragment;
}

/** @param {string} text @param {RenderOptions} options @returns {Node} */
function renderRefs(text, options) {
  const fragment = document.createDocumentFragment();
  for (const part of splitRefs(text)) {
    if ('number' in part) {
      const ref = el('span', 'md-pr-ref', part.text);
      withIcon(ref, pullIcon());
      ref.dataset.number = String(part.number);
      if (part.repo && options.lastRepo) options.lastRepo.name = part.repo;
      const repo = part.repo ?? options.lastRepo?.name;
      if (repo) ref.dataset.repo = repo;
      fragment.append(ref);
      continue;
    }
    if (!options.files) {
      fragment.append(part.text);
      continue;
    }
    for (const run of splitFileRefs(part.text)) {
      fragment.append('path' in run ? fileRef(el('span', undefined, run.text), run) : run.text);
    }
  }
  return fragment;
}

/**
 * @template {HTMLElement} E
 * @param {E} node
 * @param {{ path: string, line: number | null }} file
 * @returns {E}
 */
function markFile(node, file) {
  node.classList.add('md-file-ref');
  node.dataset.path = file.path;
  if (file.line !== null) node.dataset.line = String(file.line);
  return node;
}

/** @param {string} path @param {string} alt @param {RenderOptions} [options] @returns {HTMLElement} */
export function renderImage(path, alt, options = {}) {
  const src = `/api/file?path=${encodeURIComponent(path)}${options.reply ? `&in=${encodeURIComponent(options.reply)}` : ''}`;
  const a = el('a', 'md-image');
  a.href = src;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  const img = el('img');
  img.src = src;
  img.alt = alt;
  img.addEventListener('error', () => a.replaceWith(el('span', 'md-image-missing', `${alt ? `${alt}: ` : ''}image not found (${path})`)), { once: true });
  a.append(img);
  opensInViewer(/** @type {HTMLAnchorElement} */ (a), alt || path.split('/').pop() || path);
  return a;
}

/** @param {string} path @returns {HTMLElement} */
export function renderAttachment(path) {
  const stored = path.split('/').pop() ?? path;
  // The daemon stores an upload as `<time><random>-<name>` (`safeAssetName`); the user knows it by its name.
  const name = (path.includes('/attachments/') && /^[0-9a-z]{10,}-(.+)$/.exec(stored)?.[1]) || stored;
  if (/\.(png|jpe?g|gif|webp|avif)$/i.test(path)) return renderImage(path, name, {});
  const card = markFile(el('span', 'md-attachment'), { path, line: null });
  card.append(fileIcon(), el('span', '', name));
  return card;
}

/**
 * Puts `icon` before `node`'s text, a word joiner keeping it on the line of the first letter: a letter
 * moved in with the icon is rounded apart from the rest at 1×, a pixel off their baseline.
 * @param {HTMLElement} node @param {SVGElement} icon
 */
function withIcon(node, icon) {
  icon.classList.add('md-ref-icon');
  const lead = el('span', 'md-ref-lead');
  lead.append(icon, '\u2060');
  node.prepend(lead);
}

/**
 * A file or folder named in text, marked with its icon.
 * @template {HTMLElement} E
 * @param {E} node
 * @param {{ path: string, line: number | null, folder?: true }} file
 */
function fileRef(node, file) {
  markFile(node, file);
  if (file.folder) node.classList.add('md-folder-ref');
  withIcon(node, file.folder ? folderIcon() : fileIcon());
  return node;
}

/** @param {string} tex @param {boolean} display @returns {HTMLElement} */
function renderMath(tex, display) {
  const box = el('span', display ? 'md-math is-display' : 'md-math');
  /** @param {string} source */
  const render = (source) => temml.render(source, box, { displayMode: display, throwOnError: true });
  try {
    try {
      render(tex);
    } catch (err) {
      // Models often write a bare `&` in text (`\text{P&L}`), which TeX reads as a column separator and rejects.
      const escaped = tex.replace(/(?<!\\)&/g, '\\&');
      if (escaped === tex) throw err;
      render(escaped);
    }
  } catch (err) {
    const source = el('code', 'md-inline-code md-math-error', display ? `$$${tex}$$` : `$${tex}$`);
    box.replaceChildren(source);
  }
  return box;
}
