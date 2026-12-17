/** Paths as omp's file tools take them, for the guards that judge an agent's calls before omp makes them. */
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';

// omp reads paths with these as a list or glob, or rewrites them.
const PATH_LIST = /[\s;,"'\\*?[\]{}]/;

/**
 * Judged as written, not through links: omp reaches internal URLs with no call of its own to judge.
 * @param {string} path @param {string} root @param {{ orRoot?: boolean }} [options]
 */
export function writtenIn(path, root, { orRoot = false } = {}) {
  if (!/^~?\//.test(path) || PATH_LIST.test(path) || path.includes('://')) return false;
  const from = relative(root, resolve(path.replace(/^~/, homedir())));
  return (orRoot || from !== '') && from !== '..' && !from.startsWith('../') && !isAbsolute(from);
}
