/** The loopback Backup window's transfers. A random handle names an export or an upload; no
 * passphrase, local filename or restore plan goes in the URL. Only a verified upload can be
 * inspected, compared or installed. Discarding a preview never writes live data.
 *
 * `<state>/last-export.json` (state-file.js): `{ version: 1, lastExport: { created, version,
 * groups, filename, bytes } }`. The last archive encrypted on this Mac, not proof of a download.
 * No backup category includes it, so restoring a backup leaves it alone.
 */
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BackupRefused, GROUPS, inventory } from './backup-files.js';
import { preferences, pack, selected, unpack } from './backup-archive.js';
import { compare, preview, restore } from './backup-restore.js';
import { loadStateFile } from './state-file.js';
/** @import { BackupRoots } from './backup-files.js' */
/** @import { Manifest } from './backup-archive.js' */
/** @import { Preview, Validate } from './backup-restore.js' */
/** @typedef {{id:string, label:string, detail:string, files:number, bytes:number}} BackupGroup */
/** @typedef {{created:string, version:string, groups:string[], filename:string, bytes:number}} BackupExport */
/** @typedef {{id:string, created:string, version:string, groups:BackupGroup[], warnings:string[], projects:{from:string,to:string,exists:boolean}[], changes:{path:string, group:string, kind:'new'|'same'|'conflict'|'remove', both:boolean, merge?:boolean, movedFrom?:string}[]}} BackupPreview */
/** @typedef {{dir:string, kind:'export'|'upload', filename?:string, manifest?:Manifest, plan?:Preview, offset:number, busy:boolean, stop?:AbortController, discarded?:boolean, timer?:ReturnType<typeof setTimeout>}} Transfer */

const RECORD_VERSION = 1;

/** @param {{group:string,size:number}[]} files @param {string[]} [include] @returns {BackupGroup[]} */
function totals(files, include) {
  const rows = new Map(GROUPS.filter(g => !include || include.includes(g.id)).map(g => [g.id, {...g, files:0, bytes:0}]));
  for (const {group, size} of files) {
    const row = rows.get(group);
    if (row) { row.files++; row.bytes += size; }
  }
  return [...rows.values()];
}

