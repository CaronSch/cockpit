/** Transcript reducer for one agent session: folds the daemon's SessionEvents into display items plus derived session state, with no DOM. */
import { json } from '../ui/format.js';
import { todoPhases } from './todos.js';
import { btwAsked, isContinueDirective, readAnswerNote } from './message.js';
import { addToTally, emptyTally } from './spend.js';
/** @import { Tally, Tokens } from './spend.js' */
import { applyAcp } from '../agy/transcript.js';
/** @import { AcpEntry, SessionEvent, SessionMeta } from '../../daemon/wire.js' */
/** @import { ConfigOption } from '../agy/transcript.js' */
/** @import { TodoPhase } from './todos.js' */
/** @import { Aside } from '../../daemon/asides.js' */

/**
 * @typedef {(
 *   | { kind: 'text', text: string }
 *   | { kind: 'thinking', text: string, redacted: boolean, cut?: string }
 *   | { kind: 'toolCall', id: string | null, name: string, args: unknown, argsText: string, intent: string | null, cut?: true }
 *   | { kind: 'other', type: string, raw: unknown }
 * )} Block
 * `cut`: a phone was sent only the start of `text` or `args`; for a thought, where the daemon finds the whole (`<message time>:<place in it>`).
 */

/** @typedef {{ job: string, ended: string | null, result: string | null }} Handoff */

/**
 * @typedef {{
 *   id: string, name: string, args: unknown, intent: string | null,
 *   status: 'pending' | 'running' | 'ok' | 'error',
 *   output: string, result: string | null, startedAt: number | null, endedAt: number | null, handoff: Handoff | null, cut: number,
 * }} ToolRun
 * `cut`: 0 while `args`, `output` and `result` are whole; else a phone was sent only their start, and it counts what
 * changed them since, so a whole read before a change is not taken for one after it.
 */

/** @typedef {{ id: string, type: string, label: string, toolCallId: string, startedAt: number }} Job */

/** @typedef {'info' | 'warning' | 'error' | 'muted'} NoteLevel */

/**
 * @typedef {{ key: string, rev: number }} ItemBase
 * `withAnswer`: a note sent with the answer to the agent's question just before it, shown in that answer instead.
 * `steered`: given to the agent mid-turn, between its steps, rather than starting a turn of its own.
 * @typedef {ItemBase & { kind: 'user', text: string, images: number, byAgent: boolean, continues: boolean, withAnswer: boolean, steered: boolean, at: number | null }} UserItem
 * @typedef {ItemBase & {
 *   kind: 'assistant', blocks: Block[], stopReason: string | null, errorMessage: string | null,
 *   model: string | null, ended: boolean, at: number | null,
 * }} AssistantItem
 * @typedef {ItemBase & { kind: 'tool', toolCallId: string }} ToolItem
 * @typedef {ItemBase & {
 *   kind: 'bash', language: 'bash' | 'python', command: string, requestId: string | null,
 *   status: 'running' | 'ok' | 'error' | 'cancelled', output: string, exitCode: number | null,
 *   truncated: boolean, error: string | null, fromMessage: boolean,
 * }} BashItem
 * @typedef {ItemBase & { kind: 'note', level: NoteLevel, source: string, text: string, detail: string | null, hidden: boolean }} NoteItem
 * @typedef {ItemBase & { kind: 'unrecognised', label: string, raw: string }} UnrecognisedItem
 * A side question asked with `/btw`, with omp's answer as it streams: outside the conversation,
 * which neither the question nor the answer joins (omp/message.js `btwQuestion`).
 * @typedef {ItemBase & { kind: 'side', question: string } & SideAnswer} SideItem
 * A compaction: a line across the conversation, after which the agent works from a summary of
 * what came before (`summary`), all of which stays in the transcript above it. See `Compaction`.
 * @typedef {ItemBase & Compaction} CompactionItem
 * What the user answered an agent's `ask`, kept in the conversation where the question was asked
 * (the step itself folds away with the agent's other steps).
 * @typedef {ItemBase & { kind: 'answer', answers: Array<{ question: string, picked: string[] }>, outcome: 'answered' | 'cancelled' | 'timed out', note: string | null }} AnswerItem
 * @typedef {UserItem | AssistantItem | ToolItem | BashItem | NoteItem | UnrecognisedItem | SideItem | CompactionItem | AnswerItem} Item
 */

/**
 * `idle`, `cold`, `switch`: marked by omp's idle, cold-resume and model-switch triggers.
 * @typedef {'limit' | 'overflow' | 'incomplete' | 'asked' | 'idle' | 'cold' | 'switch' | null} CompactionCause
 */

/**
 * @typedef {{
 *   kind: 'compaction', cause: CompactionCause,
 *   status: 'running' | 'done' | 'skipped' | 'aborted' | 'failed',
 *   startedAt: number | null, endedAt: number | null,
 *   tokensBefore: number | null, tokensAfter: number | null,
 *   summary: string | null, error: string | null,
 * }} Compaction
 */

/** @typedef {{ id: string, text: string }} WaitingPrompt */

/**
 * @typedef {{ id: string, method: 'select' | 'confirm' | 'input' | 'editor' | 'ask' | 'form' } & Record<string, any>} Dialog
 */

/** @typedef {{ name: string, aliases: string[], description: string, hint: string }} SlashCommand */

/**
 * @typedef {{
 *   model: { provider: string, id: string, name: string } | null,
 *   thinkingLevel: string | null,
 *   contextPercent: number | null,
 *   contextTokens: number | null,
 *   name: string | null,
 * }} SessionInfo
 */

/** @typedef {{ phases: TodoPhase[], updatedInTurn: boolean }} TodoList */

/**
 * What a window that opens on the latest turns needs of those before them: the first prompt, which may name the
 * conversation, its cost, what still runs, and the subagents it started.
 * @typedef {{
 *   prompt: string | null, cost: { cost: number, unpriced: Array<[string, Tokens]> }, todo: TodoList | null,
 *   jobs: Job[], handoffs: Array<[string, string]>, runs: ToolRun[], agents: string[], waiting: WaitingPrompt[],
 * }} Carry
 * `before`: when the first message shown was sent, by which the page before it is asked for; `from`: its place in omp's list.
 * @typedef {{ before: number, from: number, carry?: Carry }} Earlier
 */

/**
 * @typedef {{ answer: string, status: 'running' | 'complete' | 'cancelled' | 'error' | 'interrupted', error: string | null }} SideAnswer
 */

/**
 * @typedef {{
 *   items: Item[],
 *   tools: Map<string, ToolRun>,
 *   jobs: Map<string, Job>,
 *   handoffs: Map<string, string>,
 *   meta: SessionMeta | null,
 *   session: SessionInfo,
 *   dialogs: Dialog[],
 *   sideAnswers: Map<string, SideAnswer[]>,
 *   streaming: boolean,
 *   queue: { steering: string[], followUp: string[] },
 *   commands: SlashCommand[],
 *   statuses: Record<string, string>,
 *   widgets: Record<string, string[]>,
 *   title: string | null,
 *   todo: TodoList | null,
 *   lastError: string | null,
 *   cost: Tally,
 *   editorText: { seq: number, text: string } | null,
 *   titleAsked: boolean,
 *   openUrl: { url: string, launchUrl: string | null, instructions: string | null } | null,
 *   loggedIn: Map<string, boolean> | null,
 *   rewinds: number,
 *   rewound: boolean,
 *   index: Map<string, Item>,
 *   toolOwner: Map<string, string>,
 *   failedRequests: Set<string>,
 *   waiting: WaitingPrompt[],
 *   compacting: string | null,
 *   sizing: string | null,
 *   counted: Set<string>,
 *   nextKey: number,
 *   options: ConfigOption[],
 *   earlier: number | null,
 *   firstPrompt: string | null,
 *   agents: string[],
 * }} Transcript
 * `earlier`: when the first message here was sent, while the journal holds more before it.
 */

