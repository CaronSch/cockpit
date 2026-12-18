/** Rewinding an omp conversation to one of the user's prompts, as omp's `/branch` does. */
/** @import { Item } from './transcript.js' */

/** @typedef {{ text: string, fromEnd: number, setAside: number }} RewindPoint */

/** @param {readonly Item[]} items @param {string} key @returns {RewindPoint | null} */
export function rewindPoint(items, key) {
  const users = items.filter((i) => i.kind === 'user');
  const at = users.findIndex((i) => i.key === key);
  const item = users[at];
  if (!item || item.byAgent) return null;
  return { text: item.text, fromEnd: users.length - 1 - at, setAside: users.slice(at).filter((i) => !i.byAgent).length };
}

/** @param {readonly Item[]} items @param {RewindPoint} point @returns {string | null} */
export function pointKey(items, point) {
  const users = items.filter((i) => i.kind === 'user');
  const item = users[users.length - 1 - point.fromEnd];
  return item?.kind === 'user' && !item.byAgent && item.text.trim() === point.text.trim() ? item.key : null;
}

/**
 * @param {ReadonlyArray<{ entryId: string, text: string }>} listed
 * @param {RewindPoint} point
 * @returns {string | null}
 */
export function branchEntry(listed, point) {
  const entry = listed[listed.length - 1 - point.fromEnd];
  return entry && entry.text.trim() === point.text.trim() ? entry.entryId : null;
}
