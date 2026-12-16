/**
 * The thresholds in RISKS.md a machine can measure: the omp, `gh` and Tailscale the daemon runs,
 * each against the newest version Cockpit was checked with; the state directory's size; the model
 * agents start on, against the one their instructions were last weighed for; and the tokens agent
 * sessions on this machine start with. `bun run risks` prints them (scripts/risks.js); the daemon
 * measures them as it starts and every day, so the top bar shows a crossed one
 * (src/ui/risk-notice.js): omp passed its threshold unnoticed while only a script could tell.
 * RISKS.md's other thresholds are events (a telemetry feature, a second harness, wider access),
 * which an agent recognises in its own change.
 *
 * The numbers come from RISKS.md's headings, so after checking Cockpit against a newer omp,
 * raising the version in that heading is the whole update. A heading it cannot find counts as
 * crossed, not as a skipped check.
 *
 * Only who develops Cockpit can act on a crossed threshold, so the top bar shows them only while
 * the *Risk notices* setting is on (settings.js `riskNotice`, src/ui/risk-notice.js). Its user may
 * also dismiss them without changing RISKS.md: a dismissed threshold stays out of the top bar
 * until what it measured moves on (`seen`: a newer version, another model, another gigabyte or
 * ten thousand tokens more). Only the top bar: `bun run risks` reports every crossed threshold,
 * for an agent changing what it covers. Kept in `<file>` (state-file.js):
 * `{ version: 1, seen: { [name]: seen } }`.
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ompDefaultModel, ompVersion } from './setup.js';
import { loadStateFile } from './state-file.js';
/** @import { RiskNotice } from './wire.js' */

/** How often the daemon measures again. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** How many days back a session counts for how many tokens sessions start with. */
const SESSIONS_WITHIN_DAYS = 14;
/** Enough of a journal for its header and its first model request, past a long first prompt. */
const JOURNAL_HEAD_BYTES = 256 * 1024;

/**
 * Where omp, `gh`, Tailscale and agy are, the state directory, and the directories holding session
 * journals: omp's own and the archive Cockpit moves them to.
 * @typedef {{ risks: string, ompPath: string, ghPath: string, tailscalePath: string, agyPath: string, stateDir: string, sessionRoots: string[] }} Places
 */

/**
 * A threshold measured: the line to show, whether it is crossed, and what a dismissal of it
 * covers (`seen`: it shows again once that differs).
 * @typedef {{ line: string, crossed: boolean, seen: string }} Measure
 */

/** The dotted numbers in `text` (`omp/19.4.9` → [19, 4, 9]), or null. @param {string | null} text */
const versionOf = (text) => /\d+(?:\.\d+)+/.exec(text ?? '')?.[0].split('.').map(Number) ?? null;

/**
 * Whether `version` is newer than `checked`, comparing as many parts as `checked` names (1.104.3
 * is not past 1.104).
 * @param {number[]} version @param {number[]} checked
 */
function isPast(version, checked) {
  for (let i = 0; i < checked.length; i++) {
    if ((version[i] ?? 0) !== checked[i]) return (version[i] ?? 0) > checked[i];
  }
  return false;
}

/** @param {string} name @param {Promise<string | null>} printed @param {string} limit @returns {Promise<Measure | null>} */
async function versionPast(name, printed, limit) {
  const version = versionOf(await printed);
  if (!version) return null;
  const crossed = isPast(version, versionOf(limit) ?? []);
  return { line: `${name} ${version.join('.')}: ${crossed ? 'newer than' : 'not newer than'} ${limit}`, crossed, seen: version.join('.') };
}

/** Bytes of every file under `dir`. @param {string} dir */
async function sizeOf(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(entries.filter((e) => e.isFile()).map((e) => stat(join(e.parentPath, e.name)).then((s) => s.size, () => 0)));
  return sizes.reduce((sum, n) => sum + n, 0);
}

/**
 * How many tokens a journal's first model request carried (its input, read from cache or not),
 * or null: a fork or rewind (its first request is its source's), no request yet, or a head that
 * does not read. A first request aborted before it was answered carried none: the next one counts.
 * @param {string} path
 */