/** @type {ReadonlySet<string>} */
const KNOWN_UNRENDERED = new Set([
  'ready',
  'turn_start',
  'turn_end',
  'session_settled',
  'advisor_cost_changed',
  'advisor_yielded',
  'config_warnings_changed',
  'cache_warming_start',
  'cache_warming_end',
  'host_tool_call',
  'host_tool_cancel',
]);

const RESUMING_OUTCOMES = new Set(['revived', 'woken']);

const KNOWN_STREAM_NOOPS = new Set(['start', 'done', 'error']);

/** @returns {Omit<AssistantItem, 'key' | 'rev'>} */
const emptyAssistant = () => ({ kind: 'assistant', blocks: [], stopReason: null, errorMessage: null, model: null, ended: false, at: null });

/** @returns {Transcript} */
export function createTranscript() {
  return {
    items: [],
    tools: new Map(),
    jobs: new Map(),
    handoffs: new Map(),
    meta: null,
    session: { model: null, thinkingLevel: null, contextPercent: null, contextTokens: null, name: null },
    dialogs: [],
    sideAnswers: new Map(),
    streaming: false,
    queue: { steering: [], followUp: [] },
    commands: [],
    statuses: {},
    widgets: {},
    title: null,
    todo: null,
    lastError: null,
    cost: emptyTally(),
    editorText: null,
    titleAsked: false,
    openUrl: null,
    loggedIn: null,
    rewinds: 0,
    rewound: false,
    index: new Map(),
    toolOwner: new Map(),
    failedRequests: new Set(),
    waiting: [],
    compacting: null,
    sizing: null,
    counted: new Set(),
    nextKey: 0,
    options: [],
    earlier: null,
    firstPrompt: null,
    agents: [],
  };
}

/** @param {Transcript} state @param {SessionEvent} event @returns {Transcript} */
export function applyEvent(state, event) {
  if (event.earlier) startAfter(state, event.earlier);
  switch (event.kind) {
    case 'session':
      state.meta = event.meta;
      if (event.meta.status === 'exited' || event.meta.status === 'failed') {
        state.streaming = false;
        state.jobs.clear();
        state.dialogs = [];
        state.openUrl = null;
        state.queue = { steering: [], followUp: [] };
        state.waiting = [];
        if (state.compacting) endCompaction(state, { aborted: true }, event.at);
      }
      return state;
    case 'frame':
      applyFrame(state, event.frame, event.at);
      return state;
    case 'sent':
      applySent(state, event.command);
      return state;
    case 'stderr':
      addStderr(state, event.line);
      return state;
    case 'garbled':
      push(state, { kind: 'unrecognised', label: 'garbled stdout', raw: `${event.error}\n\n${event.line}` });
      return state;
    case 'acp':
    case 'acp-history':
      applyAcp(state, event);
      return state;
    default:
      push(state, { kind: 'unrecognised', label: `event ${String(/** @type {any} */ (event).kind)}`, raw: json(event) });
      return state;
  }
}

/** @param {Transcript} state @param {NoteLevel} level @param {string} source @param {string} text */
export function addNote(state, level, source, text) {
  note(state, level, source, text);
}

/** @param {Transcript} state @param {readonly Aside[]} asides */
export function addAsides(state, asides) {
  for (const aside of asides) {
    const key = `btw:${aside.id}`;
    if (state.index.has(key)) continue;
    /** @type {Item} */
    const item = { kind: 'side', key, rev: 0, question: aside.question, answer: aside.answer, status: aside.status, error: aside.error };
    let at = state.items.length;
    while (at > 0) {
      const before = state.items[at - 1];
      const time = before.kind === 'user' || before.kind === 'assistant' ? before.at : null;
      if (time !== null && time <= aside.createdAt) break;
      at--;
    }
    state.items.splice(at, 0, item);
    state.index.set(key, item);
  }
}

/**
 * @param {ReadonlyArray<{ id: string, multi?: boolean, options: ReadonlyArray<{ label: string }> }>} questions
 * @param {Readonly<Record<string, { selected: readonly string[], custom: string }>>} picks
 * @returns {Array<{ id: string, selectedOptions: string[], customInput?: string }>}
 */
export function askAnswers(questions, picks) {
  return questions.map((q) => {
    const pick = picks[q.id] ?? { selected: [], custom: '' };
    const labels = new Set(q.options.map((o) => o.label));
    let selected = [...new Set(pick.selected)].filter((l) => labels.has(l));
    const custom = pick.custom.trim();
    if (!q.multi) selected = custom ? [] : selected.slice(0, 1);
    return custom ? { id: q.id, selectedOptions: selected, customInput: custom } : { id: q.id, selectedOptions: selected };
  });
}

/** @param {string} text */
const withoutIcons = (text) => text.replace(/\p{Co} ?/gu, '').trim();

/** @param {Record<string, any>} frame */
export const handsTurnBack = (frame) => (typeof frame.yielded === 'boolean' ? frame.yielded : frame.isTerminal !== false);

const NAME_CHARS = 80;

/** @param {Transcript} state @returns {string | null} */
export function conversationName(state) {
  if (state.session.name) return state.session.name;
  const first = firstPrompt(state);
  if (first === null) return null;
  const flat = first.replace(/\s+/g, ' ').trim();
  return flat.length > NAME_CHARS ? `${flat.slice(0, NAME_CHARS - 1)}…` : flat;
}

/** @param {Transcript} state */
function firstPrompt(state) {
  if (state.firstPrompt !== null) return state.firstPrompt;
  const first = state.items.find((i) => i.kind === 'user' && !i.byAgent && i.text.trim());
  return first?.kind === 'user' ? first.text : null;
}

/** @param {Transcript} state @returns {Carry} */
export function carryOf(state) {
  const runs = [...state.tools.values()];
  return {
    // Longer than the name made of it, whatever its spaces.
    prompt: firstPrompt(state)?.trim().slice(0, 4 * NAME_CHARS) ?? null,
    cost: { cost: state.cost.cost, unpriced: [...state.cost.unpriced] },
    todo: state.todo,
    jobs: [...state.jobs.values()],
    handoffs: [...state.handoffs],
    waiting: state.waiting,
    runs: runs.filter((run) => run.status === 'running' || run.handoff?.ended === null),
    agents: [...new Set([...state.agents, ...runs.flatMap((run) => (run.name === 'task' ? [...(run.handoff ? [run.handoff.job] : []), ...taskNames(run.args)] : []))])],
  };
}

/** Lets go of the items so far, for a window that shows only what comes next. @param {Transcript} state @param {Earlier} earlier */
function startAfter(state, { before, carry: sent }) {
  state.items = [];
  state.index.clear();
  state.toolOwner.clear();
  state.earlier = before;
  if (!sent) return;
  // Each window that replays the event goes on changing its own.
  const carry = structuredClone(sent);
  state.firstPrompt = carry.prompt;
  state.cost = { ...carry.cost, unpriced: new Map(carry.cost.unpriced) };
  state.todo = carry.todo;
  state.jobs = new Map(carry.jobs.map((job) => [job.id, job]));
  state.handoffs = new Map(carry.handoffs);
  state.agents = carry.agents;
  state.waiting = carry.waiting;
  for (const run of carry.runs) {
    state.tools.set(run.id, run);
    // Its item is among those left out: what it still reports starts no new one.
    state.toolOwner.set(run.id, `earlier:${run.id}`);
  }
}

