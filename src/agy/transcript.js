/**
 * Transcript reducer for an Antigravity conversation (daemon/agy-session.js): folds its ACP
 * messages (`acp` events, and a woken conversation's `acp-history`) into the display items and
 * state omp's reducer makes (omp/transcript.js), so an agent window draws either alike.
 *
 * A prompt sent is the user's message and starts a turn, which its answer ends (a reply named
 * by the request it answers); the agent's text and thoughts come in pieces, one assistant item
 * per step (`messageId`); each tool call is a card of its own, its status and output as updates
 * report them; a permission request is a `select` dialog of its options until its answer goes
 * out. Context use, the title, the slash commands and the settings the agent offers (ACP's config
 * options: its model and thinking level) are session state. As omp's reducer, it drops nothing:
 * a message it does not know is an unrecognised item.
 */
import { mention } from '../omp/message.js';
import { addNote, addUnrecognised, pushItem, touchItem, upsertNote } from '../omp/transcript.js';
/** @import { AcpEntry, SessionEvent } from '../../daemon/wire.js' */
/** @import { AssistantItem, Transcript, ToolRun } from '../omp/transcript.js' */

/**
 * One setting the agent offers (ACP's config option): its id, label, kind (`model`,
 * `thought_level`, `mode`…), value now and the values it takes.
 * @typedef {{ id: string, name: string, category: string | null, currentValue: string, options: Array<{ value: string, name: string }> }} ConfigOption
 */

/** Session updates Cockpit knows and deliberately does not show. */
const KNOWN_UNSHOWN = new Set([
  'current_mode_update', // modes are Antigravity's own settings, not offered here yet
]);

/** Requests Cockpit sends whose answers show nothing of their own. */
const QUIET_REQUESTS = new Set(['initialize', 'session/new', 'session/resume', 'session/set_config_option']);

/** How an ACP tool call's status reads on a tool card. @type {Record<string, ToolRun['status']>} */
const STATUS = { pending: 'pending', in_progress: 'running', completed: 'ok', failed: 'error' };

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
 * A prompt as its window shows it: its text, then each file it carried (an image or a link,
 * daemon/agy-session.js) as a mention, as omp's prompts carry them, which the transcript draws as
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

/**
 * Applies an `acp` or `acp-history` event.
 * @param {Transcript} state @param {Extract<SessionEvent, { kind: 'acp' | 'acp-history' }>} event
 */
export function applyAcp(state, event) {
  if (event.kind === 'acp') return applyMessage(state, event, event.at);
  for (const entry of event.entries) applyMessage(state, entry, entry.at);
  // History is over: no turn runs in it, and nothing it asked waits for an answer.
  state.streaming = false;
  state.dialogs = [];
  endReplies(state);
}

/** @param {Transcript} state @param {Pick<AcpEntry, 'dir' | 'message' | 'answers'>} entry @param {number} at */
function applyMessage(state, { dir, message, answers }, at) {
  const reply = message.method === undefined;
  if (dir === 'out') {
    if (reply) {
      // The user's answer to a permission request: its dialog is done.
      state.dialogs = state.dialogs.filter((d) => d.id !== String(message.id));
    } else if (message.method === 'session/prompt') {
      endReplies(state);
      pushItem(state, { kind: 'user', text: promptText(message.params?.prompt), images: 0, byAgent: false, continues: false, at });
      state.streaming = true;
      state.lastError = null;
    }
    // Anything else sent (setup, a cancel) shows in what it brings about.
    return;
  }
  if (reply) return applyAnswer(state, message, answers ?? null);
  if (message.method === 'session/update') return applyUpdate(state, message.params?.update ?? {}, at);
  if (message.method === 'session/request_permission') {
    const params = message.params ?? {};
    const options = Array.isArray(params.options) ? params.options : [];
    const detail = contentText(params.toolCall?.content);
    state.dialogs.push({ id: String(message.id), method: 'select', approval: true, title: permissionQuestion(params), detail, options: options.map((/** @type {any} */ o) => String(o.name ?? o.optionId)) });
    if (params.toolCall) applyToolCall(state, params.toolCall, at);
    return;
  }
  addUnrecognised(state, `acp ${message.method}`, message);
}

