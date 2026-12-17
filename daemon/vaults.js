/**
 * Obsidian vaults, for the wiki links (`[[note]]`) in agents' replies and Markdown files: the
 * vault a folder is in, and the file a link names there, found as Obsidian finds it.
 */
import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';

/** The vault folder `dir` (absolute) is in, or null. @param {string} dir @returns {Promise<string | null>} */
async function vaultOf(dir) {
  for (let at = dir; ; at = dirname(at)) {
    if ((await stat(join(at, '.obsidian')).catch(() => null))?.isDirectory()) return at;
    if (dirname(at) === at) return null;
  }
}

/**
 * Obsidian's resolution order: note's folder, vault top, then shortest path ending in it; case-insensitive.
 * @param {readonly string[]} files @param {string} target @param {string} from @returns {string | null}
 */
export function pickWikiTarget(files, target, from) {
  const wanted = target.replace(/^\/+/, '').toLowerCase();
  const names = [`${wanted}.md`, wanted];
  const lower = files.map((file) => file.toLowerCase());
  for (const path of [...names.map((name) => posix.join(from.toLowerCase(), name)), ...names]) {
    const at = lower.indexOf(path);
    if (at !== -1) return files[at];
  }
  const ends = files.filter((_, i) => names.some((name) => lower[i].endsWith(`/${name}`)));
  return ends.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))[0] ?? null;
}

/**
 * Absolute file in the vault outside hidden folders, or null; `..` escaping the vault is refused.
 * Requires on-disk case to match, since case-insensitive file systems would otherwise show the wrong name.
 * @param {string} vault @param {string} path @returns {Promise<string | null>}
 */
async function fileIn(vault, path) {
  const at = resolve(vault, path);
  const inside = relative(vault, at);
  if (!inside || isAbsolute(inside) || inside.split(sep).some((part) => part.startsWith('.'))) return null;
  if (!(await stat(at).catch(() => null))?.isFile()) return null;
  const [realVault, real] = await Promise.all([realpath(vault), realpath(at)]).catch(() => ['', '']);
  return realVault && relative(realVault, real) === inside ? at : null;
}

/**
 * Tries the likely paths directly before listing the whole vault.
 * @param {string} target @param {string} from
 * @returns {Promise<{ vault: string | null, path: string | null }>}
 */
export async function findWikiTarget(target, from) {
  const vault = await vaultOf(from);
  if (!vault) return { vault: null, path: null };
  const folder = relative(vault, from).split(sep).join('/');
  const wanted = target.replace(/^\/+/, '');
  const names = [`${wanted}.md`, wanted];
  for (const path of [...names.map((name) => posix.join(folder, name)), ...names]) {
    const found = await fileIn(vault, path);
    if (found) return { vault, path: found };
  }
  const files = await Array.fromAsync(new Bun.Glob('**/*').scan({ cwd: vault, onlyFiles: true })).catch(() => []);
  const found = pickWikiTarget(files.map((file) => file.split(sep).join('/')), target, folder);
  return { vault, path: found && resolve(vault, found) };
}
