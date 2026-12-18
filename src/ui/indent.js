/** Tab and Shift+Tab indent and outdent text in a textarea, as in a code editor. */

const INDENT = '  ';
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)]) /;

/** @typedef {{ from: number, to: number, text: string, start: number, end: number }} IndentEdit */

/** @param {string} text */
const leadingSpaces = (text) => text.length - text.replace(/^ +/, '').length;

/** @param {string} text @param {number} start @param {number} end */
function touchedLines(text, start, end) {
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const starts = [start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1];
  for (let at = text.indexOf('\n', starts[0]); at !== -1 && at < last; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
  const close = text.indexOf('\n', last);
  return { starts, to: close === -1 ? text.length : close };
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {(line: string) => { add: string, remove: number }} change
 * @returns {IndentEdit | null}
 */
function editLines(text, start, end, change) {
  const { starts, to } = touchedLines(text, start, end);
  const lines = starts.map((at, i) => {
    const line = text.slice(at, i + 1 < starts.length ? starts[i + 1] - 1 : to);
    return { at, line, ...change(line) };
  });
  const out = lines.map(({ line, add, remove }) => add + line.slice(remove)).join('\n');
  if (out === text.slice(starts[0], to)) return null;
  /** @param {number} p */
  const moved = (p) => lines.reduce((q, { at, add, remove }) => (p > at ? q + add.length - Math.min(p - at, remove) : q), p);
  return { from: starts[0], to, text: out, start: moved(start), end: moved(end) };
}

/** @param {string} text @param {number} start @param {number} end @returns {IndentEdit | null} */
export function indent(text, start, end) {
  if (start === end && !LIST_ITEM.test(text.slice(text.lastIndexOf('\n', start - 1) + 1))) {
    return { from: start, to: end, text: INDENT, start: start + INDENT.length, end: start + INDENT.length };
  }
  return editLines(text, start, end, (line) => ({ add: line === '' ? '' : INDENT, remove: 0 }));
}

/** @param {string} text @param {number} start @param {number} end @returns {IndentEdit | null} */
function outdent(text, start, end) {
  return editLines(text, start, end, (line) => ({ add: '', remove: line.startsWith('\t') ? 1 : leadingSpaces(line.slice(0, INDENT.length)) }));
}

/** @param {string} text @param {number} start @param {number} end @returns {IndentEdit | null} */
function unindent(text, start, end) {
  if (start !== end) return null;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const before = text.slice(lineStart, start);
  if (before === '' || /[^ ]/.test(before)) return null;
  const from = lineStart + (Math.ceil(before.length / INDENT.length) - 1) * INDENT.length;
  return { from, to: start, text: '', start: from, end: from };
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/** @param {HTMLElement} container */
export function tabIndent(container) {
  /** @type {EventTarget | null} */
  let leaving = null;
  container.addEventListener('focusout', () => (leaving = null));
  container.addEventListener('keydown', (e) => {
    const area = e.target;
    if (!(area instanceof HTMLTextAreaElement) || MODIFIERS.has(e.key)) return;
    const leave = leaving === area;
    leaving = e.key === 'Escape' ? area : null;
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || area.readOnly) return;
    if (e.key === 'Backspace' && !e.shiftKey) {
      const edit = unindent(area.value, area.selectionStart, area.selectionEnd);
      if (!edit) return;
      e.preventDefault();
      area.setSelectionRange(edit.from, edit.to);
      document.execCommand('delete');
      return;
    }
    if (e.key !== 'Tab' || leave) return;
    e.preventDefault();
    const edit = (e.shiftKey ? outdent : indent)(area.value, area.selectionStart, area.selectionEnd);
    if (!edit) return;
    const direction = area.selectionDirection;
    area.setSelectionRange(edit.from, edit.to);
    document.execCommand('insertText', false, edit.text);
    area.setSelectionRange(edit.start, edit.end, direction);
  });
}
