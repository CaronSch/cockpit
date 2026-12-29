/** Highlights on the parts of agent replies the user commented on or asked about (daemon/annotations.js), as in Google Docs. */
/** @import { Annotation } from '../../daemon/annotations.js' */

/** @typedef {{ at: number, occurrence: number }} Anchor */

const NAMES = /** @type {const} */ ({ comment: 'omp-annotation-comment', ask: 'omp-annotation-ask' });
const SPACE = /\s/;

/** @param {readonly string[]} texts @returns {{ chars: string, from: Array<[number, number]> }} */
function squeeze(texts) {
  let chars = '';
  /** @type {Array<[number, number]>} */
  const from = [];
  texts.forEach((text, t) => {
    for (let o = 0; o < text.length; o++) {
      if (SPACE.test(text[o])) continue;
      chars += text[o];
      from.push([t, o]);
    }
  });
  return { chars, from };
}

/** @param {string} chars @param {string} quote */
export function matches(chars, quote) {
  /** @type {number[]} */
  const starts = [];
  if (!quote) return starts;
  for (let i = chars.indexOf(quote); i !== -1; i = chars.indexOf(quote, i + 1)) starts.push(i);
  return starts;
}

/** @param {string} text */
const squeezed = (text) => text.replace(/\s+/g, '');

/** @param {string} a @param {string} b */
export const sameWords = (a, b) => squeezed(a) === squeezed(b);

/**
 * @param {readonly string[]} texts
 * @param {string} quote
 * @param {number} occurrence
 * @returns {{ start: [number, number], end: [number, number] } | null}
 */
function findQuote(texts, quote, occurrence) {
  const { chars, from } = squeeze(texts);
  const q = squeezed(quote);
  const start = matches(chars, q)[occurrence];
  if (start === undefined) return null;
  const [t, o] = from[start + q.length - 1];
  return { start: from[start], end: [t, o + 1] };
}

/** @param {readonly Element[]} blocks @param {string} quote @param {number} occurrence @returns {Range | null} */
function rangeIn(blocks, quote, occurrence) {
  const nodes = textNodes(blocks);
  const found = findQuote(
    nodes.map((n) => n.data),
    quote,
    occurrence,
  );
  if (!found) return null;
  const range = document.createRange();
  range.setStart(nodes[found.start[0]], found.start[1]);
  range.setEnd(nodes[found.end[0]], found.end[1]);
  return range;
}

/** @type {Map<object, Array<{ kind: Annotation['kind'], range: Range }>>} */
const windows = new Map();

function paint() {
  if (!('highlights' in CSS)) return;
  for (const kind of /** @type {const} */ (['comment', 'ask'])) {
    const ranges = [...windows.values()].flatMap((marks) => marks.flatMap((m) => (m.kind === kind ? [m.range] : [])));
    CSS.highlights.set(NAMES[kind], new Highlight(...ranges));
    underlineCode(NAMES[kind], ranges);
  }
}

/** The inline code each highlight covers whole, by the highlight's name. @type {Map<string, Element[]>} */
const underlined = new Map();

/**
 * A highlight's underline stops at an inline code chip's glyphs, short of its padding, so the
 * chips `ranges` cover whole take the highlight's name as a class and draw their own (styles/omp.css).
 * @param {string} name @param {Iterable<AbstractRange>} ranges
 */
export function underlineCode(name, ranges) {
  for (const code of underlined.get(name) ?? []) code.classList.remove(name);
  /** @type {Element[]} */
  const covered = [];
  for (const range of ranges) {
    if (!(range instanceof Range)) continue;
    const common = range.commonAncestorContainer;
    const scope = common instanceof Element ? common : common.parentElement;
    for (const code of scope?.querySelectorAll('code.md-inline-code') ?? []) {
      const text = code.firstChild;
      if (text instanceof Text && range.comparePoint(text, 0) === 0 && range.comparePoint(text, text.length) === 0) covered.push(code);
    }
  }
  for (const code of covered) code.classList.add(name);
  underlined.set(name, covered);
}

/** @param {HTMLElement} transcript @param {number} at */
const blocksOf = (transcript, at) => [...transcript.querySelectorAll(`[data-at="${CSS.escape(String(at))}"] > .omp-md`)];

