/** The arithmetic of an agent pane's previous/next response buttons (⌘↑ / ⌘↓), kept apart from the DOM. */

const RESPONSE_SLACK_PX = 4;

/**
 * @param {readonly number[]} tops
 * @param {number} scrollTop
 * @param {number} maxScrollTop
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
