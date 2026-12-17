/** A subagent followed from its journal (daemon/subagents.js), for the windows that show its work or a part of it (widgets/subagent.js, widgets/shell.js). */
import { DaemonError } from '../daemon/client.js';
import { errorMessage } from '../ui/format.js';
import { appendMessages, createTranscript, startTool } from './transcript.js';
import { asSent, parentOf } from './subagents.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SubagentState, SubagentView } from '../../daemon/wire.js' */
/** @import { Transcript } from './transcript.js' */

/** @param {DaemonClient} daemon @param {() => void} onChange */
export function followSubagent(daemon, onChange) {
  /** @type {string | null} */
  let shown = null;
  /** @type {Transcript} */
  let state = createTranscript();
  let have = 0;
  /** @type {Map<string, string>} */
  let senders = new Map();
  /** @type {SubagentState | null} */
  let info = null;
  /** @type {string | null} */
  let model = null;
  /** @type {string | null} */
  let root = null;
  let missing = false;
  let error = '';
  let reading = false;
  let again = false;
  let restarts = 0;
  let stopped = false;
  let stopWatching = () => {};

  /** @param {string | null} file */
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
    stopWatching = file ? daemon.watchSubagent(file, read) : () => {};
    read();
    onChange();
  }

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
    state.streaming = info.status === 'running';
    if (!state.streaming) state.jobs.clear();
    for (const start of info.running) startTool(state, start);
  }

  return {
    show,
    file: () => shown,
    transcript: () => state,
    senders: () => senders,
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
