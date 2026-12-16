/** Moving a backup to another home or checkout: translate project keys, journal headers and
 * structured references, never a message, recorded tool result or note. Source roots are only
 * string prefixes. The install paths always come from the local catalog, not this mapping.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { BackupRefused, holdsBackupFiles } from './backup-files.js';
import { MIN_INFLATED, MAX_RATIO } from './backup-archive.js';
/** @import { Manifest, Entry } from './backup-archive.js' */
/** @import { BackupRoots } from './backup-files.js' */

/** @param {string} value @param {string} root */
const under = (value, root) => value === root || value.startsWith(root + '/');
/** @param {string} path */
const claudeKey = path => path.replace(/[^a-zA-Z0-9]/g, '-');
/** @param {string} path */
const ompKey = path => `--${path.slice(1).replace(/[/:\\]/g, '-')}--`;
/** @param {string} path @param {string} home */
const journalKey = (path, home) => under(path, home) ? path.slice(home.length).replace(/[/:\\]/g, '-') || '-' : ompKey(path);

/** The session header follows a short, optional title. Read only the head of each journal.
 * omp writes the header first and its `cwd` absolute; a conversation's journal that does not is
 * refused, as Cockpit wakes the agent where any later header, or `~/…`, says, unchecked.
 * @param {string} file @param {Entry} entry */
async function journal(file, entry) {
  if (!['sessions', 'archive'].includes(entry.group) || !/\.jsonl(?:\.gz)?$/.test(entry.path)) return null;
  let head = '';
  if (entry.path.endsWith('.gz')) {
    const source = createReadStream(file);
    try {
      for await (const chunk of source.pipe(createGunzip()).setEncoding('utf8')) {
        head += chunk;
        if (head.length >= 65536 || head.indexOf('\n', head.indexOf('\n') + 1) >= 0) break;
      }
    } finally {
      source.destroy();
    }
  } else head = await Bun.file(file).slice(0, 65536).text();
  for (const line of head.split('\n', 2)) {
    let header;
    try { header = JSON.parse(line); } catch { continue; }
    if (header?.type !== 'session') continue;
    if (typeof header.cwd !== 'string' || !isAbsolute(header.cwd)) throw new BackupRefused(`${entry.path} names no absolute working directory.`);
    return { header, start: Buffer.byteLength(head.slice(0, head.indexOf(line))), bytes: Buffer.byteLength(line) };
  }
  // Subagents' journals and omp's change log are never woken.
  if (entry.path.split('/').length === (entry.group === 'sessions' ? 3 : 5)) throw new BackupRefused(`${entry.path} does not open with omp’s session header.`);
  return null;
}

