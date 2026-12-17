/**
 * Decision reviews: once enabled in Settings, a small model reads every turn an agent hands back and lists the decisions it took without its user.
 * A review under way is kept in memory only: one a daemon restart cut short is not tried again.
 */
/** @import { RunModelHelper } from './model-helper.js' */
import { join } from 'node:path';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { REVIEW_SYSTEM_PROMPT, parseDecisions, turnToReview } from '../src/omp/decisions.js';
/** @import { Review, Reviews } from '../src/omp/decisions.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

const VERSION = 1;
const REVIEW_TIMEOUT_MS = 120_000;

/** @param {any} review @returns {review is Review} */
const isStoredReview = (review) =>
  (review?.status === 'done' && Array.isArray(review.decisions) && review.decisions.every((/** @type {unknown} */ d) => typeof d === 'string')) ||
  (review?.status === 'failed' && typeof review.error === 'string');

/** @param {any} data @returns {data is { version: 1, reviews: Reviews }} */
export const isReviewsFile = (data) =>
  data?.version === VERSION && data.reviews !== null && typeof data.reviews === 'object' && !Array.isArray(data.reviews) && Object.values(data.reviews).every(isStoredReview);

/**
 * @param {string} turn @param {{ runHelper: RunModelHelper, timeoutMs?: number }} options @returns {Promise<string[]>}
 */
export async function askReviewer(turn, { runHelper, timeoutMs = REVIEW_TIMEOUT_MS }) {
  const answer = await runHelper('decision-reviews', turn, { systemPrompt: REVIEW_SYSTEM_PROMPT, timeoutMs, subject: 'reviewer' });
  return parseDecisions(answer);
}

/**
 * @param {{ dir: string, on: () => boolean, ask: (turn: string) => Promise<string[]> }} options
 */
export function createDecisionReviews({ dir, on, ask }) {
  /** @type {Map<string, ReturnType<typeof loadReviews>>} */
  const stores = new Map();
  /** @type {Map<string, Set<string>>} */
  const pending = new Map();
  /** Last reviewed item key per session. @type {WeakMap<Transcript, string>} */
  const reviewedTo = new WeakMap();
  /** @type {Set<(ompId: string, reviews: Reviews) => void>} */
  const listeners = new Set();

  /** @param {string} file */
  function loadReviews(file) {
    return loadStateFile({
      file,
      what: 'a decision reviews file',
      initial: /** @type {Reviews} */ ({}),
      read: (data) => (isReviewsFile(data) ? data.reviews : null),
      write: (reviews) => ({ version: VERSION, reviews }),
    });
  }

  /** @param {string} ompId */
  function storeOf(ompId) {
    let store = stores.get(ompId);
    if (!store) {
      store = loadReviews(join(dir, `${ompId}.json`));
      stores.set(ompId, store);
      // Don't cache a failed load.
      store.catch(() => stores.delete(ompId));
    }
    return store;
  }

  /** @param {string} ompId @returns {Promise<Reviews>} */
  async function reviewsOf(ompId) {
    const kept = (await storeOf(ompId)).get();
    const running = pending.get(ompId);
    if (!running?.size) return kept;
    return { ...kept, ...Object.fromEntries([...running].map((at) => [at, /** @type {Review} */ ({ status: 'pending' })])) };
  }

  /** @param {string} ompId */
  async function changed(ompId) {
    const reviews = await reviewsOf(ompId);
    for (const fn of listeners) fn(ompId, reviews);
  }

  /** @param {string} ompId @param {{ promptAt: number, text: string }} turn */
  async function review(ompId, turn) {
    const at = String(turn.promptAt);
    let running = pending.get(ompId);
    if (!running) pending.set(ompId, (running = new Set()));
    running.add(at);
    await changed(ompId);
    /** @type {Review} */
    let result;
    try {
      result = { status: 'done', decisions: await ask(turn.text) };
    } catch (err) {
      result = { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
    running.delete(at);
    const store = await storeOf(ompId);
    await store.set({ ...store.get(), [at]: result });
    await changed(ompId);
  }

  return {
    /**
     * @param {Transcript} transcript
     */
    turnEnded(transcript) {
      const since = reviewedTo.get(transcript) ?? null;
      const end = transcript.items.at(-1)?.key;
      if (end) reviewedTo.set(transcript, end);
      const ompId = transcript.meta?.ompId;
      // ompId becomes a file name: validate it.
      if (!on() || !ompId || !OMP_ID.test(ompId)) return;
      const turn = turnToReview(transcript.items, transcript.tools, since);
      if (!turn) return;
      review(ompId, turn).catch((err) => console.error(`[daemon] could not review the decisions of conversation ${ompId}:`, err));
    },
    reviews: reviewsOf,
    /** @param {(ompId: string, reviews: Reviews) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** @typedef {ReturnType<typeof createDecisionReviews>} DecisionReviews */