/** @param {Transcript} state @param {Record<string, any>} frame @param {number} at */
function applyFrame(state, frame, at) {
  const type = typeof frame?.type === 'string' ? frame.type : '';
  if (KNOWN_UNRENDERED.has(type)) return;
  switch (type) {
    case 'response':
      return applyResponse(state, frame);
    case 'agent_start':
      state.streaming = true;
      if (state.todo) state.todo.updatedInTurn = false;
      return;
    case 'agent_end': {
      if (handsTurnBack(frame)) state.streaming = false;
      return;
    }
    case 'message_start':
    case 'message_end':
      return applyMessage(state, frame.message, messageKey(frame), type === 'message_end', at);
    case 'message_update':
      return applyUpdate(state, frame);
    case 'tool_execution_start': {
      const run = ensureTool(state, frame.toolCallId, frame.toolName);
      if (!run) return unrecognised(state, type, frame);
      if (frame.args !== undefined && !(frame.cut && run.args !== null)) {
        run.args = frame.args;
        noteCut(run, frame.cut);
      }
      if (typeof frame.intent === 'string') run.intent = frame.intent;
      if (run.status === 'pending') run.status = 'running';
      run.startedAt ??= at;
      return touchTool(state, run.id);
    }
    case 'tool_execution_update': {
      const run = ensureTool(state, frame.toolCallId, frame.toolName);
      if (!run) return unrecognised(state, type, frame);
      const changed = setOutput(run, frame.partialResult);
      endHandedOff(state, run, frame.partialResult?.details?.async);
      if (changed) touchTool(state, run.id);
      return;
    }
    case 'tool_stream_update': {
      const run = ensureTool(state, frame.toolCallId, frame.toolName);
      if (!run) return unrecognised(state, type, frame);
      if (Array.isArray(frame.update?.content)) {
        if (setOutput(run, frame.update)) touchTool(state, run.id);
      }
      return;
    }
    case 'tool_execution_end': {
      const run = ensureTool(state, frame.toolCallId, frame.toolName);
      if (!run) return unrecognised(state, type, frame);
      setResult(run, frame.result);
      run.status = frame.isError ? 'error' : 'ok';
      run.endedAt = at;
      return touchTool(state, run.id);
    }
    case 'auto_compaction_start':
      return startCompaction(state, frame.reason === 'overflow' || frame.reason === 'incomplete' ? frame.reason : 'limit', at);
    case 'manual_compaction_start':
      if (!state.compacting) startCompaction(state, 'asked', at);
      return;
    case 'auto_compaction_end':
    case 'manual_compaction_end':
      return endCompaction(state, frame, at);
    case 'auto_retry_start': {
      const wait = typeof frame.delayMs === 'number' ? ` in ${Math.round(frame.delayMs / 1000)}s` : '';
      return note(state, 'warning', 'retry', `Retrying (${frame.attempt}/${frame.maxAttempts})${wait}: ${frame.errorMessage ?? ''}`.trim());
    }
    case 'auto_retry_end':
      return frame.success
        ? note(state, 'muted', 'retry', `Retry ${frame.attempt} succeeded`)
        : note(state, 'error', 'retry', `Retries exhausted: ${frame.finalError ?? 'unknown error'}`);
    case 'retry_fallback_applied':
      return note(state, 'warning', 'retry', `Falling back from ${frame.from} to ${frame.to}${frame.reason ? ` (${frame.reason})` : ''}`);
    case 'retry_fallback_succeeded':
      return note(state, 'muted', 'retry', `Fallback model ${frame.model} answered`);
    case 'model_changed':
    case 'todo_auto_clear':
      return;
    case 'thinking_level_changed':
      if (typeof frame.thinkingLevel === 'string') state.session.thinkingLevel = frame.thinkingLevel;
      return;
    case 'config_update':
      if (frame.model && typeof frame.model === 'object') state.session.model = modelInfo(frame.model);
      if (typeof frame.thinkingLevel === 'string') state.session.thinkingLevel = frame.thinkingLevel;
      return;
    case 'ttsr_triggered': {
      const rules = Array.isArray(frame.rules) ? frame.rules.map((r) => r?.name ?? r?.id ?? '?').join(', ') : '';
      return note(state, 'muted', 'rules', `Rule triggered: ${rules}`, json(frame.rules));
    }
    case 'todo_reminder': {
      const open = Array.isArray(frame.todos) ? frame.todos.length : 0;
      return note(state, 'muted', 'todo', `Todo reminder (${frame.attempt}/${frame.maxAttempts}): ${open} open`);
    }
    case 'irc_message':
      return note(state, 'info', `irc ${frame.message?.customType ?? ''}`.trim(), contentText(frame.message?.content));
    case 'notice': {
      const level = levelOf(frame.level);
      const source = frame.source ?? 'notice';
      if (level === 'info') return upsertNote(state, null, source, '', String(frame.message ?? ''), true);
      return note(state, level, source, String(frame.message ?? ''));
    }
    case 'goal_updated':
      return frame.goal
        ? note(state, 'muted', 'goal', `Goal ${frame.goal.status}: ${frame.goal.objective}`)
        : note(state, 'muted', 'goal', 'Goal cleared');
    case 'queue_update':
      state.queue = { steering: strings(frame.steering), followUp: strings(frame.followUp) };
      return;
    case 'prompt_result':
      return applyPromptResult(state, frame);
    case 'extension_error':
      return note(state, 'error', 'extension', `${frame.extensionPath} (${frame.event}): ${frame.error}`);
    case 'available_commands_update':
      state.commands = Array.isArray(frame.commands) ? frame.commands.map(slashCommand) : [];
      return;
    case 'command_output': {
      const output = withoutIcons(String(frame.text ?? ''));
      if (state.titleAsked) {
        state.titleAsked = false;
        return upsertNote(state, null, 'title', '', output, true);
      }
      return output.includes('\n') ? note(state, 'info', 'command', '', output) : note(state, 'muted', 'command', output);
    }
    case 'session_info_update':
      if (typeof frame.title === 'string') state.session.name = withoutIcons(frame.title) || null;
      return;
    // Side questions: each topic's answers, one per turn, go to `sideAnswers`, never into the chat.
    case 'btw_record': {
      const record = frame.record;
      if (typeof record?.id !== 'string') return unrecognised(state, type, frame);
      const turns = [record, ...(Array.isArray(record.followUps) ? record.followUps : [])];
      const answers = turns.map((turn) => ({ answer: String(turn.answer ?? ''), status: turn.status, error: typeof turn.error === 'string' ? turn.error : null }));
      state.sideAnswers.set(record.id, answers);
      const question = btwAsked(String(record.question ?? ''));
      if (question !== null) {
        const item = upsert(state, `btw:${record.id}`, () => ({ kind: 'side', question, ...answers[0] }));
        if (item.kind === 'side') touch(Object.assign(item, answers[0]));
      }
      return;
    }
    case 'btw_delta': {
      const answer = state.sideAnswers.get(frame.recordId)?.at(-1);
      if (answer) answer.answer += String(frame.delta ?? '');
      else state.sideAnswers.set(frame.recordId, [{ answer: String(frame.delta ?? ''), status: 'running', error: null }]);
      const item = state.index.get(`btw:${frame.recordId}`);
      const first = state.sideAnswers.get(frame.recordId)?.[0];
      if (item?.kind === 'side' && first) touch(Object.assign(item, first));
      return;
    }
    case 'rpc_frame_error':
      return note(state, 'error', 'transport', `Dropped ${frame.originalType ?? 'a frame'}: ${frame.error}`);
    case 'extension_ui_request':
      return applyUiRequest(state, frame);
    default:
      return unrecognised(state, type || 'frame without type', frame);
  }
}

