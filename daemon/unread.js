/** Which omp conversations have news their user has not read, persisted in a state file. */
import { daemonNow } from './clock.js';
import { loadStateFile } from './state-file.js';

const VERSION = 1;

/** omp's conversation ids; nothing that could be a path. */
export const OMP_ID = /^[\w.-]{1,128}$/;

/** @typedef {Readonly<Record<string, number>>} Unread */
/** `since`: the latest unread news; `from`: the first; `read`: the last news read, kept for the next. @typedef {{ since: Unread, from: Unread, read: Unread }} Marks */

/** @param {Marks} marks @param {string} id @param {number} at @returns {Marks} */
export function markUnread(marks, id, at) {
  if ((marks.since[id] ?? -Infinity) >= at) return marks;
  return { ...marks, since: { ...marks.since, [id]: at }, from: id in marks.from ? marks.from : { ...marks.from, [id]: at } };
}

/** Cleared but for what became unread after `at`. @param {Marks} marks @param {string} id @param {number} at @returns {Marks} */
export function markRead(marks, id, at) {
  const since = marks.since[id];
  if (since === undefined) return marks;
  if (since > at) return at <= (marks.read[id] ?? -Infinity) ? marks : { ...marks, from: { ...marks.from, [id]: since }, read: { ...marks.read, [id]: at } };
  return { since: without(marks.since, id), from: without(marks.from, id), read: { ...marks.read, [id]: since } };
}

/** @param {Unread} times @param {string} id @returns {Unread} */
function without(times, id) {
  const { [id]: _gone, ...rest } = times;
  return rest;
}

/** @param {any} map @returns {map is Record<string, number>} */
const isTimes = (map) =>
  map !== null && typeof map === 'object' && !Array.isArray(map) && Object.entries(map).every(([id, at]) => OMP_ID.test(id) && Number.isFinite(at));

/** @param {any} data @returns {Marks | null} */
function readMarks(data) {
  if (data?.version !== VERSION || !isTimes(data.unread) || [data.from, data.read].some((map) => map !== undefined && !isTimes(map))) return null;
  return { since: data.unread, from: data.from ?? data.unread, read: data.read ?? {} };
}

/** @param {{ file: string, now?: () => number }} options */
export async function loadUnread({ file, now = daemonNow }) {
  const marks = await loadStateFile({
    file,
    what: 'an unread file',
    initial: /** @type {Marks} */ ({ since: {}, from: {}, read: {} }),
    read: readMarks,
    write: ({ since, from, read }) => ({ version: VERSION, unread: since, from, read }),
  });
  return {
    /** @returns {Unread} */
    all: () => marks.get().since,
    /** @returns {Unread} */
    starts: () => marks.get().from,
    /** Up to where each unread conversation was read before, if it was. @returns {Unread} */
    readTo: () => {
      const { since, read } = marks.get();
      return Object.fromEntries(Object.keys(since).flatMap((id) => (id in read ? [[id, read[id]]] : [])));
    },
    /** @param {string} id @param {number} at */
    awaited: (id, at) => marks.set(markUnread(marks.get(), id, at)),
    /** Read, yet to be unread: what answers its last prompt is new again. @param {string} id @param {number} [at] */
    unread: (id, at = now()) => {
      const { read, ...rest } = marks.get();
      return marks.set(markUnread({ ...rest, read: without(read, id) }, id, at));
    },
    /** @param {string} id @param {number} at */
    read: (id, at) => marks.set(markRead(marks.get(), id, at)),
    /** @param {(since: Unread) => void} fn */
    subscribe: (fn) => marks.subscribe((next) => fn(next.since)),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadUnread>>} UnreadStore */
