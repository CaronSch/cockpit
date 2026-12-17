/** Restoring a verified snapshot: plan against current contents, then install only the approved
 * changes. Retain the old files and browser values privately, including enough information to undo
 * additions. An interrupted install is rolled back before the next daemon opens any state files.
 */
import { chmod, lstat, mkdtemp, rename, rm, rmdir, unlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { BackupRefused, blockedDirectory, destination, existing, holdsBackupFiles, inventory } from './backup-files.js';
import { clone, digest, preferences, selected, unchanged } from './backup-archive.js';
import { relocation } from './backup-paths.js';
/** @import { BackupFile, BackupRoots } from './backup-files.js' */
/** @import { Manifest, Entry } from './backup-archive.js' */
/** @import { BackupPreview } from './backup.js' */
/** @typedef {BackupPreview['changes'][number]} Change */
/** @typedef {{file:string, entry:Entry}} Incoming */
/** @typedef {{change:Change, incoming?:Incoming, current?:BackupFile, merged?:Incoming, related?:Item[]}} Item */
/** @typedef {{path:string, old:boolean}} Undo */
/** @typedef {(file:string, data:unknown) => void} Validate */

/** @param {BackupRoots} roots @param {string} path */
async function safeParent(roots, path) {
  const {file} = destination(roots, path);
  const blocked = await blockedDirectory(roots, dirname(file));
  if (blocked?.info) throw new BackupRefused(`Not a safe directory: ${blocked.path}`);
  return file;
}

/** Never follow a symlink (even a dangling one) or overwrite a non-catalogued file.
 * @param {BackupRoots} roots @param {string} path @param {BackupFile} [current] */
async function safeTarget(roots, path, current) {
  const file = await safeParent(roots, path);
  if (current) await unchanged(file, current);
  else if (await existing(file)) throw new BackupRefused(`Unexpected file at ${file}. Refresh the preview.`);
  return file;
}

/** Rewrite machine-local capabilities and references before comparing files or constructing a merge.
 * @param {string} path @param {any} data */
function pause(path, data) {
  if (path === 'state/settings.json') {
    data.settings.remote = false;
    data.settings.phoneUnlockMinutes = 0;
  }
  if (path === 'state/schedule.json') for (const task of data.tasks) {
    task.paused = true;
    task.error = 'Paused after restore. Set a new time to resume.';
  }
  if (path === 'state/bugbot.json') for (const watch of data.watches) {
    if (watch.status !== 'watching') continue;
    watch.status = 'failed';
    watch.error = 'Stopped after restore.';
  }
}

/** Store files contain many independent records: keep local IDs, add missing IDs. Never field-merge
 * two versions of one record (in particular, never splice together workspace layouts).
 * @param {any} current @param {any} incoming */
function merge(current, incoming) {
  const result = { ...current };
  for (const key of ['tasks', 'runs', 'workspaces', 'watches', 'reports', 'annotations', 'asides', 'pinned', 'mainChat']) {
    if (!Array.isArray(incoming[key])) continue;
    const kept = new Map();
    for (const item of [...current[key] ?? [], ...incoming[key]]) {
      const id = typeof item === 'string' ? item : item.id;
      if (typeof id === 'string' && !kept.has(id)) kept.set(id, item);
    }
    result[key] = [...kept.values()];
  }
  for (const key of ['origins', 'forks', 'unread', 'from', 'recaps', 'reviews']) {
    if (incoming[key] && !Array.isArray(incoming[key])) result[key] = { ...incoming[key], ...current[key] };
  }
  return result;
}

/** The backup path of the same journal moved into or out of Cockpit's archive: omp's
 * `sessions/…` is archived as `state/archive/sessions/…`, an ACP harness's `state/<harness>/sessions/…`
 * as `state/archive/<harness>/…`. @param {string} path */
function otherPlace(path) {
  const active = /^state\/(agy|acp)\/sessions\//.exec(path);
  if (active) return `state/archive/${active[1]}/${path.slice(active[0].length)}`;
  const archived = /^state\/archive\/(agy|acp)\//.exec(path);
  if (archived) return `state/${archived[1]}/sessions/${path.slice(archived[0].length)}`;
  return path.startsWith('sessions/') ? `state/archive/${path}` : path.replace(/^state\/archive\//, '');
}

/** A pad owns its assets. A journal owns its subagents and spills, even when it moved into
 * or out of Cockpit's archive. Each gets one conflict choice, never a mix of two versions.
 * @param {Map<string,Item>} items */
function groupFiles(items) {
  for (const [path, child] of items) {
    const pad = /^(state\/scratchpads\/[^/]+)\.assets\//.exec(path);
    const folder = /^((?:sessions|(?:state|agent)\/archive\/sessions)\/[^/]+\/[^/]+)\//.exec(path);
    const owner = pad ? items.get(`${pad[1]}.md`) : folder && (items.get(`${folder[1]}.jsonl`) ?? items.get(`${folder[1]}.jsonl.gz`));
    if (!owner) continue;
    (owner.related ??= []).push(child);
    if (owner.change.kind === 'same' && child.change.kind !== 'same') owner.change.kind = 'conflict';
    items.delete(path);
  }
  for (const [path, item] of items) {
    if (item.change.kind !== 'new' || !path.endsWith('.jsonl')) continue;
    const other = otherPlace(path);
    const kept = items.get(other);
    if (kept?.change.kind !== 'remove') continue;
    item.change.kind = 'conflict';
    item.change.movedFrom = other;
    (item.related ??= []).push(kept, ...kept.related ?? []);
    items.delete(other);
  }
}

/** Agent and Terminal windows start omp or a shell in their `cwd` or `startIn`, resolved as the
 * daemon does (`~` its home), and some do as their workspace opens: never among the files a backup
 * can fill. Any shape of layout file, the screens kept before workspaces included.
 * @param {BackupRoots} roots @param {string} path @param {unknown} data */
function startsElsewhere(roots, path, data) {
  if (Array.isArray(data)) for (const value of data) startsElsewhere(roots, path, value);
  else if (data && typeof data === 'object') for (const [key, value] of Object.entries(data)) {
    if ((key !== 'cwd' && key !== 'startIn') || typeof value !== 'string') startsElsewhere(roots, path, value);
    else {
      const dir = value.trim();
      if (holdsBackupFiles(roots, resolve(roots.home, dir === '~' || dir.startsWith('~/') ? roots.home + dir.slice(1) : dir))) {
        throw new BackupRefused(`Cockpit will not restore this backup: ${path} opens a window in a folder of Cockpit’s or omp’s own files, which a backup can fill.`);
      }
    }
  }
}

/** @param {string} dir @param {Manifest} m @param {BackupRoots} roots @param {Record<string,string>} browser @param {Record<string,string>} remap @param {Validate} validate @param {AbortSignal} [signal] */
export async function preview(dir, m, roots, browser, remap, validate, signal) {
  const move = await relocation(dir, m, roots, remap, signal);
  const { files, warnings } = await inventory(roots);
  const local = new Map(files.map(f => [f.path, f]));
  /** @type {Map<string,Item>} */
  const items = new Map();
  /** @type {Record<string,string>} */
  const imported = {};
  const targets = new Set();
  for (const [i, entry] of m.files.entries()) {
    signal?.throwIfAborted();
    const path = move.target(entry);
    const group = entry.group;
    let file = join(dir, String(i));
    if (group === 'browser') {
      for (let [key, raw] of Object.entries(preferences(await Bun.file(file).json()))) {
        let value = raw;
        if (key.startsWith('cockpit.draft:')) {
          key = 'cockpit.draft:' + move.map(key.slice('cockpit.draft:'.length));
          try { value = JSON.stringify(move.rewrite(JSON.parse(raw))); } catch { /* older bare-text draft */ }
        }
        if (key in imported) throw new BackupRefused(`Two drafts map to ${key}.`);
        imported[key] = value;
      }
      continue;
    }
    const target = destination(roots, path);
    const alias = target.file.normalize().toLowerCase();
    if (targets.has(alias) || target.group !== group) throw new BackupRefused(`Multiple or invalid destinations: ${path}`);
    targets.add(alias);
    const current = local.get(path);
    local.delete(path);
    await safeTarget(roots, path, current);
    /** @type {Incoming | undefined} */
    let merged;
    if (isStore(path)) {
      const raw = await Bun.file(file).json();
      const data = move.rewrite(raw);
      pause(path, data);
      if (group === 'workspaces') startsElsewhere(roots, path, data);
      validate(target.file, data);
      if (JSON.stringify(raw) !== JSON.stringify(data)) {
        file = join(dir, `state-${i}`);
        await writeJson(file, data);
      }
      // Freeze the exact merge the preview offers. A collection with no new records
      // behaves like an ordinary file conflict: keep the local copy by default.
      if (current) {
        const before = await Bun.file(current.file).json();
        const combined = merge(before, data);
        if (JSON.stringify(before) !== JSON.stringify(combined)) {
          validate(current.file, combined);
          merged = { file: join(dir, `merge-${i}`), entry };
          await writeJson(merged.file, combined);
        }
      }
    } else if (path.startsWith('state/workspaces/')) startsElsewhere(roots, path, await Bun.file(file).json().catch(() => null));
    else file = await move.relocateJournal(i, file);
    const same = current && current.size === Bun.file(file).size && await digest(current.file) === (file === join(dir, String(i)) ? entry.sha256 : await digest(file));
    const both = group === 'memories' || group === 'attachments' || (group === 'notes' && path.endsWith('.md'));
    items.set(path, { incoming: { entry, file }, current, merged, change: { path, group, kind: same ? 'same' : current ? 'conflict' : 'new', both, merge: !!merged } });
  }
  for (const [path, current] of local) {
    if (current.group === 'blobs' || (!m.groups.includes(current.group) && !['sessions', 'archive'].includes(current.group))) continue;
    items.set(path, { current, change: { path, group: current.group, kind: 'remove', both: false } });
  }
  groupFiles(items);
  for (const [path, item] of items) if (!m.groups.includes(item.change.group)) items.delete(path);
  if (m.groups.includes('browser')) for (const key of new Set([...Object.keys(browser), ...Object.keys(imported)])) {
    const path = `browser/${key}`;
    const kind = !(key in imported) ? 'remove' : !(key in browser) ? 'new' : imported[key] === browser[key] ? 'same' : 'conflict';
    items.set(path, { change: { path, group: 'browser', kind, both: false } });
  }
  return { items, imported, browser, projects: move.projects, warnings, manifest: m };
}

/** @typedef {Awaited<ReturnType<typeof preview>>} Preview */
/** @param {string} path */
const isStore = path => /^state\/(?:[^/]+|(?:annotations|asides|decisions|plans)\/[^/]+)\.json$/.test(path);
/** @param {string} file @param {unknown} data */
const writeJson = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });

