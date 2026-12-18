/** A card a window shows under its title while the pointer rests there or the keyboard focuses it (an agent's recap). */
import { el } from './dom.js';

const REST_MS = 300;
const LEAVE_MS = 160;
const POINTED = '.widget-tab, .widget-title';
const FOCUSED = '.widget-tab, .widget-grip';

/** @typedef {(card: HTMLElement) => void} FillCard */

/** @param {Element} anchor */
const windowOf = (anchor) =>
  /** @type {HTMLElement} */ (anchor).dataset.id ?? /** @type {HTMLElement | null} */ (anchor.closest('.widget'))?.dataset.id ?? null;

/** @param {HTMLElement} gridEl */
export function attachHoverCards(gridEl) {
  /** @type {Map<string, FillCard>} */
  const fills = new Map();
  const card = el('div', 'recap-card hover-card');
  card.popover = 'manual';
  document.body.append(card);
  /** @type {HTMLElement | null} */
  let anchor = null;
  /** The anchor the pointer rests on before its card shows. @type {HTMLElement | null} */
  let resting = null;
  /** @type {string | null} */
  let shownFor = null;
  let restTimer = 0;
  let leaveTimer = 0;

  const isOpen = () => card.matches(':popover-open');
  function hide() {
    clearTimeout(restTimer);
    clearTimeout(leaveTimer);
    anchor = resting = null;
    shownFor = null;
    if (isOpen()) card.hidePopover();
  }
  /** @param {HTMLElement} at @param {string} id */
  function show(at, id) {
    const fill = fills.get(id);
    if (!fill || document.body.classList.contains('is-dragging')) return;
    clearTimeout(leaveTimer);
    if (isOpen()) card.hidePopover();
    anchor = at;
    shownFor = id;
    fill(card);
    card.showPopover({ source: at });
  }
  /** @param {EventTarget | null} target @param {string} selector @returns {[HTMLElement, string] | null} */
  function anchorAt(target, selector) {
    const at = /** @type {HTMLElement | null} */ (/** @type {Element} */ (target).closest?.(selector) ?? null);
    const id = at && windowOf(at);
    return at && id && fills.has(id) ? [at, id] : null;
  }
  const leaveSoon = () => {
    resting = null;
    clearTimeout(restTimer);
    clearTimeout(leaveTimer);
    if (isOpen()) leaveTimer = window.setTimeout(hide, LEAVE_MS);
  };

  gridEl.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const found = anchorAt(event.target, POINTED);
    if (found && found[0] === (isOpen() ? anchor : resting)) return void clearTimeout(leaveTimer);
    if (!found) return leaveSoon();
    clearTimeout(restTimer);
    resting = found[0];
    restTimer = window.setTimeout(() => show(...found), isOpen() ? 0 : REST_MS);
  });
  gridEl.addEventListener('pointerleave', leaveSoon);
  card.addEventListener('pointerenter', () => clearTimeout(leaveTimer));
  card.addEventListener('pointerleave', leaveSoon);
  gridEl.addEventListener('pointerdown', hide, { capture: true });
  gridEl.addEventListener('focusin', (event) => {
    const found = event.target instanceof Element && event.target.matches(':focus-visible') ? anchorAt(event.target, FOCUSED) : null;
    if (found && found[0] === event.target) show(...found);
    else if (isOpen() && !card.contains(/** @type {Node} */ (event.target))) hide();
  });
  gridEl.addEventListener('focusout', (event) => {
    if (event.target === anchor && !card.contains(/** @type {Node | null} */ (event.relatedTarget))) hide();
  });
  card.addEventListener('focusout', (event) => {
    const to = /** @type {Node | null} */ (event.relatedTarget);
    if (!card.contains(to) && to !== anchor) hide();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    const back = card.contains(document.activeElement) ? anchor : null;
    hide();
    back?.focus({ preventScroll: true });
  });
  addEventListener('blur', hide);

  return {
    /** Gives window `id` a card, or with null takes it away; while it shows, a new fill redraws it. @param {string} id @param {FillCard | null} fill */
    set(id, fill) {
      if (fill) fills.set(id, fill);
      else fills.delete(id);
      if (shownFor !== id) return;
      if (fill) fill(card);
      else hide();
    },
    /** @param {string} id */
    has: (id) => fills.has(id),
  };
}
