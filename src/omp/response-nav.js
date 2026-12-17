/** The arithmetic of an agent pane's previous/next response buttons (⌘↑ / ⌘↓), kept apart from the DOM: where they scroll its transcript. */

/** How close to the viewport's top a response counts as already being there, in pixels. */
const RESPONSE_SLACK_PX = 4;

/**
 * The scroll position to move to, between 0 and `maxScrollTop` (the bottom: a response too
 * near the end to reach the top lands there too).
 * @param {readonly number[]} tops where each response starts, in scroll coordinates, any order
 * @param {number} scrollTop the transcript's scroll position now
 * @param {number} maxScrollTop its scroll position at the bottom (`scrollHeight - clientHeight`)
 * @param {'previous' | 'next'} direction
 * @param {number} [slack]
 * @returns {number}
 */
export function responseTarget(tops, scrollTop, maxScrollTop, direction, slack = RESPONSE_SLACK_PX) {
  const max = Math.max(0, maxScrollTop);
  if (direction === 'previous') {
    const above = tops.filter((top) => top < scrollTop - slack);
    return above.length ? Math.min(max, Math.max(0, Math.max(...above))) : 0;
  }
  const below = tops.filter((top) => top > scrollTop + slack);
  return below.length ? Math.min(max, Math.min(...below)) : max;
}
