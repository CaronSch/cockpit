/**
 * A small menu of actions on one thing, as a right-click, the ContextMenu key or Shift+F10 opens
 * it: a popover at the pointer or beside the control, arrow keys between items, focus returned on
 * close. An item with `checked` is a switch; `'separator'` draws a line.
 */
import { button, el } from './dom.js';

/** @typedef {{ label: string, run: () => void, checked?: boolean } | 'separator'} MenuItem */

/** Shift+F10 and the ContextMenu key: the keyboard's right-click. @param {KeyboardEvent} event */
export const opensContextMenu = (event) => event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');

/** The menu each anchor has open, so a second click on it closes it. @type {WeakMap<HTMLElement, HTMLElement>} */
const openMenus = new WeakMap();

/**
 * Opens a menu of `items` beside `anchor`, or at the point `at` (a right-click's); closes it if
 * `anchor` has it open already.
 * @param {HTMLElement} anchor @param {MenuItem[]} items @param {{ x: number, y: number }} [at]
 */
export function openContextMenu(anchor, items, at) {
  // Still listed: open, or closed by this very click's pointerdown (its `toggle` comes after).
  const open = openMenus.get(anchor);
  if (open) return open.matches(':popover-open') ? open.hidePopover() : undefined;
  const menu = el('div', `context-menu${at ? ' is-at-point' : ''}`);
  menu.popover = 'auto';
  menu.setAttribute('role', 'menu');
  const returnTo = /** @type {HTMLElement | null} */ (document.activeElement);
  /** @type {HTMLButtonElement[]} */
  const entries = [];
  for (const entry of items) {
    if (entry === 'separator') {
      const line = el('div', 'context-menu-sep');
      line.setAttribute('role', 'separator');
      menu.append(line);
      continue;
    }
    const { label, run, checked } = entry;
    const item = button('context-menu-item', label, () => {
      menu.hidePopover();
      run();
    });
    item.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (checked !== undefined) item.setAttribute('aria-checked', String(checked));
    item.tabIndex = -1;
    entries.push(item);
    menu.append(item);
  }
  menu.addEventListener('keydown', (event) => {
    const at = entries.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[event.key];
    if (next === undefined) {
      if (event.key === 'Tab') menu.hidePopover();
      return;
    }
    event.preventDefault();
    entries[(next + entries.length) % entries.length]?.focus();
  });
  menu.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'closed') return;
    menu.remove();
    if (openMenus.get(anchor) === menu) openMenus.delete(anchor);
    // Back where the user was, unless they have moved on (a click elsewhere put focus there).
    if (!document.activeElement || document.activeElement === document.body) returnTo?.focus({ preventScroll: true });
  });
  // Inside an open modal, the rest of the page is inert: the menu goes in the dialog.
  (anchor.closest('dialog[open]') ?? document.body).append(menu);
  openMenus.set(anchor, menu);
  // Shown from its anchor (the row right-clicked), so a menu that row is in stays open under it.
  menu.showPopover({ source: anchor });
  if (at) {
    // At the pointer, kept inside the viewport (app.css places it from these).
    const { width, height } = menu.getBoundingClientRect();
    menu.style.setProperty('--at-x', `${Math.max(0, Math.min(at.x, innerWidth - width))}px`);
    menu.style.setProperty('--at-y', `${Math.max(0, Math.min(at.y, innerHeight - height))}px`);
  }
  entries[0]?.focus();
}
