/** A light going round an element's outline while something it stands for is at work. */
import { el } from './dom.js';

const TURN_MS = 4000;

const STEP = 10;

/** @type {ResizeObserver | null} */
let sizes = null;

export function orbit() {
  const ring = el('span', 'orbit');
  ring.setAttribute('aria-hidden', 'true');
  sizes ??= new ResizeObserver((entries) => entries.forEach(resized));
  sizes.observe(ring);
  return ring;
}

/** @param {ResizeObserverEntry} entry */
function resized({ target: ring, borderBoxSize: [box] }) {
  if (!ring.isConnected) return void sizes?.unobserve(ring);
  const { inlineSize: width, blockSize: height } = box;
  if (width && height) ring.replaceChildren(...glows(width, height));
}

/** @param {number} width @param {number} height */
function glows(width, height) {
  const [left, top, right, bottom] = [0.5, 0.5, width - 0.5, height - 0.5];
  const across = right - left;
  const down = bottom - top;
  const count = Math.max(8, Math.round((2 * (across + down)) / STEP));
  const step = (2 * (across + down)) / count;
  const now = performance.now();
  return Array.from({ length: count }, (_, i) => {
    let along = i * step;
    /** @type {[number, number]} */
    let at;
    if (along < across) at = [left + along, top];
    else if ((along -= across) < down) at = [right, top + along];
    else if ((along -= down) < across) at = [right - along, bottom];
    else at = [left, bottom - (along - across)];
    const glow = el('span', 'orbit-light');
    glow.style.translate = `${at[0]}px ${at[1]}px`;
    glow.style.animationDelay = `${-(((now - (i / count) * TURN_MS) % TURN_MS) + TURN_MS) % TURN_MS}ms`;
    return glow;
  });
}
