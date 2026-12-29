/** Where an agent window's unread line goes. */
import { isResponse } from './visibility.js';
/** @import { Item } from './transcript.js' */
/** @import { TurnItem, WorkItem } from './visibility.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/**
 * @param {ReadonlyArray<Item | WorkItem | RunsItem | TurnItem>} items
 * @param {number} from when the first unread news came
 * @param {number | null} [readTo] when the last news read before it came
 * @returns {number}
 */
export function unreadLineAt(items, from, readTo = null) {
  let at = -1;
  let response = false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'runs') continue;
    if ((item.kind === 'user' || item.kind === 'assistant') && (item.at === null || item.at >= from)) break;
    // The user answered with everything above in view, so the line can only come after their answer; and after a reply they read.
    if (item.kind === 'answer' || (item.kind === 'assistant' && readTo !== null && item.at !== null && item.at <= readTo)) {
      at = i + 1;
      response = false;
      continue;
    }
    if (item.kind === 'user' && !item.byAgent) {
      at = i;
      response = false;
    } else if (at === -1) continue;
    else if (item.kind === 'assistant' && isResponse(item)) {
      if (!response) at = i;
      response = true;
    } else if (!response) at = i;
  }
  return at;
}
