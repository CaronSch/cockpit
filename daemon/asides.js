/** Side questions asked with `/btw`, kept because omp keeps a side question's answer only while its session runs. */
import { join } from 'node:path';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { btwAsked } from '../src/omp/message.js';

const VERSION = 1;
const ENDED = new Set(['complete', 'cancelled', 'error', 'interrupted']);

/**
 * @typedef {{ id: string, question: string, answer: string, status: 'complete' | 'cancelled' | 'error' | 'interrupted', error: string | null, createdAt: number }} Aside
 */

/** @param {any} a @returns {a is Aside} */
const isAside = (a) =>
  typeof a?.id === 'string' &&
  typeof a.question === 'string' &&
  typeof a.answer === 'string' &&
  ENDED.has(a.status) &&
  (a.error === null || typeof a.error === 'string') &&
  Number.isFinite(a.createdAt);

/** @param {any} data @returns {data is { version: 1, asides: Aside[] }} */
export const isAsidesFile = (data) => data?.version === VERSION && Array.isArray(data.asides) && data.asides.every(isAside);

/** @param {any} record omp's BtwHistoryRecord @returns {Aside | null} */
function endedAside(record) {
  if (typeof record?.id !== 'string' || !ENDED.has(record.status)) return null;
  const question = btwAsked(String(record.question ?? ''));
  if (question === null) return null;
  return {
    id: record.id,
    question,
    answer: String(record.answer ?? ''),
    status: record.status,
    error: typeof record.error === 'string' ? record.error : null,
    createdAt: Number.isFinite(record.createdAt) ? record.createdAt : Date.now(),
  };
}

/** @param {{ dir: string }} options */
export function createAsides({ dir }) {
  /** @type {Map<string, ReturnType<typeof load>>} */
  const stores = new Map();
  /** @type {Set<(ompId: string, asides: Aside[]) => void>} */
  const listeners = new Set();

  /** @param {string} file */
  function load(file) {
    return loadStateFile({
      file,
      what: 'a side questions file',
      initial: /** @type {Aside[]} */ ([]),
      read: (data) => (isAsidesFile(data) ? data.asides : null),
      write: (asides) => ({ version: VERSION, asides }),
    });
  }

  /** @param {string} ompId */
  function storeOf(ompId) {
    let store = stores.get(ompId);
    if (!store) {
      store = load(join(dir, `${ompId}.json`));
      stores.set(ompId, store);
      store.catch(() => stores.delete(ompId));
    }
    return store;
  }

  /** @param {string} ompId @param {Aside[]} asides */
  const changed = (ompId, asides) => {
    for (const fn of listeners) fn(ompId, asides);
  };

  return {
    /** @param {string} ompId @returns {Promise<Aside[]>} */
    async list(ompId) {
      return OMP_ID.test(ompId) ? (await storeOf(ompId)).get() : [];
    },
    /** @param {string} ompId @param {any} record omp's BtwHistoryRecord */
    async heard(ompId, record) {
      const aside = endedAside(record);
      if (!aside || !OMP_ID.test(ompId)) return;
      await this.save(ompId, aside);
    },
    /** Saves a completed side question directly (used by ACP `/btw`). @param {string} ompId @param {Aside} aside */
    async save(ompId, aside) {
      if (!OMP_ID.test(ompId) || !isAside(aside)) return;
      const store = await storeOf(ompId);
      const kept = store.get();
      const before = kept.find((a) => a.id === aside.id);
      if (before && JSON.stringify(before) === JSON.stringify(aside)) return;
      const next = before ? kept.map((a) => (a.id === aside.id ? aside : a)) : [...kept, aside];
      await store.set(next);
      changed(ompId, next);
    },
    /** @param {string} from @param {string} to */
    async moved(from, to) {
      if (!OMP_ID.test(from) || !OMP_ID.test(to)) return;
      const source = await storeOf(from);
      const asides = source.get();
      if (!asides.length) return;
      const target = await storeOf(to);
      const next = [...target.get(), ...asides.filter((a) => !target.get().some((b) => b.id === a.id))];
      await target.set(next);
      await source.set([]);
      changed(to, next);
      changed(from, []);
    },
    /** @param {(ompId: string, asides: Aside[]) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** @typedef {ReturnType<typeof createAsides>} Asides */
