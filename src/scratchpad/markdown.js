/**
 * Markdown in Notes, styled as it is typed: a list's dash drawn as a bullet,
 * `code` as a chip, **bold**, *italics*, ~~strikes~~, links, headings, quotes and fenced code,
 * with the markers themselves kept but faint. Kept free of the DOM so it can be tested.
 *
 * The text stays the Markdown the user typed, character for character: the Notes window draws
 * these marks in a layer under its textarea, whose own text is transparent (widgets/scratchpad.js).
 * So a line's parts must add up to the line exactly, and no mark may change a character's width:
 * the notes are set in a monospace face, where weight and italics keep every advance.
 *
 * Also what Enter does on a list item or a quote: it starts the next one, and on an empty one
 * ends the list, as a notes app does.
 */

/**
 * A run of a line, and the classes it is drawn with ('' for none).
 * @typedef {{ text: string, cls: string }} Part
 * A line, the classes of the line itself, and its runs.
 * @typedef {{ text: string, cls: string, parts: Part[] }} MarkedLine
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const RULE = /^ {0,3}([-*_])(?: *\1){2,} *$/;
const HEADING = /^ {0,3}(#{1,6}) +/;
const QUOTE = /^ {0,3}>(?: ?>)* ?/;
/** Indent, marker, the spaces after it, and a task's box with its own spaces. */
const LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])( +)(\[[ xX]\](?: +|$))?/;

