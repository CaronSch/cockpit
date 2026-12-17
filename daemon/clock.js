/**
 * The daemon's clock for event and unread-mark stamps: Date.now, but strictly increasing so any two stamps are ordered even within one millisecond.
 */
let last = 0;

/** @returns {number} */
export function daemonNow() {
  last = Math.max(Date.now(), last + 1);
  return last;
}
