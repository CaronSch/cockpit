/**
 * Stats: how hard the user leans on their agents, for the top bar's Stats window (src/ui/stats.js): what Cockpit sees happen, counted as it happens, and what omp's journals say, read by a worker (stats-journals.js).
 *
 * Counted here: every API request answered without an error, by method and route (`GET
 * /api/stream`), those from the phone a second time under `phone:`; each command a window sends an
 * agent, by kind (`rpc:`, `commandKind`); comments and questions on replies (`annotation:`);
 * sessions launched (`launch:new`, `launch:wake`, `launch:fork`) and ended (`end:exited`,
 * `end:failed`); the dialogs agents opened (`dialog:<method>`), retries (`retry`) and compactions
 * omp started itself (`compaction:auto`); windows opened, by widget (`window:<widget>`: any window
 * new to every workspace); how long agents worked (`agent-ms`) and waited on their user
 * (`asking-ms`); conversations read after news (`read`) and how long that news waited (`read-ms`).
 * Peaks keep the most there were at once (`max:working`, `max:awake`, `max:unread`, `max:windows`).
 *
 * Each count is kept in total and per local day (the last 400 days) in `<file>` (state-file.js:
 * `{ version: 1, since, counts, days }`), written at most once a minute and as the daemon stops,
 * so counting costs a map update. The journals are read only when a report is asked for, by a
 * worker that ends a few minutes after the last one.
 */
import { loadStateFile } from './state-file.js';
import { listLeaves } from '../src/layout/grid-model.js';
import { isContinueDirective } from '../src/omp/message.js';
import { ASKING } from '../src/omp/activity.js';
import { dayKey } from '../src/stats/derive.js';
import { addUsage, HELPER_FEATURES } from './model-helper.js';
import { modelRates, ratesOf } from '../src/omp/spend.js';
/** @import { HelperDays, RecordHelperUsage } from './model-helper.js' */
/** @import { Hub } from './hub.js' */
/** @import { Workspaces } from './workspace.js' */
/** @import { UnreadStore } from './unread.js' */
/** @import { JournalStats } from './stats-journals.js' */
/** @import { Workspace } from './wire.js' */

const VERSION = 1;
const FLUSH_MS = 60_000;
const KEEP_DAYS = 400;
const WORKER_IDLE_MS = 3 * 60_000;

/** Counts by key. @typedef {Record<string, number>} Counts */
/** @typedef {{ version: 1, since: number, counts: Counts, days: Record<string, Counts>, helperDays?: HelperDays, helperSince?: number }} StatsFile */
/**
 * GET /api/stats: Cockpit's counts since `since`, in total and per local day (`YYYY-MM-DD`), and
 * what the journals say (null when they could not be read: `journalsError` says why).
 * @typedef {{ now: number, since: number, helperSince: number, counts: Counts, days: Record<string, Counts>, journals: JournalStats | null, journalsError: string | null }} StatsReport
 */

/** @param {any} counts parsed untrusted JSON */
const isCounts = (counts) => Boolean(counts) && typeof counts === 'object' && Object.values(counts).every(Number.isFinite);
/** @param {any} data parsed untrusted JSON @returns {data is StatsFile} */
const isStatsFile = (data) => data?.version === VERSION && Number.isFinite(data.since) && isCounts(data.counts) && Boolean(data.days) && typeof data.days === 'object' && Object.values(data.days).every(isCounts) &&
  (data.helperSince === undefined || Number.isFinite(data.helperSince)) &&
  (data.helperDays === undefined || (data.helperDays && typeof data.helperDays === 'object' && Object.values(data.helperDays).every(isHelperDay)));

/** @param {unknown} features */
function isHelperDay(features) {
  return !!features && typeof features === 'object' && Object.entries(features).every(([feature, models]) =>
    HELPER_FEATURES.some((name) => name === feature) && models && typeof models === 'object' && Object.values(models).every((usage) =>
      isCounts(usage) && ['input', 'output', 'cacheRead', 'cacheWrite', 'cost', 'requests'].every((key) => Object.hasOwn(usage, key))));
}

