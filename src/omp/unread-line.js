/**
 * Where an agent window's unread line goes: before the first response its user has not read,
 * as Slack marks where a channel's unread messages start, kept free of the DOM so it can be tested.
 *
 * The daemon says when the conversation's news began (daemon/unread.js `from`): the end of the
 * turn that first handed the user something to read, or a question it stopped to ask. Items
 * carry when their request was made, before that turn ended, so the line goes before that
 * turn's first response: the turn being the one whose prompt came last before `from`, as omp
 * may answer more than once in a turn (a todo nudge between). Nothing said or asked for from
 * `from` on moves it. A turn with no response before then (a question) has the line before its
 * latest item, and a mark the user made themselves (`from` after everything) before the last
 * turn's first response.
 * Folded quiet runs (`runs` items) never start a turn: they come after the line or before it.
 */
import { isResponse } from './visibility.js';
/** @import { Item } from './transcript.js' */
/** @import { WorkItem } from './visibility.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/**
 * The index in `items` (the items drawn) the line goes before, or -1 for none.
 * @param {ReadonlyArray<Item | WorkItem | RunsItem>} items @param {number} from @returns {number}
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
