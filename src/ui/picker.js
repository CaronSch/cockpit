/** A popover for choosing one of many (a model, a directory, a workspace): a search field once the list is long, grouped rows, a check on the current one. */
import { el } from './dom.js';
import { errorMessage } from './format.js';

/** @typedef {{ label: string, detail?: string, group?: string, current?: boolean, pick: () => void }} PickerItem */

/** Lists shorter than this need no search field. */
const SEARCH_FROM = 8;

/** @type {WeakMap<HTMLElement, HTMLElement>} */
const open = new WeakMap();

/**
 * Opens a picker under `anchor`, or closes the one it has open.
 * @param {HTMLElement} anchor
 * @param {PickerItem[] | (() => Promise<PickerItem[]>)} items
 * @param {{ placeholder?: string, empty?: string, search?: boolean }} [options]
 */
export function openPicker(anchor, items, { placeholder = 'Search', empty = 'Nothing to choose', search } = {}) {
  const shown = open.get(anchor);
  if (shown) return shown.hidePopover();
  const root = el('div', 'picker');
  root.popover = 'auto';
  const field = el('input', 'picker-search');
  field.type = 'text';
  field.placeholder = placeholder;
  field.spellcheck = false;
  field.autocomplete = 'off';
  const list = el('div', 'picker-list');
  list.setAttribute('role', 'listbox');
  root.append(list);
  /** @type {PickerItem[]} */
  let all = [];
  /** @type {HTMLButtonElement[]} */
  let rows = [];
  let active = 0;

  const close = () => root.hidePopover();
  /** @param {number} i */
  function mark(i) {
    if (!rows.length) return;
    active = (i + rows.length) % rows.length;
    rows.forEach((r, n) => r.classList.toggle('is-active', n === active));
    rows[active].scrollIntoView({ block: 'nearest' });
  }
  function fill() {
    const q = field.value.trim().toLowerCase();
    const found = all.filter((i) => !q || `${i.label} ${i.detail ?? ''} ${i.group ?? ''}`.toLowerCase().includes(q));
    /** @type {HTMLElement[]} */
    const nodes = [];
    rows = [];
    let group;
    for (const item of found) {
      if (item.group && item.group !== group) nodes.push(el('div', 'picker-group', item.group));
      group = item.group;
      const row = /** @type {HTMLButtonElement} */ (el('button', `picker-item${item.current ? ' is-current' : ''}`));
      row.type = 'button';
      row.tabIndex = -1;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(Boolean(item.current)));
      row.append(el('span', 'picker-label', item.label));
      if (item.detail) row.append(el('span', 'picker-detail', item.detail));
      row.addEventListener('click', () => {
        close();
        item.pick();
      });
      row.addEventListener('pointermove', () => mark(rows.indexOf(row)));
      rows.push(row);
      nodes.push(row);
    }
    list.replaceChildren(...(nodes.length ? nodes : [el('p', 'picker-note', q ? 'No match' : empty)]));
    mark(q ? 0 : Math.max(0, found.findIndex((i) => i.current)));
  }
  /** @param {PickerItem[]} loaded */
  function show(loaded) {
    all = loaded;
    if (search ?? all.length >= SEARCH_FROM) root.prepend(field);
    fill();
    (field.isConnected ? field : root).focus();
  }

  field.addEventListener('input', fill);
  root.tabIndex = -1;
  root.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      mark(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && rows[active]) {
      event.preventDefault();
      rows[active].click();
    } else if (event.key === 'Tab') close();
  });
  root.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'closed') return;
    root.remove();
    if (open.get(anchor) === root) open.delete(anchor);
    anchor.removeAttribute('aria-expanded');
    if (!document.activeElement || document.activeElement === document.body) anchor.focus({ preventScroll: true });
  });
  (anchor.closest('dialog[open]') ?? document.body).append(root);
  open.set(anchor, root);
  anchor.setAttribute('aria-expanded', 'true');
  root.showPopover({ source: anchor });
  if (Array.isArray(items)) return show(items);
  list.replaceChildren(el('p', 'picker-note', 'Loading…'));
  root.focus();
  // A button redrawn while the list loads leaves nothing to sit under: close rather than float at the corner.
  const still = () => root.matches(':popover-open') && (anchor.isConnected || (close(), false));
  items().then(
    (loaded) => still() && show(loaded),
    (err) => still() && list.replaceChildren(el('p', 'picker-note is-error', errorMessage(err))),
  );
}
