/** When an agent window dims. */
/** @import { Transcript } from './transcript.js' */

/** Shortly before a one-hour prompt cache expires. */
const COLD_AFTER_MS = 0.9 * 60 * 60_000;

/**
 * @param {Pick<Transcript, 'items' | 'streaming' | 'dialogs'>} state
 * @returns {number | null}
 */
export function coldAt(state) {
  if (state.streaming || state.dialogs.length > 0) return null;
  let last = null;
  for (const item of state.items) {
    const at = item.kind === 'assistant' || (item.kind === 'user' && !item.byAgent) ? item.at : null;
    if (at !== null && (last === null || at > last)) last = at;
  }
  return last === null ? null : last + COLD_AFTER_MS;
}
