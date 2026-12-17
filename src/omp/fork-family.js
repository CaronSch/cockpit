/** Reads the daemon's fork registry (daemon/forks.js. */
/** @import { Forks } from '../../daemon/forks.js' */

/** @param {Forks} forks @param {string | null} id @returns {{ parent: string | null, children: string[] }} */
export function relatives(forks, id) {
  if (id === null) return { parent: null, children: [] };
  return { parent: Object.hasOwn(forks, id) ? forks[id].parent : null, children: Object.keys(forks).filter((child) => forks[child].parent === id) };
}

/** @param {Forks} forks @param {string | null} id */
export function familyOf(forks, id) {
  if (id === null || (!Object.hasOwn(forks, id) && !Object.values(forks).some((link) => link.parent === id))) return null;
  const seen = new Set([id]);
  let root = id;
  while (Object.hasOwn(forks, root) && !seen.has(forks[root].parent)) {
    root = forks[root].parent;
    seen.add(root);
  }
  return root;
}