export const TITLE_REQUEST = 'title_';

/** @param {unknown} value @returns {number | null} */
const count = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** @param {Transcript} state @returns {CompactionItem | null} */
function runningCompaction(state) {
  const item = state.compacting ? state.index.get(state.compacting) : undefined;
  return item?.kind === 'compaction' ? item : null;
}

/**
 * @param {CompactionCause} cause
 * @param {Compaction['status']} status
 * @param {number | null} [startedAt]
 * @param {number | null} [tokensBefore]
 * @returns {Compaction}
 */
const compactionLine = (cause, status, startedAt = null, tokensBefore = null) => ({
  kind: 'compaction',
  cause,
  status,
  startedAt,
  endedAt: null,
  tokensBefore,
  tokensAfter: null,
  summary: null,
  error: null,
});

/** @param {Transcript} state @param {CompactionCause} cause @param {number} at */
function startCompaction(state, cause, at) {
  const last = state.items.at(-1);
  const item =
    last?.kind === 'compaction' && (last.status === 'failed' || last.status === 'skipped')
      ? Object.assign(last, { status: /** @type {const} */ ('running'), endedAt: null, error: null })
      : push(state, compactionLine(cause, 'running', at, state.session.contextTokens));
  state.compacting = item.key;
  touch(item);
}

/**
 * @param {Transcript} state
 * @param {{ result?: any, aborted?: unknown, skipped?: unknown, errorMessage?: unknown }} end
 * @param {number} at
 */
function endCompaction(state, { result, aborted, skipped, errorMessage }, at) {
  const item = runningCompaction(state) ?? /** @type {CompactionItem} */ (push(state, compactionLine(null, 'running')));
  state.compacting = null;
  item.endedAt = at;
  item.status = aborted ? 'aborted' : errorMessage ? 'failed' : skipped || !result ? 'skipped' : 'done';
  item.error = typeof errorMessage === 'string' ? errorMessage : null;
  if (item.status === 'done') {
    item.tokensBefore = count(result.tokensBefore) ?? item.tokensBefore;
    item.summary = typeof result.summary === 'string' ? result.summary : null;
    state.sizing = item.key;
  }
  touch(item);
}

/** @type {Record<string, CompactionCause>} */
const MARKER_CAUSES = { 'idle-timer': 'idle', 'cold-resume': 'cold', 'model-switch': 'switch' };

/**
 * omp's idle, cold-resume and model-switch compactions leave a marker after their compaction events:
 * it completes their line (which ended without a result, so read as skipped), or stands as one.
 * @param {Transcript} state @param {any} info `{ trigger, tokensBefore, tokensAfter?, tokensFreed? }` @param {number | null} at
 */
function idleMarker(state, info, at) {
  const cause = MARKER_CAUSES[info?.trigger] ?? 'limit';
  const last = state.items.at(-1);
  const item = last?.kind === 'compaction' && last.status !== 'running' ? last : /** @type {CompactionItem} */ (push(state, compactionLine(cause, 'done', at)));
  const before = count(info?.tokensBefore);
  const freed = count(info?.tokensFreed);
  Object.assign(item, {
    cause,
    status: 'done',
    endedAt: item.endedAt ?? at,
    tokensBefore: before ?? item.tokensBefore,
    tokensAfter: count(info?.tokensAfter) ?? (before !== null && freed !== null ? before - freed : item.tokensAfter),
  });
  touch(item);
}

/**
 * The labels of a question's picks: omp joins them with ", " in `answer`, and its text holds them
 * raw (`User answers:` then JSON by field name); split only where the two agree, as a label may hold a comma.
 * @param {string} answer @param {unknown} raw
 */
function picks(answer, raw) {
  if (!Array.isArray(raw) || raw.length < 2) return [answer];
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < answer.length; i++) {
    const c = answer[i];
    if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && depth > 0) depth--;
    else if (depth === 0 && answer.startsWith(', ', i)) {
      parts.push(answer.slice(from, i));
      from = i + 2;
    }
  }
  parts.push(answer.slice(from));
  return parts.length === raw.length ? parts : [answer];
}

/**
 * omp's `ask` results carry `details.answers` as `{ name, question, answer }` in words; a cancel is an
 * error saying so, a timeout `details.timedOut`.
 * @param {Transcript} state @param {string} callId @param {any} details @param {string} text @param {boolean} isError
 */
function askAnswer(state, callId, details, text, isError) {
  /** @type {Record<string, unknown>} */
  let raw = {};
  try {
    raw = JSON.parse(text.replace(/^User answers:\s*/, '')) ?? {};
  } catch {}
  const answers = (Array.isArray(details?.answers) ? details.answers : [])
    .filter((/** @type {any} */ a) => typeof a?.answer === 'string' && a.answer)
    .map((/** @type {any} */ a) => ({ question: String(a.question ?? a.name ?? ''), picked: picks(String(a.answer), raw?.[a.name]) }));
  const outcome = answers.length ? 'answered' : details?.timedOut ? 'timed out' : isError && /cancel/i.test(text) ? 'cancelled' : null;
  if (!outcome) return;
  const item = upsert(state, `answer:${callId}`, () => ({ kind: 'answer', answers, outcome, note: null }));
  if (item.kind === 'answer') touch(Object.assign(item, { answers, outcome }));
}

/** The answer a message follows with no other message of the user's between them, if any. @param {Transcript} state @param {Item} item */
function answerBefore(state, item) {
  // The note goes after the answers, so the agent may have replied to them before it arrives.
  const before = state.items.slice(0, state.items.indexOf(item)).findLast((i) => i.kind === 'user' || i.kind === 'answer');
  return before?.kind === 'answer' && before.outcome === 'answered' ? before : null;
}

/** @param {Transcript} state @param {string | null} id */
function dropWaiting(state, id) {
  if (id !== null && state.waiting.some((w) => w.id === id)) state.waiting = state.waiting.filter((w) => w.id !== id);
}

/** @param {Transcript} state @param {Record<string, any>} frame */
function applyResponse(state, frame) {
  const command = String(frame.command ?? 'command');
  const id = typeof frame.id === 'string' ? frame.id : null;
  if (!frame.success) {
    if (id) state.failedRequests.add(id);
    if (command === 'bash' && finishBash(state, id, null, String(frame.error ?? 'failed'))) return;
    if (command === 'login') state.openUrl = null;
    if (command === 'prompt') dropWaiting(state, id);
    return note(state, 'error', command, `${command} failed: ${frame.error ?? 'unknown error'}`);
  }
  switch (command) {
    case 'prompt':
      // A slash command omp ran itself: never a message of the conversation.
      if (frame.data?.agentInvoked === false) dropWaiting(state, id);
      return;
    case 'get_state':
      if (frame.data && typeof frame.data === 'object') applyState(state, frame.data);
      return;
    case 'get_messages':
      if (!Array.isArray(frame.data?.messages)) return;
      if (state.rewound) reseed(state, frame.data.messages);
      else seed(state, frame.data.messages);
      return;
    case 'branch':
      state.rewound = true;
      // Said again with the messages omp lists next, if they are not all there is.
      state.earlier = state.firstPrompt = null;
      return;
    case 'bash':
      finishBash(state, id, frame.data ?? {}, null);
      return;
    case 'get_login_providers':
      if (Array.isArray(frame.data?.providers)) {
        /** @type {any[]} */
        const providers = frame.data.providers;
        state.loggedIn = new Map(providers.filter((p) => typeof p?.id === 'string').map((p) => [p.id, p.authenticated === true]));
      }
      return;
    case 'login':
      state.openUrl = null;
      return note(state, 'info', 'login', `Logged in${frame.data?.providerId ? ` to ${frame.data.providerId}` : ''}`);
    default:
      return;
  }
}

