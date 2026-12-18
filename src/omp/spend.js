/** Spend as if every model were billed by the token. */

/** @typedef {{ input: number, output: number, cacheRead: number, cacheWrite: number }} TokenRates */
/** @typedef {Record<string, TokenRates>} RatesByModel */
/** @typedef {[input: number, output: number, cacheRead: number, cacheWrite: number]} Tokens */
/** @typedef {[input: number, output: number, cacheRead: number, cacheWrite: number, cost: number]} Usage */
/** @typedef {{ cost: number, unpriced: Map<string, Tokens> }} Tally */

/** @type {RatesByModel} */
let rates = {};
/** @type {(model: string) => void} */
let unpriced = () => {};

/** @param {RatesByModel} next */
export function setModelRates(next) {
  rates = next;
}

export const modelRates = () => rates;

/** @param {(model: string) => void} fn */
export function onUnpricedModel(fn) {
  unpriced = fn;
}

/** @param {string} model @returns {TokenRates | null} */
export function ratesOf(model) {
  if (Object.hasOwn(rates, model)) return rates[model];
  unpriced(model);
  return null;
}

/** @param {unknown} value */
const number = (value) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
/** @param {any} usage @returns {Usage} */
export const tokensOf = (usage) => [number(usage?.input), number(usage?.output), number(usage?.cacheRead), number(usage?.cacheWrite), number(usage?.cost?.total)];
/** @param {unknown} provider @param {unknown} model */
export const modelName = (provider, model) => typeof provider === 'string' ? `${provider}/${model}` : String(model ?? 'unknown');

/** @param {string} model @param {Tokens} tokens */
function priced(model, [input, output, cacheRead, cacheWrite]) {
  if (input + output + cacheRead + cacheWrite === 0) return 0;
  const r = ratesOf(model);
  return r ? (input * r.input + output * r.output + cacheRead * r.cacheRead + cacheWrite * r.cacheWrite) / 1_000_000 : 0;
}

/**
 * @param {string} model
 * @param {number} input
 * @param {number} output
 * @param {number} cacheRead
 * @param {number} cacheWrite
 * @param {number} reported
 */
export function estimatedCost(model, input, output, cacheRead, cacheWrite, reported) {
  return reported > 0 ? reported : priced(model, [input, output, cacheRead, cacheWrite]);
}

/** @param {any} message */
export function noticeUnpriced(message) {
  const [input, output, cacheRead, cacheWrite, cost] = tokensOf(message.usage);
  if (cost <= 0 && input + output + cacheRead + cacheWrite > 0) ratesOf(modelName(message.provider, message.model));
}

/** @returns {Tally} */
export const emptyTally = () => ({ cost: 0, unpriced: new Map() });

/** @param {Tally} tally @param {any} message */
export function addToTally(tally, message) {
  const [input, output, cacheRead, cacheWrite, cost] = tokensOf(message.usage);
  if (cost > 0) {
    tally.cost += cost;
    return;
  }
  const model = modelName(message.provider, message.model);
  const tokens = tally.unpriced.get(model) ?? /** @type {Tokens} */ ([0, 0, 0, 0]);
  tokens[0] += input;
  tokens[1] += output;
  tokens[2] += cacheRead;
  tokens[3] += cacheWrite;
  tally.unpriced.set(model, tokens);
}

/** @param {Tally} tally */
export function tallyCost(tally) {
  let cost = tally.cost;
  for (const [model, tokens] of tally.unpriced) cost += priced(model, tokens);
  return cost;
}
