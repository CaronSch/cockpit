/**
 * Obsidian vaults, for the wiki links (`[[note]]`) in agents' replies and Markdown files: the
 * vault a folder is in, and the file a link names there, found as Obsidian finds it.
 *
 * A folder is in a vault when it, or a folder above it, holds Obsidian's `.obsidian/` folder, so a
 * note links within its own vault; a link from text in no vault (a conversation in a repository)
 * names nothing. Vaults are only read here: the note a link names opens in a file window, as any
 * text file does (files.js).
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
 * The file `target` names among a vault's `files` (paths from its top, `/` between folders), from
 * a note in folder `from` (from the top too, '' for the top), as Obsidian finds it: a Markdown note
 * unless the target names a file with its extension, whatever the case; first a path from the
 * note's folder, then from the vault's top, then any file whose path ends in it, the shortest
 * first. Null when no file is.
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
 * The file at `path` from `vault`'s top (`/` between folders), absolute, when it is a file in the
 * vault outside its hidden folders, named in the case it has on disk (a file system that ignores
 * case would find `plan.md` for `Plan.md`, and the window would show the wrong name); else null.
 * A `..` that leaves the vault names nothing.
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
 * The file wiki link `target` names, from text in folder `from` (absolute), in the vault `from` is
 * in. `vault` is null when `from` is in none, `path` (absolute) when the vault has the file.
 * The paths pickWikiTarget tries first are looked at directly, in its order, so a link to a note
 * where it is written reads no folder; only when none is a file is the whole vault listed for it
 * (a name in another case, or a note elsewhere in the vault). Hidden folders (`.obsidian`,
 * `.trash`) are not looked in, as Obsidian does not.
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