/** @param {Transcript} state */
export function needsLogin(state) {
  const model = state.session.model;
  if (!model) return true;
  return state.loggedIn?.get(model.provider) === false;
}

/** @param {Transcript} state @param {Record<string, any>} data */
function applyState(state, data) {
  const tokens = count(data.contextUsage?.tokens);
  state.session = {
    model: data.model && typeof data.model === 'object' ? modelInfo(data.model) : null,
    thinkingLevel: typeof data.thinkingLevel === 'string' ? data.thinkingLevel : null,
    contextPercent: typeof data.contextUsage?.percent === 'number' ? data.contextUsage.percent : null,
    contextTokens: tokens,
    name: typeof data.sessionName === 'string' ? withoutIcons(data.sessionName) || null : null,
  };
  const phases = todoPhases(data.todoPhases);
  if (phases) state.todo = { phases, updatedInTurn: state.todo?.updatedInTurn ?? false };
  const compacted = state.sizing ? state.index.get(state.sizing) : undefined;
  if (compacted?.kind === 'compaction' && tokens !== null) {
    compacted.tokensAfter = tokens;
    touch(compacted);
    state.sizing = null;
  }
}

/** @param {Transcript} state @param {Record<string, any>} frame */
function applyPromptResult(state, frame) {
  const id = typeof frame.id === 'string' ? frame.id : null;
  dropWaiting(state, id);
  if (frame.status === 'error') {
    const message = String(frame.error?.message ?? 'prompt failed');
    state.lastError = message;
    if (id && state.failedRequests.has(id)) return;
    const where = [frame.error?.provider, frame.error?.model].filter(Boolean).join('/');
    return note(state, 'error', 'prompt', where ? `${message} (${where})` : message);
  }
  if (frame.status === 'aborted') {
    const last = state.items.at(-1);
    if (!(last?.kind === 'assistant' && last.stopReason === 'aborted')) note(state, 'muted', 'stopped', '');
    return;
  }
  state.lastError = null;
}

/** @param {Transcript} state @param {Record<string, any>} frame */
function applyUiRequest(state, frame) {
  const id = typeof frame.id === 'string' ? frame.id : '';
  switch (frame.method) {
    case 'select':
    case 'confirm':
    case 'input':
    case 'editor':
    case 'ask':
    case 'form':
      if (!state.dialogs.some((d) => d.id === id)) state.dialogs = [...state.dialogs, /** @type {Dialog} */ (frame)];
      return;
    case 'cancel':
      state.dialogs = state.dialogs.filter((d) => d.id !== frame.targetId);
      return;
    case 'notify':
      return note(state, levelOf(frame.notifyType), 'notify', String(frame.message ?? ''));
    case 'setStatus': {
      const statuses = { ...state.statuses };
      if (typeof frame.statusText === 'string' && frame.statusText) statuses[frame.statusKey] = frame.statusText;
      else delete statuses[frame.statusKey];
      state.statuses = statuses;
      return;
    }
    case 'setWidget': {
      const widgets = { ...state.widgets };
      if (Array.isArray(frame.widgetLines) && frame.widgetLines.length) widgets[frame.widgetKey] = strings(frame.widgetLines);
      else delete widgets[frame.widgetKey];
      state.widgets = widgets;
      return;
    }
    case 'setTitle':
      state.title = typeof frame.title === 'string' ? frame.title : null;
      return;
    case 'set_editor_text':
      state.editorText = { seq: (state.editorText?.seq ?? 0) + 1, text: String(frame.text ?? '') };
      return;
    case 'open_url':
      state.openUrl = {
        url: String(frame.url ?? ''),
        launchUrl: typeof frame.launchUrl === 'string' ? frame.launchUrl : null,
        instructions: typeof frame.instructions === 'string' ? frame.instructions : null,
      };
      return;
    default:
      return unrecognised(state, `ui ${frame.method ?? '?'}`, frame);
  }
}

/** @param {Transcript} state @param {Record<string, any>} command */
function applySent(state, command) {
  if (command?.type === 'prompt') {
    state.titleAsked = typeof command.id === 'string' && command.id.startsWith(TITLE_REQUEST);
    const text = typeof command.message === 'string' ? command.message : '';
    if (typeof command.id === 'string' && !command.streamingBehavior && text.trim() && !text.startsWith('/')) state.waiting.push({ id: command.id, text });
  }
  if (command?.type === 'bash') {
    push(state, {
      kind: 'bash',
      language: 'bash',
      command: String(command.command ?? ''),
      requestId: typeof command.id === 'string' ? command.id : null,
      status: 'running',
      output: '',
      exitCode: null,
      truncated: false,
      error: null,
      fromMessage: false,
    });
  } else if (command?.type === 'extension_ui_response' && typeof command.id === 'string') {
    state.dialogs = state.dialogs.filter((d) => d.id !== command.id);
  } else if (command?.type === 'login') {
    note(state, 'muted', 'login', `Logging in to ${String(command.providerId ?? 'a provider')}…`);
  }
}

/**
 * @param {Transcript} state
 * @param {string | null} id
 * @param {Record<string, any> | null} result
 * @param {string | null} error
 * @returns {boolean}
 */
function finishBash(state, id, result, error) {
  const item = /** @type {BashItem | undefined} */ (
    state.items.find((i) => i.kind === 'bash' && i.status === 'running' && (id === null || i.requestId === id))
  );
  if (!item) return false;
  if (error !== null) {
    item.status = 'error';
    item.error = error;
  } else if (result) {
    setBashResult(item, result);
  }
  touch(item);
  return true;
}

/** @param {BashItem} item @param {Record<string, any>} result */
function setBashResult(item, result) {
  item.output = String(result.output ?? '');
  item.exitCode = typeof result.exitCode === 'number' ? result.exitCode : null;
  item.truncated = Boolean(result.truncated);
  item.status = result.cancelled ? 'cancelled' : item.exitCode === null || item.exitCode === 0 ? 'ok' : 'error';
}

/** @param {Record<string, any>} frame @returns {string | null} */
const messageKey = (frame) => (typeof frame.messageId === 'string' ? `msg:${frame.messageId}` : null);

/**
 * @param {Transcript} state
 * @param {any} message
 * @param {string | null} key
 * @param {boolean} final
 * @param {number | null} [at]
 */
