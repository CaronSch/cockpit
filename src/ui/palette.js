/** The "+ Window" palette: the windows a person opens on their own, to click or drag into place. */
import { newWidgetLeaf } from '../widgets/registry.js';
import { button, el } from './dom.js';
import { plusIcon } from './icons.js';
import { openOnHover } from './hover-menu.js';
/** @import { WidgetDef } from '../widgets/registry.js' */
/** @import { DragController } from '../interaction/drag-controller.js' */
/** @typedef {{ setDragging(dragging: boolean): void }} Palette */

/** @param {WidgetDef} def @param {string} description */
function createItem(def, description) {
  const li = el('li');
  const item = button('palette-item');
  item.dataset.type = def.type;
  const icon = el('span', 'palette-icon');
  icon.append(def.icon());
  item.append(icon, el('span', 'palette-name', def.title), el('span', 'palette-desc', description));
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
  const render = () =>
    list.replaceChildren(...Object.values(widgets).flatMap((def) => (def.description && def.available?.() !== false ? [createItem(def, def.description)] : [])));
  render();
  /** @param {Event} event */
  const itemAt = (event) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest('.palette-item'));

  let suppressClick = false;
  const hover = openOnHover({ toggle, menu: panel });
  panel.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'open') return;
    render();
    if (hover.hovered()) return;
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
  list.addEventListener('keydown', (event) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const items = /** @type {HTMLElement[]} */ ([...list.querySelectorAll('.palette-item')]);
    const at = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    items[(at + step + items.length) % items.length]?.focus();
  });

  return { setDragging: (dragging) => panel.classList.toggle('is-dragged', dragging) };
}
