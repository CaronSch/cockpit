/** Top bar menus that open while the pointer rests on their button (+ Window, an agent's Recap). */

const CLOSE_DELAY_MS = 250;

/**
 * @param {{ toggle: HTMLElement, menu: HTMLElement, areas?: HTMLElement[] }} options
 * @returns {{ hovered(): boolean, enter(): void }}
 */
export function openOnHover({ toggle, menu, areas = [toggle, menu] }) {
  let hovering = false;
  let closing = 0;
  const open = () => menu.matches(':popover-open');
  const enter = () => {
    clearTimeout(closing);
    if (open()) return;
    hovering = true;
    menu.showPopover({ source: toggle });
  };
  for (const area of areas) {
    area.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse') enter();
    });
    area.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse' || !hovering) return;
      clearTimeout(closing);
      closing = window.setTimeout(() => open() && hovering && menu.hidePopover(), CLOSE_DELAY_MS);
    });
  }
  toggle.addEventListener('click', (e) => {
    if (hovering && open()) e.preventDefault();
    hovering = false;
  });
  menu.addEventListener('pointerdown', () => {
    hovering = false;
    clearTimeout(closing);
  });
  menu.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'open') hovering = false;
  });
  return { hovered: () => hovering, enter };
}
