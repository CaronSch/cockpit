/** Grows a selection out to whole words once it spans more than one, as Google Docs does. */

const SPACE = /\s/;
const SEPARATOR = /[/.:=()]/;
const CLOSING = /^[.,;:!?)]*$/;
const LONG = 24;

/** @param {string} text @param {number} at */
function token(text, at) {
  let start = at;
  while (start > 0 && !SPACE.test(text[start - 1])) start--;
  let end = at;
  while (end < text.length && !SPACE.test(text[end])) end++;
  return { start, end };
}

/** @param {string} text @param {number} at */
function isBoundary(text, at) {
  if (at <= 0 || at >= text.length || SPACE.test(text[at - 1]) || SPACE.test(text[at])) return true;
  const { start, end } = token(text, at);
  if (end - start <= LONG) return false;
  return SEPARATOR.test(text[at - 1]) && !SEPARATOR.test(text[at]) && !CLOSING.test(text.slice(at, end));
}

/** @param {string} text @param {number} offset */
function wordStart(text, offset) {
  let at = offset;
  while (!isBoundary(text, at)) at--;
  return at;
}

/** @param {string} text @param {number} offset */
function wordEnd(text, offset) {
  let at = offset;
  while (!isBoundary(text, at)) at++;
  return at;
}

/** @param {string} text @param {number} from @param {number} to */
const withinWord = (text, from, to) => {
  for (let at = from + 1; at < to; at++) if (isBoundary(text, at)) return false;
  return !SPACE.test(text.slice(from, to));
};

/** @param {string} text @param {number} from @param {number} to @returns {[number, number]} */
function snapSpan(text, from, to) {
  return withinWord(text, from, to) ? [from, to] : [wordStart(text, from), wordEnd(text, to)];
}

// Where a line of text breaks: a word never runs from one of these into another.
const BLOCK = 'p, li, td, th, pre, h1, h2, h3, h4, h5, h6, blockquote, div';

/** @param {Text} node @returns {{ text: string, nodes: Text[], starts: number[] }} */
function lineOf(node) {
  const block = node.parentElement?.closest(BLOCK);
  if (!block) return { text: node.data, nodes: [node], starts: [0] };
  let text = '';
  /** @type {Text[]} */
  const nodes = [];
  /** @type {number[]} */
  const starts = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    if (next.nodeName === 'BR') {
      text += '\n';
      continue;
    }
    if (!(next instanceof Text)) continue;
    if (next.parentElement?.closest(BLOCK) !== block) {
      if (!text.endsWith('\n')) text += '\n';
      continue;
    }
    nodes.push(/** @type {Text} */ (next));
    starts.push(text.length);
    text += /** @type {Text} */ (next).data;
  }
  return { text, nodes, starts };
}

/**
 * @param {{ nodes: Text[], starts: number[] }} line
 * @param {number} index
 * @param {boolean} isEnd
 * @returns {[Text, number]}
 */
function pointAt({ nodes, starts }, index, isEnd) {
  let i = nodes.length - 1;
  while (i > 0 && (isEnd ? starts[i] >= index : starts[i] > index)) i--;
  return [nodes[i], Math.min(index - starts[i], nodes[i].data.length)];
}

/** @param {Range} range */
export function snappedRange(range) {
  const snapped = range.cloneRange();
  const { startContainer, startOffset, endContainer, endOffset } = range;
  const start = startContainer instanceof Text ? lineOf(startContainer) : null;
  const end = endContainer instanceof Text ? (start?.nodes.includes(endContainer) ? start : lineOf(endContainer)) : null;
  const from = start ? start.starts[start.nodes.indexOf(/** @type {Text} */ (startContainer))] + startOffset : null;
  const to = end ? end.starts[end.nodes.indexOf(/** @type {Text} */ (endContainer))] + endOffset : null;
  if (start && start === end && from !== null && to !== null) {
    const [a, b] = snapSpan(start.text, from, to);
    snapped.setStart(...pointAt(start, a, false));
    snapped.setEnd(...pointAt(start, b, true));
    return snapped;
  }
  if (start && from !== null) snapped.setStart(...pointAt(start, wordStart(start.text, from), false));
  if (end && to !== null) snapped.setEnd(...pointAt(end, wordEnd(end.text, to), true));
  return snapped;
}

/** @param {Selection} sel */
export function snapToWords(sel) {
  if (sel.rangeCount === 0 || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  const snapped = snappedRange(range);
  if (snapped.compareBoundaryPoints(Range.START_TO_START, range) === 0 && snapped.compareBoundaryPoints(Range.END_TO_END, range) === 0) return;
  const backward = sel.anchorNode !== range.startContainer || sel.anchorOffset !== range.startOffset;
  if (backward) sel.setBaseAndExtent(snapped.endContainer, snapped.endOffset, snapped.startContainer, snapped.startOffset);
  else sel.setBaseAndExtent(snapped.startContainer, snapped.startOffset, snapped.endContainer, snapped.endOffset);
}
