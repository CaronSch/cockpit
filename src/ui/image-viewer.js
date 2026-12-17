/**
 * An image viewer over the workbench: a click on an image, diagram or chart shows it as large as the window allows, in the shared dialog frame.
 * A ⌘-click (Ctrl-click elsewhere) on an image still opens it in a new tab.
 */
import { el } from './dom.js';
import { dialogFrame } from './dialog.js';

const MAX_ZOOM = 2.5;

/** @type {HTMLDialogElement | null} */
let shown = null;

/** @param {Element} content @param {string} name */
function open(content, name) {
  shown?.close();
  const { dialog, body } = dialogFrame(name, { className: 'image-viewer' });
  body.append(content);
  body.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove());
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

/** @param {string} svg @param {string} name */
export function showDrawing(svg, name) {
  const panel = el('div', 'image-viewer-drawing');
  panel.innerHTML = svg;
  const drawing = panel.querySelector('svg');
  if (!drawing) return;
  const box = drawing.viewBox.baseVal;
  const width = box?.width || Number(drawing.getAttribute('width')) || 0;
  const height = box?.height || Number(drawing.getAttribute('height')) || 0;
  if (width > 0 && height > 0) {
    const scale = Math.min((innerWidth * 0.92 - 80) / width, (innerHeight * 0.88 - 110) / height, MAX_ZOOM);
    drawing.setAttribute('width', String(Math.round(width * scale)));
    drawing.setAttribute('height', String(Math.round(height * scale)));
    drawing.style.maxWidth = 'none';
  }
  drawing.setAttribute('role', 'img');
  drawing.setAttribute('aria-label', name);
  open(panel, name);
}

/** @param {HTMLAnchorElement} link @param {string} name */
export function opensInViewer(link, name) {
  link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    showImage(link.href, name);
  });
}
