/** Portable backups: a gzip tarball encrypted by age, with its checksums and original roots inside.
 * The first member is one JSON line. tar only ever writes to stdout when reading an archive:
 * no member name, link, permissions or device from an upload reaches the filesystem. Split that
 * stream by the sizes in the manifest, checking each digest, into a private numbered staging area.
 */
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, rm, statfs, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { Encrypter, Decrypter } from 'age-encryption';
import { BackupRefused, GROUPS, destination, checkBlobs, inventory } from './backup-files.js';
/** @import { BackupFile, BackupRoots } from './backup-files.js' */
/** @typedef {Omit<BackupFile, 'file'> & {sha256:string}} Entry */
/** @typedef {{format:number,created:string,version:string,roots:BackupRoots,groups:string[],warnings:string[],files:Entry[]}} Manifest */
// Backups are mostly journals, which gzip to a third or a seventh of their size; a lone file of
// repetitive tool output can shrink 200 times, a crafted gzip member 1000 times. A backup's
// declared contents never near 50 times its file, nor a compressed journal 50 times its size.
export const MAX_RATIO = 50;
export const MIN_INFLATED = 64 * 1024 * 1024;
// Inspecting leaves this much free for everything else, or a tenth of a small disk.
const RESERVE = 5 * 1024 ** 3;

const MAX_MANIFEST = 64 * 1024 * 1024;

/** @param {unknown} value @returns {Record<string,string>} */
export function preferences(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([k,v]) => !k.startsWith('cockpit.') || k.startsWith('cockpit.backup.') || typeof v !== 'string')) throw new BackupRefused('Invalid browser preferences.');
  return /** @type {Record<string,string>} */ (value);
}

/** @param {unknown} ids @param {string[]} [available] */
export function selected(ids, available = GROUPS.map(g => g.id)) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !available.includes(id))) throw new BackupRefused('Select at least one valid backup category.');
  const set = new Set(/** @type {string[]} */ (ids));
  if ((set.has('sessions') || set.has('archive')) && available.includes('blobs')) set.add('blobs');
  return set;
}

/** @param {string} file */
export async function digest(file) {
  const hash = new Bun.CryptoHasher('sha256');
  for await (const chunk of Bun.file(file).stream()) hash.update(chunk);
  return hash.digest('hex');
}

/** @param {string} from @param {string} to */
export async function clone(from, to) {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  await copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
}

/** @param {string} file @param {{size:number,mtime:number}} expected */
export async function unchanged(file, expected) {
  const s = await lstat(file);
  if (!s.isFile() || s.size !== expected.size || s.mtimeMs !== expected.mtime) throw new BackupRefused(`${file} changed. Refresh the preview when writes have finished.`);
}

/** @param {string[]} args @param {string} cwd @param {AbortSignal} [signal] */
function tar(args, cwd, signal) {
  return Bun.spawn(['/usr/bin/tar', ...args], { cwd, env: { PATH: '/usr/bin:/bin', COPYFILE_DISABLE: '1', LC_ALL: 'C' }, stdout: 'pipe', stderr: 'ignore', stdin: 'ignore', signal });
}

/** @param {string} dir @param {BackupRoots} roots @param {string} version @param {Set<string>} include @param {Record<string,string>} browser @param {string} passphrase */
export async function pack(dir, roots, version, include, browser, passphrase) {
  const copy = join(dir, 'snapshot');
  await mkdir(copy, { mode: 0o700 });
  try {
    const { files, warnings } = await inventory(roots);
    const sources = files.filter(f => include.has(f.group));
    // Clone first, before the slow hashing/compression pass. Verify the set and revisions
    // again so an archive/rewind mid-copy cannot lose a journal between two locations.
    for (const f of sources) await clone(f.file, join(copy, f.path));
    const after = new Map((await inventory(roots)).files.filter(f => include.has(f.group)).map(f => [f.path, f]));
    if (after.size !== sources.length || sources.some(f => after.get(f.path)?.mtime !== f.mtime || after.get(f.path)?.size !== f.size)) {
      throw new BackupRefused('Files changed during the snapshot. Retry when agents have finished writing.');
    }
    const snapshot = sources.map(f => ({ ...f, file: join(copy, f.path) }));
    if (include.has('browser')) {
      const file = join(copy, 'browser.json');
      await writeFile(file, JSON.stringify(browser), { mode: 0o600 });
      snapshot.push({ path: 'browser.json', file, group: 'browser', size: Bun.file(file).size, mtime: Date.now(), mode: 0o600 });
    }
    warnings.push(...await checkBlobs(snapshot));
    /** @type {Manifest} */
    const manifest = { format: 1, version, created: new Date().toISOString(), roots, groups: [...include], warnings, files: [] };
    for (const { file, ...entry } of snapshot) manifest.files.push({ ...entry, sha256: await digest(file) });
    await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest) + '\n', { mode: 0o600 });
    if (Bun.file(join(copy, 'manifest.json')).size > MAX_MANIFEST) throw new BackupRefused('Backup manifest exceeds 64 MiB. Select fewer categories.');
    await writeFile(join(dir, 'members'), ['manifest.json', ...snapshot.map(f => f.path), ''].join('\0'));
    const archive = tar(['-czf', '-', '--null', '-T', '../members'], copy);
    try {
      const age = new Encrypter();
      age.setPassphrase(passphrase);
      const encrypted = await age.encrypt(archive.stdout);
      const bytes = await Bun.write(join(dir, 'backup.age'), new Response(encrypted));
      if (await archive.exited !== 0) throw new Error('Could not create the tar archive.');
      const { created, groups } = manifest;
      const filename = `cockpit-${created.replaceAll(':', '-')}.tar.gz.age`;
      return { warnings, record: { created, version, groups, filename, bytes } };
    } finally {
      archive.kill();
    }
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

