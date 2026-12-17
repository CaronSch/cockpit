/**
 * Spend as if every model were billed by the token: omp's own cost where it records one, else the
 * model's per-token rates (daemon/model-rates.js) times its tokens, for models omp records at no
 * cost (a subscription's, as Codex's, or a local model's).
 */

/** USD per million tokens. @typedef {{ input: number, output: number, cacheRead: number, cacheWrite: number }} TokenRates */
/** Rates by qualified provider/model id. @typedef {Record<string, TokenRates>} RatesByModel */
/** Tokens a model spent without a recorded cost. @typedef {[input: number, output: number, cacheRead: number, cacheWrite: number]} Tokens */
/** A request's usage as omp records it. @typedef {[input: number, output: number, cacheRead: number, cacheWrite: number, cost: number]} Usage */
/**
 * Spend summed over messages: the cost of those that had one, and the tokens of those that had
 * none by model, priced only when read, so rates that arrive later price what came before.
 * @typedef {{ cost: number, unpriced: Map<string, Tokens> }} Tally
 */

/** @type {RatesByModel} */
let rates = {};
/** @type {(model: string) => void} */
let unpriced = () => {};

/** Takes the rates known now. @param {RatesByModel} next */
export function setModelRates(next) {
  rates = next;
}

export const modelRates = () => rates;

/** Who to tell of a model met spending tokens with no cost and no rates (the daemon looks them up). @param {(model: string) => void} fn */
export function onUnpricedModel(fn) {
  unpriced = fn;
}

/** @param {string} model @returns {TokenRates | null} its rates, or null after asking for them */
export function ratesOf(model) {
  if (Object.hasOwn(rates, model)) return rates[model];
  unpriced(model);
  return null;
}

/** @param {unknown} value */
const number = (value) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
/** @param {any} usage untrusted JSON @returns {Usage} */
export const tokensOf = (usage) => [number(usage?.input), number(usage?.output), number(usage?.cacheRead), number(usage?.cacheWrite), number(usage?.cost?.total)];
/** The qualified id rates are kept by. @param {unknown} provider @param {unknown} model */
export const modelName = (provider, model) => typeof provider === 'string' ? `${provider}/${model}` : String(model ?? 'unknown');

/** @param {string} model @param {Tokens} tokens */
function priced(model, [input, output, cacheRead, cacheWrite]) {
  if (input + output + cacheRead + cacheWrite === 0) return 0;
  const r = ratesOf(model);
  return r ? (input * r.input + output * r.output + cacheRead * r.cacheRead + cacheWrite * r.cacheWrite) / 1_000_000 : 0;
}

/**
 * omp's total where it is above zero; else the model's rates, if known yet, times its tokens.
 * @param {string} model qualified provider/model id
 * @param {number} input @param {number} output @param {number} cacheRead @param {number} cacheWrite @param {number} reported
 */
export function estimatedCost(model, input, output, cacheRead, cacheWrite, reported) {
  return reported > 0 ? reported : priced(model, [input, output, cacheRead, cacheWrite]);
}

/** Asks for the rates of a reply's model, if omp recorded its tokens at no cost and none are known. @param {any} message untrusted assistant message from omp */
export function noticeUnpriced(message) {
  const [input, output, cacheRead, cacheWrite, cost] = tokensOf(message.usage);
  if (cost <= 0 && input + output + cacheRead + cacheWrite > 0) ratesOf(modelName(message.provider, message.model));
}

/** @returns {Tally} */
export const emptyTally = () => ({ cost: 0, unpriced: new Map() });

/** Adds an assistant message's spend. @param {Tally} tally @param {any} message untrusted assistant message from omp */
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
