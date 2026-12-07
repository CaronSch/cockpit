/**
 * The omp transcript's selection highlight, drawn as in Google Docs: while the pointer drags,
 * it already covers whole words (ui/word-snap.js) and its edges glide from word to word. The
 * real selection is the browser's own and is left alone until the pointer lets go, when the
 * selection popup snaps it to the same words; so copying, Comment and Ask are unchanged.
 *
 * The browser's highlight is made transparent in the transcript and one box per line is drawn
 * in a layer over it instead: the layer is not inside the transcript, whose children are its
 * items, so it follows the transcript's scroll by moving its content. Boxes are reused from
 * one draw to the next, which is what lets CSS animate them.
 *
 * Only what is on screen is measured and drawn, again as the transcript scrolls: a drag past a
 * window's edge selects from there to the top of the page, and measuring all of a long
 * transcript on every change of the selection took seconds.
 *
 * Off (the app's "Animated selection" setting), the browser draws the selection as usual.
 */
import { el } from '../ui/dom.js';
import { cancel, measure } from '../ui/frame.js';
import { snappedRange } from '../ui/word-snap.js';
import { onSelectionIn } from './selection-watch.js';

/** @typedef {{ left: number, top: number, right: number, bottom: number }} Box */

/**
 * Text boxes merged into one box per line: a line's boxes (a word in bold, a bit of code)
 * overlap vertically by more than half the shorter one's height. Empty boxes, and those outside
 * `view` (the transcript's visible box), are dropped.
 * @param {Iterable<Box>} boxes @param {DOMRect} view @returns {Box[]} top to bottom
 */
function lineBoxes(boxes, view) {
  /** @type {Box[]} */
  const lines = [];
  for (const box of boxes) {
    if (box.right - box.left < 0.5 || box.bottom - box.top < 0.5 || box.bottom <= view.top || box.top >= view.bottom) continue;
    const height = box.bottom - box.top;
    const line = lines.find((l) => Math.min(l.bottom, box.bottom) - Math.max(l.top, box.top) > Math.min(l.bottom - l.top, height) / 2);
    if (!line) {
      lines.push({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
      continue;
    }
    line.left = Math.min(line.left, box.left);
    line.right = Math.max(line.right, box.right);
    line.top = Math.min(line.top, box.top);
    line.bottom = Math.max(line.bottom, box.bottom);
  }
  return lines.sort((a, b) => a.top - b.top);
}

/**
 * The first of `items` (in the order they are laid out, top to bottom) for which `past` holds,
 * or their count if none: `past` is false for some first items and true for the rest.
 * @param {HTMLCollection} items @param {(item: Element) => boolean} past
 */
function firstPast(items, past) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (past(items[mid])) high = mid;
    else low = mid + 1;
  }
  return low;
}

/**
 * The part of `range` in the transcript's items on screen (`view`), or null if none is.
 * @param {Range} range @param {HTMLElement} transcript @param {DOMRect} view @returns {Range | null}
 */
function onScreen(range, transcript, view) {
  const items = transcript.children;
  const first = firstPast(items, (item) => item.getBoundingClientRect().bottom > view.top);
  const end = firstPast(items, (item) => item.getBoundingClientRect().top >= view.bottom);
  if (first >= end) return null;
  const shown = document.createRange();
  shown.setStartBefore(items[first]);
  shown.setEndAfter(items[end - 1]);
  const part = range.cloneRange();
  // Moving one end past the other collapses the range: nothing of it is on screen.
  if (range.compareBoundaryPoints(Range.START_TO_START, shown) < 0) part.setStart(shown.startContainer, shown.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, shown) > 0) part.setEnd(shown.endContainer, shown.endOffset);
  return part.collapsed ? null : part;
}

/**
 * The boxes of the text `range` covers inside `within`, leaving out what cannot be selected
 * (a table's Copy button): the range's own boxes would include whole blocks it spans. Walks
 * from the range's first text node to its last: asking each node whether the range holds it
 * costs as much as the transcript has items, every time.
 * @param {Range} range @param {Node} within @returns {DOMRect[]}
 */
