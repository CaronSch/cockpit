/**
 * Which omp conversations have news their user has not read: kept in one small file in the
 * state directory, so a mark outlives windows, browsers, daemon restarts and the session
 * itself (a stopped session is a past one, still unread).
 *
 * A conversation is named by omp's id for it (the journal header's `id`: PastSession `id`,
 * SessionMeta `ompId`), which archiving and resuming keep. Each unread one maps to the daemon
 * time it became unread: when its agent last waited on the user (`awaited`, see
 * src/omp/activity.js), or when the user marked it unread (`since`). Reading it up to a time
 * (`read`) clears the mark unless it became unread after that time, so a read sent from a
 * window that had not heard of newer news never clears it. Only unread conversations are stored.
 *
 * Beside `since`, each keeps when its news began (`from`): the first time it became unread
 * since it was last read, where the agent window draws its unread line. A read that leaves
 * newer news unread moves `from` to that news (`since`): the window that read it saw everything
 * before.
 *
 * `<file>` (state-file.js): `{ version: 1, unread: { [id]: since }, from: { [id]: from } }`;
 * `from` came later, so a file without it (or a conversation missing from it) reads as `since`.
 */
import { daemonNow } from './clock.js';
import { loadStateFile } from './state-file.js';

const VERSION = 1;

/** omp's conversation ids: uuids (fixtures use plain words); nothing that could be a path. */
export const OMP_ID = /^[\w.-]{1,128}$/;

/** A daemon time for each unread conversation, by omp id. @typedef {Readonly<Record<string, number>>} Unread */
/** When each unread conversation last became unread (`since`), and when its news began (`from`). @typedef {{ since: Unread, from: Unread }} Marks */

/**
 * The marks after the agent waited on its user, or the user marked it, at `at`: unread since
 * the latest of those, from the first since it was read.
 * @param {Marks} marks @param {string} id @param {number} at @returns {Marks}
 */
export function markUnread(marks, id, at) {
  if ((marks.since[id] ?? -Infinity) >= at) return marks;
  return { since: { ...marks.since, [id]: at }, from: id in marks.from ? marks.from : { ...marks.from, [id]: at } };
}

/**
 * The marks after the user read conversation `id` as it was at `at`: cleared, unless it
 * became unread after that, when its news begins with that.
 * @param {Marks} marks @param {string} id @param {number} at @returns {Marks}
 */
export function markRead(marks, id, at) {
  const since = marks.since[id];
  if (since === undefined) return marks;
  if (since > at) return marks.from[id] === since ? marks : { since: marks.since, from: { ...marks.from, [id]: since } };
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
  /** @type {Record<string, number>} */
  const from = {};
  for (const [id, since] of Object.entries(data.unread)) from[id] = Math.min(since, data.from?.[id] ?? since);
  return { since: data.unread, from };
}

/**
 * Loads the marks kept in `file` (none if it does not exist yet).
 * @param {{ file: string, now?: () => number }} options
 */
export async function loadUnread({ file, now = daemonNow }) {
  const marks = await loadStateFile({
    file,
    what: 'an unread file',
    initial: /** @type {Marks} */ ({ since: {}, from: {} }),
    read: readMarks,
    write: ({ since, from }) => ({ version: VERSION, unread: since, from }),
  });
  return {
    /** When each unread conversation last became unread. @returns {Unread} */
    all: () => marks.get().since,
    /** When each unread conversation's news began. @returns {Unread} */
    starts: () => marks.get().from,
    /** The agent of conversation `id` waited on its user at `at` (daemon time). @param {string} id @param {number} at */
    awaited: (id, at) => marks.set(markUnread(marks.get(), id, at)),
    /** The user marked conversation `id` unread, now. @param {string} id */
    unread: (id) => marks.set(markUnread(marks.get(), id, now())),
    /** The user read conversation `id` as it was at `at`. @param {string} id @param {number} at */
    read: (id, at) => marks.set(markRead(marks.get(), id, at)),
    /** Hears every change, with when each unread conversation last became unread. @param {(since: Unread) => void} fn */
    subscribe: (/** @type {(since: Unread) => void} */ fn) => marks.subscribe((next) => fn(next.since)),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadUnread>>} UnreadStore */
