/**
 * The thresholds in RISKS.md a machine can measure: the omp, `gh` and Tailscale the daemon runs,
 * each against the newest version Cockpit was checked with; the state directory's size; the model
 * agents start on, against the one their instructions were last weighed for; and the tokens this
 * checkout's agent sessions start with. `bun run risks` prints them (scripts/risks.js); the daemon
 * measures them as it starts and every day, so the top bar shows a crossed one
 * (src/ui/risk-notice.js): omp passed its threshold unnoticed while only a script could tell.
 * RISKS.md's other thresholds are events (a telemetry feature, a second harness, wider access),
 * which an agent recognises in its own change.
 *
 * The numbers come from RISKS.md's headings, so after checking Cockpit against a newer omp,
 * raising the version in that heading is the whole update. A heading it cannot find is an error,
 * not a skipped check.
 */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ompDefaultModel, ompVersion } from './setup.js';
/** @import { RiskNotice } from './wire.js' */

/** How often the daemon measures again. */
const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** How far back a session counts for how many tokens sessions start with. */
const SESSIONS_WITHIN_MS = 14 * 24 * 60 * 60 * 1000;
/** Enough of a journal for its header and its first model request, past a long first prompt. */
const JOURNAL_HEAD_BYTES = 256 * 1024;

/**
 * Where omp, `gh` and Tailscale are, the state directory, omp's session journals, and the
 * checkout whose sessions count (with its worktrees).
 * @typedef {{ risks: string, ompPath: string, ghPath: string, tailscalePath: string, stateDir: string, sessionsRoot: string, checkout: string }} Places
 */

/** A threshold measured: the line to show and whether it is crossed. @typedef {{ line: string, crossed: boolean }} Measure */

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
  return { line: `${name} ${version.join('.')}: ${crossed ? 'newer than' : 'not newer than'} ${limit}`, crossed };
}

/** Bytes of every file under `dir`. @param {string} dir */
async function sizeOf(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(entries.filter((e) => e.isFile()).map((e) => stat(join(e.parentPath, e.name)).then((s) => s.size, () => 0)));
  return sizes.reduce((sum, n) => sum + n, 0);
}

/** The checkout's directory and its worktrees' (`git worktree list`). @param {string} checkout */
async function worktreesOf(checkout) {
  const proc = Bun.spawn(['git', 'worktree', 'list', '--porcelain'], { cwd: checkout, stdout: 'pipe', stderr: 'ignore' });
  const out = await new Response(proc.stdout).text();
  const dirs = new Set(out.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length)));
  return dirs.add(checkout);
}

/**
 * Where a journal's session started and how many tokens its first model request carried (its
 * input, read from cache or not), or null: a fork or rewind (its first request is its source's),
 * or no request yet.
 * @param {string} path
 */
async function sessionStart(path) {
  const head = await Bun.file(path).slice(0, JOURNAL_HEAD_BYTES).text().catch(() => '');
  /** @type {string | null} */
  let cwd = null;
  for (const line of head.split('\n')) {
    if (line.startsWith('{"type":"session"')) {
      const session = JSON.parse(line);
      if (session.parentSession) return null;
      cwd = session.cwd;
    } else if (cwd && line.startsWith('{"type":"message"') && line.includes('"role":"assistant"')) {
      const usage = JSON.parse(line).message?.usage;
      return usage ? { cwd, tokens: (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) } : null;
    }
  }
  return null;
}

/**
 * The median number of tokens the sessions started in the checkout or its worktrees in the last
 * `SESSIONS_WITHIN_MS` began with, and how many there were. A journal's name starts with when its
 * session started (`2026-12-09T18-38-17-038Z_<id>.jsonl`).
 * @param {Places} places @param {number} now
 */
async function sessionsStart({ sessionsRoot, checkout }, now) {
  const dirs = await worktreesOf(checkout);
  const folders = await readdir(sessionsRoot, { withFileTypes: true }).catch(() => []);
  const starts = [];
  for (const folder of folders.filter((f) => f.isDirectory())) {
    const names = await readdir(join(sessionsRoot, folder.name)).catch(() => []);
    for (const name of names) {
      const at = Date.parse(name.slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/, 'T$1:$2:$3.$4Z'));
      if (!name.endsWith('.jsonl') || !(now - at < SESSIONS_WITHIN_MS)) continue;
      const start = await sessionStart(join(sessionsRoot, folder.name, name));
      if (start && dirs.has(start.cwd)) starts.push(start.tokens);
    }
  }
  starts.sort((a, b) => a - b);
  return { median: starts.length ? starts[starts.length >> 1] : null, count: starts.length };
}

