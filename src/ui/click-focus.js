/** Click-to-focus, as in a terminal. */

const INTERACTIVE = [
  'a[href]',
  'button',
  'input',
  'textarea',
  'select',
  'summary',
  'label',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]',
  '[popover]',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
].join(', ');

/** @param {HTMLElement} surface @param {HTMLTextAreaElement} field @param {string} ignore */
export function focusOnClick(surface, field, ignore) {
  surface.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    if (field.disabled || (e instanceof PointerEvent && e.pointerType === 'touch')) return;
    const path = e.composedPath();
    const inside = path.slice(0, path.indexOf(surface));
    if (inside.some((node) => node instanceof Element && node.matches(`${INTERACTIVE}, ${ignore}`))) return;
    if (!(document.getSelection()?.isCollapsed ?? true)) return;
    field.focus({ preventScroll: true });
    const end = field.value.length;
    field.setSelectionRange(end, end);
  });
}
