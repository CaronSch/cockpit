/**
 * Paths as omp's file tools take them, for the guards that judge an agent's calls before omp
 * makes them (research/gatherer-guard.js, ask-guard.js). omp's `read`, `grep` and `glob` take one
 * path as a list (`a;b`, `a,b`, `a b`), drop quotes and a leading `@` or `:`, expand globs, read
 * `www.…` and `https:/…` as web addresses, and reach internal URLs (`agent://`, `xd://`, and a
 * path ending `:conflict://3`), each part with no call of its own to judge: so a guard lets
 * through only one file or folder written in full (`/…` or `~/…`), with none of that in it.
 * Paths are judged as written (`~` and `..` resolved), not through links: the agents these guards
 * keep in can make none.
 */
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';

/** What makes omp read a path as a list or a glob, or rewrite it: white space, `;`, `,`, quotes, a backslash, glob syntax. */
const PATH_LIST = /[\s;,"'\\*?[\]{}]/;

/**
 * Whether `path` names one file or folder in folder `root`, written in full and with no internal
 * URL after it; `orRoot`: `root` itself counts too.
 * @param {string} path @param {string} root @param {{ orRoot?: boolean }} [options]
 */
export function writtenIn(path, root, { orRoot = false } = {}) {
  if (!/^~?\//.test(path) || PATH_LIST.test(path) || path.includes('://')) return false;
  const from = relative(root, resolve(path.replace(/^~/, homedir())));
  return (orRoot || from !== '') && from !== '..' && !from.startsWith('../') && !isAbsolute(from);
}
