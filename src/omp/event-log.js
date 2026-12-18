/** What of a session's events a later window still needs. */
/** @import { SessionEvent } from '../../daemon/wire.js' */

const MESSAGE_DELTAS = new Set(['text_delta', 'thinking_delta', 'toolcall_delta']);
const TOOL_PROGRESS = new Set(['tool_execution_update', 'tool_stream_update']);

/** @param {Record<string, any>} frame */
const setsOutput = (frame) => frame.type === 'tool_execution_update' || (frame.type === 'tool_stream_update' && Array.isArray(frame.update?.content));

/** @param {SessionEvent} event @returns {((earlier: SessionEvent) => boolean) | null} */
function spentBy(event) {
  if (event.kind === 'session') return event.meta.status === 'exited' || event.meta.status === 'failed' ? () => true : null;
  if (event.kind === 'cockpit') {
    if (event.event === 'step') return (e) => e.kind === 'acp' && e.step === event.step;
    if (event.event === 'queue') return (e) => e.kind === 'cockpit' && e.event === 'queue';
    return null;
  }
  if (event.kind !== 'frame') return null;
  const { frame } = event;
  if (frame.type === 'message_end') {
    return (e) => e.kind === 'frame' && e.frame.type === 'message_update' && e.frame.messageId === frame.messageId && MESSAGE_DELTAS.has(e.frame.assistantMessageEvent?.type);
  }
  if (frame.type === 'tool_execution_end' || setsOutput(frame)) return (e) => e.kind === 'frame' && TOOL_PROGRESS.has(e.frame.type) && e.frame.toolCallId === frame.toolCallId;
  return null;
}

/** @param {any} result */
function slimResult(result) {
  if (!result?.details || typeof result.details !== 'object' || !('trace' in result.details)) return result;
  const { trace: _trace, ...details } = result.details;
  return { ...result, details };
}

/** @param {any} message */
export function slimMessage(message) {
  if (!message || typeof message !== 'object') return message;
  const { inputTransformations, requestControls, ...rest } = message;
  /** @type {any} */
  let slim = inputTransformations === undefined && requestControls === undefined ? message : rest;
  if (Array.isArray(slim.content) && slim.content.some((/** @type {any} */ b) => b?.thinkingSignature !== undefined)) {
    slim = { ...slim, content: slim.content.map((/** @type {any} */ b) => (b?.thinkingSignature === undefined ? b : (({ thinkingSignature: _s, ...block }) => block)(b))) };
  }
  return slimResult(slim);
}

/** @param {unknown} list */
function slimMessages(list) {
  if (!Array.isArray(list)) return list;
  const slim = list.map(slimMessage);
  return slim.every((m, i) => m === list[i]) ? list : slim;
}

/** @param {Record<string, any>} frame @returns {Record<string, any>} */
export function slimFrame(frame) {
  /** @type {Record<string, any>} */
  const slim = { ...frame };
  if ('message' in frame) slim.message = slimMessage(frame.message);
  if ('messages' in frame) slim.messages = slimMessages(frame.messages);
  if ('toolResults' in frame) slim.toolResults = slimMessages(frame.toolResults);
  if ('result' in frame) slim.result = slimResult(frame.result);
  if ('partialResult' in frame) slim.partialResult = slimResult(frame.partialResult);
  if (frame.type === 'response' && Array.isArray(frame.data?.messages)) slim.data = { ...frame.data, messages: slimMessages(frame.data.messages) };
  return Object.keys(slim).every((k) => slim[k] === frame[k]) ? frame : slim;
}

/** @param {SessionEvent[]} events @param {SessionEvent} event @returns {SessionEvent[]} */
export function withoutSpent(events, event) {
  const spent = spentBy(event);
  return spent ? events.filter((e) => e === event || e.session !== event.session || !spent(e)) : events;
}
