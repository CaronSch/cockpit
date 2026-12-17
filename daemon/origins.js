/**
 * Which workspace each conversation was started in, so the Sessions window can list a
 * workspace's conversations, open in one of its windows or not (src/widgets/sessions.js).
 * omp tells a conversation's id only once it is up, so sessions are noted until then (`expect`, `heard`).
 */
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { WORKSPACE_ID } from '../src/workspace/model.js';
/** @import { SessionEvent } from './wire.js' */

const VERSION = 1;

/** @typedef {Readonly<Record<string, string>>} Origins */

/** @param {any} data parsed untrusted JSON @returns {data is { version: 1, origins: Record<string, string> }} */
const isOriginsFile = (data) =>
  data?.version === VERSION &&
  data.origins !== null &&
  typeof data.origins === 'object' &&
  !Array.isArray(data.origins) &&
  Object.entries(data.origins).every(([id, ws]) => OMP_ID.test(id) && typeof ws === 'string' && WORKSPACE_ID.test(ws));

/** @param {{ file: string }} options */
export async function loadOrigins({ file }) {
  const store = await loadStateFile({
    file,
    what: 'an origins file',
    initial: /** @type {Origins} */ ({}),
    read: (data) => (isOriginsFile(data) ? data.origins : null),
    write: (origins) => ({ version: VERSION, origins }),
  });
  /** Session id -> workspace, until omp id is known. @type {Map<string, string>} */
  const pending = new Map();

  /** @param {string} ompId @param {string} workspace */
  const set = (ompId, workspace) => (store.get()[ompId] === workspace ? Promise.resolve() : store.set({ ...store.get(), [ompId]: workspace }));

  return {
    all: store.get,
    /** @param {string} session @param {string} workspace */
    expect(session, workspace) {
      pending.set(session, workspace);
    },
    /** @param {SessionEvent} event */
    heard(event) {
      if (event.kind !== 'session') return;
      const workspace = pending.get(event.session);
      if (workspace === undefined) return;
      if (event.meta.status === 'exited' || event.meta.status === 'failed') pending.delete(event.session);
      if (!event.meta.ompId) return;
      pending.delete(event.session);
      void set(event.meta.ompId, workspace);
    },
    /** A rewound conversation continues under a new id. @param {string} from @param {string} to */
    moved(from, to) {
      const workspace = store.get()[from];
      if (workspace === undefined) return Promise.resolve();
      const { [from]: _gone, ...rest } = store.get();
      return store.set({ ...rest, [to]: workspace });
    },
    subscribe: store.subscribe,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadOrigins>>} OriginsStore */
