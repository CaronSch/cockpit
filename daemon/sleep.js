/**
 * When the daemon puts a session to sleep: ends its idle omp process, woken later via `omp --resume`.
 */
/** @import { SessionMeta } from './wire.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

export const SLEEP_AFTER_MS = 30 * 60_000;

/** @param {{ meta: SessionMeta, transcript: Transcript, usedAt: number }} session @param {number} now @param {number} after */
export function sleepsNow({ meta, transcript, usedAt }, now, after) {
  if (meta.status !== 'ready') return false;
  const { streaming, compacting, waiting, dialogs, queue, jobs } = transcript;
  if (streaming || compacting !== null || waiting.length > 0 || dialogs.length > 0 || jobs.size > 0 || queue.steering.length + queue.followUp.length > 0) return false;
  return now - usedAt >= after;
}
