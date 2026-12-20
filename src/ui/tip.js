/** A small card naming what a mark means, over the page so it moves no text, shown on hover, focus or tap. */
import { el } from './dom.js';

const GAP = 6;
const EDGE = 8;

/** @type {HTMLElement | null} */
let card = null;
/** @type {HTMLElement | null} */
let anchor = null;
let lastPointer = 'mouse';

function place() {
  if (!card || !anchor) return;
  const at = anchor.getBoundingClientRect();
  // Measured from the left edge: left where the last card sat, it wraps to the room remaining there and is placed by that size.
  card.style.left = '0';
  const size = card.getBoundingClientRect();
  const above = at.top - size.height - GAP >= EDGE;
  card.style.top = `${above ? at.top - size.height - GAP : at.bottom + GAP}px`;
  card.style.left = `${Math.min(Math.max(EDGE, at.left + at.width / 2 - size.width / 2), innerWidth - size.width - EDGE)}px`;
}

/** @param {HTMLElement} target */
function show(target) {
  if (!card) {
    card = el('div', 'tip-card');
    card.popover = 'manual';
    card.setAttribute('aria-hidden', 'true');
    document.body.append(card);
  }
  anchor = target;
  card.textContent = target.dataset.tip ?? '';
  if (!card.matches(':popover-open')) card.showPopover();
  place();
}

function hide() {
  anchor = null;
  if (card?.matches(':popover-open')) card.hidePopover();
}

/** @param {EventTarget | null} target @returns {HTMLElement | null} */
const tipped = (target) => (target instanceof Element ? /** @type {HTMLElement | null} */ (target.closest('[data-tip]')) : null);

let installed = false;
function install() {
  if (installed) return;
  installed = true;
  document.addEventListener('pointerdown', (e) => void (lastPointer = e.pointerType), true);
  document.addEventListener('pointerover', (e) => {
    const target = e.pointerType === 'mouse' ? tipped(e.target) : null;
    if (target && target !== anchor) show(target);
  });
  document.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'mouse' && anchor && !anchor.contains(/** @type {Node | null} */ (e.relatedTarget))) hide();
  });
  document.addEventListener('focusin', (e) => {
    const target = tipped(e.target);
    if (target) show(target);
  });
  document.addEventListener('focusout', (e) => {
    if (anchor && e.target === anchor) hide();
  });
  // Touch has no hover: a tap on the mark shows its card (its focus may have already), a tap anywhere else closes it.
  document.addEventListener('click', (e) => {
    if (lastPointer === 'mouse') return;
    const target = tipped(e.target);
    if (target) show(target);
    else hide();
  });
  document.addEventListener('scroll', hide, { capture: true, passive: true });
}

/** Gives `node` a card saying `text`. @param {HTMLElement} node @param {string} text */
export function withTip(node, text) {
  node.dataset.tip = text;
  node.tabIndex = 0;
  node.setAttribute('aria-label', text);
  install();
}