function applyMessage(state, message, key, final, at = null) {
  const role = message?.role;
  if (key === null && !final) return;
  switch (role) {
    case 'assistant': {
      if (final && message.stopReason === 'aborted' && !(Array.isArray(message.content) && message.content.length)) {
        if (key) removeItem(state, key);
        if (at === null) note(state, 'muted', 'stopped', '');
        return;
      }
      const item = upsert(state, key, emptyAssistant);
      if (item.kind !== 'assistant') return unrecognised(state, 'assistant (id clash)', message);
      item.blocks = Array.isArray(message.content)
        ? message.content.map((/** @type {any} */ c, /** @type {number} */ i) => {
            const block = toBlock(c);
            const had = item.blocks[i];
            if (!c?.cut || block.kind !== 'thinking') return block;
            // What has streamed is kept, so the text being read does not shrink as the message ends; it may lack an end that came while the phone was away.
            const text = had?.kind === 'thinking' && had.text.startsWith(block.text) ? had.text : block.text;
            return { ...block, text, ...(text.length === c.cut ? {} : { cut: `${message.timestamp}:${i}` }) };
          })
        : [];
      item.model = typeof message.model === 'string' ? message.model : null;
      item.at = typeof message.timestamp === 'number' ? message.timestamp : item.at;
      if (final) {
        item.ended = true;
        item.stopReason = typeof message.stopReason === 'string' ? message.stopReason : null;
        item.errorMessage = typeof message.errorMessage === 'string' ? message.errorMessage : null;
        if (!state.counted.has(item.key)) {
          state.counted.add(item.key);
          addToTally(state.cost, message);
        }
      }
      registerToolCalls(state, item);
      return touch(item);
    }
    case 'user': {
      const item = upsert(state, key, () => ({ kind: 'user', text: '', images: 0, byAgent: false, continues: false, withAnswer: false, steered: false, at: null }));
      if (item.kind !== 'user') return unrecognised(state, 'user (id clash)', message);
      item.text = contentText(message.content);
      const note = readAnswerNote(item.text);
      const answer = note === null ? null : answerBefore(state, item);
      item.withAnswer = answer !== null;
      if (answer && answer.note !== note) touch(Object.assign(answer, { note }));
      item.images = Array.isArray(message.content) ? message.content.filter((/** @type {any} */ c) => c?.type === 'image').length : 0;
      item.continues = isContinueDirective(item.text);
      item.byAgent = message.attribution === 'agent' || message.synthetic === true || item.continues;
      item.steered = message.steering === true;
      item.at = typeof message.timestamp === 'number' ? message.timestamp : null;
      const waited = at === null ? -1 : state.waiting.findIndex((w) => w.text === item.text);
      if (waited !== -1) state.waiting = state.waiting.toSpliced(waited, 1);
      return touch(item);
    }
    case 'toolResult': {
      // Folded into its tool card: never a transcript entry of its own.
      const run = ensureTool(state, message.toolCallId, message.toolName);
      if (!run) return unrecognised(state, 'toolResult without toolCallId', message);
      setResult(run, message);
      run.status = message.isError ? 'error' : 'ok';
      const phases = message.toolName === 'todo' && !message.isError && message.details?.op !== 'view' ? todoPhases(message.details?.phases) : null;
      if (final && phases) state.todo = { phases, updatedInTurn: true };
      if (final) noteJobs(state, run, message.details, at);
      if (final && message.toolName === 'ask') askAnswer(state, run.id, message.details, run.result ?? '', Boolean(message.isError));
      return touchTool(state, run.id);
    }
    case 'bashExecution':
    case 'pythonExecution': {
      const language = role === 'bashExecution' ? 'bash' : 'python';
      const command = String(role === 'bashExecution' ? message.command ?? '' : message.code ?? '');
      const existing = /** @type {BashItem | undefined} */ (
        state.items.find((i) => i.kind === 'bash' && !i.fromMessage && i.language === language && i.command === command)
      );
      const item = existing ?? upsert(state, key, () => ({ kind: 'bash', language, command, requestId: null, status: 'running', output: '', exitCode: null, truncated: false, error: null, fromMessage: true }));
      if (item.kind !== 'bash') return unrecognised(state, `${role} (id clash)`, message);
      item.fromMessage = true;
      if (existing && key) state.index.set(key, existing);
      if (final || existing === undefined) setBashResult(item, message);
      return touch(item);
    }
    case 'custom':
    case 'hookMessage':
      if (message.customType === 'idle-compaction-marker') return idleMarker(state, message.details ?? message.data, at);
      if (message.customType === 'async-result') {
        const delivered = withoutNotice(contentText(message.content));
        if (final) endJobs(state, message.details?.jobs, false, delivered);
        return upsertNote(state, key, 'async-result', jobsSaid(message.details?.jobs), delivered, message.display === false);
      }
      if (message.customType === 'async-notify') {
        return upsertNote(state, key, 'async-notify', matchesSaid(message.details?.reports), withoutNotice(contentText(message.content)), message.display === false);
      }
      return upsertNote(state, key, String(message.customType ?? role), '', contentText(message.content), message.display === false);
    case 'developer':
      return upsertNote(state, key, 'developer', '', contentText(message.content), false);
    case 'branchSummary':
      return upsertNote(state, key, 'branch', 'Branch summary', String(message.summary ?? ''), false);
    case 'compactionSummary': {
      const item = upsert(state, key, () => compactionLine(null, 'done'));
      if (item.kind !== 'compaction') return unrecognised(state, 'compactionSummary (id clash)', message);
      item.tokensBefore = count(message.tokensBefore);
      item.tokensAfter = count(message.tokensAfter);
      item.summary = typeof message.summary === 'string' ? message.summary : null;
      return touch(item);
    }
    case 'fileMention': {
      const files = Array.isArray(message.files) ? message.files.map((/** @type {any} */ f) => String(f?.path ?? '?')) : [];
      return upsertNote(state, key, 'files', `Attached ${files.join(', ')}`, null, false);
    }
    default: {
      const label = `message role ${role ?? '?'}`;
      if (key && state.index.has(key)) {
        const item = /** @type {UnrecognisedItem} */ (state.index.get(key));
        item.raw = json(message);
        return touch(item);
      }
      return void push(state, { kind: 'unrecognised', label, raw: json(message) }, key);
    }
  }
}

/** @param {Transcript} state @param {Record<string, any>} frame */
function applyUpdate(state, frame) {
  const event = frame.assistantMessageEvent;
  const sub = typeof event?.type === 'string' ? event.type : '';
  if (KNOWN_STREAM_NOOPS.has(sub)) return;
  const key = messageKey(frame);
  if (key === null) return;
  const item = upsert(state, key, emptyAssistant);
  if (item.kind !== 'assistant') return unrecognised(state, `message_update ${sub}`, frame);
  const at = Number.isInteger(event.contentIndex) && event.contentIndex >= 0 ? event.contentIndex : item.blocks.length;
  while (item.blocks.length < at) item.blocks.push({ kind: 'text', text: '' });
  const current = item.blocks[at];
  switch (sub) {
    case 'text_start':
      item.blocks[at] = { kind: 'text', text: '' };
      break;
    case 'text_delta':
      item.blocks[at] = { kind: 'text', text: (current?.kind === 'text' ? current.text : '') + String(event.delta ?? '') };
      break;
    case 'text_end':
      item.blocks[at] = { kind: 'text', text: String(event.content ?? '') };
      break;
    case 'thinking_start':
      item.blocks[at] = { kind: 'thinking', text: '', redacted: false };
      break;
    case 'thinking_delta':
      item.blocks[at] = { kind: 'thinking', text: (current?.kind === 'thinking' ? current.text : '') + String(event.delta ?? ''), redacted: false };
      break;
    case 'thinking_end':
      item.blocks[at] = { kind: 'thinking', text: String(event.content ?? ''), redacted: false };
      break;
    case 'toolcall_start': {
      const opened = event.block?.type === 'toolCall' ? toBlock(event.block) : null;
      const prev = opened?.kind === 'toolCall' ? opened : current?.kind === 'toolCall' ? current : null;
      item.blocks[at] = { kind: 'toolCall', id: prev?.id ?? null, name: prev?.name ?? '', args: null, argsText: '', intent: prev?.intent ?? null };
      break;
    }
    case 'toolcall_delta': {
      const prev = current?.kind === 'toolCall' ? current : { kind: /** @type {const} */ ('toolCall'), id: null, name: '', args: null, argsText: '', intent: null };
      item.blocks[at] = { ...prev, argsText: prev.argsText + String(event.delta ?? '') };
      break;
    }
    case 'toolcall_end':
      item.blocks[at] = toBlock(event.toolCall);
      registerToolCalls(state, item);
      break;
    case 'image_end':
      item.blocks[at] = { kind: 'other', type: 'image', raw: event.content };
      break;
    default:
      return unrecognised(state, `message_update ${sub || '?'}`, frame);
  }
  touch(item);
}