/** @param {Preview} plan @param {string} path */
export async function compare(plan, path) {
  const item = plan.items.get(path);
  if (item?.change.kind !== 'conflict') throw new BackupRefused('No conflict at that path.');
  if (item.change.group === 'browser') {
    const key = path.slice(8);
    return { current: plan.browser[key], incoming: plan.imported[key] };
  }
  /** @param {string} file */
  async function text(file) {
    const blob = Bun.file(file);
    if (blob.size > 256 * 1024) throw new BackupRefused('Compare is available for text files up to 256 KiB.');
    const value = new TextDecoder('utf-8', { fatal: true }).decode(await blob.arrayBuffer());
    if (value.includes('\0')) throw new BackupRefused('Cannot compare binary files as text.');
    return value;
  }
  const current = item.current ?? item.related?.find(part => part.change.path === item.change.movedFrom)?.current;
  if (!current || !item.incoming) throw new BackupRefused('Missing file.');
  return { current: await text(current.file), incoming: await text(item.incoming.file) };
}

/** @param {string} from @param {string} to @param {{mode:number,mtime:number}} info */
async function install(from, to, info) {
  const temp = join(dirname(to), `.restore-${crypto.randomUUID()}`);
  try {
    await clone(from, temp);
    await chmod(temp, 0o600 | (info.mode & 0o100));
    await utimes(temp, new Date(), new Date(info.mtime));
    await rename(temp, to);
  } finally {
    await rm(temp, {force:true});
  }
}

