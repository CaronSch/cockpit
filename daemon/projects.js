/**
 * The project a directory belongs to, so the worktrees of one repository share their settings (connectors.js).
 * A git repository's main checkout, or the directory itself outside git or once it is gone.
 */
import { basename, dirname, resolve } from 'node:path';

const GIT = ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'];

/** @type {Map<string, string>} */
const known = new Map();

/** @param {string} dir @param {string} answer */
function projectFrom(dir, answer) {
  const common = answer.trim();
  // A main checkout's `.git`, or a worktree's pointing at it; a bare repository is its own.
  const project = !common ? dir : basename(common) === '.git' ? dirname(common) : common;
  known.set(dir, project);
  return project;
}

/**
 * Synchronous, for an omp being launched.
 * @param {string} dir
 */
export function projectOfSync(dir) {
  const at = resolve(dir);
  const cached = known.get(at);
  if (cached !== undefined) return cached;
  try {
    const proc = Bun.spawnSync(GIT, { cwd: at, stdout: 'pipe', stderr: 'ignore' });
    return projectFrom(at, proc.success ? proc.stdout.toString() : '');
  } catch {
    return projectFrom(at, ''); // gone
  }
}

/**
 * @param {string} dir
 */
export async function projectOf(dir) {
  const at = resolve(dir);
  const cached = known.get(at);
  if (cached !== undefined) return cached;
  try {
    const proc = Bun.spawn(GIT, { cwd: at, stdout: 'pipe', stderr: 'ignore' });
    const [answer, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return projectFrom(at, code === 0 ? answer : '');
  } catch {
    return projectFrom(at, '');
  }
}

/**
 * A project's folder name as Claude Code names it (non-alphanumerics made `-`).
 * @param {string} path
 */
export const claudeKey = (path) => path.replace(/[^a-zA-Z0-9]/g, '-');
