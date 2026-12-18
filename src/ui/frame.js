/** One animation frame for every window that draws. */

/** @type {Set<() => void>} */
const draws = new Set();
/** @type {Set<() => (void | (() => void))>} */
const reads = new Set();
let requested = 0;
let drawing = false;

function run() {
  requested = 0;
  drawing = true;
  for (const fn of take(draws)) guarded(fn);
  drawing = false;
  const writes = take(reads).map((read) => guarded(read));
  for (const write of writes) if (typeof write === 'function') guarded(write);
}

/** @template T @param {Set<T>} set */
function take(set) {
  const all = [...set];
  set.clear();
  return all;
}

/** @template T @param {() => T} fn @returns {T | undefined} */
function guarded(fn) {
  try {
    return fn();
  } catch (err) {
    reportError(err);
    return undefined;
  }
}

/** @param {() => void} fn */
export function draw(fn) {
  draws.add(fn);
  requested ||= requestAnimationFrame(run);
}

/** @param {() => (void | (() => void))} read */
export function measure(read) {
  reads.add(read);
  if (!drawing) requested ||= requestAnimationFrame(run);
}

/** @param {() => void} fn */
export function cancel(fn) {
  draws.delete(fn);
  reads.delete(fn);
}
