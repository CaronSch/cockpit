/** The daemon's clock for event and unread-mark stamps: Date.now, but strictly increasing within one millisecond. */
let last = 0;

/** @returns {number} */
export function daemonNow() {
  last = Math.max(Date.now(), last + 1);
  return last;
}
