/** A window's whole name while the pointer rests on it, where its tab or its head's title cuts it short. */
import { el } from './dom.js';

const REST_MS = 400;
const NAMES = '.widget-tab-name, .widget-title';

/** @param {HTMLElement} gridEl @param {(id: string) => boolean} named whether window `id` shows its whole name this way (not by a card of its own) */
export function attachFullNames(gridEl, named) {
  const label = el('div', 'full-name');
  label.popover = 'manual';
  label.setAttribute('aria-hidden', 'true');
  document.body.append(label);
  /** @type {Element | null} */
  let over = null;
  let timer = 0;

  const hide = () => {
    clearTimeout(timer);
    over = null;
    if (label.matches(':popover-open')) label.hidePopover();
  };

  gridEl.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const name = /** @type {Element} */ (e.target).closest?.(NAMES) ?? null;
    if (name === over) return;
    hide();
    const owner = /** @type {HTMLElement | null} */ (name?.closest('.widget-tab') ?? name?.closest('.widget') ?? null);
    if (!name || !named(owner?.dataset.id ?? '') || ![name, ...name.children].some((n) => n.scrollWidth > n.clientWidth) || document.body.classList.contains('is-dragging')) return;
    over = name;
    timer = window.setTimeout(() => {
      label.textContent = /** @type {HTMLElement} */ (name).innerText.replace(/\s+/g, ' ').trim();
      label.showPopover({ source: /** @type {HTMLElement} */ (name) });
    }, REST_MS);
  });
  gridEl.addEventListener('pointerleave', hide);
  gridEl.addEventListener('pointerdown', hide, { capture: true });
  addEventListener('blur', hide);
}