/** @param {any} m untrusted JSON @param {BackupRoots} roots @returns {Manifest} */
function validate(m, roots) {
  if (m?.format !== 1 || !Array.isArray(m.files) || !Array.isArray(m.warnings) || !m.warnings.every((/** @type {unknown} */ w) => typeof w === 'string') ||
      typeof m.created !== 'string' || !Number.isFinite(Date.parse(m.created)) || typeof m.version !== 'string' ||
      Object.keys(roots).some(k => typeof m.roots?.[k] !== 'string' || !isAbsolute(m.roots[k]))) throw new BackupRefused('Unsupported or invalid Cockpit backup.');
  const included = selected(m.groups);
  if (included.size !== m.groups.length || (included.has('blobs') && !m.groups.includes('blobs'))) throw new BackupRefused('Inconsistent backup categories.');
  const seen = new Set();
  for (const f of m.files) {
    const group = f.path === 'browser.json' ? 'browser' : destination(roots, f.path).group;
    if (seen.has(f.path) || group !== f.group || !included.has(group) || !Number.isSafeInteger(f.size) || f.size < 0 || !Number.isFinite(f.mtime) ||
        !Number.isInteger(f.mode) || !/^[a-f0-9]{64}$/.test(f.sha256)) throw new BackupRefused('Invalid backup entry.');
    seen.add(f.path);
  }
  if (seen.has('browser.json') !== included.has('browser')) throw new BackupRefused('Missing browser data.');
  return m;
}

/** @param {string} dir @param {BackupRoots} roots @param {string} passphrase @param {AbortSignal} [signal] */
export async function unpack(dir, roots, passphrase, signal) {
  const packed = join(dir, 'archive.tar.gz');
  const age = new Decrypter();
  age.addPassphrase(passphrase);
  // Finish authentication (including the final chunk) before handing any bytes to tar.
  try {
    const decrypted = await age.decrypt(Bun.file(join(dir, 'backup.age')).stream());
    await Bun.write(packed, new Response(decrypted));
  } catch {
    await rm(packed, {force:true});
    throw new BackupRefused('Could not decrypt the backup. Check the passphrase, file integrity and free disk space.');
  }
  const archive = tar(['-xOzf', 'archive.tar.gz'], dir, signal);
  const reader = archive.stdout.getReader();
  /** @type {Uint8Array} */
  let chunk = new Uint8Array();
  async function more() {
    if (chunk.length) return true;
    const next = await reader.read();
    if (next.done) return false;
    chunk = next.value;
    return true;
  }
  try {
    const line = [];
    let size = 0;
    while (await more()) {
      const end = chunk.indexOf(10);
      const part = end < 0 ? chunk : chunk.subarray(0, end);
      if ((size += part.length) > MAX_MANIFEST) throw new BackupRefused('Backup manifest exceeds 64 MiB.');
      line.push(part);
      chunk = chunk.subarray(part.length + 1);
      if (end >= 0) break;
    }
    signal?.throwIfAborted();
    const manifest = validate(JSON.parse(Buffer.concat(line).toString()), roots);
    const declared = manifest.files.reduce((n, f) => n + f.size, 0);
    if (declared > Math.max(MIN_INFLATED, Bun.file(join(dir, 'backup.age')).size * MAX_RATIO)) throw new BackupRefused('The backup claims far more data than its file can hold.');
    const space = await statfs(dir);
    const reserve = Math.min(RESERVE, space.blocks * space.bsize / 10);
    if (declared + reserve > space.bavail * space.bsize) throw new BackupRefused('Not enough free space to inspect the backup.');
    for (const [i, f] of manifest.files.entries()) {
      signal?.throwIfAborted();
      const hash = new Bun.CryptoHasher('sha256');
      const sink = Bun.file(join(dir, String(i))).writer();
      try {
        let left = f.size;
        while (left > 0) {
          if (!await more()) throw new BackupRefused(`Truncated backup at ${f.path}.`);
          const part = chunk.subarray(0, left);
          hash.update(part);
          sink.write(part);
          chunk = chunk.subarray(part.length);
          left -= part.length;
        }
      } finally {
        await sink.end();
      }
      if (hash.digest('hex') !== f.sha256) throw new BackupRefused(`Checksum mismatch: ${f.path}`);
    }
    if (await more() || await archive.exited !== 0) throw new BackupRefused('Unexpected or damaged archive contents.');
    return manifest;
  } finally {
    archive.kill();
    await rm(packed, { force: true });
  }
}
