/** Element construction helpers. */
/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {string} [text]
 * @returns {HTMLElementTagNameMap[K]}
 */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** @param {string} tag @param {Record<string, string>} [attrs] @returns {SVGElement} */
export function svg(tag, attrs = {}) {
  const node = /** @type {SVGElement} */ (document.createElementNS('http://www.w3.org/2000/svg', tag));
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

/** @param {string} className @param {string} [text] @param {(event: MouseEvent) => void} [onClick] */
export function button(className, text, onClick) {
  const node = el('button', className, text);
  node.type = 'button';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

/** @param {SVGElement} icon @param {string} label @param {(event: MouseEvent) => void} [onClick] */
export function iconButton(icon, label, onClick) {
  const node = button('btn btn-icon', '', onClick);
  node.append(icon);
  node.setAttribute('aria-label', label);
  return node;
}

/**
 * @param {string} label
 * @param {string} detail
 * @param {boolean} checked
 * @param {(on: boolean, box: HTMLInputElement) => void} onChange
 */
export function switchRow(label, detail, checked, onChange) {
  const row = el('label', 'config-setting');
  const box = el('input', 'switch');
  box.type = 'checkbox';
  box.checked = checked;
  box.addEventListener('change', () => onChange(box.checked, box));
  row.append(box, el('span', 'config-name', label), el('span', 'config-detail', detail));
  return { row, box };
}

/** Saves a blob as a file, without a navigation the device lock would refuse. @param {Blob} blob @param {string} name */
export function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** @param {DragEvent} event */
export const carriesFiles = (event) => event.dataTransfer?.types.includes('Files') ?? false;

/** @param {Node} node @param {string} text */
export function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}