/** @param {Transcript} state @param {any[]} messages */
function seed(state, messages) {
  const live = state.items;
  state.items = [];
  // Named by its time: a conversation waking may bring fewer messages than its journal holds, and what is drawn keeps its key.
  messages.forEach((message, i) => {
    const key = `seed:${message?.role}:${message?.timestamp}`;
    applyMessage(state, message, typeof message?.timestamp === 'number' && !state.index.has(key) ? key : `seed:${i}`, true);
  });
  state.items.push(...live);
}

/**
 * @param {Transcript} state
 * @param {{ messages: any[], title: string | null, model: string | null, thinkingLevel: string | null, entries?: AcpEntry[], earlier?: Earlier | null }} conversation
 */
export function seedConversation(state, { messages, title, model, thinkingLevel, entries, earlier }) {
  if (entries) return void applyAcp(state, { kind: 'acp-history', entries, seq: 0, at: 0, session: '' });
  if (earlier) startAfter(state, earlier);
  seed(state, messages);
  const [provider, ...id] = model?.split('/') ?? [];
  state.session = {
    ...state.session,
    model: provider && id.length ? { provider, id: id.join('/'), name: id.join('/') } : null,
    thinkingLevel,
    name: title ? withoutIcons(title) || null : null,
  };
}

/** @param {Transcript} state @param {any[]} messages @param {number} from */
export function appendMessages(state, messages, from) {
  messages.forEach((message, i) => applyMessage(state, message, `seed:${from + i}`, true, typeof message?.timestamp === 'number' ? message.timestamp : null));
}

/**
 * @param {Transcript} state
 * @param {{ toolCallId: string, toolName: string, intent: string | null, startedAt: number | null }} start
 */
export function startTool(state, { toolCallId, toolName, intent, startedAt }) {
  applyFrame(state, { type: 'tool_execution_start', toolCallId, toolName, ...(intent === null ? {} : { intent }) }, startedAt ?? Date.now());
}

/** @param {Transcript} state @param {any[]} messages */
function reseed(state, messages) {
  const cost = state.cost;
  state.rewound = false;
  state.rewinds++;
  state.items = [];
  state.index.clear();
  state.toolOwner.clear();
  state.cost = emptyTally();
  messages.forEach((message, i) => applyMessage(state, message, `rewind${state.rewinds}:${i}`, true));
  state.cost = cost;
}

/** @param {Transcript} state @param {unknown} id @param {unknown} name @returns {ToolRun | null} */
function ensureTool(state, id, name) {
  if (typeof id !== 'string' || !id) return null;
  let run = state.tools.get(id);
  if (!run) {
    run = { id, name: typeof name === 'string' ? name : '', args: null, intent: null, status: 'pending', output: '', result: null, startedAt: null, endedAt: null, handoff: null, cut: 0 };
    state.tools.set(id, run);
  } else if (!run.name && typeof name === 'string') {
    run.name = name;
  }
  if (!state.toolOwner.has(id)) {
    const item = push(state, { kind: 'tool', toolCallId: id });
    state.toolOwner.set(id, item.key);
  }
  return run;
}

/** @param {ToolRun} run @param {unknown} cut whether what just arrived is only a start */
function noteCut(run, cut) {
  if (cut || run.cut) run.cut++;
}

/** The text of a result, or what a phone has read of the step when this is only a start: older, but not a flash of the start until the next read. @param {string} had @param {any} result */
function longer(had, result) {
  const text = contentText(result?.content);
  return result?.cut && had.length > text.length ? had : text;
}

/** @param {ToolRun} run @param {any} result @returns {boolean} whether what shows of it changed: a cut output's growth does not, and an open step reads it by itself (items-view.js) */
function setOutput(run, result) {
  const had = run.output;
  run.output = longer(had, result);
  // A call that has ended shows its result, whatever its background job still prints.
  if (run.result === null) noteCut(run, result?.cut);
  return run.output !== had;
}

/** @param {ToolRun} run @param {any} result */
function setResult(run, result) {
  run.result = longer(run.result ?? run.output, result);
  noteCut(run, result?.cut);
}

/** @param {Transcript} state @param {ToolRun} run @param {any} details @param {number | null} at */
function noteJobs(state, run, details, at) {
  const job = details?.async;
  if (job?.state === 'running' && typeof job.jobId === 'string') {
    run.handoff = { job: job.jobId, ended: null, result: null };
    state.handoffs.set(job.jobId, run.id);
  }
  if (at !== null && job?.state === 'running' && typeof job.jobId === 'string') {
    const spawned = Array.isArray(details.progress) ? details.progress.map((/** @type {any} */ p) => p?.id).filter((/** @type {unknown} */ id) => typeof id === 'string') : [];
    const several = spawned.length > 1;
    for (const id of several ? spawned : [job.jobId]) {
      const label = several ? id : (run.intent ?? argsSummaryText(run.args) ?? run.name);
      state.jobs.set(id, { id, type: String(job.type ?? run.name), label, toolCallId: run.id, startedAt: run.startedAt ?? at });
    }
  }
  if (at !== null && Array.isArray(details?.message?.receipts)) {
    for (const receipt of details.message.receipts) {
      const id = receipt?.to;
      if (typeof id === 'string' && RESUMING_OUTCOMES.has(receipt.outcome) && startedHere(state, id)) state.jobs.set(id, { id, type: 'task', label: id, toolCallId: run.id, startedAt: run.startedAt ?? at });
    }
  }
  endJobs(state, details?.jobs ?? details?.proc?.jobs, true);
}

const JOB_ENDED = new Set(['completed', 'failed', 'cancelled']);

/** @param {Transcript} state @param {ToolRun} run @param {any} job */
function endHandedOff(state, run, job) {
  if (!JOB_ENDED.has(job?.state) || typeof job.jobId !== 'string') return;
  const ended = [{ jobId: job.jobId, status: job.state }];
  for (const other of state.jobs.values()) if (other.toolCallId === run.id && other.id !== job.jobId) ended.push({ jobId: other.id, status: job.state });
  endJobs(state, ended, false, run.output);
}

/** @param {unknown} args @returns {string[]} */
export function taskNames(args) {
  const tasks = /** @type {any} */ (args)?.tasks;
  return Array.isArray(tasks) ? tasks.map((/** @type {any} */ t) => t?.name).filter((/** @type {unknown} */ name) => typeof name === 'string' && name !== '') : [];
}

/** @param {Transcript} state @param {string} id */
function startedHere(state, id) {
  if (state.agents.some((name) => id === name || id.endsWith(`.${name}`))) return true;
  for (const run of state.tools.values()) {
    if (run.name !== 'task') continue;
    if (run.handoff?.job === id || taskNames(run.args).some((name) => id === name || id.endsWith(`.${name}`))) return true;
  }
  return false;
}

/**
 * @param {Transcript} state
 * @param {unknown} jobs
 * @param {boolean} byStatus
 * @param {string | null} [delivered]
 */
