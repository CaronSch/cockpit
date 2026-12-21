/** Colour scheme for the whole app, kept per browser; its colours are tokens.css's. */
import { button, el } from './dom.js';
import { readPref, writePref } from './prefs.js';

const SCHEME_KEY = 'cockpit.scheme';

/** @typedef {'midnight' | 'dusk' | 'ocean' | 'ember' | 'light'} Scheme */

/** @type {readonly { value: Scheme, label: string }[]} */
const SCHEMES = [
  { value: 'midnight', label: 'Midnight' },
  { value: 'dusk', label: 'Dusk' },
  { value: 'ocean', label: 'Ocean' },
  { value: 'ember', label: 'Ember' },
  { value: 'light', label: 'Light' },
];

/** @param {string | null} value @returns {Scheme} */
const parseScheme = (value) => SCHEMES.find((s) => s.value === value)?.value ?? 'midnight';

let scheme = parseScheme(readPref(SCHEME_KEY));
/** @type {Set<() => void>} */
const listeners = new Set();

/** @param {() => void} fn */
export function onScheme(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** @type {HTMLElement | null} */
let probe = null;
/** @type {CanvasRenderingContext2D | null} */
let paint = null;
/**
 * A CSS colour as `#rrggbb` (or `#rrggbbaa`), for what cannot read CSS (a canvas, xterm, Mermaid,
 * Vega): `var()` and `color-mix()` resolve against the page's current scheme.
 * @param {string} css
 */
export function hexColor(css) {
  if (!probe) {
    probe = el('span');
    probe.hidden = true;
    const canvas = el('canvas');
    canvas.width = canvas.height = 1;
    paint = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  }
  document.body.append(probe);
  probe.style.color = css;
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  const ctx = /** @type {CanvasRenderingContext2D} */ (paint);
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = resolved;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return `#${(a === 255 ? [r, g, b] : [r, g, b, a]).map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

function apply() {
  document.documentElement.dataset.scheme = scheme;
  // The browser's own chrome (a phone's status bar, an installed app's title bar) takes the page's colour.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', hexColor('var(--color-bg)'));
}

/** @param {Scheme} next */
function setScheme(next) {
  if (next === scheme) return;
  scheme = next;
  apply();
  writePref(SCHEME_KEY, scheme === 'midnight' ? null : scheme);
  for (const fn of listeners) fn();
}

export function startScheme() {
  apply();
}

/** Settings' picker: one swatch per scheme, each drawn in its own colours. */
export function schemeControl() {
  const root = el('div', 'scheme-picker');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Colour scheme');
  const choices = SCHEMES.map(({ value, label }) => {
    const choice = button('scheme-choice', undefined, () => setScheme(value));
    const swatch = el('span', 'scheme-swatch');
    swatch.dataset.scheme = value;
    swatch.append(el('span', 'scheme-swatch-surface'), el('span', 'scheme-swatch-accent'));
    choice.append(swatch, el('span', 'scheme-name', label));
    return { value, choice };
  });
  root.append(...choices.map((c) => c.choice));
  const draw = () => {
    for (const { value, choice } of choices) choice.setAttribute('aria-pressed', String(value === scheme));
  };
  onScheme(draw);
  draw();
  return root;
}
