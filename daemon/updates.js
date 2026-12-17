/**
 * Updates to Cockpit itself: whether its own checkout is behind the newest `main` on GitHub, and
 * taking that update from the workbench (the top bar's Update, src/ui/update-notice.js).
 * Refuses dependency changes: installing them needs the Bun named in `packageManager`, which need not be the running one.
 */
import { Refused } from './refused.js';
/** @import { UpdateState } from './wire.js' */

const REMOTE = 'origin';
const BRANCH = 'main';
const UPSTREAM = `${REMOTE}/${BRANCH}`;
export const CHECK_EVERY_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 10_000;
const DEPENDENCY_FILES = ['package.json', 'bun.lock'];
const SETTLE_MS = 5000;

/**
 * @param {{ root: string, restart: () => void, busy?: () => boolean, settleMs?: number, git?: string, checkEveryMs?: number }} options
 */
export function createUpdates({ root, restart, busy = () => false, settleMs = SETTLE_MS, git = 'git', checkEveryMs = CHECK_EVERY_MS }) {
  /** @type {UpdateState | null} */
  let state = null;
  /** @type {Set<(state: UpdateState | null) => void>} */
  const listeners = new Set();
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let settling = null;
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();

  /** @param {UpdateState | null} next */
  function set(next) {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const fn of listeners) fn(state);
  }

  /**
   * A fetch may not prompt for credentials: nobody would answer.
   * @param {string[]} args @param {number} [timeout] @returns {Promise<{ out: string, err: string, code: number }>}
   */
  async function run(args, timeout = GIT_TIMEOUT_MS) {
    try {
      const proc = Bun.spawn([git, ...args], {
        cwd: root,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' },
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        timeout,
      });
      const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      return { out: out.trim(), err: err.trim(), code };
    } catch (err) {
      return { out: '', err: String(err), code: -1 };
    }
  }

  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  function serial(fn) {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  }

  /** @param {string} branch */
  async function blockedBy(branch) {
    if (branch !== BRANCH) return `Cockpit's checkout is on ${branch === 'HEAD' ? 'a detached HEAD' : branch}, not ${BRANCH}`;
    if ((await run(['status', '--porcelain', '--untracked-files=no'])).out) return "Cockpit's checkout has uncommitted changes";
    if ((await run(['merge-base', '--is-ancestor', 'HEAD', UPSTREAM])).code !== 0) return `Cockpit's checkout has commits ${UPSTREAM} does not`;
    const changed = await run(['diff', '--name-only', 'HEAD', UPSTREAM, '--', ...DEPENDENCY_FILES]);
    if (changed.code !== 0 || changed.out) return 'The update changes dependencies: pull it, run `bun install --frozen-lockfile`, and restart the daemon';
    return null;
  }

  /** @param {boolean} fetch @returns {Promise<UpdateState | null>} */
  async function inspect(fetch) {
    const head = await run(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (head.code !== 0) return null;
    if (fetch) {
      const fetched = await run(['fetch', '--quiet', REMOTE, BRANCH], FETCH_TIMEOUT_MS);
      // Offline or signed out: previously fetched refs still count.
      if (fetched.code !== 0) console.error(`[daemon] could not fetch ${UPSTREAM} to look for updates: ${fetched.err || `git exited ${fetched.code}`}`);
    }
    const count = await run(['rev-list', '--count', `HEAD..${UPSTREAM}`]);
    if (count.code !== 0) return null;
    const behind = Number(count.out) || 0;
    const blocked = behind ? await blockedBy(head.out) : null;
    const scheduled = Boolean(state?.scheduled) && behind > 0 && blocked === null;
    return { behind, blocked, updating: false, error: state?.error ?? null, busy: busy(), scheduled };
  }

  /** @param {boolean} fetch */
  const look = (fetch) =>
    serial(async () => {
      if (!state?.updating) set(await inspect(fetch));
      settle();
      return state;
    });

  /** Fast-forwards to `origin/main` and restarts; throws `Refused`. */
  async function take() {
    if (state?.updating) throw new Refused(409, 'Cockpit is already updating');
    const inspected = await inspect(true);
    const found = inspected && { ...inspected, scheduled: false };
    set(found);
    if (!found || found.behind === 0) throw new Refused(409, 'Cockpit is up to date');
    if (found.blocked) throw new Refused(409, found.blocked);
    set({ ...found, updating: true, error: null });
    const merged = await run(['merge', '--ff-only', '--quiet', UPSTREAM]);
    if (merged.code !== 0) {
      const error = `git merge --ff-only ${UPSTREAM} failed: ${merged.err || `exit ${merged.code}`}`;
      set({ ...found, updating: false, error });
      throw new Refused(500, error);
    }
    console.log(`[daemon] updated Cockpit to ${UPSTREAM} (${found.behind} commit${found.behind === 1 ? '' : 's'}); restarting`);
    restart();
    return state;
  }

  /** Takes a scheduled update once agents stay idle `settleMs` (not in the gap between turns). */
  function settle() {
    if (!state?.scheduled || state.updating || busy()) {
      clearTimeout(settling ?? undefined);
      settling = null;
      return;
    }
    if (settling) return;
    settling = setTimeout(() => {
      settling = null;
      // Rechecked: a cancel or new agent work may have come in meanwhile.
      serial(async () => {
        if (state?.scheduled && !busy()) return take();
        settle();
      }).catch((err) => console.error(`[daemon] the scheduled update was not taken: ${err instanceof Error ? err.message : err}`));
    }, settleMs);
  }

  return {
    /** @returns {UpdateState | null} */
    state: () => state,
    /** @param {(state: UpdateState | null) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    check: () => look(true),
    refresh: () => look(false),
    apply: () => serial(take),
    /** @param {boolean} on */
    schedule: (on) =>
      serial(async () => {
        if (on) {
          if (state?.updating) throw new Refused(409, 'Cockpit is already updating');
          const found = await inspect(false);
          set(found);
          if (!found || found.behind === 0) throw new Refused(409, 'Cockpit is up to date');
          if (found.blocked) throw new Refused(409, found.blocked);
          set({ ...found, scheduled: true });
        } else if (state?.scheduled) {
          set({ ...state, scheduled: false });
        }
        settle();
        return state;
      }),
    activityChanged() {
      const now = busy();
      if (state && state.busy !== now) set({ ...state, busy: now });
      settle();
    },
    start() {
      if (timer) return;
      void look(true);
      timer = setInterval(() => void look(true), checkEveryMs);
      timer.unref?.();
    },
    stop() {
      clearInterval(timer ?? undefined);
      timer = null;
      clearTimeout(settling ?? undefined);
      settling = null;
    },
  };
}

/** @typedef {ReturnType<typeof createUpdates>} Updates */
