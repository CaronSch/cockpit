/**
 * Transcript reducer for an ACP conversation: folds `acp` and `cockpit` events into shared items.
 *
 * Profile-specific quirks (agy's `name`/`args` on tool calls and `messageId` on streamed chunks)
 * and the model's provider name come from `state.acp` (`acp/profile.js`), never hard-coded here.
 *
 * Streamed text/thought chunks (`agent_message_chunk`, `agent_thought_chunk`) build an assistant
 * item live; when the step ends, a `cockpit` `step` event carries the assembled step (which also
 * spends the chunks in `omp/event-log.js` and is what journals keep). Phase 1 chunk-only journals
 * still fold identically. ACP `plan` updates populate `state.todo`, `modes` / `current_mode_update`
 * populate `state.modes`, and turn outcomes (`failed`, `stopped`, `asked`) are recorded on the
 * turn's `UserItem` in the same shape as omp's reducer.
 */
import { mention } from '../omp/message.js';
import { addNote, addUnrecognised, emptyOutcome, ensureTool, markTurnOutcome, pushItem, touchItem, touchTool } from '../omp/transcript.js';
import { quirksFor } from './profile.js';
/** @import { AcpEntry, AcpJournalEntry, CockpitEntry, SessionEvent } from '../../daemon/wire.js' */
/** @import { AssistantItem, Transcript, ToolRun } from '../omp/transcript.js' */

/**
 * One setting the agent offers (ACP's config option): its id, kind (`model`, `thought_level`,
 * `mode`…), value now and the values it takes.
 * @typedef {{ id: string, category: string | null, currentValue: string, options: Array<{ value: string, name: string }> }} ConfigOption
 */

/**
 * One mode an ACP agent offers (`session/set_mode`).
 * @typedef {{ id: string, name: string, description: string | null }} AgentMode
 */

/**
 * The agent's modes as last reported by `session/new`, `session/resume`, `current_mode_update` or
 * a `cockpit` `mode` event (`userSet`: whether the user picked the current mode in the window).
 * @typedef {{ currentModeId: string, availableModes: AgentMode[], userSet: boolean }} ModeState
 */

/** Requests Cockpit sends whose answers show nothing of their own. */
const QUIET_REQUESTS = new Set(['initialize', 'session/new', 'session/resume', 'session/load', 'session/set_config_option', 'session/set_mode']);

/** How an ACP tool call's status reads on a tool card. @type {Record<string, ToolRun['status']>} */
const STATUS = { pending: 'pending', in_progress: 'running', completed: 'ok', failed: 'error' };

/**
 * Whether `name` is an `ask` tool call, bare or under any MCP server prefix (`mcp__cockpit__ask`,
 * `mcp_cockpit_ask`, `cockpit:ask`, `cockpit/ask`, `cockpit.ask`, `cockpit-ask`).
 * @param {unknown} name
 */
export const isAskTool = (name) => typeof name === 'string' && /(?:^|[:/._-])ask$/i.test(name);

/**
 * What a permission request asks its user, in a line.
 * @param {Record<string, any> | undefined} params `session/request_permission`'s
 */
export function permissionQuestion(params) {
  const call = params?.toolCall;
  const what = typeof call?.title === 'string' && call.title ? call.title : typeof call?.name === 'string' ? call.name : 'this tool call';
  return typeof call?.kind === 'string' ? `Allow ${call.kind}: ${what}?` : `Allow ${what}?`;
}

/** The text of ACP content blocks. @param {unknown} blocks */
const textOf = (blocks) => (Array.isArray(blocks) ? blocks.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('') : '');

/**
 * Adds one streamed piece of a reply (`agent_message_chunk`, `agent_thought_chunk`) to a step's
 * blocks, so the step the daemon journals whole (daemon/acp-session.js) reads as the window
 * showed it live.
 * @param {Array<import('../omp/transcript.js').Block>} blocks @param {Record<string, any>} update
 */
export function appendChunk(blocks, update) {
  const kind = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking';
  const text = textOf([update.content]);
  const last = blocks.at(-1);
  if (last?.kind === kind) last.text += text;
  else blocks.push(kind === 'text' ? { kind, text } : { kind, text, redacted: false });
}

/**
 * A prompt as its window shows it: its text, then each file it carried (an image or a link,
 * daemon/acp-session.js) as a mention, as omp's prompts carry them, which the transcript draws as
 * an attachment (src/omp/message.js `splitAttachments`).
 * @param {unknown} blocks
 */
