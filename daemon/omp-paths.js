/**
 * Paths as omp's file tools take them, for the guards that judge an agent's calls before omp makes them (research/gatherer-guard.js, ask-guard.js).
 * omp splits a path into a list, expands globs, and reaches web/internal URLs (`agent://`, `:conflict://3`) with no call of its own to judge, so only one full path passes.
 */
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';

/** What makes omp read a path as a list or a glob, or rewrite it. */
const PATH_LIST = /[\s;,"'\\*?[\]{}]/;

/**
 * Whether `path` names one file or folder in `root`, written in full with no internal URL; judged as written, not through links.
 * @param {string} path @param {string} root @param {{ orRoot?: boolean }} [options]
 */
export function writtenIn(path, root, { orRoot = false } = {}) {
  if (!/^~?\//.test(path) || PATH_LIST.test(path) || path.includes('://')) return false;
  const from = relative(root, resolve(path.replace(/^~/, homedir())));
  return (orRoot || from !== '') && from !== '..' && !from.startsWith('../') && !isAbsolute(from);
}
