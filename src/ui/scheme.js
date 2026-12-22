/** Colour scheme for the whole app, kept per browser; its colours are tokens.css's. */
import { button, el } from './dom.js';
import { readPref, writePref } from './prefs.js';
import { createAtom } from '../state/atom.js';

// index.html's head script reads this key before the first paint: renaming it here alone brings back the flash of Midnight on reload.
const SCHEME_KEY = 'cockpit.scheme';

const SCHEMES = /** @type {const} */ ([
  { value: 'midnight', label: 'Midnight' },
  { value: 'dusk', label: 'Dusk' },
  { value: 'ocean', label: 'Ocean' },
  { value: 'ember', label: 'Ember' },
  { value: 'light', label: 'Light' },
]);
/** @typedef {(typeof SCHEMES)[number]['value']} Scheme */

/** @param {string | null} value @returns {Scheme} */
const parseScheme = (value) => SCHEMES.find((s) => s.value === value)?.value ?? 'midnight';

const scheme = createAtom(parseScheme(readPref(SCHEME_KEY)));

/** @type {CanvasRenderingContext2D | null} */
let paint = null;
/**
 * A CSS colour as `#rrggbb` (or `#rrggbbaa`), for what cannot read CSS (a canvas, xterm, Mermaid,
 * Vega): `var()` and `color-mix()` resolve against the page's current scheme.
 * @param {string} css
 */
export function hexColor(css) {
  if (!paint) {
    const canvas = el('canvas');
    canvas.width = canvas.height = 1;
    canvas.hidden = true;
    paint = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  }
  const { canvas } = paint;
  document.body.append(canvas);
  canvas.style.color = css;
  const resolved = getComputedStyle(canvas).color;
  canvas.remove();
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = resolved;
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
  return `#${(a === 255 ? [r, g, b] : [r, g, b, a]).map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

function apply() {
  document.documentElement.dataset.scheme = scheme.get();
  // The browser's own chrome (a phone's status bar, an installed app's title bar) takes the page's colour.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', hexColor('var(--color-bg)'));
}

/** Runs `fn` after each change of scheme, once the page shows it. @param {() => void} fn */
export const onScheme = (fn) => scheme.subscribe(fn);

export const startScheme = apply;

// Subscribed first, so every other listener reads the new scheme's colours.
scheme.subscribe((next) => {
  apply();
  writePref(SCHEME_KEY, next === 'midnight' ? null : next);
});

/** Settings' picker: one swatch per scheme, each drawn in its own colours. */
export function schemeControl() {
  const root = el('div', 'scheme-picker');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Colour scheme');
  const choices = SCHEMES.map(({ value, label }) => {
    const choice = button('scheme-choice', undefined, () => scheme.set(value));
    const swatch = el('span', 'scheme-swatch');
    swatch.dataset.scheme = value;
    swatch.append(el('span', 'scheme-swatch-surface'), el('span', 'scheme-swatch-accent'));
    choice.append(swatch, el('span', 'scheme-name', label));
    return { value, choice };
  });
  root.append(...choices.map((c) => c.choice));
  const draw = () => {
    for (const { value, choice } of choices) choice.setAttribute('aria-pressed', String(value === scheme.get()));
  };
  scheme.subscribe(draw);
  draw();
  return root;
}
