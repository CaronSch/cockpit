/** Reads the daemon's fork registry (daemon/forks.js). */
/** @import { Forks } from '../../daemon/forks.js' */

/** @param {Forks} forks @param {string | null} id @returns {{ parent: string | null, children: string[] }} */
export function relatives(forks, id) {
  if (id === null) return { parent: null, children: [] };
  return { parent: Object.hasOwn(forks, id) ? forks[id].parent : null, children: Object.keys(forks).filter((child) => forks[child].parent === id) };
}

/** A conversation's own entry in `kept`, else that of the nearest conversation it was forked from. @template T @param {Forks} forks @param {Readonly<Record<string, T>>} kept @param {string} id @returns {T | undefined} */
export function inherited(forks, kept, id) {
  for (let at = /** @type {string | undefined} */ (id); at !== undefined; at = forks[at]?.parent) if (Object.hasOwn(kept, at)) return kept[at];
  return undefined;
}
