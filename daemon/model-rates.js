/**
 * Token prices for the models omp records at no cost (a subscription's, as
 * Codex's, or a local model's), so spend is estimated as if every model were billed by the token
 * (src/omp/spend.js). The first time the daemon meets such a model spending tokens, a small model
 * with web search looks up its vendor's own API price, or a comparable model's where it has none,
 * once, and the daemon keeps it in `model-rates.json`. A lookup that fails is tried again only
 * after the daemon restarts.
 */
import { loadStateFile } from './state-file.js';
import { defuseMentions } from '../src/omp/defuse-mentions.js';
/** @import { RunModelHelper } from './model-helper.js' */
/** @import { TokenRates } from '../src/omp/spend.js' */

/** What a lookup found, and when. @typedef {TokenRates & { basis: string, at: number }} ModelRate */
/** By qualified provider/model id. @typedef {Record<string, ModelRate>} ModelRateBook */

const LOOKUP_TIMEOUT_MS = 180_000;

const SYSTEM_PROMPT = [
  'You price AI models. The user names one, as provider/model (the provider may be a subscription, such as openai-codex for ChatGPT plans).',
  "Search the web for the model's official per-token API prices from its vendor, in USD per million tokens, at the standard (shortest-context, non-batch) tier.",
  'If its vendor publishes no per-token price (a local model, or a subscription-only one), use the published price of the most comparable model and say which.',
  'cacheRead is the price of cached input; cacheWrite the price of writing the prompt cache, or the input price if writing it costs nothing extra.',
  'Answer with one JSON object only: {"input":n,"output":n,"cacheRead":n,"cacheWrite":n,"basis":"<whose published price this is, in one sentence>"}',
].join('\n');

/** @param {any} value untrusted */
const rate = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** @param {any} value untrusted @returns {value is TokenRates} */
const isRates = (value) => Boolean(value) && rate(value.input) && rate(value.output) && rate(value.cacheRead) && rate(value.cacheWrite) && value.input + value.output > 0;

/** The rates in a lookup's answer, or null. @param {string} answer @returns {Omit<ModelRate, 'at'> | null} */
function parseRates(answer) {
  /** @type {any} */
  let data;
  try {
    data = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
  } catch {
    return null;
  }
  if (!isRates(data)) return null;
  const { input, output, cacheRead, cacheWrite } = data;
  const basis = /** @type {any} */ (data).basis;
  return { input, output, cacheRead, cacheWrite, basis: typeof basis === 'string' ? basis : '' };
}

/** @param {any} data untrusted @returns {ModelRateBook | null} */
function readBook(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  for (const entry of Object.values(data)) if (!isRates(entry) || typeof (/** @type {any} */ (entry).basis) !== 'string' || !Number.isFinite(/** @type {any} */ (entry).at)) return null;
  return data;
}

/** @param {{ file: string, runHelper: RunModelHelper }} options */
export async function loadModelRates({ file, runHelper }) {
  const kept = await loadStateFile({ file, what: 'a model rates file', initial: /** @type {ModelRateBook} */ ({}), read: readBook, write: (book) => book });
  /** Models looked up since the daemon started, found or not. @type {Set<string>} */
  const asked = new Set();

  /** @param {string} model */
  async function lookUp(model) {
    // A model id is read from journals: no `@` in it may make omp attach a file.
    const answer = await runHelper('model-rates', defuseMentions(model), { systemPrompt: SYSTEM_PROMPT, timeoutMs: LOOKUP_TIMEOUT_MS, subject: 'price lookup' });
    const found = parseRates(answer);
    if (!found) throw new Error(`no rates in the answer: ${answer.slice(0, 200)}`);
    await kept.set({ ...kept.get(), [model]: { ...found, at: Date.now() } });
  }

  return {
    all: kept.get,
    subscribe: kept.subscribe,
    /** A model met spending tokens with no cost recorded: its rates are looked up, unless known or asked for already. @param {string} model */
    notice(model) {
      if (Object.hasOwn(kept.get(), model) || asked.has(model)) return;
      asked.add(model);
      void lookUp(model).catch((err) => console.error(`[daemon] could not look up the token prices of ${model}:`, err));
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadModelRates>>} ModelRates */
