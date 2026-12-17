/** The directories an agent window's setup screen offers to start in. */

const RECENT_DIRS = 5;

/** @param {string} dir */
const withoutSlash = (dir) => dir.replace(/(?<=.)\/+$/, '');

/**
 * @param {readonly { cwd: string | null, modifiedAt: number }[]} conversations
 * @param {number} [limit]
 * @returns {string[]}
 */
export function recentDirs(conversations, limit = RECENT_DIRS) {
  const dirs = new Set(
    conversations
      .filter((c) => c.cwd)
      .sort((a, b) => b.modifiedAt - a.modifiedAt)
      .map((c) => withoutSlash(c.cwd ?? '')),
  );
  return [...dirs].slice(0, limit);
}
