/**
 * The daemon's omp sessions and the single ordered event log the browser replays.
 *
 * Every event for every session gets the next sequence number. A browser that reconnects
 * asks for events after the last one it saw; a fresh page gets the whole log. The log is
 * kept in memory, without what no window needs any more (omp/event-log.js).
 *
 * A session runs until it goes to sleep (`sleep.js`: idle and unused for a while) or the
 * daemon exits: no window owns one, so closing or switching a window never ends it. Asleep,
 * its conversation is in its journal, which windows show and a message resumes. A long one
 * left idle is compacted before its prompt cache expires (`idle-compaction.js`), and stays
 * awake until then.
 *
 * Whenever a session waits on its user (its final response, or a question: omp/activity.js),
 * its conversation becomes unread (`unread.js`) until the user reads it, whether or not a
 * window was open on it; but for a turn of quiet scheduled runs alone (omp/scheduled-runs.js),
 * which is not for its user to read unless it asks them something.
 *
 * How each awake session is doing (`SessionActivity`: working, asking, its running work and its
 * name) is summed up after each of its events and told to `onActivity` listeners whenever it
 * changes (null once the session ended), so a page can list every session without following
 * all their events.
 *
 * A rewind (`branch`) moves a session onto a new journal holding the conversation up to the
 * rewind; the one before keeps the path that was set aside. `onRewound` hears of that one, and
 * of the new one, once the session reports its new journal, so the old one can be put away
 * (archived: restorable) and what follows the conversation by its journal can move with it; and
 * `onRewoundId` of the conversation's new id once omp reports it (what is kept under the old one
 * moves to it).
 *
 * Each time a session's todo list changes (omp/todos.js: a `todo` result, `get_state`'s), `onTodo`
 * hears it with the conversation's id, so its plan (plans.js) shows the agent's steps.
 *
 * Each omp starts with what `launchWith` says then for its directory: what it appends to its
 * system prompt, what it adds to its environment, which of the daemon's own tools it is given
 * (`hostTools`, omp-session.js), the extension packages it loads (`extensions`: memory's)
 * and the settings overlays it loads (`overlays`: the account order
 * and its project's connector choices), which the daemon's settings change (plans.js, adhd.js, browser.js, accounts.js, connectors.js) and omp
 * keeps for the life of the process, and the model and effort a new conversation starts with
 * (no reason to sleep). A session started otherwise goes to sleep as soon as it is
 * idle (when the settings change, when its turn ends, or at the next
 * sweep), so the next message wakes its conversation as an omp launched now would run it.
 * `onLaunch` hears the directory of each omp launched.
 *
 * A conversation can be held by Google's Antigravity CLI instead (`harness: 'agy'`,
 * agy-session.js), started so or woken from a journal under `agy.root`: it runs as Antigravity
 * made it, so nothing above about what an omp is given, or idle compaction, applies to it.
 */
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
/** @import { HostTools, LaunchWith, OmpSession, SessionEventBody } from './omp-session.js' */
/** @import { IdleCompaction, IdleCompactionOptions } from './idle-compaction.js' */
/** @import { UnreadStore } from './unread.js' */

/** A session of any harness: omp's answers omp's own commands too (`command`, `sideQuestion`). @typedef {OmpSession | AcpSession} Session */

/**
 * @typedef {{
 *   bootId: string,
 *   create(options: { cwd: string, resume: string | null, fork: string | null, harness?: Harness }): SessionMeta,
 *   wake(options: { cwd: string, resume: string, harness?: Harness }): { session: SessionMeta, created: boolean },
 *   get(id: string): Session | null,
 *   harnessOf(file: string): Harness,
 *   list(): SessionMeta[],
 *   writing(file: string): SessionMeta | null,
 *   wrote(file: string): boolean,
 *   seen(id: string): void,
 *   idle(id: string): boolean,
 *   working(id: string): boolean,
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

/** How often the hub looks for sessions to put to sleep or compact, at most: idle compaction lapses a minute late. */
const SWEEP_MS = 30_000;

