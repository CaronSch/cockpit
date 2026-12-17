/**
 * Which omp conversations have news their user has not read, kept in a state file so a mark outlives windows, restarts and the session.
 * A read up to time `at` never clears a mark that became unread after `at`; files without `from` read each as `since`.
 */
import { daemonNow } from './clock.js';
import { loadStateFile } from './state-file.js';

const VERSION = 1;

/** omp's conversation ids; nothing that could be a path. */
export const OMP_ID = /^[\w.-]{1,128}$/;

/** @typedef {Readonly<Record<string, number>>} Unread */
/** @typedef {{ since: Unread, from: Unread }} Marks */

/** @param {Marks} marks @param {string} id @param {number} at @returns {Marks} */
export function markUnread(marks, id, at) {
  if ((marks.since[id] ?? -Infinity) >= at) return marks;
  return { since: { ...marks.since, [id]: at }, from: id in marks.from ? marks.from : { ...marks.from, [id]: at } };
}

/** Cleared unless it became unread after `at`. @param {Marks} marks @param {string} id @param {number} at @returns {Marks} */
export function markRead(marks, id, at) {
  const since = marks.since[id];
  if (since === undefined || since > at) return marks;
  const { [id]: _since, ...rest } = marks.since;
  const { [id]: _from, ...restFrom } = marks.from;
  return { since: rest, from: restFrom };
}

/** @param {any} map parsed untrusted JSON @returns {map is Record<string, number>} */
const isTimes = (map) =>
  map !== null && typeof map === 'object' && !Array.isArray(map) && Object.entries(map).every(([id, at]) => OMP_ID.test(id) && Number.isFinite(at));

/** @param {any} data parsed untrusted JSON @returns {Marks | null} */
function readMarks(data) {
  if (data?.version !== VERSION || !isTimes(data.unread) || (data.from !== undefined && !isTimes(data.from))) return null;
  return { since: data.unread, from: data.from ?? data.unread };
}

/** @param {{ file: string, now?: () => number }} options */
export async function loadUnread({ file, now = daemonNow }) {
  const marks = await loadStateFile({
    file,
    what: 'an unread file',
    initial: /** @type {Marks} */ ({ since: {}, from: {} }),
    read: readMarks,
    write: ({ since, from }) => ({ version: VERSION, unread: since, from }),
  });
  return {
    /** @returns {Unread} */
    all: () => marks.get().since,
    /** @returns {Unread} */
    starts: () => marks.get().from,
    /** @param {string} id @param {number} at */
    awaited: (id, at) => marks.set(markUnread(marks.get(), id, at)),
    /** @param {string} id */
    unread: (id) => marks.set(markUnread(marks.get(), id, now())),
    /** @param {string} id @param {number} at */
    read: (id, at) => marks.set(markRead(marks.get(), id, at)),
    /** @param {(since: Unread) => void} fn */
    subscribe: (fn) => marks.subscribe((next) => fn(next.since)),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadUnread>>} UnreadStore */