/** @param {{roots:BackupRoots, version:string, validate:Validate, quiesce:()=>Promise<void>, restart:()=>void}} options */
export async function createBackups({ roots, version, validate, quiesce, restart }) {
  const lastExport = await loadStateFile({
    file: join(roots.state, 'last-export.json'),
    what: 'a backup export record',
    initial: /** @type {BackupExport | null} */ (null),
    /** @returns {BackupExport | null} */
    read(data) {
      const record = data?.lastExport;
      return data?.version === RECORD_VERSION && typeof record?.created === 'string' && Number.isFinite(Date.parse(record.created)) &&
        typeof record.version === 'string' && typeof record.filename === 'string' && Number.isSafeInteger(record.bytes) && record.bytes > 0 &&
        Array.isArray(record.groups) && record.groups.every((/** @type {unknown} */ id) => typeof id === 'string') ? record : null;
    },
    write: (lastExport) => ({ version: RECORD_VERSION, lastExport }),
  });
  /** @type {Map<string,Transfer>} */
  const jobs = new Map();
  let restoring = false;
  /** @param {string} id */
  async function remove(id) {
    const job = jobs.get(id);
    if (!job) return;
    clearTimeout(job.timer);
    jobs.delete(id);
    await rm(job.dir, { recursive:true, force:true });
  }
  /** An inspection under way stops; any other work finishes first. Either way its files go after.
   * @param {string} id */
  function discard(id) {
    const job = jobs.get(id);
    if (!job?.busy) return void remove(id);
    job.discarded = true;
    job.stop?.abort();
  }
  /** @param {string} id @param {Transfer} job */
  function release(id, job) {
    job.busy = false;
    job.stop = undefined;
    if (job.discarded) return void remove(id);
    job.timer = setTimeout(() => void remove(id), 30 * 60_000);
    job.timer.unref();
  }
  /** @param {string} id @param {Transfer['kind']} kind */
  function acquire(id, kind) {
    const job = jobs.get(id);
    if (!job || job.kind !== kind || job.busy) throw new BackupRefused('Transfer busy or expired. Start again.');
    clearTimeout(job.timer);
    job.busy = true;
    return job;
  }
  /** @param {string} action @param {any} body untrusted request JSON */
  async function command(action, body) {
    if (action === 'inventory') {
      const { files, warnings } = await inventory(roots);
      const size = Buffer.byteLength(JSON.stringify(preferences(body.browser)));
      return { groups: totals([...files, { group: 'browser', size }]), warnings, lastExport: lastExport.get() };
    }
    if (action === 'export' || action === 'upload') {
      if (action === 'export' && (typeof body.passphrase !== 'string' || body.passphrase.length < 12)) throw new BackupRefused('Use at least 12 characters.');
      const id = crypto.randomUUID();
      const dir = await mkdtemp(join(tmpdir(), 'cockpit-backup-'));
      /** @type {Transfer} */
      const job = {dir, kind:action, offset:0, busy:true};
      jobs.set(id, job);
      try {
        const result = action === 'export' ? await pack(dir, roots, version, selected(body.groups), preferences(body.browser), body.passphrase) : null;
        if (result) {
          job.filename = result.record.filename;
          await lastExport.set(result.record);
        }
        release(id, job);
        return { id, warnings: result?.warnings ?? [] };
      } catch (error) {
        await remove(id);
        throw error;
      }
    }
    const {id} = body;
    if (action === 'discard') {
      discard(id);
      return {};
    }
    const job = acquire(id, 'upload');
    try {
      if (action === 'inspect' || action === 'preview') {
        job.stop = new AbortController();
        const { signal } = job.stop;
        if (action === 'inspect') job.manifest = await unpack(job.dir, roots, body.passphrase, signal);
        const manifest = job.manifest;
        if (!manifest) throw new BackupRefused('Unlock the backup first.');
        job.plan = undefined;
        const plan = await preview(job.dir, manifest, roots, preferences(body.browser), body.remap ?? {}, validate, signal);
        job.plan = plan;
        return /** @satisfies {BackupPreview} */ ({
          id, version:manifest.version, created:manifest.created, groups:totals(manifest.files, manifest.groups), projects:plan.projects,
          warnings:[...manifest.warnings, ...plan.warnings], changes:[...plan.items.values()].map(item => item.change),
        });
      }
      if (!job.plan) throw new BackupRefused('Inspect this backup before restoring.');
      if (action === 'compare') return await compare(job.plan, body.path);
      if (action !== 'restore') throw new BackupRefused('Unknown backup action.');
      if (restoring) throw new BackupRefused('Already restoring.');
      restoring = true;
      let frozen = false;
      try {
        return await restore(roots, job.plan, body, async () => {
          await quiesce();
          frozen = true;
        });
      } finally {
        // Once the stores stop accepting changes, always reopen them from disk, even on rollback.
        if (frozen) restart();
        else restoring = false;
      }
    } finally {
      release(id, job);
    }
  }
  return {
    command,
    restoring: () => restoring,
    close: () => Promise.all([...jobs.keys()].map(remove)),
    /** @param {string} id @param {number} offset @param {Uint8Array} bytes */
    async upload(id, offset, bytes) {
      const job = acquire(id, 'upload');
      try {
        if (job.manifest || offset !== job.offset || !bytes.length || bytes.length > 8 * 1024 * 1024) throw new BackupRefused('Unexpected backup chunk.');
        await appendFile(join(job.dir, 'backup.age'), bytes, {mode:0o600});
        job.offset += bytes.length;
        return {};
      } finally {
        release(id, job);
      }
    },
    /** @param {string} id */
    download(id) {
      const job = acquire(id, 'export');
      release(id, job);
      return { file: Bun.file(join(job.dir, 'backup.age')), filename: job.filename };
    },
  };
}
/** @typedef {Awaited<ReturnType<typeof createBackups>>} Backups */
