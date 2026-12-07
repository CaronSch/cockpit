/**
 * A conversation followed by a window that is not its agent window: one showing a part of it (a
 * shell command its agent runs: widgets/shell.js), or asking its agent a side question about
 * something else (a subagent's work: widgets/subagent.js). Its transcript is built as the agent
 * window builds its own: from its session's events while a session holds it, else read from its
 * journal; `wake` starts a session for it when something needs omp.
 */
import { DaemonError } from '../daemon/client.js';
import { errorMessage } from '../ui/format.js';
import { isRunning } from '../sessions/running.js';
import { applyEvent, createTranscript, seedConversation } from './transcript.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Transcript } from './transcript.js' */

/**
 * Resolves once session `id` is ready; rejects if it ends first.
 * @param {DaemonClient} daemon @param {string} id @returns {Promise<void>}
 */
export const untilReady = (daemon, id) =>
  new Promise((resolve, reject) => {
    let settled = false;
    let off = () => {};
    off = daemon.subscribe(id, (event) => {
      if (settled || event.kind !== 'session' || event.meta.status === 'starting') return;
      settled = true;
      off();
      if (event.meta.status === 'ready') resolve();
      else reject(new Error(event.meta.error ?? 'The agent exited before it was ready'));
    });
    if (settled) off(); // settled during the synchronous replay, before `off` was assigned
  });

/**
 * A conversation to follow: its journal (null: omp has written none yet) and the session last
 * known to hold it.
 * @typedef {{ sessionFile: string | null, session: string | null }} Followed
 */

/**
 * Follows the conversation `target` names, once `start` (or `wake`) is called; `reset` drops it
 * when `target` names another. `onChange` hears every change to what is known of it.
 * @param {DaemonClient} daemon @param {() => Followed} target @param {() => void} onChange
 */
export function followConversation(daemon, target, onChange) {
  /** @type {Transcript} */
  let state = createTranscript();
  /** The conversation's journal: as `target` named it, then as the session holding it reports it (a rewind moves it). @type {string | null} */
  let file = null;
  /** The session whose events build the transcript; null while it is read from the journal. @type {string | null} */
  let session = null;
  /** Its directory, as the journal says, for waking it. @type {string | null} */
  let cwd = null;
  /** Where its journal stands: not asked for, being read, read, not there, or why it could not be read. @type {'unread' | 'reading' | 'read' | 'missing' | { error: string }} */
  let journal = 'unread';
  /** Journal reads asked for: an answer to any but the last is old. */
  let reads = 0;
  /** Waking the conversation: resolves with the session once it is ready. @type {Promise<string> | null} */
  let waking = null;
  /** Bumped by `reset`: a wake begun before it was for the conversation dropped. */
  let era = 0;
  let started = false;
  let stopped = false;
  let unsubscribe = () => {};

  /** The running session holding the conversation: the one its journal names, else the one it was last known in. */
  function holder() {
    const held = file ? daemon.sessions().find((m) => isRunning(m) && m.sessionFile === file) : undefined;
    if (held) return held.id;
    const { session: known } = target();
    const own = known ? daemon.meta(known) : null;
    return own && isRunning(own) ? own.id : null;
  }

  /**
   * Builds the transcript from session `id`'s events, from its start. While it starts (woken
   * from its journal, its history not replayed yet), what was read stays until it is ready.
   * @param {string} id
   */
  function follow(id) {
    unsubscribe();
    reads++; // a journal being read is no longer wanted
    session = id;
    let next = createTranscript();
    const keep = state.items.length > 0;
    if (!keep) state = next;
    unsubscribe = daemon.subscribe(id, (event) => {
      applyEvent(next, event);
      if (event.kind === 'session') {
        if (event.meta.sessionFile) file = event.meta.sessionFile;
        if (event.meta.status !== 'starting') state = next;
      }
      onChange();
    });
    journal = 'unread';
    onChange();
  }

  /** Reads the conversation from its journal. */
  function read() {
    const want = file;
    if (!want) {
      journal = 'missing';
      return onChange();
    }
    const mine = ++reads;
    journal = 'reading';
    daemon
      .conversation(want)
      .then((conversation) => {
        if (mine !== reads || stopped) return;
        state = createTranscript();
        seedConversation(state, conversation);
        cwd = conversation.cwd;
        journal = 'read';
      })
      .catch((err) => {
        if (mine !== reads || stopped) return;
        journal = err instanceof DaemonError && err.status === 404 ? 'missing' : { error: errorMessage(err) };
      })
      .finally(() => {
        if (mine === reads && !stopped) onChange();
      });
  }

  /** Follows the session holding the conversation, if one does; else reads its journal, once. A session that ended leaves what it showed. */
  function sync() {
    if (!started || stopped) return;
    const id = holder();
    if (id && id !== session) follow(id);
    else if (!id && session === null && journal === 'unread') read();
  }

  function start() {
    if (started || stopped) return;
    started = true;
    file = target().sessionFile;
    sync();
  }

  const offSessions = daemon.onSessions(sync);
  // The daemon restarted: its sessions are gone, and the conversation is in its journal.
  const offReset = daemon.onReset(() => {
    unsubscribe();
    unsubscribe = () => {};
    session = null;
    journal = 'unread';
    sync();
  });

  return {
    start,
    /**
     * Forgets the conversation followed: `target` names another now (or none), which `start` or
     * `wake` follows.
     */
    reset() {
      unsubscribe();
      unsubscribe = () => {};
      reads++;
      era++;
      state = createTranscript();
      file = null;
      session = null;
      cwd = null;
      journal = 'unread';
      waking = null;
      started = false;
    },
    transcript: () => state,
    /** The conversation's journal, as it is now known. */
    file: () => file,
    /** The session holding the conversation, while one runs. */
    session() {
      const meta = session ? daemon.meta(session) : null;
      return meta && isRunning(meta) ? meta.id : null;
    },
    /** Whether its transcript is still on its way: its journal being read, or its session starting with nothing to show yet. */
    reading: () => journal === 'reading' || (session !== null && state.items.length === 0 && daemon.meta(session)?.status === 'starting'),
    /** Why its journal could not be read, if it could not. */
    error: () => (typeof journal === 'object' ? journal.error : null),
    /**
     * The session holding the conversation, once it is ready: the one that does, else a new one
     * resuming its journal. Rejects when there is no journal to resume, or omp cannot start.
     * @returns {Promise<string>}
     */
    wake() {
      start();
      if (session && daemon.meta(session)?.status === 'ready') return Promise.resolve(session);
      if (waking) return waking;
      const mine = era;
      const current = () => {
        if (mine !== era) throw new Error('The window shows another conversation now');
      };
      const wake = (async () => {
        let id = holder();
        if (!id) {
          if (!file) throw new Error('Its conversation has ended, and omp kept no journal to resume');
          const dir = cwd ?? (await daemon.conversation(file)).cwd;
          current();
          // Woken meanwhile (another window)? Then that one.
          id = holder() ?? (await daemon.createSession({ cwd: dir || '~', resume: file })).id;
          current();
        }
        if (id !== session) follow(id);
        await untilReady(daemon, id);
        return id;
      })().finally(() => {
        if (waking === wake) waking = null;
      });
      waking = wake;
      return wake;
    },
    destroy() {
      stopped = true;
      unsubscribe();
      offSessions();
      offReset();
    },
  };
}

/** @typedef {ReturnType<typeof followConversation>} ConversationFollow */