/** Leave no empty artifact folder blocking the next archive/restore in history.js.
 * @param {string} path @param {string} file */
async function removeFile(path, file) {
  await rm(file, { force: true });
  const folder = /^(?:sessions|state\/archive\/sessions)\/[^/]+\/[^/]+\/(.+)$/.exec(path);
  if (!folder) return;
  for (const _ of folder[1].split('/')) {
    file = dirname(file);
    try { await rmdir(file); }
    catch (err) {
      if (['ENOENT', 'ENOTEMPTY'].includes(/** @type {NodeJS.ErrnoException} */ (err).code ?? '')) break;
      throw err;
    }
  }
}

/** Only the daemon's own interrupted transaction, not a location supplied by the upload.
 * @param {BackupRoots} roots @param {number} [applied] */
export async function recover(roots, applied) {
  const marker = join(roots.state, 'restore-pending.json');
  if (!await Bun.file(marker).exists()) return;
  const {name, undo} = await Bun.file(marker).json();
  if (!/^rollback-[a-zA-Z0-9]+$/.test(name)) throw new Error('Invalid rollback directory.');
  for (const {path, old} of /** @type {Undo[]} */ (undo.slice(0, applied))) {
    const file = await safeParent(roots, path);
    if (!old) await removeFile(path, file);
    else {
      const original = join(roots.state, name, path);
      const info = await lstat(original);
      await install(original, file, { mode: info.mode, mtime: info.mtimeMs });
    }
  }
  await unlink(marker);
}

