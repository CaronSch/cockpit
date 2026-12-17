/** A fenced code block as rendered Markdown shows it, with a Copy button that copies the code itself. */
import { button, el } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { copyReport } from './table-copy.js';

const DIFF_LANGS = new Set(['diff', 'patch']);

/** @typedef {'add' | 'del' | 'hunk' | 'meta' | 'context'} DiffLine */

/** @param {readonly string[]} lines @returns {DiffLine[]} */
export function diffLines(lines) {
  /** @type {DiffLine[]} */
  const kinds = [];
  lines.forEach((line, i) => {
    if (kinds[i]) return;
    if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      kinds[i] = kinds[i + 1] = 'meta';
    } else if (line.startsWith('@@')) kinds[i] = 'hunk';
    else if (line.startsWith('diff --git ') || line.startsWith('\\ No newline') || (line.startsWith('index ') && kinds[i - 1] === 'meta')) kinds[i] = 'meta';
    else if (line.startsWith('+')) kinds[i] = 'add';
    else if (line.startsWith('-')) kinds[i] = 'del';
    else kinds[i] = 'context';
  });
  return kinds;
}

/** @param {string} text @param {string} lang @returns {HTMLElement} */
export function renderCode(text, lang) {
  const pre = el('pre', 'md-code');
  if (lang) pre.dataset.lang = lang;
  const code = el('code');
  if (DIFF_LANGS.has(lang.toLowerCase())) {
    pre.classList.add('is-diff');
    const lines = text.split('\n');
    const kinds = diffLines(lines);
    code.append(...lines.map((line, i) => el('span', `md-diff-line is-${kinds[i]}`, line)));
  } else {
    code.textContent = text;
  }
  pre.append(code);
  const copy = button('md-code-copy', 'Copy', () => {
    navigator.clipboard.writeText(text).then(
      () => report('Copied'),
      (err) => report('Copy failed', errorMessage(err)),
    );
  });
  const report = copyReport(copy);
  const block = el('div', 'md-code-block');
  block.append(copy, pre);
  return block;
}
