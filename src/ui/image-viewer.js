/** An image viewer over the workbench. */
import { el } from './dom.js';
import { dialogFrame } from './dialog.js';

const MAX_ZOOM = 2.5;
const MAX_CLOSER = 8;
const MAX_FARTHER = 2;

/** @type {HTMLDialogElement | null} */
let shown = null;

/** @param {Element} content @param {string} name @param {{ live?: boolean, closed?: () => void }} [options] */
function open(content, name, { live = false, closed } = {}) {
  shown?.close();
  const { dialog, body } = dialogFrame(name, { className: live ? 'image-viewer is-live' : 'image-viewer' });
  body.append(content);
  if (!live) body.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    dialog.remove();
    closed?.();
  });
  document.body.append(dialog);
  shown = dialog;
  dialog.showModal();
}

/** @param {string} src @param {string} name */
export function showImage(src, name) {
  const img = el('img', 'image-viewer-img');
  img.src = src;
  img.alt = name;
  open(img, name);
}

/** The room the viewer gives a drawing. */
export const viewerRoom = () => ({ width: Math.max(240, innerWidth * 0.92 - 80), height: Math.max(200, innerHeight * 0.88 - 110) });

/** Scales a drawing up or down to fill the viewer. @param {SVGSVGElement} drawing */
export function fillViewer(drawing) {
  const box = drawing.viewBox.baseVal;
  const width = box?.width || Number(drawing.getAttribute('width')) || 0;
  const height = box?.height || Number(drawing.getAttribute('height')) || 0;
  if (!(width > 0 && height > 0)) return;
  const room = viewerRoom();
  const scale = Math.min(room.width / width, room.height / height, MAX_ZOOM);
  drawing.setAttribute('width', String(Math.round(width * scale)));
  drawing.setAttribute('height', String(Math.round(height * scale)));
  drawing.style.width = '';
  drawing.style.minWidth = '';
  drawing.style.maxWidth = 'none';
}

/** Shows a drawing the pointer works with, so a click inside it does not close the viewer. @param {Element} content @param {string} name @param {() => void} closed */
export function showLive(content, name, closed) {
  open(content, name, { live: true, closed });
}

/** @param {{ clientX: number, clientY: number }} a @param {{ clientX: number, clientY: number }} b */
const apart = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;

/** Zooms and pans a drawing by its viewBox with wheel, pinch and drag; a double click puts it back. @param {SVGSVGElement} drawing */
export function panZoom(drawing) {
  const home = drawing.viewBox.baseVal;
  if (!home || !(home.width > 0)) return;
  const start = [home.x, home.y, home.width, home.height];
  let view = [...start];
  const set = () => drawing.setAttribute('viewBox', view.join(' '));
  /** @param {{ clientX: number, clientY: number }} at @returns {[number, number]} */
  const point = (at) => {
    const rect = drawing.getBoundingClientRect();
    return [view[0] + ((at.clientX - rect.left) / rect.width) * view[2], view[1] + ((at.clientY - rect.top) / rect.height) * view[3]];
  };
  /** @param {number} factor @param {[number, number]} at */
  const zoom = (factor, [x, y]) => {
    const width = Math.min(start[2] * MAX_FARTHER, Math.max(start[2] / MAX_CLOSER, view[2] * factor));
    const f = width / view[2];
    view = [x - (x - view[0]) * f, y - (y - view[1]) * f, view[2] * f, view[3] * f];
    set();
  };
  drawing.style.touchAction = 'none';
  drawing.style.userSelect = 'none';
  drawing.style.webkitUserSelect = 'none';
  drawing.style.cursor = 'grab';
  drawing.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      zoom(Math.exp(event.deltaY * (event.ctrlKey ? 0.01 : 0.002)), point(event));
    },
    { passive: false },
  );
  /** @type {Map<number, PointerEvent>} */
  const pointers = new Map();
  drawing.addEventListener('pointerdown', (event) => {
    drawing.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, event);
  });
  drawing.addEventListener('pointermove', (event) => {
    const was = pointers.get(event.pointerId);
    if (!was) return;
    const other = [...pointers.values()].find((p) => p.pointerId !== event.pointerId);
    if (other) {
      const middle = { clientX: (event.clientX + other.clientX) / 2, clientY: (event.clientY + other.clientY) / 2 };
      zoom(apart(was, other) / apart(event, other), point(middle));
    } else {
      const rect = drawing.getBoundingClientRect();
      view[0] -= ((event.clientX - was.clientX) / rect.width) * view[2];
      view[1] -= ((event.clientY - was.clientY) / rect.height) * view[3];
      set();
    }
    pointers.set(event.pointerId, event);
  });
  /** @param {PointerEvent} event */
  const up = (event) => pointers.delete(event.pointerId);
  drawing.addEventListener('pointerup', up);
  drawing.addEventListener('pointercancel', up);
  drawing.addEventListener('dblclick', () => {
    view = [...start];
    set();
  });
}

/** @param {HTMLAnchorElement} link @param {string} name */
export function opensInViewer(link, name) {
  link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showImage(link.href, name);
  });
}
