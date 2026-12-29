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
  /** @param {Event} e */
  const onControl = (e) => {
    const path = e.composedPath();
    return path.slice(0, path.indexOf(surface)).some((node) => node instanceof Element && node.matches(`${INTERACTIVE}, ${ignore}`));
  };
  // A drag that starts in the field and ends past it clicks their common parent; the field keeps its selection.
  let pressedOnControl = false;
  // Told by the press, as WebKit says `mouse` on the click that ends a tap.
  let touched = false;
  surface.addEventListener('pointerdown', (e) => {
    pressedOnControl = onControl(e);
    touched = e.pointerType === 'touch';
  });
  surface.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    if (field.disabled || touched) return;
    if (pressedOnControl || onControl(e)) return;
    if (!(document.getSelection()?.isCollapsed ?? true)) return;
    // A field the click itself opened (a selection's comment box) keeps the focus it took.
    const focused = document.activeElement;
    if (focused !== field && focused instanceof HTMLElement && surface.contains(focused) && focused.matches('input, textarea, [contenteditable]:not([contenteditable="false"])')) return;
    field.focus({ preventScroll: true });
    const end = field.value.length;
    field.setSelectionRange(end, end);
  });
}