function promptText(blocks) {
  const files = Array.isArray(blocks) ? blocks.flatMap((b) => (typeof b?.uri === 'string' && b.uri.startsWith('file:') ? [mention(decodeURIComponent(new URL(b.uri).pathname))] : [])) : [];
  return [textOf(blocks), ...files].filter(Boolean).join('\n\n');
}

/** A tool call's content as a tool card shows it: text as it is, a diff as its lines. @param {unknown} content */
function contentText(content) {
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => {
      if (c?.type === 'content') return textOf([c.content]);
      if (c?.type === 'diff') {
        const lines = (/** @type {unknown} */ text, /** @type {string} */ mark) => (typeof text === 'string' && text ? text.replace(/\n$/, '').split('\n').map((l) => `${mark} ${l}`) : []);
        return [`${c.path ?? ''}`, ...lines(c.oldText, '-'), ...lines(c.newText, '+')].join('\n');
      }
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

/** Quirks for the conversation's ACP profile base (defaults to `agy` if unset for backwards compatibility). @param {Transcript} state */
const quirksOf = (state) => quirksFor(state.acp?.base ?? 'agy');

/**
 * Applies an `acp` or `acp-history` event.
 * @param {Transcript} state @param {Extract<SessionEvent, { kind: 'acp' | 'acp-history' }>} event
 */
export function applyAcp(state, event) {
  if (event.kind === 'acp') return applyMessage(state, event, event.at);
  for (const entry of event.entries) applyHistoryEntry(state, entry);
  // History is over: no turn runs in it, nothing is queued, and nothing it asked waits for an answer.
  state.streaming = false;
  state.dialogs = [];
  state.queue = { steering: [], followUp: [] };
  endReplies(state);
}

/** Applies one entry from an ACP journal (`acp`, `cockpit`, or an unknown record). @param {Transcript} state @param {AcpJournalEntry} entry */
function applyHistoryEntry(state, entry) {
  const at = typeof entry?.at === 'number' ? entry.at : 0;
  if (entry?.type === 'acp') return applyMessage(state, /** @type {AcpEntry} */ (entry), at);
  if (entry?.type === 'cockpit') return applyCockpit(state, /** @type {CockpitEntry} */ (entry), at);
  addUnrecognised(state, `journal ${String(entry?.type ?? '?')}`, entry);
}

/**
 * Applies a `cockpit` event (live or journaled).
 * @param {Transcript} state @param {Record<string, any>} event @param {number} at
 */
export function applyCockpit(state, event, at) {
  switch (event.event) {
    case 'step': {
      const item = replyItem(state, typeof event.step === 'string' ? event.step : null, event.messageId, at);
      /** @type {AssistantItem['blocks']} */
      const blocks = [];
      if (Array.isArray(event.blocks)) {
        for (const b of event.blocks) {
          if (b?.kind === 'text' && typeof b.text === 'string') blocks.push({ kind: 'text', text: b.text });
          else if (b?.kind === 'thinking' && typeof b.text === 'string') blocks.push({ kind: 'thinking', text: b.text, redacted: Boolean(b.redacted) });
        }
      }
      item.blocks = blocks;
      return touchItem(item);
    }
    case 'queue': {
      const items = Array.isArray(event.queue) ? event.queue : [];
      state.queue = { steering: [], followUp: items.map((/** @type {any} */ e) => String(e?.text ?? '')) };
      return;
    }
    case 'mode': {
      if (typeof event.modeId !== 'string') return;
      if (state.modes) {
        state.modes = { ...state.modes, currentModeId: event.modeId, userSet: Boolean(event.userSet) };
      } else {
        state.modes = { currentModeId: event.modeId, availableModes: [], userSet: Boolean(event.userSet) };
      }
      return;
    }
    default:
      addUnrecognised(state, `cockpit ${String(event.event ?? '?')}`, event);
  }
}

/** @param {Transcript} state @param {Pick<AcpEntry, 'dir' | 'message' | 'answers' | 'more' | 'step'>} entry @param {number} at */
function applyMessage(state, { dir, message, answers, more, step }, at) {
  const reply = message.method === undefined;
  if (dir === 'out') {
    if (reply) {
      // The user's answer to a permission request: its dialog is done.
      state.dialogs = state.dialogs.filter((d) => d.id !== String(message.id));
    } else if (message.method === 'session/prompt') {
      endReplies(state);
      pushItem(state, { kind: 'user', text: promptText(message.params?.prompt), images: 0, byAgent: false, continues: false, at, outcome: emptyOutcome() });
      state.streaming = true;
      state.lastError = null;
      if (state.todo) state.todo.updatedInTurn = false;
    }
    // Anything else sent (setup, a cancel) shows in what it brings about.
    return;
  }
  if (reply) return applyAnswer(state, message, answers ?? null, more === true);
  if (message.method === 'session/update') return applyUpdate(state, message.params?.update ?? {}, at, step ?? null);
  if (message.method === 'session/request_permission') {
    const params = message.params ?? {};
    const options = Array.isArray(params.options) ? params.options : [];
    const detail = contentText(params.toolCall?.content);
    state.dialogs.push({ id: String(message.id), method: 'select', approval: true, title: permissionQuestion(params), detail, options: options.map((/** @type {any} */ o) => String(o.name ?? o.optionId)) });
    markTurnOutcome(state, { asked: true });
    if (params.toolCall) applyToolCall(state, params.toolCall, at);
    return;
  }
  addUnrecognised(state, `acp ${message.method}`, message);
}

/** @param {Transcript} state @param {Record<string, any>} message @param {string | null} answers @param {boolean} more */
function applyAnswer(state, message, answers, more) {
  if (answers === 'session/prompt') {
    state.streaming = more;
    state.dialogs = [];
    endReplies(state);
    const stopReason = message.result?.stopReason;
    if (message.error) {
      const error = String(message.error.message ?? 'the turn failed');
      state.lastError = error;
      markTurnOutcome(state, { failed: true });
      addNote(state, 'error', 'prompt', error);
    } else if (stopReason === 'cancelled') {
      markTurnOutcome(state, { stopped: true });
      addNote(state, 'muted', 'prompt', 'Aborted');
    } else if (stopReason !== 'end_turn') {
      markTurnOutcome(state, { failed: true });
      addNote(state, 'warning', 'prompt', `Ended the turn: ${stopReason ?? 'no reason given'}`);
    }
    return;
  }
  if (answers && QUIET_REQUESTS.has(answers)) {
    if (message.error) addNote(state, 'error', answers, message.error.message ?? 'refused');
    else {
      if (Array.isArray(message.result?.configOptions)) setOptions(state, message.result.configOptions);
      if (message.result?.modes) setModes(state, message.result.modes);
    }
    return;
  }
  addUnrecognised(state, `acp answer${answers ? ` to ${answers}` : ''}`, message);
}

/** @param {Transcript} state @param {Record<string, any>} update @param {number} at @param {string | null} step */
function applyUpdate(state, update, at, step) {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const messageId = quirksOf(state).messageId ? update.messageId : null;
      const item = replyItem(state, step, messageId, at);
      appendChunk(item.blocks, update);
      return touchItem(item);
    }
    case 'tool_call':
      endReplies(state, true);
      return applyToolCall(state, update, at);
    // An update to a call already made: what the agent says meanwhile is not ended by it.
    case 'tool_call_update':
      return applyToolCall(state, update, at);
    case 'plan': {
      // ACP sends the whole plan each time: fold into `state.todo` so toolbar progress and `onTodo` follow it.
      const entries = Array.isArray(update.entries) ? update.entries : [];
      const tasks = entries
        .filter((/** @type {any} */ e) => typeof e?.content === 'string')
        .map((/** @type {any} */ e) => ({ content: e.content, status: typeof e.status === 'string' ? e.status : 'pending' }));
      state.todo = tasks.length ? { phases: [{ name: 'Plan', tasks }], updatedInTurn: true } : null;
      return;
    }
    case 'usage_update':
      if (typeof update.used === 'number') state.session.contextTokens = update.used;
      if (typeof update.used === 'number' && typeof update.size === 'number' && update.size > 0) state.session.contextPercent = (update.used / update.size) * 100;
      return;
    case 'session_info_update':
      if (typeof update.title === 'string' && update.title.trim()) state.session.name = update.title.trim();
      return;
    case 'available_commands_update':
      state.commands = (Array.isArray(update.availableCommands) ? update.availableCommands : []).map((/** @type {any} */ c) => ({
        name: String(c.name),
        aliases: [],
        description: typeof c.description === 'string' ? c.description : '',
        hint: typeof c.input?.hint === 'string' ? c.input.hint : '',
      }));
      return;
    case 'config_option_update':
      if (Array.isArray(update.configOptions)) setOptions(state, update.configOptions);
      return;
    case 'current_mode_update':
      if (typeof update.currentModeId === 'string') {
        state.modes = state.modes
          ? { ...state.modes, currentModeId: update.currentModeId }
          : { currentModeId: update.currentModeId, availableModes: [], userSet: false };
      }
      return;
    default:
      addUnrecognised(state, `acp update ${update.sessionUpdate}`, update);
  }
}