/** @param {string} dir @param {Manifest} m @param {BackupRoots} roots @param {Record<string,string>} remap @param {AbortSignal} [signal] */
export async function relocation(dir, m, roots, remap, signal) {
  const prefixes = new Map(Object.entries(roots).map(([key, to]) => [m.roots[/** @type {keyof BackupRoots} */ (key)], to]));
  for (let [from, to] of Object.entries(remap)) {
    if (typeof to !== 'string' || !isAbsolute(from) || !(isAbsolute(to) || to.startsWith('~/')) || to.includes('\0')) throw new BackupRefused('Use absolute project paths.');
    prefixes.set(resolve(from), to.startsWith('~/') ? resolve(roots.home, to.slice(2)) : resolve(to));
  }
  const sorted = [...prefixes].sort(([a], [b]) => b.length - a.length);
  /** @param {string} path */
  const map = path => {
    for (const [from, to] of sorted) if (under(path, from)) return to + path.slice(from.length);
    return path;
  };
  /** @type {Map<number, NonNullable<Awaited<ReturnType<typeof journal>>>>} */
  const journals = new Map();
  const paths = new Set([m.roots.home, ...Object.keys(remap).map(path => resolve(path))]);
  for (const [i, entry] of m.files.entries()) {
    const info = await journal(join(dir, String(i)), entry);
    if (!info) continue;
    journals.set(i, info);
    paths.add(info.header.cwd);
  }
  const projects = [];
  const keys = new Map();
  for (const from of paths) {
    const to = map(from);
    projects.push({ from, to, exists: await stat(to).then(s => s.isDirectory(), () => false) });
    if (from === to) continue;
    keys.set(claudeKey(from), claudeKey(to));
    keys.set(ompKey(from), ompKey(to));
    const old = journalKey(from, m.roots.home);
    const next = journalKey(to, roots.home);
    keys.set(old, next);
    for (const root of ['sessions', 'state', 'agent']) {
      const suffix = root === 'sessions' ? '' : '/archive/sessions';
      sorted.unshift([`${m.roots[/** @type {keyof BackupRoots} */ (root)]}${suffix}/${old}`, `${roots[/** @type {keyof BackupRoots} */ (root)]}${suffix}/${next}`]);
    }
  }
  for (const [i, { header }] of journals) {
    if (holdsBackupFiles(roots, map(header.cwd))) throw new BackupRefused(`Cockpit will not restore this backup: ${m.files[i].path} works in a folder of Cockpit’s or omp’s own files, which a backup can fill.`);
  }
  /** @param {Entry} entry */
  function target({path, group}) {
    const parts = path.split('/');
    const index = group === 'sessions' ? 1 : group === 'archive' ? 3 : group === 'memories' ? 2 : -1;
    if (index < 0 || !parts[index]) return path;
    const key = parts[index];
    if (keys.has(key)) parts[index] = keys.get(key);
    else if (group === 'memories') {
      // A memory can outlive every journal of its project. Cockpit's own store keys projects as Claude Code does.
      for (const [from, to] of sorted) {
        const encode = parts[0] === 'agent' ? (/** @type {string} */ s) => ompKey(s).slice(0, -2) : claudeKey;
        const prefix = encode(from);
        if (key.startsWith(prefix + '-')) {
          parts[index] = encode(to) + key.slice(prefix.length);
          break;
        }
      }
    }
    return parts.join('/');
  }

  /** @param {any} value untrusted JSON @param {string} [key] @returns {any} */
  function rewrite(value, key = '') {
    if (typeof value === 'string' && ['cwd', 'path', 'file', 'sessionFile', 'parentSession', 'parentFile', 'parentCwd', 'subagent', 'directory', 'dir', 'scanned', 'mainChat', 'project', 'where'].includes(key)) return map(value);
    if (Array.isArray(value)) return value.map(v => rewrite(v, key));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [map(k), rewrite(v, k)]));
  }

  /** @param {number} i @param {string} file */
  async function relocateJournal(i, file) {
    const info = journals.get(i);
    if (!info) return file;
    const { header, start, bytes } = info;
    const updated = rewrite(header);
    if (updated.cwd === header.cwd && updated.parentSession === header.parentSession) return file;
    const out = join(dir, `journal-${i}`);
    // A compressed journal inflates to a few times its size; a crafted one, to terabytes.
    const limit = Math.max(MIN_INFLATED, m.files[i].size * MAX_RATIO);
    /** @param {AsyncIterable<Buffer>} chunks */
    async function* replaceHeader(chunks) {
      let offset = 0;
      for await (const chunk of chunks) {
        if (offset + chunk.length > limit) throw new BackupRefused(`${m.files[i].path} unpacks to far more than its size allows.`);
        if (offset < start) yield chunk.subarray(0, start - offset);
        if (offset <= start && offset + chunk.length > start) yield Buffer.from(JSON.stringify(updated));
        if (offset + chunk.length > start + bytes) yield chunk.subarray(Math.max(0, start + bytes - offset));
        offset += chunk.length;
      }
    }
    // Truncate on every preview: the new directory name can be shorter than the old one.
    const source = createReadStream(file);
    const dest = createWriteStream(out);
    if (m.files[i].path.endsWith('.gz')) await pipeline(source, createGunzip(), replaceHeader, createGzip(), dest, { signal });
    else await pipeline(source, replaceHeader, dest, { signal });
    return out;
  }
  return { target, projects, map, relocateJournal, rewrite };
}