/**
 * What kind of message a window sent an agent (POST /api/sessions/:id/prompt), by how it went:
 * `prompt`, its `behavior` (`steer`, `followUp`), `continue` for a `.`, `slash` for a slash command.
 * @param {string} message @param {string | null} behavior
 */
export function promptKind(message, behavior) {
  if (isContinueDirective(message)) return 'continue';
  if (message.startsWith('/')) return 'slash';
  return behavior ?? 'prompt';
}

/**
 * What kind of omp command a window sent an agent (POST /api/sessions/:id/rpc): a shell window's
 * progress guess (`guess`, the workbench's own `btw`), else omp's command type.
 * @param {Record<string, unknown>} command
 */
export const commandKind = (command) => (command.guess === true ? 'guess' : String(command.type));

/**
 * Loads the counts kept in `file` (none yet if it does not exist). `roots` are omp's sessions
 * directory and the archive's, read with `stateDir`'s records (stats-journals.js).
 * @param {{ file: string, roots: string[], stateDir: string, now?: () => number }} options
 */
export async function loadStats({ file, roots, stateDir, now = Date.now }) {
  const kept = await loadStateFile({
    file,
    what: 'a stats file',
    initial: /** @type {StatsFile} */ ({ version: VERSION, since: now(), counts: {}, days: {} }),
    read: (data) => (isStatsFile(data) ? data : null),
    write: (value) => value,
  });
  // Counted in place, and written as a copy of the top: state-file.js writes what it is given.
  const { since, counts, days, helperDays = {}, helperSince = now() } = kept.get();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let flushTimer;
  let today = '';
  let todayEnds = 0;

  /** The counts of the local day it is: the key changes at midnight. */
  function thisDay() {
    const at = now();
    if (at >= todayEnds) {
      today = dayKey(at);
      const midnight = new Date(at);
      midnight.setHours(24, 0, 0, 0);
      todayEnds = midnight.getTime();
    }
    return (days[today] ??= {});
  }

  function changed() {
    if (flushTimer) return;
    flushTimer = setTimeout(flush, FLUSH_MS);
    flushTimer.unref();
  }

  function flush() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    const oldest = dayKey(now() - KEEP_DAYS * 86_400_000);
    for (const day of Object.keys(days)) if (day < oldest) delete days[day];
    return kept.set({ version: VERSION, since, counts, days, helperDays, helperSince });
  }

  /** Adds `n` to `key`. @param {string} key @param {number} [n] */
  function count(key, n = 1) {
    counts[key] = (counts[key] ?? 0) + n;
    const day = thisDay();
    day[key] = (day[key] ?? 0) + n;
    changed();
  }

  /** @type {RecordHelperUsage} */
  const recordHelperUsage = (feature, at, model, tokens) => {
    const features = (helperDays[dayKey(at)] ??= {});
    const models = (features[feature] ??= {});
    const usage = (models[model] ??= { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
    usage.requests++;
    addUsage(usage, ...tokens);
    changed();
  };

  /** Keeps `value` for `key` if it is the most yet (ever, and today). @param {string} key @param {number} value */
  function max(key, value) {
    const day = thisDay();
    if (value <= (day[key] ?? 0)) return;
    day[key] = value;
    counts[key] = Math.max(counts[key] ?? 0, value);
    changed();
  }

  /** @type {Worker | null} */
  let worker = null;
  /** @type {Promise<JournalStats> | null} */
  let scanning = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let idle;

  /** The worker keeps what it read and ends; the next report starts another, which reads it back. */
  function retire() {
    worker?.postMessage({ type: 'close' });
    worker = null;
  }

  /** What the journals say now: one read at a time, whoever asks meanwhile shares it. */
  function readJournals() {
    if (scanning) return scanning;
    clearTimeout(idle);
    worker ??= new Worker(new URL('./stats-journals.js', import.meta.url).href);
    const reader = worker;
    scanning = new Promise((resolve, reject) => {
      // The models the journals priced at nothing, with no rates yet, get theirs looked up (model-rates.js).
      reader.onmessage = (event) => {
        if (event.data?.error) return reject(new Error(event.data.error));
        for (const model of event.data.unpriced) ratesOf(model);
        resolve(event.data.stats);
      };
      reader.onerror = (event) => {
        if (worker === reader) worker = null;
        reject(new Error(event.message || 'the journal reader stopped'));
      };
      reader.postMessage({ type: 'scan', roots, stateDir, helperDays, rates: modelRates() });
    });
    scanning
      .finally(() => {
        scanning = null;
        idle = setTimeout(retire, WORKER_IDLE_MS);
        idle.unref();
      })
      .catch(() => {});
    return scanning;
  }

  return {
    count,
    recordHelperUsage,
    /**
     * Counts what happens to the daemon's sessions (launched, ended, dialogs, retries, omp's own
     * compactions, time working and asking, peaks), to its workspaces' windows and to unread news.
     * @param {{ hub: Hub, workspaces: Workspaces, unread: UnreadStore }} sources
     */
    follow({ hub, workspaces, unread }) {
      /** @type {Set<string>} */
      const launched = new Set();
      hub.subscribe((event) => {
        if (event.kind === 'session') {
          const { status, resume, fork } = event.meta;
          if (!launched.has(event.session)) {
            launched.add(event.session);
            count(`launch:${fork ? 'fork' : resume ? 'wake' : 'new'}`);
          }
          if (status === 'exited' || status === 'failed') {
            launched.delete(event.session);
            count(`end:${status}`);
          }
        } else if (event.kind === 'frame') {
          const { type, method } = event.frame;
          if (type === 'extension_ui_request' && ASKING.has(method)) count(`dialog:${method}`);
          else if (type === 'auto_retry_start') count('retry');
          else if (type === 'auto_compaction_start') count('compaction:auto');
        }
      });

      /** Since when each session has been working, or asking its user. @type {Map<string, number>} */
      const working = new Map();
      /** @type {Map<string, number>} */
      const asking = new Map();
      /** @type {Set<string>} */
      const awake = new Set();
      /** @param {Map<string, number>} spans @param {string} session @param {boolean} on @param {string} key @param {number} at */
      const track = (spans, session, on, key, at) => {
        const started = spans.get(session);
        if (on && started === undefined) spans.set(session, at);
        else if (!on && started !== undefined) {
          spans.delete(session);
          count(key, at - started);
        }
      };
      hub.onActivity((session, activity) => {
        const at = now();
        if (activity) awake.add(session);
        else awake.delete(session);
        track(working, session, Boolean(activity?.working && !activity.asking), 'agent-ms', at);
        track(asking, session, Boolean(activity?.asking), 'asking-ms', at);
        max('max:awake', awake.size);
        max('max:working', working.size);
      });

      /** Every window of every workspace, by id: its widget. @param {readonly Workspace[]} all */
      const windowsOf = (all) => new Map(all.flatMap((w) => listLeaves(w.tree).map((leaf) => [leaf.id, leaf.widget])));
      let windows = windowsOf(workspaces.all());
      workspaces.subscribe((all) => {
        const next = windowsOf(all);
        for (const [id, widget] of next) if (!windows.has(id)) count(`window:${widget}`);
        windows = next;
        max('max:windows', next.size);
      });

      let marks = unread.all();
      unread.subscribe((next) => {
        const at = now();
        for (const [id, markedAt] of Object.entries(marks)) {
          if (Object.hasOwn(next, id)) continue;
          count('read');
          count('read-ms', Math.max(0, at - markedAt));
        }
        marks = next;
        max('max:unread', Object.keys(next).length);
      });
    },
    /** Everything counted, and what the journals say now. @returns {Promise<StatsReport>} */
    async report() {
      /** @type {JournalStats | null} */
      let journals = null;
      /** @type {string | null} */
      let journalsError = null;
      try {
        journals = await readJournals();
      } catch (err) {
        journalsError = err instanceof Error ? err.message : String(err);
      }
      return { now: now(), since, helperSince, counts, days, journals, journalsError };
    },
    /**
     * Writes the counts now and ends the journal reader, as the daemon stops: without keeping what
     * it read since it last did (a save cut short by the exit would leave half a file behind), which
     * the next reader reads again.
     */
    close() {
      clearTimeout(idle);
      worker?.terminate();
      worker = null;
      return flush();
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadStats>>} Stats */
