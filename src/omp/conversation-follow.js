/** A conversation followed by a window that is not its agent window. */
import { DaemonError } from '../daemon/client.js';
import { errorMessage } from '../ui/format.js';
import { isRunning } from '../sessions/running.js';
import { addPage, placeOf } from './latest.js';
import { applyEvent, createTranscript, seedConversation } from './transcript.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Transcript } from './transcript.js' */

/** @param {DaemonClient} daemon @param {string} id @returns {Promise<void>} */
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
    if (settled) off();
  });

/** @typedef {{ sessionFile: string | null, session: string | null }} Followed */

/** @param {DaemonClient} daemon @param {() => Followed} target @param {() => void} onChange */
export function followConversation(daemon, target, onChange) {
  /** @type {Transcript} */
  let state = createTranscript();
  /** @type {string | null} */
  let file = null;
  /** @type {string | null} */
  let session = null;
  /** @type {string | null} */
  let cwd = null;
  /** @type {'unread' | 'reading' | 'read' | 'missing' | { error: string }} */
  let journal = 'unread';
  let reads = 0;
  /** @type {Promise<string> | null} */
  let waking = null;
  let readingAll = false;
  let era = 0;
  let started = false;
  let stopped = false;
  let unsubscribe = () => {};

  function holder() {
    const held = file ? daemon.sessions().find((m) => isRunning(m) && m.sessionFile === file) : undefined;
    if (held) return held.id;
    const { session: known } = target();
    const own = known ? daemon.meta(known) : null;
    return own && isRunning(own) ? own.id : null;
  }

  /** @param {string} id */
  function follow(id) {
    unsubscribe();
    reads++;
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
  const offReset = daemon.onReset(() => {
    unsubscribe();
    unsubscribe = () => {};
    session = null;
    journal = 'unread';
    sync();
  });

  return {
    start,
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
    file: () => file,
    session() {
      const meta = session ? daemon.meta(session) : null;
      return meta && isRunning(meta) ? meta.id : null;
    },
    reading: () => journal === 'reading' || readingAll || (session !== null && state.items.length === 0 && daemon.meta(session)?.status === 'starting'),
    error: () => (typeof journal === 'object' ? journal.error : null),
    /** Reads what the stream left out of a long conversation, as a window needs a step of it that `transcript` lacks. */
    readAll() {
      const { earlier } = state;
      const want = file;
      if (earlier === null || !want || readingAll || typeof journal === 'object') return;
      readingAll = true;
      const to = state;
      const mine = era;
      daemon
        .conversation(want)
        .then((whole) => {
          addPage(to, { ...whole, messages: whole.messages.slice(0, placeOf(whole.messages, earlier)) });
        })
        .catch((err) => {
          if (mine === era) journal = { error: errorMessage(err) };
        })
        .finally(() => {
          readingAll = false;
          if (!stopped) onChange();
        });
    },
    /** @returns {Promise<string>} */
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
