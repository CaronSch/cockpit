/** A list menu for an agent window's controls (model, thinking, sign-in, forks), loaded afresh each time it opens, drawn as ui/context-menu.js's. */
import { button, el } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';

/** @typedef {{ label: string, detail?: string, current?: boolean, pick: () => void, drag?: (event: PointerEvent, close: () => void) => void }} MenuEntry */

/**
 * Gives `anchor` a popover menu of what `load` lists; `filter` adds a search box, `end` opens it
 * toward the left (a top-bar control), `empty` says why nothing is listed.
 * @param {HTMLButtonElement} anchor @param {() => Promise<MenuEntry[]>} load
 * @param {{ filter?: boolean, end?: boolean, empty?: string }} [options]
 */
export function attachMenu(anchor, load, { filter = false, end = false, empty = 'Nothing to choose.' } = {}) {
  const menu = el('div', `context-menu omp-menu${end ? '' : ' is-start'}`);
  menu.popover = 'auto';
  anchor.popoverTargetElement = menu;
  const isOpen = () => menu.matches(':popover-open');
  menu.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'open') return menu.replaceChildren();
    menu.replaceChildren(el('p', 'omp-muted omp-menu-note', 'Loading…'));
    load()
      .then((entries) => {
        if (!isOpen()) return;
        const list = el('div', 'omp-menu-list');
        const box = el('input', 'field');
        const fill = () => {
          const q = box.value.trim().toLowerCase();
          const shown = entries.filter((e) => !q || e.label.toLowerCase().includes(q) || e.detail?.toLowerCase().includes(q));
          list.replaceChildren(...shown.map((entry) => item(entry, () => menu.hidePopover())));
          if (!shown.length) list.append(el('p', 'omp-muted omp-menu-note', q ? 'Nothing to choose.' : empty));
        };
        menu.replaceChildren();
        if (filter) {
          box.type = 'search';
          box.placeholder = 'Filter';
          box.addEventListener('input', fill);
          // Esc closes the menu at once, where a search field would first clear itself.
          box.addEventListener('keydown', (e) => e.key === 'Escape' && menu.hidePopover());
          menu.append(box);
          box.focus();
        }
        fill();
        menu.append(list);
      })
      .catch((err) => {
        if (isOpen()) menu.replaceChildren(el('p', 'omp-error omp-menu-note', errorMessage(err)));
      });
  });
  anchor.after(menu);
}

/** @param {MenuEntry} entry @param {() => void} close */
function item(entry, close) {
  const node = button(`context-menu-item${entry.current ? ' is-current' : ''}`, '', () => {
    close();
    entry.pick();
  });
  node.append(el('span', '', entry.label));
  if (entry.detail) node.append(el('span', 'omp-muted', entry.detail));
  const { drag } = entry;
  if (drag) node.addEventListener('pointerdown', (e) => e.button === 0 && drag(e, close));
  return node;
}
