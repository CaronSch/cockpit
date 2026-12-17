/**
 * What an agent's events mean for its user (`signalOf`): a turn starting, a turn ending (handed back
 * to the user, or carried on), a question the agent stops to ask.
 */
import { handsTurnBack } from './transcript.js';
import { permissionQuestion } from '../agy/transcript.js';
/** @import { SessionEvent } from '../../daemon/wire.js' */

/** Dialogs that hold the agent until the user answers (not `notify`, a passing toast); Stats counts each kind. */
export const ASKING = new Set(['select', 'confirm', 'input', 'editor', 'ask', 'form']);

/**
 * What an event means for its user.
 * @typedef {{ kind: 'turnStart' } | { kind: 'turnEnd', handsBack: boolean, resumes: boolean } | { kind: 'asks', question: string | null, form: string | null }} Signal
 */

/** @type {Signal} */
const TURN_START = Object.freeze({ kind: 'turnStart' });

/** @param {unknown} value @returns {string | null} */
const textOf = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** What `event` means for its user, or null for an event that means nothing of the kind. @param {SessionEvent} event @returns {Signal | null} */
export function signalOf(event) {
  if (event.kind === 'acp') {
    const { dir, message } = event;
    if (dir === 'out' && message.method === 'session/prompt') return TURN_START;
    // ACP's turn is its prompt's: answered, the turn is the user's.
    if (dir === 'in' && event.answers === 'session/prompt') return { kind: 'turnEnd', handsBack: true, resumes: false };
    if (dir === 'in' && message.method === 'session/request_permission') return { kind: 'asks', question: permissionQuestion(message.params), form: null };
    return null;
  }
  if (event.kind !== 'frame') return null;
  const frame = /** @type {Record<string, any>} */ (event.frame);
  switch (frame.type) {
    case 'agent_start':
      return TURN_START;
    case 'agent_end':
      return { kind: 'turnEnd', handsBack: handsTurnBack(frame), resumes: frame.awaitingAsyncWork === true };
    case 'extension_ui_request':
      if (!ASKING.has(frame.method)) return null;
      if (frame.method === 'form') return { kind: 'asks', question: null, form: String(frame.html ?? '') };
      return { kind: 'asks', question: textOf(frame.method === 'ask' ? frame.questions?.[0]?.question : frame.title), form: null };
    default:
      return null;
  }
}

/** Whether `signal` makes the session wait on its user. @param {Signal | null} signal */
export const waitsOnUser = (signal) => signal?.kind === 'asks' || (signal?.kind === 'turnEnd' && signal.handsBack);

/**
 * When the session last waited on its user, given when it did before `event`: the time of the
 * newest event the session waits on its user after (`waitsOnUser`), in daemon time (0 for none).
 * @param {number} awaitedAt @param {SessionEvent} event
 */
export const awaitedAfter = (awaitedAt, event) => (waitsOnUser(signalOf(event)) ? Math.max(awaitedAt, event.at) : awaitedAt);

/** What a notification says: the agent is done, or asks something (the question, if it gave one). @typedef {{ kind: 'done' | 'asking', question: string | null }} Alert */

/** What a signal that `waitsOnUser` tells its user. @param {Signal} signal @param {(html: string) => string | null} [readForm] @returns {Alert} */
export function alertOf(signal, readForm) {
  if (signal.kind !== 'asks') return { kind: 'done', question: null };
  return { kind: 'asking', question: signal.form === null ? signal.question : textOf(readForm?.(signal.form)) };
}

/** The notification's text under the conversation's name. @param {Alert} alert */
export const alertText = (alert) => (alert.kind === 'done' ? 'Finished' : alert.question ? `Needs your input: ${alert.question}` : 'Needs your input');