/**
 * The assistant item of the agent's step (`step` from `acp-session.js`, else legacy `messageId`),
 * started if need be (ending the one before).
 * @param {Transcript} state @param {string | null} step @param {unknown} messageId @param {number} at @returns {AssistantItem}
 */
function replyItem(state, step, messageId, at) {
  const key = step ? `acp-step:${step}` : typeof messageId === 'string' ? `acp:${messageId}` : null;
  const found = key ? state.index.get(key) : state.items.findLast((i) => i.kind === 'assistant' && !i.ended);
  if (found?.kind === 'assistant') return found;
  endReplies(state);
  return /** @type {AssistantItem} */ (pushItem(state, { kind: 'assistant', blocks: [], stopReason: null, errorMessage: null, model: state.session.model?.id ?? null, ended: false, at }, key));
}

/**
 * Ends the agent's replies still open: a new step, a tool call (`toolUse`: what they said led to
 * it, narration rather than a response) or the turn's end follows them.
 * @param {Transcript} state @param {boolean} [toolUse]
 */
function endReplies(state, toolUse = false) {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i];
    if (item.kind === 'user') break;
    if (item.kind === 'assistant' && !item.ended) {
      item.ended = true;
      if (toolUse) item.stopReason = 'toolUse';
      touchItem(item);
    }
  }
}

