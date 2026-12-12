/**
 * Which omp events make a session "unread": the agent's final response, when it hands the
 * turn back to the user, or a question it stops to ask them.
 *
 * Nothing in between counts (thinking, intermediate replies, tool runs, notices, command
 * output): the user only needs to come back when the agent is done or waiting on them. The
 * daemon marks the conversation unread at each such event (daemon/unread.js), for every
 * window, but for the end of a turn of quiet scheduled runs alone (daemon/hub.js); an agent
 * window reads at once what lands while its user is looking at it. What a notification of one
 * says (`alertOf`, `alertText`) is the same on the desktop (sessions/notify.js) and the phone
 * (daemon/push.js).
 */
import { handsTurnBack } from './transcript.js';
/** @import { SessionEvent } from '../../daemon/wire.js' */

/** Dialogs that hold the agent until the user answers (not `notify`, a passing toast). */
const ASKING = new Set(['select', 'confirm', 'input', 'editor', 'ask', 'form']);

/** @param {SessionEvent} event */
export function awaitsUser(event) {
  if (event.kind !== 'frame') return false;
  const frame = /** @type {Record<string, any>} */ (event.frame);
  if (frame.type === 'agent_end') return handsTurnBack(frame);
  return frame.type === 'extension_ui_request' && ASKING.has(frame.method);
}

/**
 * When the session last waited on its user, given when it did before `event`: the time of the
 * newest event that `awaitsUser`, in daemon time (0 for none).
 * @param {number} awaitedAt @param {SessionEvent} event
 */
export const awaitedAfter = (awaitedAt, event) => (awaitsUser(event) ? Math.max(awaitedAt, event.at) : awaitedAt);

/** What a notification says: the agent is done, or asks something (the question, if it gave one). @typedef {{ kind: 'done' | 'asking', question: string | null }} Alert */

/**
 * What a frame that `awaitsUser` tells its user. A form's question is read from its HTML by
 * `readForm` (omp/html-form.js `formQuestion`), where there is an HTML parser to read it with:
 * without one, a form gives no question.
 * @param {Record<string, any>} frame @param {(html: string) => string | null} [readForm] @returns {Alert}
 */
export function alertOf(frame, readForm) {
  if (frame.type === 'agent_end') return { kind: 'done', question: null };
  const question = frame.method === 'ask' ? frame.questions?.[0]?.question : frame.method === 'form' ? readForm?.(String(frame.html ?? '')) : frame.title;
  return { kind: 'asking', question: typeof question === 'string' && question.trim() ? question.trim() : null };
}

/** The notification's text under the conversation's name. @param {Alert} alert */
export const alertText = (alert) => (alert.kind === 'done' ? 'Finished' : alert.question ? `Needs your input: ${alert.question}` : 'Needs your input');