function endJobs(state, jobs, byStatus, delivered = null) {
  if (!Array.isArray(jobs)) return;
  for (const job of jobs) {
    if (byStatus && job?.status === 'running') continue;
    const id = job?.jobId ?? job?.id;
    for (const name of [id, job?.agentId ?? job?.agentUrlId]) if (typeof name === 'string') state.jobs.delete(name);
    const run = typeof id === 'string' ? state.tools.get(state.handoffs.get(id) ?? '') : undefined;
    if (!run?.handoff) continue;
    state.handoffs.delete(id);
    run.handoff = { job: id, ended: typeof job.status === 'string' ? job.status : 'ended', result: typeof job.resultText === 'string' ? job.resultText : delivered };
    touchTool(state, run.id);
  }
}

/** @param {string} text */
const withoutNotice = (text) => text.replace(/^<system-notice>\n?/, '').replace(/\n?<\/system-notice>\s*$/, '');

/** Which background jobs a delivery reports, and how any that did not complete ended. @param {unknown} jobs */
const jobsSaid = (jobs) =>
  (Array.isArray(jobs) ? jobs : [])
    .map((job) => {
      const id = String(job?.jobId ?? job?.id ?? 'a job');
      return typeof job?.status === 'string' && job.status !== 'completed' ? `${id} ${job.status}` : id;
    })
    .join(', ');

/** Which background jobs printed a line they were watched for, and the last such line of each. @param {unknown} reports */
const matchesSaid = (reports) =>
  (Array.isArray(reports) ? reports : [])
    .map((report) => {
      const id = String(report?.id ?? 'a job');
      const line = Array.isArray(report?.lines) ? report.lines.findLast((/** @type {unknown} */ l) => typeof l === 'string' && l.trim()) : undefined;
      return line ? `${id} · ${line.trim()}` : id;
    })
    .join(', ');

/** @param {unknown} args @returns {string | null} */
const argsSummaryText = (args) => {
  const command = /** @type {any} */ (args)?.command;
  return typeof command === 'string' && command ? command : null;
};

/** @param {Transcript} state @param {AssistantItem} item */
function registerToolCalls(state, item) {
  for (const block of item.blocks) {
    if (block.kind !== 'toolCall' || !block.id) continue;
    let run = state.tools.get(block.id);
    if (!run) {
      run = { id: block.id, name: block.name, args: block.args, intent: block.intent, status: 'pending', output: '', result: null, startedAt: null, endedAt: null, handoff: null, cut: 0 };
      state.tools.set(block.id, run);
      noteCut(run, block.cut);
    } else {
      if (block.name) run.name = block.name;
      if (block.args !== null && run.args === null) {
        run.args = block.args;
        noteCut(run, block.cut);
      }
      if (block.intent && !run.intent) run.intent = block.intent;
    }
    const owner = state.toolOwner.get(block.id);
    if (owner !== item.key) {
      if (owner) removeItem(state, owner);
      state.toolOwner.set(block.id, item.key);
    }
  }
}

/** @param {Transcript} state @param {string} id */
function touchTool(state, id) {
  const owner = state.toolOwner.get(id);
  const item = owner ? state.index.get(owner) : undefined;
  if (item) touch(item);
}

/** @param {any} c @returns {Block} */
function toBlock(c) {
  switch (c?.type) {
    case 'text':
      return { kind: 'text', text: String(c.text ?? '') };
    case 'thinking':
      // Words for the user that the provider returned as thinking, as Claude does with what it says before a tool call.
      if (c.narration) return { kind: 'text', text: String(c.thinking ?? '') };
      return { kind: 'thinking', text: String(c.thinking ?? ''), redacted: false };
    case 'redactedThinking':
      return { kind: 'thinking', text: '', redacted: true };
    case 'toolCall':
      return {
        kind: 'toolCall',
        id: typeof c.id === 'string' ? c.id : null,
        name: String(c.name ?? ''),
        args: c.arguments ?? null,
        argsText: '',
        intent: typeof c.intent === 'string' ? c.intent : null,
        ...(c.cut ? { cut: /** @type {const} */ (true) } : {}),
      };
    default:
      return { kind: 'other', type: String(c?.type ?? 'unknown'), raw: c };
  }
}

/** @param {Record<string, any>} m */
function modelInfo(m) {
  return { provider: String(m.provider ?? ''), id: String(m.id ?? ''), name: String(m.name ?? m.id ?? '') };
}

/** @param {any} c @returns {SlashCommand} */
function slashCommand(c) {
  return {
    name: String(c?.name ?? ''),
    aliases: strings(c?.aliases),
    description: typeof c?.description === 'string' ? c.description : '',
    hint: typeof c?.input?.hint === 'string' ? c.input.hint : '',
  };
}

/** @param {unknown} content @returns {string} */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c) => (c?.type === 'text' ? String(c.text ?? '') : c?.type === 'image' ? '[image]' : `[${c?.type ?? '?'}]`))
    .join('');
}

/** @param {unknown} value @returns {string[]} */
function strings(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

/** @param {unknown} level @returns {NoteLevel} */
function levelOf(level) {
  return level === 'warning' || level === 'error' ? level : 'info';
}

/**
 * @param {Transcript} state
 * @param {DistributiveOmit<Item, 'key' | 'rev'>} body
 * @param {string | null} [key]
 * @returns {Item}
 */
function push(state, body, key = null) {
  const item = /** @type {Item} */ ({ ...body, key: key ?? `n:${state.nextKey++}`, rev: 0 });
  state.items.push(item);
  state.index.set(item.key, item);
  return item;
}

/**
 * @param {Transcript} state
 * @param {string | null} key
 * @param {() => DistributiveOmit<Item, 'key' | 'rev'>} make
 * @returns {Item}
 */
function upsert(state, key, make) {
  const found = key ? state.index.get(key) : undefined;
  return found ?? push(state, make(), key);
}

/** @param {Transcript} state @param {string} key */
function removeItem(state, key) {
  state.index.delete(key);
  state.items = state.items.filter((i) => i.key !== key);
}

/** @param {Item} item */
function touch(item) {
  item.rev++;
}

/**
 * @param {Transcript} state
 * @param {NoteLevel} level
 * @param {string} source
 * @param {string} text
 * @param {string | null} [detail]
 */
function note(state, level, source, text, detail = null) {
  push(state, { kind: 'note', level, source, text, detail, hidden: false });
}

/**
 * @param {Transcript} state
 * @param {string | null} key
 * @param {string} source
 * @param {string} text
 * @param {string | null} detail
 * @param {boolean} hidden
 */
function upsertNote(state, key, source, text, detail, hidden) {
  const item = upsert(state, key, () => ({ kind: 'note', level: 'muted', source, text, detail, hidden }));
  if (item.kind !== 'note') return;
  Object.assign(item, { level: 'muted', source, text, detail, hidden });
  touch(item);
}

/** @param {Transcript} state @param {string} line */
function addStderr(state, line) {
  const last = state.items.at(-1);
  if (last?.kind === 'note' && last.source === 'stderr') {
    last.detail = `${last.detail ?? last.text}\n${line}`;
    last.text = `stderr (${last.detail.split('\n').length} lines)`;
    return touch(last);
  }
  push(state, { kind: 'note', level: 'muted', source: 'stderr', text: line, detail: null, hidden: false });
}

/** @param {Transcript} state @param {string} label @param {unknown} frame */
function unrecognised(state, label, frame) {
  push(state, { kind: 'unrecognised', label, raw: json(frame) });
}

/**
 * @template T
 * @template {PropertyKey} K
 * @typedef {T extends unknown ? Omit<T, K> : never} DistributiveOmit
 */

export { push as pushItem, touch as touchItem, unrecognised as addUnrecognised, upsertNote, ensureTool, touchTool };
