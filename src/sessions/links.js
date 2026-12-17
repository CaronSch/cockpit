/** Which agent windows show which conversations. */
import { listLeaves } from '../layout/grid-model.js';
import { conversationKey } from './running.js';
/** @import { Leaf, Tree } from '../layout/grid-model.js' */
/** @import { ScreenWindows } from '../widgets/registry.js' */

/**
 * @typedef {{ windows: Map<string, string[]>, current: string | null, pointed: string | null, }} SessionLinks
 */

/** @param {unknown} v */
const str = (v) => (typeof v === 'string' && v ? v : null);

/** @param {Leaf | undefined} leaf */
const shownBy = (leaf) => (leaf?.widget === 'omp' ? conversationKey({ sessionFile: str(leaf.params?.sessionFile), session: str(leaf.params?.session) }) : null);

/** @param {ScreenWindows} screen @returns {SessionLinks} */
export function sessionLinks(screen) {
  /** @type {Map<string, string[]>} */
  const windows = new Map();
  for (const leaf of screen.windows) {
    const key = shownBy(leaf);
    if (key) windows.set(key, [...(windows.get(key) ?? []), leaf.id]);
  }
  /** @param {string | null | undefined} id */
  const shownIn = (id) => shownBy(screen.windows.find((leaf) => leaf.id === id));
  return { windows, current: shownIn(screen.used.omp), pointed: shownIn(screen.pointed) };
}

/** @param {Tree} tree @returns {Set<string>} */
export const conversationsIn = (tree) => new Set(listLeaves(tree).flatMap((leaf) => shownBy(leaf) ?? []));