/**
 * The measurable thresholds: each heading's pattern (its number captured), a short name for the
 * top bar, and what it measures. `measure` answers null when there is nothing to measure here (the
 * tool is not installed).
 * @type {Array<{ name: string, heading: RegExp, measure: (limit: string, places: Places, now: number) => Promise<Measure | null> }>}
 */
const THRESHOLDS = [
  // setup.js's `<path> --version`, which omp, `gh` and Tailscale all answer with their version first.
  { name: 'omp', heading: /^## (When omp is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit, p) => versionPast('omp', ompVersion(p.ompPath), limit) },
  { name: 'gh', heading: /^## (When `gh` is upgraded past (\d+(?:\.\d+)+).*)$/m, measure: (limit, p) => versionPast('gh', ompVersion(p.ghPath), limit) },
  { name: 'Tailscale', heading: /^## (When Tailscale is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit, p) => versionPast('Tailscale', ompVersion(p.tailscalePath), limit) },
  {
    name: 'state directory',
    heading: /^## (When `~\/\.cockpit` passes (\d+) GB)$/m,
    measure: async (limit, p) => {
      const bytes = await sizeOf(p.stateDir);
      return { line: `${p.stateDir}: ${Math.round(bytes / 1e6)} MB, of ${limit} GB`, crossed: bytes > Number(limit) * 1e9 };
    },
  },
  {
    name: 'default model',
    heading: /^## (When agents' default model changes from (\S+))$/m,
    measure: async (limit, p) => {
      const model = (await ompDefaultModel(p.ompPath))?.split('/').at(-1);
      if (!model) return null;
      return { line: `default model ${model}: ${model === limit ? 'the one' : 'not the one'} the instructions were weighed for`, crossed: model !== limit };
    },
  },
  {
    name: 'session start',
    heading: /^## (When agent sessions in this checkout start above (\d+)K tokens)$/m,
    measure: async (limit, p, now) => {
      const { median, count } = await sessionsStart(p, now);
      if (median === null) return { line: 'no sessions in this checkout in the last 14 days', crossed: false };
      return { line: `sessions here start at ${Math.round(median / 1000)}K tokens (median of ${count} in 14 days), of ${limit}K`, crossed: median > Number(limit) * 1000 };
    },
  },
];

/**
 * Every measurable threshold in RISKS.md, measured: its heading, the heading's line (1-based),
 * and the measure, or null when there is nothing to measure here. Throws when a heading is gone.
 * @param {Places} places @param {number} [now]
 */
export async function measureRisks(places, now = Date.now()) {
  const text = await Bun.file(places.risks).text();
  return Promise.all(
    THRESHOLDS.map(async ({ name, heading, measure }) => {
      const found = heading.exec(text);
      if (!found) throw new Error(`RISKS.md has no heading matching ${heading}: keep the measured headings' form, or update daemon/risks.js with it`);
      const at = text.slice(0, found.index).split('\n').length;
      return { name, heading: found[1], at, measured: await measure(found[2], places, now) };
    }),
  );
}

/**
 * The crossed thresholds, kept current for the top bar: measured as the daemon starts and every
 * day. A failed measurement is logged and leaves the last result.
 * @param {Places & { checkEveryMs?: number }} options
 */
export function createRisks({ checkEveryMs = CHECK_EVERY_MS, ...places }) {
  /** @type {RiskNotice[]} */
  let crossed = [];
  /** @type {Set<(crossed: RiskNotice[]) => void>} */
  const listeners = new Set();
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;

  async function check() {
    try {
      const next = (await measureRisks(places))
        .filter((r) => r.measured?.crossed)
        .map((r) => ({ name: r.name, heading: r.heading, line: /** @type {Measure} */ (r.measured).line, file: places.risks, at: r.at }));
      if (JSON.stringify(next) === JSON.stringify(crossed)) return;
      crossed = next;
      for (const fn of listeners) fn(crossed);
    } catch (err) {
      console.error('[risks] could not measure RISKS.md thresholds:', err);
    }
  }

  return {
    /** @returns {RiskNotice[]} */
    state: () => crossed,
    /** @param {(crossed: RiskNotice[]) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    start() {
      void check();
      timer = setInterval(() => void check(), checkEveryMs);
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