async function sessionStart(path) {
  const head = await Bun.file(path).slice(0, JOURNAL_HEAD_BYTES).text().catch(() => '');
  try {
    // omp writes the `session` record before any message, forks' copied entries included.
    for (const line of head.split('\n')) {
      if (line.startsWith('{"type":"session"')) {
        if (JSON.parse(line).parentSession) return null;
      } else if (line.startsWith('{"type":"message"') && line.includes('"role":"assistant"')) {
        const usage = JSON.parse(line).message?.usage;
        const tokens = (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
        if (tokens > 0) return tokens;
      }
    }
  } catch {
    // A line cut at the head's end, or one omp wrote differently: this journal is not counted.
  }
  return null;
}

/**
 * The median number of tokens the sessions on this machine started in the last
 * `SESSIONS_WITHIN_DAYS` began with, in omp's journals and those Cockpit archived, and how many
 * there were. Everything without a budget of its own is the same for every project (omp's
 * prompt and tools, skills, MCP servers, global instructions, memory), so every session counts.
 * A journal's name starts with when its session started (`2026-12-09T18-38-17-038Z_<id>.jsonl`).
 * @param {Places} places
 */
async function sessionsStart({ sessionRoots }) {
  const now = Date.now();
  const starts = [];
  for (const root of sessionRoots) {
    const folders = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const folder of folders.filter((f) => f.isDirectory())) {
      const names = await readdir(join(root, folder.name)).catch(() => []);
      for (const name of names) {
        const at = Date.parse(name.slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/, 'T$1:$2:$3.$4Z'));
        if (!name.endsWith('.jsonl') || !(now - at < SESSIONS_WITHIN_DAYS * 864e5)) continue;
        const tokens = await sessionStart(join(root, folder.name, name));
        if (tokens !== null) starts.push(tokens);
      }
    }
  }
  starts.sort((a, b) => a - b);
  return { median: starts.length ? starts[starts.length >> 1] : null, count: starts.length };
}

/**
 * The measurable thresholds: each heading's pattern (its number captured), a short name for the
 * top bar, and what it measures. `measure` answers null when there is nothing to measure here (the
 * tool is not installed).
 * @type {Array<{ name: string, heading: RegExp, measure: (limit: string, places: Places) => Promise<Measure | null> }>}
 */
