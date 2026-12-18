/** The daemon's omp sessions and the single ordered event log the browser replays. */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { daemonNow } from './clock.js';
import { IDLE_COMPACT, createIdleCompaction, followIdleCompaction, idleCompactionNow } from './idle-compaction.js';
import { APPEND_SYSTEM_PROMPT, NO_HOST_TOOLS, SessionNotRunning, launchOmp } from './omp-session.js';
import { launchAcp } from './acp-session.js';
import { SLEEP_AFTER_MS, sleepsNow } from './sleep.js';
import { OMP_ID } from './unread.js';
import { signalOf, waitsOnUser } from '../src/omp/activity.js';
import { slimFrame, withoutSpent } from '../src/omp/event-log.js';
import { applyEvent, conversationName, createTranscript } from '../src/omp/transcript.js';
import { runningWork } from '../src/omp/running-work.js';
import { quietTurn } from '../src/omp/scheduled-runs.js';
/** @import { Harness, SessionActivity, SessionEvent, SessionMeta } from './wire.js' */
/** @import { AcpSession } from './acp-session.js' */
/** @import { AcpProfile, Harnesses } from './harnesses.js' */
/** @import { Item, Transcript } from '../src/omp/transcript.js' */
/** @import { TodoPhase } from '../src/omp/todos.js' */
/** @import { LaunchWith, OmpSession, SessionEventBody } from './omp-session.js' */
/** @import { IdleCompaction, IdleCompactionOptions } from './idle-compaction.js' */
/** @import { UnreadStore } from './unread.js' */

/** @typedef {OmpSession | AcpSession} Session */

/**
 * @typedef {{
 *   bootId: string,
 *   create(options: { cwd: string, resume: string | null, fork: string | null, harness?: Harness }): SessionMeta,
 *   wake(options: { cwd: string, resume: string }): { session: SessionMeta, created: boolean },
 *   get(id: string): Session | null,
 *   harnessOf(file: string): Harness,
 *   list(): SessionMeta[],
 *   writing(file: string): SessionMeta | null,
 *   wrote(file: string): boolean,
 *   seen(id: string): void,
 *   idle(id: string): boolean,
 *   working(id: string): boolean,
 *   providerOf(id: string): string | null,
 *   since(seq: number): SessionEvent[],
 *   event(seq: number): SessionEvent | null,
 *   latest(): number,
 *   subscribe(fn: (event: SessionEvent) => void): () => void,
 *   activity(): Record<string, SessionActivity>,
 *   onActivity(fn: (session: string, activity: SessionActivity | null) => void): () => void,
 *   closeAll(): Promise<void>,
 *   launchChanged(): void,
 * }} Hub
 */

const SWEEP_MS = 30_000;

/** @param {Transcript} transcript @returns {SessionActivity} */
const summarize = (transcript) => {
  const work = runningWork(transcript);
  return {
    working: transcript.streaming || transcript.compacting !== null,
    asking: transcript.dialogs.length > 0,
    work: work.length,
    subagents: work.filter((w) => w.kind === 'subagent').map(({ key, label, startedAt }) => ({ key, label, startedAt })),
    name: conversationName(transcript),
  };
};

/** @param {SessionActivity['subagents']} a @param {SessionActivity['subagents']} b */
const sameSubagents = (a, b) => a.length === b.length && a.every((s, i) => s.key === b[i].key && s.label === b[i].label && s.startedAt === b[i].startedAt);

/** @param {SessionActivity} a @param {SessionActivity} b */
const sameActivity = (a, b) =>
  a.working === b.working && a.asking === b.asking && a.work === b.work && a.name === b.name && sameSubagents(a.subagents, b.subagents);

/**
 * @param {{
 *   ompPath: string, unread: Pick<UnreadStore, 'awaited'>, now?: () => number, launch?: typeof launchOmp,
 *   sleepAfterMs?: number, idleCompaction?: IdleCompactionOptions & { on(): boolean } | null, onRewound?: (file: string, next: string | null) => void,
 *   onRewoundId?: (from: string, to: string) => void, onTurnEnded?: (transcript: Transcript, turn: Item[], quiet: boolean) => void,
 *   onTodo?: (ompId: string, phases: TodoPhase[]) => void, launchWith?: (cwd: string) => LaunchWith, onLaunch?: (cwd: string) => void,
 *   harnesses: Harnesses,
 * }} options
 * @returns {Hub}
 */
