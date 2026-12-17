/**
 * Which omp conversations the user pinned to the top of the Sessions list, kept in one small file in the state directory.
 * Conversations are named by omp's id, which archiving and resuming keep.
 */
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';

const VERSION = 1;

/** Oldest pin first. @typedef {readonly string[]} Pinned */

/** @param {any} data parsed untrusted JSON @returns {data is { version: 1, pinned: string[] }} */
const isPinsFile = (data) => data?.version === VERSION && Array.isArray(data.pinned) && data.pinned.every((/** @type {unknown} */ id) => typeof id === 'string' && OMP_ID.test(id));

/** @param {{ file: string }} options */
export async function loadPins({ file }) {
  const pins = await loadStateFile({
    file,
    what: 'a pins file',
    initial: /** @type {Pinned} */ ([]),
    read: (data) => (isPinsFile(data) ? data.pinned : null),
    write: (pinned) => ({ version: VERSION, pinned }),
  });
  return {
    all: pins.get,
    /** @param {string} id @param {boolean} pin */
    set(id, pin) {
      const pinned = pins.get();
      if (pinned.includes(id) === pin) return Promise.resolve();
      return pins.set(pin ? [...pinned, id] : pinned.filter((p) => p !== id));
    },
    subscribe: pins.subscribe,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadPins>>} PinsStore */
