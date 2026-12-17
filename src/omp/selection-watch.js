/** One `selectionchange` listener for every agent window. */

/** @type {Map<() => void, { within: Node, held: boolean }>} */
const watchers = new Map();

function dispatch() {
  const sel = document.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
  for (const [handler, watch] of watchers) {
    const holds = range !== null && range.intersectsNode(watch.within);
    if (holds || watch.held) handler();
    watch.held = holds;
  }
}

/** @param {Node} within @param {() => void} handler @returns {() => void} */
export function onSelectionIn(within, handler) {
  if (watchers.size === 0) document.addEventListener('selectionchange', dispatch);
  watchers.set(handler, { within, held: false });
  return () => {
    watchers.delete(handler);
    if (watchers.size === 0) document.removeEventListener('selectionchange', dispatch);
  };
}