/** A tool call or its update, onto its card. @param {Transcript} state @param {Record<string, any>} call @param {number} at */
function applyToolCall(state, call, at) {
  const quirks = quirksOf(state);
  const rawName = quirks.toolNameField && typeof call.name === 'string' ? call.name : undefined;
  const run = ensureTool(state, call.toolCallId, rawName);
  if (!run) return addUnrecognised(state, 'acp tool call without an id', call);
  if (!run.name && typeof call.kind === 'string') run.name = call.kind;
  if (typeof call.title === 'string' && call.title) run.intent = call.title;
  if (call.rawInput !== undefined) run.args = call.rawInput;
  else if (quirks.toolArgsField && call.args !== undefined) run.args = call.args;
  if (isAskTool(run.name) || isAskTool(call.name) || isAskTool(call.title)) markTurnOutcome(state, { asked: true });
  const status = STATUS[call.status];
  if (status) run.status = status;
  if (status === 'running' && run.startedAt === null) run.startedAt = at;
  const output = contentText(call.content) || (typeof call.rawOutput === 'string' ? call.rawOutput : '');
  if (output) run.output = output;
  if (status === 'ok' || status === 'error') run.result = run.output;
  touchTool(state, run.id);
}

/** The agent's settings, and what of them the window's toolbar shows. @param {Transcript} state @param {Record<string, any>[]} options */
function setOptions(state, options) {
  state.options = options.flatMap((o) =>
    typeof o?.id === 'string' && typeof o.currentValue === 'string'
      ? [{
          id: o.id,
          category: typeof o.category === 'string' ? o.category : null,
          currentValue: o.currentValue,
          options: (Array.isArray(o.options) ? o.options : []).flatMap((/** @type {any} */ v) => (typeof v?.value === 'string' ? [{ value: v.value, name: typeof v.name === 'string' ? v.name : v.value }] : [])),
        }]
      : [],
  );
  const named = (/** @type {string} */ category) => state.options.find((o) => o.category === category);
  const model = named('model');
  const choice = model?.options.find((v) => v.value === model.currentValue);
  const provider = state.acp?.provider ?? '';
  state.session.model = model ? { provider, id: model.currentValue, name: choice?.name ?? model.currentValue } : null;
  state.session.thinkingLevel = named('thought_level')?.currentValue ?? null;
}

/** The agent's modes (`session/new`, `session/resume`). @param {Transcript} state @param {Record<string, any>} modes */
function setModes(state, modes) {
  const availableModes = Array.isArray(modes.availableModes)
    ? modes.availableModes.flatMap((/** @type {any} */ m) =>
        typeof m?.id === 'string'
          ? [{ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id, description: typeof m.description === 'string' && m.description ? m.description : null }]
          : [],
      )
    : (state.modes?.availableModes ?? []);
  const currentModeId = typeof modes.currentModeId === 'string' ? modes.currentModeId : (state.modes?.currentModeId ?? availableModes[0]?.id ?? '');
  if (!currentModeId && !availableModes.length) return;
  state.modes = { currentModeId, availableModes, userSet: state.modes?.userSet ?? false };
}