/** @param {Transcript} state @param {Record<string, any>} message @param {string | null} answers */
function applyAnswer(state, message, answers) {
  if (answers === 'session/prompt') {
    state.streaming = false;
    state.dialogs = [];
    endReplies(state);
    const stopReason = message.result?.stopReason;
    if (message.error) {
      const error = String(message.error.message ?? 'the turn failed');
      state.lastError = error;
      addNote(state, 'error', 'prompt', error);
    } else if (stopReason === 'cancelled') {
      addNote(state, 'muted', 'prompt', 'Aborted');
    } else if (stopReason !== 'end_turn') {
      addNote(state, 'warning', 'prompt', `Antigravity ended the turn: ${stopReason ?? 'no reason given'}`);
    }
    return;
  }
  if (answers && QUIET_REQUESTS.has(answers)) {
    if (message.error) addNote(state, 'error', answers, message.error.message ?? 'refused');
    else if (Array.isArray(message.result?.configOptions)) setOptions(state, message.result.configOptions);
    return;
  }
  addUnrecognised(state, `acp answer${answers ? ` to ${answers}` : ''}`, message);
}

/** @param {Transcript} state @param {Record<string, any>} update @param {number} at */
function applyUpdate(state, update, at) {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const item = replyItem(state, update.messageId, at);
      const kind = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking';
      const text = textOf([update.content]);
      const last = item.blocks.at(-1);
      if (last?.kind === kind) last.text += text;
      else item.blocks.push(kind === 'text' ? { kind, text } : { kind, text, redacted: false });
      return touchItem(item);
    }
    case 'user_message_chunk':
      pushItem(state, { kind: 'user', text: textOf([update.content]), images: 0, byAgent: false, continues: false, at });
      return;
    case 'tool_call':
      endReplies(state, true);
      return applyToolCall(state, update, at);
    // An update to a call already made: what the agent says meanwhile is not ended by it.
    case 'tool_call_update':
      return applyToolCall(state, update, at);
    case 'plan': {
      // ACP sends the whole plan each time: the turn's one note shows the latest.
      const entries = Array.isArray(update.entries) ? update.entries : [];
      const turn = state.items.findLast((i) => i.kind === 'user');
      upsertNote(state, `acp-plan:${turn?.key ?? ''}`, 'plan', entries.map((/** @type {any} */ e) => `- [${e.status ?? ''}] ${e.content ?? ''}`).join('\n'), null, false);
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
    default:
      if (!KNOWN_UNSHOWN.has(update.sessionUpdate)) addUnrecognised(state, `acp update ${update.sessionUpdate}`, update);
  }
}

/**
 * The assistant item of the agent's step `messageId`, started if need be (ending the one before).
 * @param {Transcript} state @param {unknown} messageId @param {number} at @returns {AssistantItem}
 */
function replyItem(state, messageId, at) {
  const key = typeof messageId === 'string' ? `acp:${messageId}` : null;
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
  const id = typeof call.toolCallId === 'string' ? call.toolCallId : null;
  if (!id) return addUnrecognised(state, 'acp tool call without an id', call);
  let run = state.tools.get(id);
  if (!run) {
    run = { id, name: '', args: null, intent: null, status: 'pending', output: '', result: null, startedAt: null, handoff: null };
    state.tools.set(id, run);
    state.toolOwner.set(id, pushItem(state, { kind: 'tool', toolCallId: id }).key);
  }
  if (typeof call.name === 'string' && call.name) run.name = call.name;
  else if (!run.name && typeof call.kind === 'string') run.name = call.kind;
  if (typeof call.title === 'string' && call.title) run.intent = call.title;
  if (call.rawInput !== undefined) run.args = call.rawInput;
  const status = STATUS[call.status];
  if (status) run.status = status;
  if (status === 'running' && run.startedAt === null) run.startedAt = at;
  const output = contentText(call.content) || (typeof call.rawOutput === 'string' ? call.rawOutput : '');
  if (output) run.output = output;
  if (status === 'ok' || status === 'error') run.result = run.output;
  const owner = state.toolOwner.get(id);
  const item = owner ? state.index.get(owner) : undefined;
  if (item) touchItem(item);
}

/** The agent's settings, and what of them the window's toolbar shows. @param {Transcript} state @param {Record<string, any>[]} options */
function setOptions(state, options) {
  state.options = options.flatMap((o) =>
    typeof o?.id === 'string' && typeof o.currentValue === 'string'
      ? [{
          id: o.id,
          name: typeof o.name === 'string' ? o.name : o.id,
          category: typeof o.category === 'string' ? o.category : null,
          currentValue: o.currentValue,
          options: (Array.isArray(o.options) ? o.options : []).flatMap((/** @type {any} */ v) => (typeof v?.value === 'string' ? [{ value: v.value, name: typeof v.name === 'string' ? v.name : v.value }] : [])),
        }]
      : [],
  );
  const named = (/** @type {string} */ category) => state.options.find((o) => o.category === category);
  const model = named('model');
  const choice = model?.options.find((v) => v.value === model.currentValue);
  state.session.model = model ? { provider: 'google', id: model.currentValue, name: choice?.name ?? model.currentValue } : null;
  state.session.thinkingLevel = named('thought_level')?.currentValue ?? null;
}