/** Code spans, then the marks that wrap marked text, then links: the first that matches at a spot wins. */
const INLINE = new RegExp(
  [
    /(?<tick>`+)(?!`)(?<code>.*?[^`])\k<tick>(?!`)/,
    /\*\*(?=\S)(?<strong>.*?\S)\*\*/,
    /(?<![\w_])__(?=\S)(?<strong2>.*?\S)__(?![\w_])/,
    /~~(?=\S)(?<strike>.*?\S)~~/,
    /\*(?=[^\s*])(?<em>.*?[^\s*])\*(?!\*)/,
    /(?<![\w_])_(?=[^\s_])(?<em2>.*?[^\s_])_(?![\w_])/,
    /\[(?<label>[^\]\n]+)\]\((?<href>[^()\s]*)\)/,
    /(?<url>https?:\/\/[^\s<>()[\]`]*[^\s<>()[\]`.,;:!?'"])/,
  ]
    .map((part) => part.source)
    .join('|'),
  'g',
);

/** @param {...string} names */
const classes = (...names) => names.filter(Boolean).join(' ');

/** @param {Part[]} parts @param {string} text @param {string} cls */
function push(parts, text, cls) {
  if (text) parts.push({ text, cls });
}

/**
 * Inline marks of `text`, each run also carrying `cls` (what the text sits in: a quote, a done task).
 * @param {string} text @param {string} cls @param {Part[]} parts
 */
function inline(text, cls, parts) {
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const g = /** @type {Record<string, string | undefined>} */ (m.groups);
    push(parts, text.slice(at, m.index), cls);
    at = m.index + m[0].length;
    /**
     * The match as `kind`: its first and last `size` characters are the markers, the rest is
     * marked again unless it is code.
     * @param {string} kind @param {number} size
     */
    const wrap = (kind, size) => {
      const inner = m[0].slice(size, -size);
      push(parts, m[0].slice(0, size), classes(cls, kind, 'mk-marker mk-start'));
      if (kind === 'mk-code') push(parts, inner, classes(cls, kind));
      else inline(inner, classes(cls, kind), parts);
      push(parts, m[0].slice(-size), classes(cls, kind, 'mk-marker mk-end'));
    };
    if (g.code !== undefined) wrap('mk-code', /** @type {string} */ (g.tick).length);
    else if (g.strong !== undefined || g.strong2 !== undefined) wrap('mk-strong', 2);
    else if (g.strike !== undefined) wrap('mk-strike', 2);
    else if (g.em !== undefined || g.em2 !== undefined) wrap('mk-em', 1);
    else if (g.label !== undefined) {
      push(parts, '[', classes(cls, 'mk-link mk-marker'));
      inline(g.label, classes(cls, 'mk-link'), parts);
      push(parts, `](${g.href})`, classes(cls, 'mk-link mk-marker'));
    } else push(parts, m[0], classes(cls, 'mk-link'));
  }
  push(parts, text.slice(at), cls);
}

/** A line outside fenced code. @param {string} line @returns {MarkedLine} */
function markLine(line) {
  /** @type {Part[]} */
  const parts = [];
  if (RULE.test(line)) return { text: line, cls: 'mk-rule', parts: [{ text: line, cls: 'mk-marker' }] };
  const heading = HEADING.exec(line);
  if (heading) {
    push(parts, heading[0], 'mk-marker');
    inline(line.slice(heading[0].length), '', parts);
    return { text: line, cls: `mk-heading mk-h${heading[1].length}`, parts };
  }
  let rest = line;
  let cls = '';
  const quote = QUOTE.exec(rest);
  if (quote) {
    push(parts, quote[0], 'mk-marker');
    rest = rest.slice(quote[0].length);
    cls = 'mk-quote';
  }
  const item = LIST.exec(rest);
  if (item) {
    const [, indent, marker, gap, task] = item;
    push(parts, indent, cls);
    push(parts, marker, /\d/.test(marker) ? 'mk-number' : classes('mk-bullet', indent.length >= 2 ? 'is-nested' : ''));
    push(parts, gap, cls);
    if (task) {
      const done = task[1] !== ' ';
      push(parts, task, classes('mk-task', done ? 'is-done' : ''));
      if (done) cls = classes(cls, 'mk-done');
    }
    rest = rest.slice(item[0].length);
  }
  inline(rest, cls, parts);
  return { text: line, cls: quote ? 'mk-quoted' : '', parts };
}

/**
 * Every line of `text`, marked. Fenced code runs to its closing fence, or to the end of the text.
 * @param {string} text @returns {MarkedLine[]}
 */
export function markLines(text) {
  /** @type {MarkedLine[]} */
  const lines = [];
  /** The open fence's marker, while inside one. @type {string | null} */
  let fence = null;
  for (const line of text.split('\n')) {
    const edge = FENCE.exec(line);
    if (fence !== null) {
      const closes = edge !== null && edge[1][0] === fence[0] && edge[1].length >= fence.length && line.slice(edge[0].length).trim() === '';
      lines.push({ text: line, cls: closes ? 'mk-fence mk-fence-edge' : 'mk-fence', parts: line ? [{ text: line, cls: closes ? 'mk-marker' : '' }] : [] });
      if (closes) fence = null;
    } else if (edge && !(edge[1][0] === '`' && line.slice(edge[0].length).includes('`'))) {
      fence = edge[1];
      lines.push({ text: line, cls: 'mk-fence mk-fence-edge', parts: [{ text: line, cls: 'mk-marker' }] });
    } else lines.push(markLine(line));
  }
  return lines;
}

/**
 * Enter with the caret at `caret`, on a list item or a quote past its marker: the next item (a
 * number one up, a task unticked) on a new line, carrying the text after the caret; on an empty
 * one, the marker removed instead, which ends the list. Null for a plain Enter.
 * @param {string} text @param {number} caret
 * @returns {{ from: number, to: number, text: string, caret: number } | null}
 */
export function listEnter(text, caret) {
  const start = text.lastIndexOf('\n', caret - 1) + 1;
  const end = text.indexOf('\n', caret) === -1 ? text.length : text.indexOf('\n', caret);
  const line = text.slice(start, end);
  const quote = QUOTE.exec(line)?.[0] ?? '';
  const item = LIST.exec(line.slice(quote.length));
  const prefix = quote + (item?.[0] ?? '');
  if (!prefix || caret < start + prefix.length) return null;
  if (line.slice(prefix.length).trim() === '') return { from: start, to: end, text: '', caret: start };
  let next = quote && `${quote.trimEnd()} `;
  if (item) {
    const [, indent, marker, gap, task] = item;
    const number = /^(\d+)(.)$/.exec(marker);
    next += indent + (number ? `${Number(number[1]) + 1}${number[2]}` : marker) + gap + (task ? '[ ] ' : '');
  }
  const insert = `\n${next}`;
  return { from: caret, to: caret, text: insert, caret: caret + insert.length };
}
