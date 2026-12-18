/** A finger held still on a thing opens its menu, as iOS never fires `contextmenu` for a long-press. */

const HOLD_MS = 500;
const SLOP_PX = 10;

/**
 * Runs `press` once a touch on an element matching `selector` inside `root` is held still for HOLD_MS,
 * and swallows the click that ends the press. Where the browser fires its own `contextmenu` for the
 * hold (Android), that becomes the press instead, so the menu opens once.
 * @param {HTMLElement} root @param {string} selector @param {(target: HTMLElement) => void} press
 */
export function onLongPress(root, selector, press) {
  /** @type {{ target: HTMLElement, id: number, x: number, y: number, timer: number } | null} */
  let held = null;
  let pressed = false;
  const cancel = () => {
    if (held) clearTimeout(held.timer);
    held = null;
  };
  const fire = () => {
    if (!held) return;
    const { target, id } = held;
    cancel();
    pressed = true;
    press(target);
    // The finger still rests outside the sheet the press opened, so lifting it would light-dismiss
    // the sheet at once: the sheet takes the finger instead.
    const sheet = [...document.querySelectorAll(':popover-open')].at(-1);
    sheet?.setPointerCapture(id);
  };
  root.addEventListener('pointerdown', (event) => {
    cancel();
    pressed = false;
    const target = event.pointerType === 'touch' ? /** @type {Element} */ (event.target).closest?.(selector) : null;
    if (!(target instanceof HTMLElement) || !root.contains(target)) return;
    held = { target, id: event.pointerId, x: event.clientX, y: event.clientY, timer: window.setTimeout(fire, HOLD_MS) };
  });
  root.addEventListener('pointermove', (event) => {
    if (held?.id === event.pointerId && Math.hypot(event.clientX - held.x, event.clientY - held.y) > SLOP_PX) cancel();
  });
  root.addEventListener('pointerup', cancel);
  root.addEventListener('pointercancel', cancel);
  root.addEventListener(
    'click',
    (event) => {
      if (!pressed) return;
      pressed = false;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  root.addEventListener(
    'contextmenu',
    (event) => {
      if (!held && !pressed) return;
      event.preventDefault();
      event.stopPropagation();
      if (held) fire();
    },
    true,
  );
}
