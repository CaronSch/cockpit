/** A small menu of actions on one thing, as a right-click, the ContextMenu key or Shift+F10 opens it. */
import { button, el } from './dom.js';

/** @typedef {{ label: string, run: () => void, checked?: boolean, icon?: () => SVGElement } | 'separator'} MenuItem */

/** @param {KeyboardEvent} event */
export const opensContextMenu = (event) => event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');

/** @type {WeakMap<HTMLElement, HTMLElement>} */
const openMenus = new WeakMap();

/** @param {HTMLElement} anchor @param {MenuItem[]} items @param {{ x: number, y: number }} [at] */
export function openContextMenu(anchor, items, at) {
  const open = openMenus.get(anchor);
  if (open) return open.matches(':popover-open') ? open.hidePopover() : undefined;
  const iconed = items.some((entry) => entry !== 'separator' && entry.icon);
  const menu = el('div', `context-menu${at ? ' is-at-point' : ''}${iconed ? ' has-icons' : ''}`);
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
    const { label, run, checked, icon } = entry;
    const item = button('context-menu-item', iconed ? '' : label, () => {
      menu.hidePopover();
      run();
    });
    if (iconed) item.append(icon?.() ?? el('span', 'context-menu-icon'), el('span', 'context-menu-label', label));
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
    const openNow = /** @type {ToggleEvent} */ (event).newState === 'open';
    if (anchor.hasAttribute('aria-haspopup')) anchor.setAttribute('aria-expanded', String(openNow));
    if (openNow) return;
    menu.remove();
    if (openMenus.get(anchor) === menu) openMenus.delete(anchor);
    if (!document.activeElement || document.activeElement === document.body) returnTo?.focus({ preventScroll: true });
  });
  (anchor.closest('dialog[open]') ?? document.body).append(menu);
  openMenus.set(anchor, menu);
  menu.showPopover({ source: anchor });
  if (at) {
    const { width, height } = menu.getBoundingClientRect();
    menu.style.setProperty('--at-x', `${Math.max(0, Math.min(at.x, innerWidth - width))}px`);
    menu.style.setProperty('--at-y', `${Math.max(0, Math.min(at.y, innerHeight - height))}px`);
  }
  entries[0]?.focus();
}