const THRESHOLDS = [
  // setup.js's `<path> --version`, which omp, `gh`, Tailscale and agy all answer with their version first.
  { name: 'omp', heading: /^## (When omp is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit, p) => versionPast('omp', ompVersion(p.ompPath), limit) },
  { name: 'gh', heading: /^## (When `gh` is upgraded past (\d+(?:\.\d+)+).*)$/m, measure: (limit, p) => versionPast('gh', ompVersion(p.ghPath), limit) },
  { name: 'Tailscale', heading: /^## (When Tailscale is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit, p) => versionPast('Tailscale', ompVersion(p.tailscalePath), limit) },
  { name: 'agy', heading: /^## (When agy is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit, p) => versionPast('agy', ompVersion(p.agyPath), limit) },
  {
    name: 'state directory',
    heading: /^## (When `~\/\.cockpit` passes (\d+) GB)$/m,
    measure: async (limit, p) => {
      const bytes = await sizeOf(p.stateDir);
      return { line: `${p.stateDir}: ${Math.round(bytes / 1e6)} MB, of ${limit} GB`, crossed: bytes > Number(limit) * 1e9, seen: `${Math.floor(bytes / 1e9)} GB` };
    },
  },
  {
    name: 'default model',
    heading: /^## (When agents' default model changes from (\S+))$/m,
    measure: async (limit, p) => {
      // omp keeps a role as `provider/model`, a thinking level after `:` once chosen in its model
      // selector, and fallbacks after `,`: the model is the first one's name alone.
      const model = (await ompDefaultModel(p.ompPath))?.split(',')[0].trim().replace(/[:@].*$/, '').split('/').at(-1);
      if (!model) return null;
      return { line: `default model ${model}: ${model === limit ? 'the one' : 'not the one'} the instructions were weighed for`, crossed: model !== limit, seen: model };
    },
  },
  {
    name: 'session start',
    heading: /^## (When agent sessions on this machine start above (\d+)K tokens)$/m,
    measure: async (limit, p) => {
      const { median, count } = await sessionsStart(p);
      if (median === null) return { line: `no agent sessions in the last ${SESSIONS_WITHIN_DAYS} days`, crossed: false, seen: '' };
      return { line: `agent sessions start at ${Math.round(median / 1000)}K tokens (median of ${count} in ${SESSIONS_WITHIN_DAYS} days), of ${limit}K`, crossed: median > Number(limit) * 1000, seen: `${Math.floor(median / 10_000) * 10}K` };
    },
  },
];

/**
 * Every measurable threshold in RISKS.md, measured: its heading, the heading's line (1-based),
 * and the measure, or null when there is nothing to measure here. A threshold that cannot be
 * measured (RISKS.md unreadable, its heading gone, a reading that failed) counts as crossed,
 * saying why: a check that went quiet is how a threshold is crossed unnoticed.
 * @param {Places} places
 */
export async function measureRisks(places) {
  const read = Bun.file(places.risks).text();
  return Promise.all(
    THRESHOLDS.map(async ({ name, heading, measure }) => {
      try {
        const text = await read;
        const found = heading.exec(text);
        if (!found) throw new Error(`RISKS.md has no heading matching ${heading}: keep the measured headings' form, or update daemon/risks.js with it`);
        const at = text.slice(0, found.index).split('\n').length;
        return { name, heading: found[1], at, measured: await measure(found[2], places) };
      } catch (err) {
        const line = `${name} not measured: ${err instanceof Error ? err.message : err}`;
        return { name, heading: name, at: 1, measured: { line, crossed: true, seen: line } };
      }
    }),
  );
}

const SEEN_VERSION = 1;

/** @param {any} seen parsed untrusted JSON @returns {seen is Record<string, string>} */
const isSeen = (seen) => Boolean(seen) && typeof seen === 'object' && !Array.isArray(seen) && Object.values(seen).every((s) => typeof s === 'string');

/**
 * The crossed thresholds for the top bar, kept current: measured as the daemon starts and every
 * day, less those its user dismissed until they move on.
 * @param {Places} places @param {{ file: string }} options
 */
export async function loadRisks(places, { file }) {
  const dismissed = await loadStateFile({
    file,
    what: 'a dismissed-risks file',
    initial: /** @type {Record<string, string>} */ ({}),
    read: (data) => (data?.version === SEEN_VERSION && isSeen(data.seen) ? data.seen : null),
    write: (seen) => ({ version: SEEN_VERSION, seen }),
  });
  /** Every threshold crossed, as last measured, and what dismissing it covers. @type {Array<RiskNotice & { seen: string }>} */
  let crossed = [];
  /** @type {RiskNotice[]} */
  let shown = [];
  /** @type {Set<(shown: RiskNotice[]) => void>} */
  const listeners = new Set();
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;

  function publish() {
    const seen = dismissed.get();
    const next = crossed.filter((r) => seen[r.name] !== r.seen).map(({ seen: _, ...notice }) => notice);
    if (JSON.stringify(next) === JSON.stringify(shown)) return;
    shown = next;
    for (const fn of listeners) fn(shown);
  }

  async function check() {
    crossed = (await measureRisks(places)).flatMap((r) => (r.measured?.crossed ? [{ name: r.name, line: r.measured.line, file: places.risks, at: r.at, seen: r.measured.seen }] : []));
    publish();
  }

  return {
    /** @returns {RiskNotice[]} */
    state: () => shown,
    /** @param {(shown: RiskNotice[]) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Dismisses every threshold crossed now, until what it measured moves on. */
    async dismiss() {
      await dismissed.set({ ...dismissed.get(), ...Object.fromEntries(crossed.map((r) => [r.name, r.seen])) });
      publish();
    },
    start() {
      void check();
      timer = setInterval(() => void check(), CHECK_EVERY_MS);
    },
    stop() {
      clearInterval(timer);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadRisks>>} Risks */
