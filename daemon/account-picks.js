/** Which account each conversation prefers per provider, picked under its message box; absent or null is Auto. */
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
/** @import { SessionEvent } from './wire.js' */

const VERSION = 1;
const PROVIDER = /^[\w.-]{1,64}$/;
const MAX_KEY = 512;

/** Provider id -> account key (`daemon/accounts.js`), or null for Auto, which stops a fork inheriting its parent's pick. @typedef {Readonly<Record<string, string | null>>} AccountPicks */
/** @typedef {Readonly<Record<string, AccountPicks>>} AllAccountPicks */

/** @param {any} picks @returns {picks is AccountPicks} */
export const isAccountPicks = (picks) =>
  picks !== null &&
  typeof picks === 'object' &&
  !Array.isArray(picks) &&
  Object.entries(picks).every(([provider, key]) => PROVIDER.test(provider) && (key === null || (typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY)));

/** @param {any} data @returns {data is { version: 1, picks: Record<string, AccountPicks> }} */
const isPicksFile = (data) =>
  data?.version === VERSION &&
  data.picks !== null &&
  typeof data.picks === 'object' &&
  !Array.isArray(data.picks) &&
  Object.entries(data.picks).every(([id, picks]) => OMP_ID.test(id) && isAccountPicks(picks));

/** @param {{ file: string }} options */
export async function loadAccountPicks({ file }) {
  const store = await loadStateFile({
    file,
    what: 'an account picks file',
    initial: /** @type {AllAccountPicks} */ ({}),
    read: (data) => (isPicksFile(data) ? data.picks : null),
    write: (picks) => ({ version: VERSION, picks }),
  });
  /** Session id -> picks a conversation without messages was started with, until omp reports its id. @type {Map<string, AccountPicks>} */
  const pending = new Map();

  return {
    all: store.get,
    /**
     * `base` is what the conversation inherits (its fork parent's picks), kept so one provider's pick leaves the others as they were.
     * @param {string} ompId @param {string} provider @param {string | null} key @param {AccountPicks} base
     */
    choose(ompId, provider, key, base) {
      const own = store.get()[ompId] ?? base;
      if (Object.hasOwn(own, provider) && own[provider] === key && Object.hasOwn(store.get(), ompId)) return Promise.resolve();
      return store.set({ ...store.get(), [ompId]: { ...own, [provider]: key } });
    },
    /** @param {string} session @param {AccountPicks} picks */
    expect(session, picks) {
      pending.set(session, picks);
    },
    /** @param {SessionEvent} event */
    heard(event) {
      if (event.kind !== 'session') return;
      const picks = pending.get(event.session);
      if (picks === undefined) return;
      if (event.meta.status === 'exited' || event.meta.status === 'failed') pending.delete(event.session);
      if (!event.meta.ompId || !OMP_ID.test(event.meta.ompId)) return;
      pending.delete(event.session);
      void store.set({ ...store.get(), [event.meta.ompId]: picks });
    },
    /** A rewound conversation continues under a new id (omp). @param {string} from @param {string} to */
    moved(from, to) {
      const { [from]: picks, ...rest } = store.get();
      if (picks === undefined || from === to) return Promise.resolve();
      return store.set({ ...rest, [to]: picks });
    },
    /** @param {(picks: AllAccountPicks) => void} fn */
    subscribe: (fn) => store.subscribe(() => fn(store.get())),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadAccountPicks>>} AccountPicksStore */
