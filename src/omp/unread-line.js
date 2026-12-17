/**
 * Where an agent window's unread line goes: before the first response its user has not read, as Slack
 * marks where a channel's unread messages start, kept free of the DOM so it can be tested.
 */
import { isResponse } from './visibility.js';
/** @import { Item } from './transcript.js' */
/** @import { TurnItem, WorkItem } from './visibility.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/**
 * The index in `items` (the items drawn) the line goes before, or -1 for none.
 * @param {ReadonlyArray<Item | WorkItem | RunsItem | TurnItem>} items @param {number} from @returns {number}
 */
export function unreadLineAt(items, from) {
  let at = -1;
  let response = false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'runs') continue;
    // Said or asked for once the news began: after it, wherever the turn goes on.
    if ((item.kind === 'user' || item.kind === 'assistant') && (item.at === null || item.at >= from)) break;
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
