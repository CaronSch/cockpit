/** When an agent window dims. */
/** @import { Transcript } from './transcript.js' */

/**
 * @param {Pick<Transcript, 'items' | 'streaming' | 'dialogs'>} state
 * @param {number} afterMs
 * @returns {number | null}
 */
export function coldAt(state, afterMs) {
  if (state.streaming || state.dialogs.length > 0) return null;
  let last = null;
  for (const item of state.items) {
    const at = item.kind === 'assistant' || (item.kind === 'user' && !item.byAgent) ? item.at : null;
    if (at !== null && (last === null || at > last)) last = at;
  }
  return last === null ? null : last + afterMs;
}
