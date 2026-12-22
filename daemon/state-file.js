/** A value the daemon keeps in one small JSON file in the state directory, written whole via write-then-rename. */
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';

// Startup readers validate backups: one unreadable store would prevent the next daemon from starting.
/** @type {Map<string, (data:any) => unknown>} */
const readers = new Map();
/** @type {Set<Promise<unknown>>} */
const pending = new Set();
let tracked = '';
let frozen = false;

/** @param {string} dir @param {Record<string,(data:unknown) => boolean>} conversations */
export function trackStateFiles(dir, conversations) {
  tracked = resolve(dir);
  return {
    /** @param {string} file @param {unknown} data */
    validate(file, data) {
      const read = readers.get(file);
      if (read ? read(data) === null : !conversations[basename(dirname(file))]?.(data)) throw new Error(`Incompatible state file: ${file}`);
    },
    /** No cached store from this daemon may overwrite a restore. */
    async freeze() {
      frozen = true;
      await Promise.all(pending);
    },
  };
}

/** Moves a store kept under an older name to its new one, unless the new one exists. @param {string} from @param {string} to */
export async function moveStateFile(from, to) {
  if ((await Bun.file(from).exists()) && !(await Bun.file(to).exists())) await rename(from, to);
}

/** @template T @param {{ file: string, what: string, initial: T, read: (data: any) => T | null, write: (value: T) => object }} options */
export async function loadStateFile({ file, what, initial, read, write }) {
  if (tracked && dirname(resolve(file)) === tracked) readers.set(resolve(file), read);
  let value = initial;
  const stored = Bun.file(file);
  if (await stored.exists()) {
    /** @type {any} */
    let data;
    try {
      data = JSON.parse(await stored.text());
    } catch {}
    const parsed = read(data);
    if (parsed === null) throw new Error(`${file} is not ${what} this daemon can read; fix it or move it away`);
    value = parsed;
  }
  /** @type {Set<(value: T) => void>} */
  const listeners = new Set();
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  let tmpSeq = 0;

  async function store() {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${++tmpSeq}.tmp`;
    await writeFile(tmp, `${JSON.stringify(write(value), null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, file);
  }

  return {
    /** @returns {T} */
    get: () => value,
    /** @param {T} next */
    set(next) {
      if (frozen || next === value) return queue;
      value = next;
      for (const fn of listeners) fn(value);
      // Each write stores the value current when it runs, so the last one leaves the newest.
      queue = queue.then(store).catch((err) => console.error(`[daemon] could not save ${file}:`, err));
      if (tracked) {
        const writing = queue;
        pending.add(writing);
        void writing.finally(() => pending.delete(writing));
      }
      return queue;
    },
    /** @param {(value: T) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
