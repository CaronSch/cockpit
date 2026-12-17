/** What of a chart's compiled Vega spec may reach the page. */

// A CSS keyword (`multiply`, `pointer`): all a chart's `blend` or `cursor` may be, never a URL or a second property.
const KEYWORD = /^[a-z-]+$/;

/** @param {unknown} setting @returns {boolean} */
function plainKeyword(setting) {
  if (setting === null) return true;
  if (typeof setting === 'string') return KEYWORD.test(setting);
  if (Array.isArray(setting)) return setting.every(plainKeyword);
  if (typeof setting !== 'object') return false;
  const rule = /** @type {Record<string, unknown>} */ (setting);
  return Object.keys(rule).every((key) => key === 'test' || key === 'value') && (rule.value === null || (typeof rule.value === 'string' && KEYWORD.test(rule.value)));
}

/** @param {any} node @returns {any} */
export function safeSpec(node) {
  if (Array.isArray(node)) node.forEach(safeSpec);
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === 'values') continue;
      if (key === 'href' || ((key === 'blend' || key === 'cursor') && !plainKeyword(value))) delete node[key];
      else if (key === 'signals' && Array.isArray(value) && value.some((signal) => signal?.name === 'cursor')) throw new Error('it sets the pointer itself (a signal named cursor)');
      else if (key === 'bind' && value && typeof value === 'object') delete value.element;
      else safeSpec(value);
    }
  }
  return node;
}
