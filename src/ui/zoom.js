/**
 * Text size for the whole app, kept per browser: ⌘+, ⌘− and ⌘0 (Ctrl elsewhere) and Settings' Text
 * size change it. It scales the type tokens only (`--font-scale`), so text boxes sized to their
 * text refit through `onZoom`: a font change resizes nothing their ResizeObservers watch.
 */
import { button, el } from './dom.js';
import { readPref, writePref } from './prefs.js';

const ZOOM_KEY = 'cockpit.zoom';
const MIN_ZOOM = 0.7;
const MAX_ZOOM = 1.5;

/** @param {string | null} value */
function parseZoom(value) {
  const scale = Number(value);
  return value !== null && Number.isFinite(scale) && scale >= MIN_ZOOM && scale <= MAX_ZOOM ? scale : 1;
}

let scale = parseZoom(readPref(ZOOM_KEY));
/** @type {Set<() => void>} */
const listeners = new Set();

/** Calls `fn` after every text size change; returns what stops it. @param {() => void} fn */
export function onZoom(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const apply = () => document.documentElement.style.setProperty('--font-scale', String(scale));

/** @param {number} next */
function setZoom(next) {
  next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(next * 10) / 10));
  if (next === scale) return;
  scale = next;
  apply();
  writePref(ZOOM_KEY, scale === 1 ? null : String(scale));
  for (const fn of listeners) fn();
}

/** Sets the saved size before anything is drawn, and takes the zoom keys from the browser. */
export function startZoom() {
  apply();
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  window.addEventListener(
    'keydown',
    (event) => {
      if (!(mac ? event.metaKey : event.ctrlKey) || event.altKey) return;
      const next = { '=': scale + 0.1, '+': scale + 0.1, '-': scale - 0.1, _: scale - 0.1, 0: 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      setZoom(next);
    },
    { capture: true },
  );
}

/** Settings' − 100% + control; the percentage resets it. */
export function zoomControl() {
  const root = el('div', 'zoom');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', 'Text size');
  const smaller = button('btn btn-icon', '−', () => setZoom(scale - 0.1));
  smaller.setAttribute('aria-label', 'Smaller text');
  const reset = button('btn btn-quiet zoom-level', '', () => setZoom(1));
  const larger = button('btn btn-icon', '+', () => setZoom(scale + 0.1));
  larger.setAttribute('aria-label', 'Larger text');
  root.append(smaller, reset, larger);
  function draw() {
    const percent = `${Math.round(scale * 100)}%`;
    reset.textContent = percent;
    reset.setAttribute('aria-label', `Text size ${percent}: reset to 100%`);
    smaller.disabled = scale <= MIN_ZOOM;
    larger.disabled = scale >= MAX_ZOOM;
  }
  onZoom(draw);
  draw();
  return root;
}
