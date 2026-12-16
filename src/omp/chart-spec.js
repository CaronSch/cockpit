/**
 * What of a chart's compiled Vega spec may reach the page (visuals.js draws it), kept free of the
 * DOM so it can be tested: Vega has ways out of the page besides its loader, which a spec from
 * anyone (a pull request's text, a prompt sent from Telegram) could take with what the chart
 * read. A mark's `blend` is written into a `style` attribute and its `cursor` (or a `cursor`
 * signal) becomes the pointer's CSS, either able to name a URL; its `href` is a link a click
 * follows; an input bound to a signal can be put into any element of the page.
 */

/** A CSS keyword (`multiply`, `pointer`): all a chart's `blend` or `cursor` may be, never a URL or a second property. */
const KEYWORD = /^[a-z-]+$/;

/**
 * Whether a `blend` or `cursor` setting is a plain keyword: written as one, or as encoding rules
 * that each give one (`{ "value": … }`, under a `test`), never computed from the data or a signal.
 * @param {unknown} setting parsed JSON
 * @returns {boolean}
 */
function plainKeyword(setting) {
  if (setting === null) return true;
  if (typeof setting === 'string') return KEYWORD.test(setting);
  if (Array.isArray(setting)) return setting.every(plainKeyword);
  if (typeof setting !== 'object') return false;
  const rule = /** @type {Record<string, unknown>} */ (setting);
  return Object.keys(rule).every((key) => key === 'test' || key === 'value') && (rule.value === null || (typeof rule.value === 'string' && KEYWORD.test(rule.value)));
}

/**
 * The compiled Vega spec without those ways out: `href` dropped wherever it is set (a mark's
 * encoding, a config, a style), `blend` and `cursor` kept only as plain keywords; a signal named
 * `cursor`, whose value Vega sets as the pointer, refuses the chart. An input a signal is bound
 * to goes in the chart, not into an element of the page a selector names (`bind.element`).
 * Inline data (`values`) is left as it is: its fields are data, not settings.
 * @param {any} node parsed JSON, changed in place @returns {any}
 */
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
