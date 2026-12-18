/** Draws Markdown, styled, into a layer under a textarea whose own text is transparent (Notes, the agent's message box). */
import { el } from './dom.js';
import { markLines } from '../scratchpad/markdown.js';
/** @import { MarkedLine } from '../scratchpad/markdown.js' */

/** The lines each layer last drew. @type {WeakMap<Element, MarkedLine[]>} */
const drawnLines = new WeakMap();

/** @param {MarkedLine} line */
function lineNode(line) {
  const node = el('div', line.cls ? `mk-line ${line.cls}` : 'mk-line');
  for (const part of line.parts) node.append(part.cls ? el('span', part.cls, part.text) : part.text);
  return node;
}

/**
 * Draws `text` into `layer`, redrawing only the lines between the unchanged ones at its start
 * and end: a keystroke changes one line of what may be many. `plain` draws it unmarked, as a
 * shell command is not Markdown.
 * @param {Element} layer @param {string} text @param {boolean} [plain]
 */
export function paintMarks(layer, text, plain = false) {
  const next = plain ? text.split('\n').map((line) => ({ text: line, cls: 'mk-plain', parts: line ? [{ text: line, cls: '' }] : [] })) : markLines(text);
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
