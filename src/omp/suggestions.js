/** The suggestion list above the agent pane's message box. */
import { button, el } from '../ui/dom.js';

/** @typedef {{ cells: Element[], pick: () => void }} Suggestion */
/**
 * @typedef {{ tab?: (moved: boolean, selected: Suggestion) => void, enter?: boolean | 'moved', note?: string }} SuggestOptions
 */

export function createSuggestions() {
  const root = el('div', 'omp-suggest');
  root.setAttribute('role', 'listbox');
  root.hidden = true;
  /** @type {Suggestion[]} */
  let rows = [];
  /** @type {SuggestOptions} */
  let options = {};
  let selected = 0;
  let moved = false;

  function draw() {
    const nodes = rows.map((row, i) => {
      const node = button(`omp-suggestion${i === selected ? ' is-selected' : ''}`);
      node.setAttribute('role', 'option');
      node.setAttribute('aria-selected', String(i === selected));
      node.append(...row.cells);
      node.addEventListener('pointerdown', (e) => e.preventDefault());
      node.addEventListener('click', () => row.pick());
      return node;
    });
    root.replaceChildren(...nodes, ...(options.note ? [el('p', 'omp-suggest-note', options.note)] : []));
    nodes[selected]?.scrollIntoView({ block: 'nearest' });
  }

  return {
    root,
    get open() {
      return rows.length > 0;
    },
    /** @param {Suggestion[]} next @param {SuggestOptions} [opts] */
    show(next, opts = {}) {
      rows = next;
      options = opts;
      selected = 0;
      moved = false;
      root.hidden = rows.length === 0;
      draw();
    },
    hide() {
      rows = [];
      options = {};
      root.hidden = true;
      root.replaceChildren();
    },
    /** @param {KeyboardEvent} e */
    key(e) {
      if (!rows.length) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        selected = (selected + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
        moved = true;
        draw();
      } else if (e.key === 'Tab' && !e.shiftKey) {
        if (options.tab) options.tab(moved, rows[selected]);
        else rows[selected].pick();
      } else if (e.key === 'Enter' && !e.shiftKey && (options.enter === true || (options.enter === 'moved' && moved))) {
        rows[selected].pick();
      } else {
        return false;
      }
      e.preventDefault();
      return true;
    },
  };
}

/** @typedef {ReturnType<typeof createSuggestions>} Suggestions */
