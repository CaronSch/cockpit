/** What of a session's events a later window still needs. */
import { contentText } from './transcript.js';
import { editedFiles } from './tool-files.js';
/** @import { SessionEvent } from '../../daemon/wire.js' */
/** @import { Earlier } from './transcript.js' */

/** A message's pieces, which its end holds whole; one not known here stays, to be shown as unrecognised. */
const MESSAGE_PIECE = /^(?:text|thinking|toolcall|image)_(?:start|delta|end)$/;
const TOOL_PROGRESS = new Set(['tool_execution_update', 'tool_stream_update']);

/** @param {Record<string, any>} frame */
const setsOutput = (frame) => frame.type === 'tool_execution_update' || (frame.type === 'tool_stream_update' && Array.isArray(frame.update?.content));

/** @param {SessionEvent} event @returns {((earlier: SessionEvent) => boolean) | null} */
function spentBy(event) {
  if (event.kind === 'session') return event.meta.status === 'exited' || event.meta.status === 'failed' ? () => true : null;
  if (event.kind !== 'frame') return null;
  const { frame } = event;
  if (frame.type === 'message_end') {
    return (e) => e.kind === 'frame' && e.frame.type === 'message_update' && e.frame.messageId === frame.messageId && MESSAGE_PIECE.test(e.frame.assistantMessageEvent?.type);
  }
  if (frame.type === 'tool_execution_end' || setsOutput(frame)) return (e) => e.kind === 'frame' && TOOL_PROGRESS.has(e.frame.type) && e.frame.toolCallId === frame.toolCallId;
  return null;
}

/** @param {any} value @param {readonly string[]} keys */
const pick = (value, keys) => Object.fromEntries(keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]])));

const JOB = ['id', 'jobId', 'agentId', 'agentUrlId', 'status', 'resultText'];

/** What transcript.js reads of a tool result's `details`, which hold several times what the agent was told. @param {any} details */
function slimDetails(details) {
  if (!details || typeof details !== 'object') return undefined;
  const slim = pick(details, ['op', 'phases', 'answers', 'timedOut']);
  if (details.async) {
    slim.async = pick(details.async, ['state', 'jobId', 'type']);
    if (Array.isArray(details.progress)) slim.progress = details.progress.map((/** @type {any} */ p) => ({ id: p?.id }));
  }
  if (Array.isArray(details.message?.receipts)) slim.message = { receipts: details.message.receipts };
  const jobs = details.jobs ?? details.proc?.jobs;
  if (Array.isArray(jobs)) slim.jobs = jobs.map((job) => pick(job ?? {}, JOB));
  return Object.keys(slim).length ? slim : undefined;
}

/** @param {any} result */
const slimResult = (result) => (result && typeof result === 'object' ? { content: slimContent(result.content), details: slimDetails(result.details) } : result);

/** The fields of a message that transcript.js, spend.js or subagents.js read; a role not listed is shown raw, so whole. @type {Readonly<Record<string, readonly string[]>>} */
const MESSAGE_FIELDS = {
  assistant: ['model', 'provider', 'stopReason', 'errorMessage'],
  user: ['attribution', 'synthetic', 'steering'],
  toolResult: ['toolCallId', 'toolName', 'isError'],
  bashExecution: ['command', 'output', 'exitCode', 'truncated', 'cancelled'],
  pythonExecution: ['code', 'output', 'exitCode', 'truncated', 'cancelled'],
  custom: ['customType', 'display'],
  hookMessage: ['customType', 'display'],
  developer: [],
  branchSummary: ['summary'],
  compactionSummary: ['summary', 'tokensBefore', 'tokensAfter'],
  fileMention: [],
};

/** @type {Readonly<Record<string, readonly string[]>>} */
const BLOCK_FIELDS = {
  text: ['type', 'text'],
  thinking: ['type', 'thinking', 'narration'],
  redactedThinking: ['type'],
  toolCall: ['type', 'id', 'name', 'arguments', 'intent'],
};

/** Custom messages whose `details` are read, beside a background job's result. */
const DETAILED = new Set(['idle-compaction-marker', 'async-notify', 'irc:incoming']);

/** Images are counted, never drawn. @param {unknown} content */
const slimContent = (content) => (Array.isArray(content) ? content.map((block) => (block?.type === 'image' ? { type: 'image' } : block?.type === 'text' ? pick(block, BLOCK_FIELDS.text) : block)) : content);

/** @param {any} usage */
const slimUsage = (usage) => ({ ...pick(usage, ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens']), cost: { total: usage.cost?.total } });

/** @param {any} message */
export function slimMessage(message) {
  const fields = MESSAGE_FIELDS[message?.role];
  if (!fields) return message;
  const { role, content, timestamp, details, customType } = message;
  /** @type {Record<string, any>} */
  const slim = { role, ...pick(message, fields), content: slimContent(content), timestamp };
  if (role === 'assistant') {
    if (Array.isArray(content)) slim.content = content.map((block) => (BLOCK_FIELDS[block?.type] ? pick(block, BLOCK_FIELDS[block.type]) : block));
    if (message.usage) slim.usage = slimUsage(message.usage);
  } else if (role === 'toolResult' || customType === 'async-result') slim.details = slimDetails(details);
  else if (DETAILED.has(customType)) slim.details = details ?? message.data;
  else if (role === 'fileMention' && Array.isArray(message.files)) slim.files = message.files.map((/** @type {any} */ file) => ({ path: file?.path }));
  return slim;
}

/** @param {Record<string, any>} frame @returns {Record<string, any>} */
export function slimFrame(frame) {
  /** @type {Record<string, any>} */
  const slim = { ...frame };
  switch (frame.type) {
    // Both repeat messages that had events of their own.
    case 'agent_end':
      delete slim.messages;
      break;
    case 'turn_end':
      delete slim.message;
      delete slim.toolResults;
      break;
    case 'message_start':
    case 'message_end':
      slim.message = slimMessage(frame.message);
      break;
    case 'tool_execution_update':
      delete slim.args;
      slim.partialResult = slimResult(frame.partialResult);
      break;
    case 'tool_execution_end':
      slim.result = slimResult(frame.result);
      break;
    case 'response':
      if (Array.isArray(frame.data?.messages)) slim.data = { ...frame.data, messages: frame.data.messages.map(slimMessage) };
  }
  return slim;
}

/** Room for a step's line (items-view.js `clip`). */
const BRIEF_CHARS = 160;

/** @param {unknown} value @returns {any} */
function briefValue(value) {
  if (typeof value === 'string') return value.slice(0, BRIEF_CHARS);
  if (Array.isArray(value)) return value.map(briefValue);
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, part]) => [key, briefValue(part)])) : value;
}

