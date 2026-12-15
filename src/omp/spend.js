/** Cockpit's proxy rates for estimating OpenAI Codex spend from recorded omp usage. */

// USD per million input, output, cache-read and cache-write tokens, respectively.
const FABLE_5_2 = [8, 40, 0.2, 10];
const OPUS_5_5 = [4, 20, 0.2, 5];
const RATES = new Map([
  ['openai-codex/gpt-6-astra', FABLE_5_2],
  ['openai-codex/gpt-6.2-astra', FABLE_5_2],
  ['openai-codex/gpt-6.3-astra', FABLE_5_2],
  ['openai-codex/gpt-6-sol', OPUS_5_5],
  ['openai-codex/gpt-6.1-sol', OPUS_5_5],
  ['openai-codex/gpt-6.2-sol', OPUS_5_5],
]);

/** @param {unknown} value */
const number = (value) => typeof value === 'number' && Number.isFinite(value) ? value : 0;

/**
 * Price the selected Codex models at proxy rates; keep omp's total for all other models
 * and for usage without a token breakdown.
 * @param {string} model qualified provider/model id
 * @param {unknown} input @param {unknown} output @param {unknown} cacheRead @param {unknown} cacheWrite @param {unknown} reported
 */
export function estimatedCost(model, input, output, cacheRead, cacheWrite, reported) {
  const rates = RATES.get(model);
  if (rates) {
    const cost = number(input) * rates[0] + number(output) * rates[1] + number(cacheRead) * rates[2] + number(cacheWrite) * rates[3];
    if (cost > 0) return cost / 1_000_000;
  }
  return number(reported);
}

/** @param {any} message untrusted assistant message from omp */
export function messageCost({ provider, model, usage }) {
  return estimatedCost(provider === 'openai-codex' ? `${provider}/${model}` : '', usage?.input, usage?.output, usage?.cacheRead, usage?.cacheWrite, usage?.cost?.total);
}
