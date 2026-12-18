/** What an agent's events mean for its user (`signalOf`). */
import { handsTurnBack } from './transcript.js';
import { permissionQuestion } from '../acp/transcript.js';
/** @import { SessionEvent } from '../../daemon/wire.js' */

export const ASKING = new Set(['select', 'confirm', 'input', 'editor', 'ask', 'form']);

/**
 * @typedef {{ kind: 'turnStart' } | { kind: 'turnEnd', handsBack: boolean, resumes: boolean } | { kind: 'asks', question: string | null, form: string | null }} Signal
 */

/** @type {Signal} */
const TURN_START = Object.freeze({ kind: 'turnStart' });

/** @param {unknown} value @returns {string | null} */
const textOf = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** @param {SessionEvent} event @returns {Signal | null} */
export function signalOf(event) {
  if (event.kind === 'cockpit') {
    if (event.event === 'escalation') return { kind: 'asks', question: textOf(event.question), form: null };
    return null;
  }
  if (event.kind === 'acp') {
    const { dir, message } = event;
    if (dir === 'out' && message.method === 'session/prompt') return TURN_START;
    // ACP's turn is its prompt's: answered, the turn is the user's unless another queued prompt follows.
    if (dir === 'in' && event.answers === 'session/prompt') return { kind: 'turnEnd', handsBack: event.more !== true, resumes: false };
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

/** @param {Signal | null} signal */
export const waitsOnUser = (signal) => signal?.kind === 'asks' || (signal?.kind === 'turnEnd' && signal.handsBack);

/** @param {number} awaitedAt @param {SessionEvent} event */
export const awaitedAfter = (awaitedAt, event) => (waitsOnUser(signalOf(event)) ? Math.max(awaitedAt, event.at) : awaitedAt);

/** @typedef {{ kind: 'done' | 'asking', question: string | null }} Alert */

/** @param {Signal} signal @param {(html: string) => string | null} [readForm] @returns {Alert} */
export function alertOf(signal, readForm) {
  if (signal.kind !== 'asks') return { kind: 'done', question: null };
  return { kind: 'asking', question: signal.form === null ? signal.question : textOf(readForm?.(signal.form)) };
}

/** @param {Alert} alert */
export const alertText = (alert) => (alert.kind === 'done' ? 'Finished' : alert.question ? `Needs your input: ${alert.question}` : 'Needs your input');