function textBoxes(range, within) {
  if (!within.contains(range.startContainer)) return [];
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT);
  /** The first text node at or after the boundary point `container`, `offset`. @param {Node} container @param {number} offset */
  const textFrom = (container, offset) => {
    if (container instanceof Text) return container;
    /** @type {Node | undefined} */
    let node = container.childNodes[offset];
    if (node instanceof Text) return node;
    if (!node) {
      // At the container's end: after its last descendant.
      node = container;
      while (node.lastChild) node = node.lastChild;
    }
    walker.currentNode = node;
    return walker.nextNode();
  };
  const last = range.endContainer instanceof Text ? range.endContainer : null;
  const stop = last ? null : textFrom(range.endContainer, range.endOffset);
  const first = textFrom(range.startContainer, range.startOffset);
  if (!first) return [];
  walker.currentNode = first;
  const part = document.createRange();
  /** @type {DOMRect[]} */
  const boxes = [];
  for (let node = /** @type {Node | null} */ (first); node && node !== stop; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent && getComputedStyle(parent).userSelect !== 'none') {
      part.selectNodeContents(node);
      if (node === range.startContainer) part.setStart(node, range.startOffset);
      if (node === range.endContainer) part.setEnd(node, range.endOffset);
      boxes.push(...part.getClientRects());
    }
    if (node === last) break;
  }
  return boxes;
}

/**
 * Draws `transcript`'s selection in a layer added to `host` (the transcript's positioned
 * parent) while `enabled()`; call `refresh` when that changes.
 * @param {{ host: HTMLElement, transcript: HTMLElement, enabled: () => boolean }} options
 */
export function attachDragHighlight({ host, transcript, enabled }) {
  const layer = el('div', 'omp-highlight');
  layer.setAttribute('aria-hidden', 'true');
  const content = el('div', 'omp-highlight-content');
  layer.append(content);
  host.append(layer);
  /** @type {HTMLElement[]} */
  const marks = [];
  let pressed = false;
  /** Whether the next draw follows a scroll: its boxes jump to their lines, never glide. */
  let scrolled = false;

  /** Reads where the selection's lines are on screen; returns what draws them. */
  function update() {
    const on = enabled();
    const sel = document.getSelection();
    const range = on && sel && sel.rangeCount && !sel.isCollapsed && transcript.checkVisibility() ? sel.getRangeAt(0) : null;
    const view = transcript.getBoundingClientRect();
    // While dragging, words are already whole; afterwards the selection is what it shows.
    const part = range && onScreen(pressed ? snappedRange(range) : range, transcript, view);
    const lines = part ? lineBoxes(textBoxes(part, transcript), view) : [];
    const jump = scrolled;
    scrolled = false;
    // Over the transcript's visible box; the boxes in its content's coordinates.
    const box = { top: transcript.offsetTop, left: transcript.offsetLeft, width: transcript.clientWidth, height: transcript.clientHeight };
    const dx = transcript.scrollLeft - view.left - transcript.clientLeft;
    const dy = transcript.scrollTop - view.top - transcript.clientTop;
    return () => {
      transcript.classList.toggle('has-highlight', on);
      layer.hidden = lines.length === 0;
      if (!lines.length) return;
      layer.classList.toggle('is-jumping', jump);
      layer.style.inset = `${box.top}px auto auto ${box.left}px`;
      layer.style.width = `${box.width}px`;
      layer.style.height = `${box.height}px`;
      follow();
      lines.forEach((line, i) => {
        const mark = marks[i] ?? content.appendChild(el('div', 'omp-highlight-line'));
        marks[i] = mark;
        mark.hidden = false;
        mark.style.transform = `translate(${line.left + dx}px, ${line.top + dy}px)`;
        mark.style.width = `${line.right - line.left}px`;
        mark.style.height = `${line.bottom - line.top}px`;
      });
      for (const mark of marks.slice(lines.length)) mark.hidden = true;
    };
  }
  /** Draws in the next frame, once however often the selection changes before it. */
  const draw = () => measure(update);
  const follow = () => (content.style.transform = `translate(${-transcript.scrollLeft}px, ${-transcript.scrollTop}px)`);
  // What scrolls into view is drawn as it comes.
  const onScroll = () => {
    follow();
    if (document.getSelection()?.isCollapsed ?? true) return;
    scrolled = true;
    draw();
  };

  /** @param {PointerEvent} e */
  const onDown = (e) => {
    if (e.button === 0 && transcript.contains(/** @type {Node} */ (e.target))) pressed = true;
  };
  const onUp = () => {
    if (!pressed) return;
    pressed = false;
    draw();
  };
  const resizes = new ResizeObserver(draw);
  resizes.observe(transcript);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onUp);
  const offSelection = onSelectionIn(transcript, draw);
  transcript.addEventListener('scroll', onScroll);

  return {
    refresh: draw,
    destroy() {
      cancel(update);
      resizes.disconnect();
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      offSelection();
      transcript.removeEventListener('scroll', onScroll);
      layer.remove();
    },
  };
}
