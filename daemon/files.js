/**
 * The file window's text files (read and saved, capped) and folder listings for path suggestions.
 * A save names the `rev` (text hash) it was edited from and is refused if the file has moved on since, so an edit never silently undoes someone else's.
 */
import { createHash } from 'node:crypto';
import { readdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isTextPath } from '../src/files/file-refs.js';
/** @import { DirListing, TextFile } from './wire.js' */

const MAX_TEXT_BYTES = 2 * 1024 * 1024;

const MAX_ENTRIES = 5000;

/**
 * Resolves as omp does: `~/` from home, absolute as given, else relative to `base`.
 * @param {string} input @param {string} base
 */
export const resolvePath = (input, base) =>
  resolve(base, input === '~' || input.startsWith('~/') ? homedir() + input.slice(1) : input);

/** @param {string} dir @param {number} [max] @returns {Promise<Omit<DirListing, 'dir'>>} */
export async function listDirectory(dir, max = MAX_ENTRIES) {
  const all = await readdir(dir, { withFileTypes: true });
  all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const entries = await Promise.all(
    all.slice(0, max).map(async (d) => ({
      name: d.name,
      isDir: d.isDirectory() || (d.isSymbolicLink() && Boolean((await stat(join(dir, d.name)).catch(() => null))?.isDirectory())),
    })),
  );
  return { entries, truncated: all.length > max };
}

/** Refusal: not a text file / missing (404), or unsaveable (422). */
export class TextFileRefused extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status = 404) {
    super(message);
    this.status = status;
  }
}

/** @param {string} text */
const revOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * @param {string} path @param {number} [max] @returns {Promise<TextFile>}
 */
export async function readTextFile(path, max = MAX_TEXT_BYTES) {
  if (!isTextPath(path)) throw new TextFileRefused('not a text file the file window shows');
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new TextFileRefused('no such file');
  const text = await Bun.file(path).slice(0, max).text();
  if (text.includes('\u0000')) throw new TextFileRefused('not a text file: it holds binary data');
  // Only whole, exact UTF-8 (no BOM, other encoding, or truncation) round-trips byte for byte on save.
  const editable = info.size <= max && Buffer.byteLength(text) === info.size;
  return { path, text, size: info.size, truncated: info.size > max, editable, modifiedAt: info.mtimeMs, rev: revOf(text) };
}

/** Serialises saves so two cannot both pass the version check. @type {Promise<unknown>} */
let saving = Promise.resolve();

/**
 * Saves in place (keeps permissions and links) if still at version `base`.
 * @param {string} path @param {string} text @param {string} base @param {number} [max]
 * @returns {Promise<{ ok: true, file: TextFile } | { ok: false, current: TextFile }>}
 */
export function writeTextFile(path, text, base, max = MAX_TEXT_BYTES) {
  const result = saving.then(async () => {
    if (text.includes('\u0000')) throw new TextFileRefused('not text: it holds a NUL character', 422);
    const current = await readTextFile(path, max);
    if (!current.editable) throw new TextFileRefused('cannot be saved: it is too large, or not UTF-8 text', 422);
    if (current.rev !== base) return { ok: /** @type {const} */ (false), current };
    if (text !== current.text) await writeFile(path, text);
    return { ok: /** @type {const} */ (true), file: await readTextFile(path, max) };
  });
  saving = result.catch(() => {});
  return result;
}
