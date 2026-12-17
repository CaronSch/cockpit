/**
 * When the daemon puts a session to sleep: ends its omp process, as nobody needs it running.
 * The next message wakes it (`omp --resume`); a background job blocks sleep since ending omp would end it.
 */
/** @import { SessionMeta } from './wire.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

/** How long a session stays awake with nothing happening and nobody using it. */
export const SLEEP_AFTER_MS = 30 * 60_000;

/**
 * @param {{ meta: SessionMeta, transcript: Transcript, usedAt: number }} session
 * @param {number} now @param {number} after
 */
export function sleepsNow({ meta, transcript, usedAt }, now, after) {
  if (meta.status !== 'ready') return false;
  const { streaming, compacting, waiting, dialogs, queue, jobs } = transcript;
  if (streaming || compacting !== null || waiting.length > 0 || dialogs.length > 0 || jobs.size > 0 || queue.steering.length + queue.followUp.length > 0) return false;
  return now - usedAt >= after;
}