export function createHub({ ompPath, unread, now = daemonNow, launch = launchOmp, sleepAfterMs = SLEEP_AFTER_MS, idleCompaction = null, onRewound = () => {}, onRewoundId = () => {}, onTurnEnded = () => {}, onTodo = () => {}, launchWith = () => ({ appendSystemPrompt: APPEND_SYSTEM_PROMPT, env: {}, hostTools: NO_HOST_TOOLS, extensions: [], overlays: [], thinking: null, model: null }), onLaunch = () => {}, harnesses }) {
  const bootId = randomBytes(6).toString('hex');
  /** @type {SessionEvent[]} */
  let log = [];
  let latest = 0;
  /** @type {Map<string, Session>} */
  const sessions = new Map();
  /** @type {Map<string, { transcript: Transcript, usedAt: number, compaction: IdleCompaction, summary?: SessionActivity, rewoundFrom?: string | null, rewoundId?: string | null, turnFrom?: number, resumes?: boolean }>} */
  const activity = new Map();
  /** @type {Set<(event: SessionEvent) => void>} */
  const listeners = new Set();
  /** @type {Set<(session: string, activity: SessionActivity | null) => void>} */
  const activityListeners = new Set();

  /** @param {string} session @param {SessionEventBody} body */
  function emit(session, body) {
    const kept = body.kind === 'frame' ? { ...body, frame: slimFrame(body.frame) } : body;
    const event = /** @type {SessionEvent} */ ({ ...kept, seq: ++latest, at: now(), session });
    log.push(event);
    log = withoutSpent(log, event);
    const seen = activity.get(session);
    /** @type {SessionActivity | null | undefined} */
    let changed;
    let quiet = false;
    const signal = signalOf(event);
    if (seen) {
      const file = seen.transcript.meta?.sessionFile ?? null;
      const todo = seen.transcript.todo;
      // omp starts a turn before adding its prompt; follow-ups and background-job resumptions join the turn under way.
      if (signal?.kind === 'turnStart' && !seen.transcript.streaming) {
        if (!seen.resumes) seen.turnFrom = seen.transcript.items.length;
        seen.resumes = false;
      }
      applyEvent(seen.transcript, event);
      const conversation = seen.transcript.meta?.ompId;
      if (seen.transcript.todo && seen.transcript.todo !== todo && conversation && OMP_ID.test(conversation)) onTodo(conversation, seen.transcript.todo.phases);
      if (idleCompaction) followIdleCompaction(seen.compaction, event, idleCompaction);
      seen.usedAt = event.at;
      if (event.kind === 'frame' && event.frame.type === 'response' && event.frame.command === 'branch' && event.frame.success) {
        seen.rewoundFrom = file;
        seen.rewoundId = seen.transcript.meta?.ompId ?? null;
      } else if (event.kind === 'session') {
        if (seen.rewoundFrom && event.meta.sessionFile !== seen.rewoundFrom) {
          onRewound(seen.rewoundFrom, event.meta.sessionFile);
          seen.rewoundFrom = null;
        }
        if (seen.rewoundId && event.meta.ompId && event.meta.ompId !== seen.rewoundId) {
          onRewoundId(seen.rewoundId, event.meta.ompId);
          seen.rewoundId = null;
        }
      }
      if (signal?.kind === 'turnEnd') {
        if (signal.handsBack) {
          const turn = seen.turnFrom === undefined ? [] : seen.transcript.items.slice(seen.turnFrom);
          quiet = quietTurn(turn);
          seen.resumes = signal.resumes;
          onTurnEnded(seen.transcript, turn, quiet);
        }
        sleepIfOutdated(session);
      }
      const status = seen.transcript.meta?.status;
      if (status === 'exited' || status === 'failed') {
        activity.delete(session);
        launchedWith.delete(session);
        changed = null;
      } else {
        const summary = summarize(seen.transcript);
        if (!seen.summary || !sameActivity(seen.summary, summary)) changed = seen.summary = summary;
      }
    }
    for (const fn of listeners) fn(event);
    if (changed !== undefined) for (const fn of activityListeners) fn(session, changed);
    const ompId = seen?.transcript.meta?.ompId;
    if (ompId && OMP_ID.test(ompId) && waitsOnUser(signal) && !quiet) void unread.awaited(ompId, event.at);
    return event.at;
  }

  const metas = () => [...sessions.values()].map((s) => s.meta());
  /** @param {Session} session @param {Transcript} transcript */
  const idleNow = (session, transcript) => sleepsNow({ meta: session.meta(), transcript, usedAt: 0 }, 0, 0);
  /** @param {string} file @returns {Harness} */
  function harnessOf(file) {
    const abs = resolve(file);
    if (abs.startsWith(resolve(harnesses.agyRoot) + sep)) return 'agy';
    if (abs.startsWith(resolve(harnesses.acpRoot) + sep)) {
      try {
        const first = readFileSync(abs, 'utf8').split('\n', 1)[0];
        const header = JSON.parse(first);
        if (typeof header?.harness === 'string' && header.harness) return header.harness;
      } catch {}
      return 'acp';
    }
    return 'omp';
  }
  /** Excludes model and effort, which only apply to a fresh conversation. @param {LaunchWith} launch */
  const launchKey = (launch) => JSON.stringify([launch.appendSystemPrompt, Object.entries(launch.env).sort(), launch.hostTools.tools.map((t) => t.name), launch.extensions, launch.overlays.map((o) => o.text)]);
  /** @param {AcpProfile | null} profile */
  const acpLaunchKey = (profile) => (profile ? JSON.stringify(['acp', profile.id, profile.base, profile.command]) : 'removed');
  /** @type {Map<string, string>} */
  const launchedWith = new Map();
  /** @param {string} id */
  function sleepIfOutdated(id) {
    const session = sessions.get(id);
    const seen = activity.get(id);
    if (!session || !seen || !launchedWith.has(id) || !idleNow(session, seen.transcript)) return;
    const meta = session.meta();
    const current = meta.harness === 'omp' ? launchKey(launchWith(meta.cwd)) : acpLaunchKey(harnesses.acp(meta.harness));
    if (launchedWith.get(id) !== current) void session.close();
  }
  const sweep = setInterval(() => {
    const at = now();
    for (const [id, session] of sessions) {
      const seen = activity.get(id);
      if (!seen) continue;
      const compaction = idleCompaction?.on() ? idleCompactionNow(seen.compaction, at) : null;
      if (compaction === 'due' && session.meta().capabilities.includes('compaction') && 'command' in session && idleNow(session, seen.transcript)) {
        seen.compaction.dueAt = null;
        session.command(IDLE_COMPACT).response.catch(() => {});
      } else if (compaction !== 'waiting' && sleepsNow({ meta: session.meta(), ...seen }, at, sleepAfterMs)) {
        void session.close();
      } else {
        sleepIfOutdated(id);
      }
    }
  }, Math.min(SWEEP_MS, sleepAfterMs, idleCompaction?.afterMs ?? SWEEP_MS));
  sweep.unref();

  /** @param {{ cwd: string, resume: string | null, fork: string | null, harness?: Harness }} options */
  function create({ cwd, resume, fork, harness = 'omp' }) {
    const targetHarness = resume ? harnessOf(resume) : harness;
    /** @type {AcpProfile | null} */
    let profile = null;
    if (targetHarness !== 'omp') {
      profile = harnesses.acp(targetHarness);
      if (!profile) throw new SessionNotRunning(`Harness profile "${targetHarness}" was removed; add it back in Config to continue this conversation`);
      if (!profile.installed) throw new SessionNotRunning(`${profile.name} is not installed (${profile.command[0] || targetHarness})`);
    }
    const id = `s_${randomBytes(4).toString('hex')}`;
    // Followed before launching: the launch reports the session's first events at once.
    activity.set(id, { transcript: createTranscript(), usedAt: now(), compaction: createIdleCompaction() });
    /** @type {Session} */
    let session;
    if (profile) {
      launchedWith.set(id, acpLaunchKey(profile));
      session = launchAcp({ id, cwd, resume, profile, now, emit: (body) => emit(id, body) });
    } else {
      const how = launchWith(cwd);
      launchedWith.set(id, launchKey(how));
      session = launch({ id, cwd, resume, fork, ompPath, now, ...how, emit: (body) => emit(id, body) });
      onLaunch(cwd);
    }
    sessions.set(id, session);
    return session.meta();
  }

  // Two processes must never write one journal: resuming it twice, or archiving it under one.
  /** @param {string} file */
  const writing = (file) => metas().find((m) => (m.status === 'starting' || m.status === 'ready') && m.sessionFile === file) ?? null;

  return {
    bootId,
    create,
    /** Checks for an existing writer on `resume` and launches a session in one synchronous step. */
    wake({ cwd, resume }) {
      const existing = writing(resume);
      if (existing) return { session: existing, created: false };
      return { session: create({ cwd, resume, fork: null }), created: true };
    },
    harnessOf,
    get: (id) => sessions.get(id) ?? null,
    list: metas,
    writing,
    // Only journals this daemon's sessions wrote may be read back.
    wrote: (file) => metas().some((m) => m.sessionFile === file),
    seen(id) {
      const seen = activity.get(id);
      if (seen) seen.usedAt = now();
    },
    idle(id) {
      const session = sessions.get(id);
      const seen = activity.get(id);
      return Boolean(session && seen && idleNow(session, seen.transcript));
    },
    working: (id) => activity.get(id)?.transcript.streaming === true,
    providerOf: (id) => activity.get(id)?.transcript.session.model?.provider ?? null,
    since: (seq) => log.filter((event) => event.seq > seq),
    event(seq) {
      let lo = 0;
      let hi = log.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (log[mid].seq < seq) lo = mid + 1;
        else hi = mid;
      }
      return log[lo]?.seq === seq ? log[lo] : null;
    },
    latest: () => latest,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    activity: () => Object.fromEntries([...activity].flatMap(([id, seen]) => (seen.summary ? [[id, seen.summary]] : []))),
    onActivity(fn) {
      activityListeners.add(fn);
      return () => activityListeners.delete(fn);
    },
    async closeAll() {
      clearInterval(sweep);
      await Promise.all([...sessions.values()].map((s) => s.close()));
    },
    launchChanged() {
      for (const id of sessions.keys()) sleepIfOutdated(id);
    },
  };
}
