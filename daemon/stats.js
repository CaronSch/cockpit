/**
 * Stats: how hard the user leans on their agents, for the top bar's Stats window (src/ui/stats.js): what Cockpit sees happen, counted as it happens, and what omp's journals say, read by a worker (stats-journals.js).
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

/** @typedef {Record<string, number>} Counts */
/** @typedef {{ version: 1, since: number, counts: Counts, days: Record<string, Counts>, helperDays?: HelperDays, helperSince?: number }} StatsFile */
/**
 * GET /api/stats.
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

/** @param {string} message @param {string | null} behavior */
export function promptKind(message, behavior) {
  if (isContinueDirective(message)) return 'continue';
  if (message.startsWith('/')) return 'slash';
  return behavior ?? 'prompt';
}

/** @param {Record<string, unknown>} command */
export const commandKind = (command) => (command.guess === true ? 'guess' : String(command.type));

/** @param {{ file: string, roots: string[], stateDir: string, now?: () => number }} options */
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

  /** @param {string} key @param {number} [n] */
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

  /** @param {string} key @param {number} value */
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

  /** The worker saves what it read and ends; the next one reads it back. */
  function retire() {
    worker?.postMessage({ type: 'close' });
    worker = null;
  }

  /** One read at a time; concurrent callers share it. */
  function readJournals() {
    if (scanning) return scanning;
    clearTimeout(idle);
    worker ??= new Worker(new URL('./stats-journals.js', import.meta.url).href);
    const reader = worker;
    scanning = new Promise((resolve, reject) => {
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
    /** @param {{ hub: Hub, workspaces: Workspaces, unread: UnreadStore }} sources */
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

      /** @type {Map<string, number>} */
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

      /** @param {readonly Workspace[]} all */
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
    /** @returns {Promise<StatsReport>} */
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
    /** Terminates the reader without saving: a save cut short by exit would leave half a file. */
    close() {
      clearTimeout(idle);
      worker?.terminate();
      worker = null;
      return flush();
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadStats>>} Stats */
