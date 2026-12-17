/** Element construction helpers: elements, SVG elements, buttons that never submit a form, switch rows, text that keeps a selection, and file-drag checks. */
/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag @param {string} [className] @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** An SVG element, its attributes set. @param {string} tag @param {Record<string, string>} [attrs] @returns {SVGElement} */
export function svg(tag, attrs = {}) {
  const node = /** @type {SVGElement} */ (document.createElementNS('http://www.w3.org/2000/svg', tag));
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

/**
 * A `<button type="button">`, so it never submits an enclosing form.
 * @param {string} className @param {string} [text] @param {(event: MouseEvent) => void} [onClick]
 */
export function button(className, text, onClick) {
  const node = el('button', className, text);
  node.type = 'button';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

/** A `.btn-icon` showing `icon`, named by `label` for screen readers. @param {SVGElement} icon @param {string} label @param {(event: MouseEvent) => void} [onClick] */
export function iconButton(icon, label, onClick) {
  const node = button('btn btn-icon', '', onClick);
  node.append(icon);
  node.setAttribute('aria-label', label);
  return node;
}

/** A switch with its label and a detail line under it, as Settings and Setup draw one. @param {string} label @param {string} detail @param {boolean} checked @param {(on: boolean, box: HTMLInputElement) => void} onChange */
export function switchRow(label, detail, checked, onChange) {
  const row = el('label', 'config-setting');
  const box = el('input', 'switch');
  box.type = 'checkbox';
  box.checked = checked;
  box.addEventListener('change', () => onChange(box.checked, box));
  row.append(box, el('span', 'config-name', label), el('span', 'config-detail', detail));
  return { row, box };
}

/** Whether a drag carries files (as opposed to text or elements). @param {DragEvent} event */
export const carriesFiles = (event) => event.dataTransfer?.types.includes('Files') ?? false;

/**
 * Sets `node`'s text only if it changed: rewriting even the same text replaces its text node,
 * which drops any selection the user made in it.
 * @param {Node} node @param {string} text
 */
export function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}