/** @param {readonly Element[]} blocks */
function textNodes(blocks) {
  /** @type {Text[]} */
  const nodes = [];
  const filter = { acceptNode: (/** @type {Node} */ n) => (n.parentElement?.closest('.omp-quote-panel') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) };
  for (const block of blocks) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, filter);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(/** @type {Text} */ (n));
  }
  return nodes;
}

/** Where `quote`, anchored so, is now: undefined while its reply is not drawn, null when the reply does not hold it. @param {HTMLElement} transcript @param {Anchor} anchor @param {string} quote @returns {Range | null | undefined} */
export function locate(transcript, anchor, quote) {
  const blocks = blocksOf(transcript, anchor.at);
  return blocks.length ? rangeIn(blocks, quote, anchor.occurrence) : undefined;
}

/** @param {{ transcript: HTMLElement, onOpen: (annotation: Annotation, range: Range) => void }} options */
export function attachAnnotationMarks({ transcript, onOpen }) {
  const key = {};
  /** @type {Map<string, { anchor: string, blocks: Element[], range: Range | null }>} */
  const drawn = new Map();
  /** @type {Annotation[]} */
  let shown = [];

  /** @param {MouseEvent} e */
  const onClick = (e) => {
    if (e.button !== 0 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    if (!(document.getSelection()?.isCollapsed ?? true)) return;
    for (const annotation of [...shown].reverse()) {
      const range = drawn.get(annotation.id)?.range;
      if (!range) continue;
      const hit = [...range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
      if (!hit) continue;
      e.preventDefault();
      onOpen(annotation, range);
      return;
    }
  };
  transcript.addEventListener('click', onClick);

  return {
    /** @param {Range} range @param {string} quote @returns {Anchor | null} */
    anchor(range, quote) {
      const holder = (/** @type {Node} */ node) => (node instanceof Element ? node : node.parentElement)?.closest('[data-at]');
      const start = holder(range.startContainer);
      const end = holder(range.endContainer);
      const at = Number(start?.getAttribute('data-at'));
      if (!start || !end || !transcript.contains(start) || start.getAttribute('data-at') !== end.getAttribute('data-at') || !Number.isFinite(at)) return null;
      const nodes = textNodes(blocksOf(transcript, at));
      let before = 0;
      for (const node of nodes) {
        if (node === range.startContainer) {
          before += squeezed(node.data.slice(0, range.startOffset)).length;
          break;
        }
        if (range.comparePoint(node, node.length) >= 0) break;
        before += squeezed(node.data).length;
      }
      const occurrence = matches(squeeze(nodes.map((n) => n.data)).chars, squeezed(quote)).indexOf(before);
      return occurrence === -1 ? null : { at, occurrence };
    },
    /** @param {Anchor} anchor @param {string} quote */
    find: (anchor, quote) => locate(transcript, anchor, quote),
    /** @param {readonly Annotation[]} annotations */
    draw(annotations) {
      shown = [...annotations];
      const ids = new Set(shown.map((a) => a.id));
      for (const id of drawn.keys()) if (!ids.has(id)) drawn.delete(id);
      /** @type {Array<{ kind: Annotation['kind'], range: Range }>} */
      const marks = [];
      for (const a of shown) {
        const anchor = `${a.at}:${a.occurrence}:${a.quote}`;
        const blocks = blocksOf(transcript, a.at);
        let entry = drawn.get(a.id);
        const same =
          entry &&
          entry.anchor === anchor &&
          entry.blocks.length === blocks.length &&
          entry.blocks.every((b, i) => b === blocks[i]) &&
          (!entry.range || (entry.range.startContainer.isConnected && entry.range.endContainer.isConnected));
        if (!entry || !same) {
          entry = { anchor, blocks, range: rangeIn(blocks, a.quote, a.occurrence) };
          drawn.set(a.id, entry);
        }
        if (entry.range) marks.push({ kind: a.kind, range: entry.range });
      }
      const before = windows.get(key);
      const unchanged = before && before.length === marks.length && before.every((m, i) => m.kind === marks[i].kind && m.range === marks[i].range);
      if (unchanged) return;
      windows.set(key, marks);
      paint();
    },
    destroy() {
      transcript.removeEventListener('click', onClick);
      windows.delete(key);
      paint();
    },
  };
}
