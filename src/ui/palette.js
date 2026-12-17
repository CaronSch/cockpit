/**
 * The "+ Window" palette: drag a kind of window onto the grid, or click it (or press Enter) to add
 * one. It opens while the pointer rests on its button (ui/hover-menu.js; a click pins it) and
 * fades out during a drag so it never hides a drop target.
 */
import { newWidgetLeaf } from '../widgets/registry.js';
import { button, el } from './dom.js';
import { plusIcon } from './icons.js';
import { openOnHover } from './hover-menu.js';
/** @import { WidgetDef } from '../widgets/registry.js' */
/** @import { DragController } from '../interaction/drag-controller.js' */
/** @typedef {{ setDragging(dragging: boolean): void }} Palette */

/** @param {WidgetDef} def */
function createItem(def) {
  const li = el('li');
  const item = button('palette-item');
  item.dataset.type = def.type;
  const glyph = el('span', 'palette-glyph', def.glyph);
  glyph.setAttribute('aria-hidden', 'true');
  item.append(glyph, el('span', 'palette-name', def.title), el('span', 'palette-desc', def.description));
  li.append(item);
  return li;
}

/**
 * @param {{ panel: HTMLElement, toggle: HTMLElement, widgets: Readonly<Record<string, WidgetDef>>,
 *   drag: DragController, onAdd: (type: string) => void }} options
 * @returns {Palette}
 */
export function createPalette({ panel, toggle, widgets, drag, onAdd }) {
  toggle.prepend(plusIcon());
  const list = /** @type {HTMLElement} */ (panel.querySelector('.palette-list'));
  list.replaceChildren(...Object.values(widgets).map(createItem));
  /** @param {Event} event */
  const itemAt = (event) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest('.palette-item'));

  let suppressClick = false;
  const hover = openOnHover({ toggle, menu: panel });
  panel.addEventListener('toggle', (event) => {
    // Opened by the pointer resting on its button, focus stays where it was (a draft being typed).
    if (/** @type {ToggleEvent} */ (event).newState !== 'open' || hover.hovered()) return;
    /** @type {HTMLElement | null} */ (list.querySelector('.palette-item'))?.focus();
  });
  list.addEventListener('pointerdown', (event) => {
    const item = itemAt(event);
    suppressClick = false;
    const def = item && widgets[/** @type {string} */ (item.dataset.type)];
    if (!def) return;
    drag.start({ kind: 'new', leaf: newWidgetLeaf(def.type) }, event, {
      label: def.title,
      onEnd: ({ activated }) => (suppressClick = activated),
    });
  });
  list.addEventListener('click', (event) => {
    const item = itemAt(event);
    if (!item) return;
    if (suppressClick) suppressClick = false;
    else onAdd(/** @type {string} */ (item.dataset.type));
  });

  return { setDragging: (dragging) => panel.classList.toggle('is-dragged', dragging) };
}
