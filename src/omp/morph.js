/** Turns one text into another a character at a time where they differ by whole words, so a rewrite is seen taking shape in place. */

/** Past this many word pairs the texts are taken as one change: the comparison's table would cost more than the animation is worth. */
const MAX_CELLS = 4_000_000;

/** @typedef {{ from: string, to: string }} Segment */

/**
 * The texts on the way from `from` to `to`: `at(0)` is `from`, `at(steps)` is `to`, and each step
 * erases or types one character, left to right.
 * @param {string} from @param {string} to
 */
export function morph(from, to) {
  const segments = changes(words(from), words(to));
  const steps = segments.reduce((sum, s) => (s.from === s.to ? sum : sum + s.from.length + s.to.length), 0);
  return {
    steps,
    /** @param {number} step */
    at(step) {
      let left = Math.max(0, Math.min(step, steps));
      let text = '';
      for (const s of segments) {
        if (s.from === s.to) {
          text += s.from;
          continue;
        }
        const cost = s.from.length + s.to.length;
        if (left >= cost) text += s.to;
        else if (left < s.from.length) text += s.from.slice(0, s.from.length - left);
        else text += s.to.slice(0, left - s.from.length);
        left = Math.max(0, left - cost);
      }
      return text;
    },
  };
}

/** @param {string} text */
const words = (text) => text.match(/\s+|\S+/g) ?? [];

/**
 * Unchanged runs (`from === to`) and changed ones, in order.
 * @param {string[]} a @param {string[]} b @returns {Segment[]}
 */
function changes(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  /** @type {Segment[]} */
  const segments = [];
  const same = (/** @type {string} */ text) => {
    const last = segments.at(-1);
    if (last && last.from === last.to) last.from = last.to += text;
    else if (text) segments.push({ from: text, to: text });
  };
  let removed = '';
  let added = '';
  const flush = () => {
    if (removed || added) segments.push({ from: removed, to: added });
    removed = added = '';
  };
  same(a.slice(0, start).join(''));
  const n = x.length;
  const m = y.length;
  if (n * m > MAX_CELLS) {
    removed = x.join('');
    added = y.join('');
  } else {
    // longest[i * (m + 1) + j]: the most words x[i..] and y[j..] share in order.
    const longest = new Uint16Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        longest[i * (m + 1) + j] = x[i] === y[j] ? longest[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(longest[(i + 1) * (m + 1) + j], longest[i * (m + 1) + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) {
        flush();
        same(x[i]);
        i++;
        j++;
      } else if (j >= m || (i < n && longest[(i + 1) * (m + 1) + j] >= longest[i * (m + 1) + j + 1])) removed += x[i++];
      else added += y[j++];
    }
  }
  flush();
  same(b.slice(b.length - end).join(''));
  return segments;
}