/** How a session is doing, as its transcript tells it. @param {Transcript} transcript @returns {SessionActivity} */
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
 *   harnesses?: Harnesses | null,
 * }} options `idleCompaction`: compacts while `on()` (the user's setting); none when null.
 *   `onTurnEnded` hears each time a session's agent hands its turn back, with the session as its events tell it,
 *   the items of that turn (empty if the hub did not see it start) and whether it was quiet scheduled runs alone.
 *   `launchWith` is how an omp launched now runs. `harnesses` is the ACP profile registry.
 * @returns {Hub}
 */
export function createHub({ ompPath, unread, now = daemonNow, launch = launchOmp, sleepAfterMs = SLEEP_AFTER_MS, idleCompaction = null, onRewound = () => {}, onRewoundId = () => {}, onTurnEnded = () => {}, onTodo = () => {}, launchWith = () => ({ appendSystemPrompt: APPEND_SYSTEM_PROMPT, env: {}, hostTools: NO_HOST_TOOLS, extensions: [], overlays: [], thinking: null, model: null }), onLaunch = () => {}, harnesses = null }) {
  const bootId = randomBytes(6).toString('hex');
  /** @type {SessionEvent[]} */
  let log = [];
  let latest = 0;
  /** @type {Map<string, Session>} */
  const sessions = new Map();
  /**
   * How each session is doing (read from its events, as windows read them), when it last did
   * anything or was used, when it compacts while idle, the journal and id it left in a rewind
   * until it reports its new ones, where in its transcript the turn under way started, and whether
   * the turn handed back waits on a background job, whose result carries it on (`resumes`).
   * @type {Map<string, { transcript: Transcript, usedAt: number, compaction: IdleCompaction, summary?: SessionActivity, rewoundFrom?: string | null, rewoundId?: string | null, turnFrom?: number, resumes?: boolean }>}
   */
  const activity = new Map();
  /** @type {Set<(event: SessionEvent) => void>} */
  const listeners = new Set();
  /** @type {Set<(session: string, activity: SessionActivity | null) => void>} */
  const activityListeners = new Set();

  /** Reports `body` as an event of `session`; answers the time stamped on it. @param {string} session @param {SessionEventBody} body */
  function emit(session, body) {
    // A frame is kept, and sent, without what no window reads of it (event-log.js `slimFrame`).
    const kept = body.kind === 'frame' ? { ...body, frame: slimFrame(body.frame) } : body;
    const event = /** @type {SessionEvent} */ ({ ...kept, seq: ++latest, at: now(), session });
    log.push(event);
    log = withoutSpent(log, event);
    const seen = activity.get(session);
    /** How the session's activity changed with this event: undefined if it did not. @type {SessionActivity | null | undefined} */
    let changed;
    /** Whether this event ends a turn of quiet scheduled runs alone, which hands nothing back to the user. */
    let quiet = false;
    const signal = signalOf(event);
    if (seen) {
      const file = seen.transcript.meta?.sessionFile ?? null;
      const todo = seen.transcript.todo;
      // omp starts a turn before it adds the prompt that starts it; the prompts it takes while the
      // agent works (follow-ups) join the turn under way, and so does what a background job's
      // result has the agent do after a turn that waited on it.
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
      // A session that ended has nothing left to follow.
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
  /** Awake with nothing under way. @param {Session} session @param {Transcript} transcript */
  const idleNow = (session, transcript) => sleepsNow({ meta: session.meta(), transcript, usedAt: 0 }, 0, 0);
  /** Which harness a journal belongs to, from its root and (for user ACP profiles) its header. @param {string} file @returns {Harness} */
  function harnessOf(file) {
    if (!harnesses) return 'omp';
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
  /** How an omp runs for the life of its process (its tools by name), excluding the model and effort a fresh conversation starts with. @param {LaunchWith} launch */
  const launchKey = (launch) => JSON.stringify([launch.appendSystemPrompt, Object.entries(launch.env).sort(), launch.hostTools.tools.map((t) => t.name), launch.extensions, launch.overlays.map((o) => o.text)]);
  /** How an ACP profile runs for the life of its process; changing or removing the profile puts idle sessions to sleep. @param {AcpProfile | null} profile */
  const acpLaunchKey = (profile) => (profile ? JSON.stringify(['acp', profile.id, profile.base, profile.command]) : 'removed');
  /** How each session was launched (`launchKey` or `acpLaunchKey`), by session. @type {Map<string, string>} */
  const launchedWith = new Map();
  /**
   * Puts session `id` to sleep if it is idle and runs otherwise than a session launched now would:
   * it wakes with the updated settings or profile.
   * @param {string} id
   */
  function sleepIfOutdated(id) {
    const session = sessions.get(id);
    const seen = activity.get(id);
    if (!session || !seen || !launchedWith.has(id) || !idleNow(session, seen.transcript)) return;
    const meta = session.meta();
    const current = meta.harness === 'omp' ? launchKey(launchWith(meta.cwd)) : acpLaunchKey(harnesses?.acp(meta.harness) ?? null);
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
      profile = harnesses?.acp(targetHarness) ?? null;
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
    wake({ cwd, resume, harness = 'omp' }) {
      const existing = writing(resume);
      if (existing) return { session: existing, created: false };
      return { session: create({ cwd, resume, fork: null, harness }), created: true };
    },
    harnessOf,
    get: (id) => sessions.get(id) ?? null,
    list: metas,
    writing,
    // A journal one of this daemon's sessions wrote, wherever omp keeps it, may be read back.
    wrote: (file) => metas().some((m) => m.sessionFile === file),
    seen(id) {
      const seen = activity.get(id);
      if (seen) seen.usedAt = now();
    },
    // Awake with nothing under way: it could go to sleep this moment.
    idle(id) {
      const session = sessions.get(id);
      const seen = activity.get(id);
      return Boolean(session && seen && idleNow(session, seen.transcript));
    },
    // Its agent is on a turn now.
    working: (id) => activity.get(id)?.transcript.streaming === true,
    since: (seq) => log.filter((event) => event.seq > seq),
    // The log is in seq order: found by bisection.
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
    // What `launchWith` says may have changed: idle sessions started otherwise sleep now.
    launchChanged() {
      for (const id of sessions.keys()) sleepIfOutdated(id);
    },
  };
}