/** @param {unknown} value @returns {boolean} */
const isLong = (value) => (typeof value === 'string' ? value.length > BRIEF_CHARS : Boolean(value) && typeof value === 'object' && Object.values(/** @type {object} */ (value)).some(isLong));

/** A call's input by its start, but for what is read of it before its step is opened: a question, and the files an edit names. @param {string} name @param {any} args */
function briefArgs(name, args) {
  if (name === 'ask' || !isLong(args)) return null;
  const brief = briefValue(args);
  if (typeof args.path === 'string') brief.path = args.path;
  if (name === 'edit' && typeof args.input === 'string') brief.input = editedFiles(args.input).join('\n');
  return brief;
}

/** @param {any} result a tool's, its message or part of one */
function briefResult(result) {
  const text = contentText(result?.content);
  return text.length > BRIEF_CHARS ? { ...result, content: [{ type: 'text', text: text.slice(0, BRIEF_CHARS) }], cut: true } : result;
}

/** @param {any} message slimmed @returns {any} */
export function briefMessage(message) {
  // What another agent said is in `content` too; `details` is for the Subagent window, and a job's output there for the Shell command one, which a phone has not.
  if (message?.customType === 'irc:incoming') return { ...message, details: undefined };
  if (message?.role === 'toolResult' || message?.customType === 'async-result') {
    const jobs = message.details?.jobs?.map((/** @type {any} */ { resultText: _text, ...job }) => job);
    const brief = jobs ? { ...message, details: { ...message.details, jobs } } : message;
    return message.role === 'toolResult' && message.toolName !== 'ask' ? briefResult(brief) : brief;
  }
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return message;
  const content = message.content.map((/** @type {any} */ block) => {
    // Read whole by its message's time and its place there; `cut` is the whole's length, by which a phone that heard it stream knows it has it all.
    if (block?.type === 'thinking' && !block.narration && message.timestamp && isLong(block.thinking)) return { ...block, thinking: block.thinking.slice(0, BRIEF_CHARS), cut: block.thinking.length };
    const args = block?.type === 'toolCall' && block.id ? briefArgs(block.name, block.arguments) : null;
    return args ? { ...block, arguments: args, cut: true } : block;
  });
  return { ...message, content };
}

/** @template {{ earlier?: Earlier | null }} T @param {T} holder @returns {T} */
export function briefEarlier(holder) {
  const { earlier } = holder;
  if (!earlier?.carry) return holder;
  const runs = earlier.carry.runs.map((run) => {
    const args = briefArgs(run.name, run.args);
    const long = isLong(run.output) || isLong(run.result);
    if (!args && !long) return run;
    return { ...run, args: args ?? run.args, output: run.output.slice(0, BRIEF_CHARS), result: run.result?.slice(0, BRIEF_CHARS) ?? null, cut: 1 };
  });
  return { ...holder, earlier: { ...earlier, carry: { ...earlier.carry, runs } } };
}

/** An event for the phone, which reads the whole of a step once the user opens it (`GET /api/conversation/step`). @param {SessionEvent} whole @returns {SessionEvent} */
export function briefEvent(whole) {
  const event = briefEarlier(whole);
  if (event.kind !== 'frame') return event;
  const { frame } = event;
  /** @param {Record<string, any>} change @returns {SessionEvent} */
  const withFrame = (change) => ({ ...event, frame: { ...frame, ...change } });
  switch (frame.type) {
    case 'message_start':
    case 'message_end':
      return withFrame({ message: briefMessage(frame.message) });
    case 'tool_execution_start': {
      const args = briefArgs(frame.toolName, frame.args);
      return args ? withFrame({ args, cut: true }) : event;
    }
    case 'tool_execution_update':
      return withFrame({ partialResult: briefResult(frame.partialResult) });
    case 'tool_stream_update':
      return Array.isArray(frame.update?.content) ? withFrame({ update: briefResult(frame.update) }) : event;
    case 'tool_execution_end':
      return frame.toolName === 'ask' ? event : withFrame({ result: briefResult(frame.result) });
    case 'response':
      return Array.isArray(frame.data?.messages) ? withFrame({ data: { ...frame.data, messages: frame.data.messages.map(briefMessage) } }) : event;
    default:
      return event;
  }
}

/** @param {SessionEvent[]} events @param {SessionEvent} event @returns {SessionEvent[]} */
export function withoutSpent(events, event) {
  const spent = spentBy(event);
  return spent ? events.filter((e) => e === event || e.session !== event.session || !spent(e)) : events;
}
