/**
 * A subagent followed from its journal (daemon/subagents.js), for the windows that show its work
 * or a part of it (widgets/subagent.js, widgets/shell.js): its transcript and how it stands, read
 * again each time the daemon says the journal changed, only the messages not read yet (omp's
 * journal holds a message once it is whole).
 */
import { DaemonError } from '../daemon/client.js';
import { errorMessage } from '../ui/format.js';
import { appendMessages, createTranscript, startTool } from './transcript.js';
import { asSent, parentOf } from './subagents.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SubagentState, SubagentView } from '../../daemon/wire.js' */
/** @import { Transcript } from './transcript.js' */

/**
 * Follows the journal `show` names, until it names another (or none). `onChange` hears every
 * change to what is known of it.
 * @param {DaemonClient} daemon @param {() => void} onChange
 */
export function followSubagent(daemon, onChange) {
  /** The journal followed. @type {string | null} */
  let shown = null;
  /** @type {Transcript} */
  let state = createTranscript();
  /** How many of its messages were read. */
  let have = 0;
  /** Who sent each prompt another agent sent it, by its item's key (`asSent`). @type {Map<string, string>} */
  let senders = new Map();
  /** @type {SubagentState | null} */
  let info = null;
  /** @type {string | null} */
  let model = null;
  /** The journal of the conversation it works in. @type {string | null} */
  let root = null;
  /** Its journal is not there (yet): omp writes it as the subagent starts. */
  let missing = false;
  let error = '';
  /** A read under way, and whether news came meanwhile (read again after it). */
  let reading = false;
  let again = false;
  /** How many times the transcript was started over: what was drawn from an earlier one is old. */
  let restarts = 0;
  let stopped = false;
  let stopWatching = () => {};

  /** Starts over on journal `file` (none: nothing to follow). @param {string | null} file */
  function show(file) {
    stopWatching();
    shown = file;
    state = createTranscript();
    have = 0;
    senders = new Map();
    info = null;
    model = null;
    root = null;
    missing = false;
    error = '';
    again = false;
    restarts++;
    // Read now, so a journal that cannot be read says why; then each time the daemon says it
    // changed (and once as watching starts, which finds nothing new to read).
    stopWatching = file ? daemon.watchSubagent(file, read) : () => {};
    read();
    onChange();
  }

  /** Reads what is new in the journal, one read at a time. */
  function read() {
    const file = shown;
    if (!file || stopped) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    daemon
      .subagent(file, have)
      .then((view) => {
        if (file !== shown) return;
        // Fewer messages than were read: the journal is not the one read (rewritten): start over.
        if (view.count < have) {
          show(file);
          return;
        }
        take(view);
      })
      .catch((err) => {
        if (file !== shown) return;
        if (err instanceof DaemonError && err.status === 404) missing = true;
        else error = errorMessage(err);
      })
      .finally(() => {
        reading = false;
        if (again && file === shown) {
          again = false;
          read();
        }
        if (!stopped) onChange();
      });
  }

  /** @param {SubagentView} view */
  function take(view) {
    missing = false;
    error = '';
    const parent = parentOf(view.subagent.id);
    const messages = view.conversation.messages.map((m, i) => {
      const { message, from } = asSent(m, parent);
      if (from) senders.set(`seed:${view.from + i}`, from);
      return message;
    });
    appendMessages(state, messages, view.from);
    have = view.count;
    info = view.subagent;
    model = view.conversation.model;
    root = view.root;
    // What it runs is followed while it runs; once it is not, nothing of it is.
    state.streaming = info.status === 'running';
    if (!state.streaming) state.jobs.clear();
    for (const start of info.running) startTool(state, start);
  }

  return {
    show,
    file: () => shown,
    transcript: () => state,
    senders: () => senders,
    /** How it stands; null until its journal is read. */
    info: () => info,
    model: () => model,
    root: () => root,
    missing: () => missing,
    error: () => error,
    restarts: () => restarts,
    destroy() {
      stopped = true;
      stopWatching();
    },
  };
}