/** @param {BackupRoots} roots @param {Preview} plan @param {any} request @param {() => Promise<void>} quiesce */
export async function restore(roots, plan, request, quiesce) {
  const chosen = selected(request.groups, plan.manifest.groups);
  const {mode, choices} = request;
  if (mode !== 'merge' && mode !== 'replace') throw new BackupRefused('Select merge or replace.');
  const browser = { ...preferences(request.browser) };
  /** @type {Array<{path:string,current?:BackupFile,incoming?:Incoming}>} */
  const writes = [];
  for (const { change, current, incoming, merged, related } of plan.items.values()) {
    const { path, group, kind } = change;
    if (!chosen.has(group) || kind === 'same' || (kind === 'remove' && mode === 'merge')) continue;
    if (change.movedFrom && !(chosen.has('sessions') && chosen.has('archive'))) continue;
    const choice = kind === 'conflict' ? choices?.[path] : undefined;
    if (choice === 'current' || (kind === 'conflict' && mode === 'merge' && !choice && !merged)) continue;
    if (group === 'browser') {
      const key = path.slice(8);
      if (browser[key] !== plan.browser[key]) throw new BackupRefused('Browser data changed. Refresh the preview.');
      if (kind === 'remove') delete browser[key];
      else browser[key] = plan.imported[key];
    } else if (choice === 'both' && change.both && incoming) {
      const ext = extname(path);
      const stem = basename(path, ext);
      const suffix = `-restored-${crypto.randomUUID().slice(0, 8)}`;
      const limit = group === 'notes' ? 64 : group === 'attachments' ? 128 - ext.length : 255 - ext.length;
      const name = stem.slice(0, limit - suffix.length) + suffix;
      const copy = join(dirname(path), name + ext);
      if (group === 'notes' && related) {
        const file = join(dirname(incoming.file), name + ext);
        const text = await Bun.file(incoming.file).text();
        await writeFile(file, text.replaceAll(`](${stem}.assets/`, `](${name}.assets/`), {mode:0o600});
        writes.push({ path: copy, incoming: { ...incoming, file } });
        for (const asset of related) if (asset.incoming) {
          writes.push({ path: join(dirname(path), `${name}.assets`, basename(asset.change.path)), incoming: asset.incoming });
        }
      } else writes.push({ path: copy, incoming });
    } else {
      writes.push({ path, current, incoming: kind === 'conflict' && mode === 'merge' && !choice ? merged : incoming });
      if (related) for (const part of related) {
        if (part.change.kind === 'same' || (!part.incoming && mode === 'merge' && !change.movedFrom)) continue;
        writes.push({path: part.change.path, current: part.current, incoming: part.incoming});
      }
    }
  }
  // A refused request should not end the user's terminal shells or discard the upload.
  if (writes.length) {
    for (const {path, current} of writes) if (path !== 'state/stats.json') await safeTarget(roots, path, current);
    await quiesce();
    // Stats counts the preview itself and flushes on shutdown. Back up that last revision.
    const stats = writes.find(w => w.path === 'state/stats.json');
    if (stats) {
      const file = await safeParent(roots, stats.path);
      const info = await existing(file);
      if (info?.isFile()) stats.current = {file, path:stats.path, group:'metadata', size:info.size, mtime:info.mtimeMs, mode:info.mode};
    }
  }
  const rollback = await mkdtemp(join(roots.state, 'rollback-'));
  const undo = writes.map(({path, current}) => ({ path, old: Boolean(current) }));
  const marker = join(roots.state, 'restore-pending.json');
  for (const {path, current} of writes) {
    await safeTarget(roots, path, current);
    if (current) {
      const copy = join(rollback, path);
      await clone(current.file, copy);
      await utimes(copy, new Date(), new Date(current.mtime));
    }
  }
  await writeJson(join(rollback, 'browser.json'), request.browser);
  await writeJson(join(rollback, 'undo.json'), undo);
  const pending = join(rollback, 'pending.json');
  await writeJson(pending, {name: basename(rollback), undo});
  await rename(pending, marker);
  let applied = 0;
  try {
    for (const {path, current, incoming} of writes) {
      const file = await safeTarget(roots, path, current);
      // Only Agent setup's tools and hooks are meant to run: nothing else keeps an execute bit.
      if (incoming) await install(incoming.file, file, { mode: incoming.entry.group === 'agent' ? incoming.entry.mode : 0, mtime: incoming.entry.mtime });
      else await removeFile(path, file);
      applied++;
    }
    await unlink(marker);
  } catch (error) {
    await recover(roots, applied);
    throw error;
  }
  return { browser, rollback, restarting: writes.length > 0 };
}
