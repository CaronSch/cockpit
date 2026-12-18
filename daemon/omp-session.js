/** One omp process in RPC mode: launch, protocol setup, command/response correlation and lifecycle. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conversationOf } from './conversation.js';
import { isContinueDirective } from '../src/omp/message.js';
import { OMP_CAPABILITIES } from '../src/acp/profile.js';
import { handsTurnBack, TITLE_REQUEST, contentText } from '../src/omp/transcript.js';
import { createFrameDecoder } from './frame-decoder.js';
/** @import { CockpitEventBody, PromptBehavior, PromptResult, RpcResponse, SessionEvent, SessionMeta, StopResult } from './wire.js' */
/** @import { ModelPick } from './settings.js' */

/** @typedef {SessionEvent extends infer E ? E extends any ? Omit<E, 'seq' | 'at' | 'session'> : never : never} SessionEventBody */

const SETUP_COMMANDS = Object.freeze([
  { type: 'negotiate_protocol', protocolVersion: 2 },
  { type: 'set_event_filter', events: null, messageUpdates: 'delta' },
  { type: 'set_ask_dialog', enabled: true },
  { type: 'get_login_providers' },
]);

/** Appended to every session's system prompt; replaces any user APPEND_SYSTEM.md (omp reads one or the other). */
export const APPEND_SYSTEM_PROMPT =
  "Your text output is what the user reads between tool calls; they usually can't see your thinking or the raw tool results. Write it for a teammate who stepped away and is catching up, not for a log file: they don't know the codenames or shorthand you created along the way, and they didn't watch your process unfold. Before your first tool call, say in a sentence what you're about to do; while working, give brief updates when you find something load-bearing or change direction.\n\n" +
  "The user reads your replies in a rich view, not a terminal: markdown tables, TeX math ($…$, $$…$$), diagrams, charts and images all render. Visuals are very welcome, and cheap: add one whenever it would make something clearer.\n" +
  '- Diagrams (flows, sequences, architecture, states, timelines): a ```mermaid block in your reply. Draw flowcharts left to right (flowchart LR) and keep node labels to a few words; put details in the text around the diagram. Put every node or link label holding punctuation (. / = : and the like) in double quotes: A["/sign-in/create"], A -. "tag v1.1.72" .-> B. Keep colons out of timeline times (11h50, not 11:50).\n' +
  '- Charts of numbers: a ```vega-lite block holding a Vega-Lite JSON spec, its data inline ("data": {"values": [...]}); for many points, write them to a JSON or CSV file and use "data": {"url": "/absolute/path.json"}.\n' +
  "- Anything else (screenshots, plots you render yourself): an image file, shown with ![what it shows](/absolute/path/to/image.png) (png, jpeg, gif, webp or avif).\n" +
  "Everything shown must be on this machine: remote URLs are not loaded.\n\n" +
  "When something has to happen later (CI to finish, a deploy to settle, a review to come in, a long job), schedule the check yourself with the schedule tool rather than asking the user to ping you or come back.\n\n" +
  'Name a pull request or issue as a markdown link to its full URL on whatever host serves it (GitHub or another, such as a self-hosted Git server), or as owner/name#123 for one on GitHub; never a bare #123: the user often works across several repositories and hosts, and the view links a bare number to the GitHub repository of the directory you started in.';

const OMP_OVERLAY = join(import.meta.dir, 'omp-overlay.yml');
const RESEARCH = join(import.meta.dir, 'research');
export const MEMORY = join(import.meta.dir, 'memory');

const LOGIN_CHANGING_COMMANDS = new Set(['login', 'logout']);

/** omp streams no prior conversation on resume/fork or after `branch`, so the daemon asks for it. */
const HISTORY_COMMAND = Object.freeze({ type: 'get_messages' });

const STATE_CHANGING_COMMANDS = new Set(['set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level', 'login', 'new_session', 'switch_session', 'fork', 'branch', 'compact']);

/** Read-only commands the phone may send without its passkey. */
export const READ_COMMANDS = new Set(['get_branch_messages', 'get_available_models', 'get_available_thinking_levels', 'get_login_providers']);

/** A `/compact` the user typed ends no turn, hence the compaction frames. */
const STATE_CHANGING_FRAMES = new Set(['agent_end', 'auto_compaction_end', 'manual_compaction_end', 'model_changed', 'thinking_level_changed', 'config_update', 'todo_auto_clear']);

/** @param {Record<string, any>} frame */
const changesState = (frame) =>
  frame.type === 'response' ? frame.success === true && STATE_CHANGING_COMMANDS.has(frame.command) : STATE_CHANGING_FRAMES.has(frame.type);

const RENAME = Object.freeze({ type: 'prompt', message: '/rename' });
const CLOSE_GRACE_MS = 5000;
const MAX_GARBLED_CHARS = 64 * 1024;

export class SessionNotRunning extends Error {}

/**
 * omp answers one `btw` at a time; a `guess` side question yields to any other and is not sent (null) while one is pending.
 * @typedef {{
 *   meta(): SessionMeta,
 *   prompt(message: string, behavior?: PromptBehavior | null, options?: { from?: string, envelopeId?: string, raw?: boolean }): Promise<PromptResult>,
 *   stop(): Promise<StopResult>,
 *   command(command: Record<string, unknown>): { id: string, response: Promise<RpcResponse> },
 *   sideQuestion(command: Record<string, unknown>): Promise<{ id: string, response: Promise<RpcResponse> } | null>,
 *   respondUi(response: Record<string, unknown>): void,
 *   emitCockpit(body: CockpitEventBody): number,
 *   modelInfo(): { currentModel: { provider: string, modelId: string } | null, setModelError: string | null },
 *   cancelQueued(predicate: (env: { from: string, envelopeId: string | null }) => boolean): Array<{ from: string, envelopeId: string | null }>,
 *   close(): Promise<void>,
 * }} OmpSession
 */

/** @typedef {{ text: string, details?: unknown, isError?: boolean }} HostToolResult */
/** @typedef {{ tools: readonly Record<string, unknown>[], call(meta: SessionMeta, name: string, args: Record<string, unknown>): Promise<HostToolResult> }} HostTools */

/** @type {HostTools} */
export const NO_HOST_TOOLS = Object.freeze({ tools: [], call: () => Promise.resolve({ text: 'no such tool', isError: true }) });

/** @param {...HostTools} providers @returns {HostTools} */
export const allHostTools = (...providers) => ({
  tools: providers.flatMap((p) => p.tools),
  call: (meta, name, args) => (providers.find((p) => p.tools.some((tool) => tool.name === name)) ?? NO_HOST_TOOLS).call(meta, name, args),
});

/**
 * `thinking`/`model` apply to fresh conversations only.
 * @typedef {{ appendSystemPrompt: string, env: Readonly<Record<string, string>>, hostTools: HostTools, extensions: readonly string[], overlays: Array<{ file: string, text: string }>, thinking: string | null, model: ModelPick | null }} LaunchWith
 */

/**
 * @param {{
 *   id: string, cwd: string, resume: string | null, fork: string | null, ompPath: string,
 *   emit: (body: SessionEventBody) => number, now?: () => number, hostTools?: HostTools,
 *   onEnvelopeStarted?: (info: { envelopeId: string, from: string }) => void,
 *   onEnvelopeEnded?: (info: { envelopeId: string, from: string, stopped: boolean, failed: boolean }) => void,
 *   onSuperseded?: (info: { envelopeId: string, from: string }) => void,
 * } & Partial<LaunchWith>} options
 * @returns {OmpSession}
 */
export function launchOmp({ id, cwd, resume, fork, ompPath, emit, now = Date.now, appendSystemPrompt = APPEND_SYSTEM_PROMPT, env = {}, hostTools = NO_HOST_TOOLS, extensions = [], overlays = [], thinking = null, model = null, onEnvelopeStarted, onEnvelopeEnded, onSuperseded }) {
  const startedAt = now();
  /** @type {SessionMeta} */
  let meta = { id, cwd, resume, fork, sessionFile: resume, status: 'starting', pid: null, exitCode: null, error: null, startedAt, ompId: null, harness: 'omp', capabilities: OMP_CAPABILITIES };
  /** @type {Map<string, PromiseWithResolvers<RpcResponse>>} */
  const pending = new Map();
  const decoder = createFrameDecoder();
  let counter = 0;
  let finished = false;
  /** @type {PromiseWithResolvers<void>} */
  const closed = Promise.withResolvers();
  let named = false;
  /** @type {{ id: string, file: string } | null} */
  let history = null;
  /** @type {Promise<string | null> | null} */
  let guess = null;
  let asking = 0;
  /** @type {Set<string>} */
  const answering = new Set();
  /** Latest model reported by `get_state`, and any initial `set_model` error. @type {{ currentModel: { provider: string, modelId: string } | null, setModelError: string | null }} */
  const models = { currentModel: null, setModelError: null };
  /** Whether omp is currently on a turn (`agent_start` .. handing-back `agent_end`). */
  let turnRunning = false;
  /** The agent envelope whose turn is currently running in omp, if any. @type {{ envelopeId: string, from: string, stopped: boolean, failed: boolean } | null} */
  let activeAgentEnv = null;
  /**
   * Daemon-managed FIFO queue for omp agent envelopes (one per turn, never sharing a turn via
   * `followUp`) and non-user deliveries arriving while an agent envelope runs.
   * @type {Array<{ message: string, behavior: PromptBehavior | null, from: string, envelopeId: string | null }>}
   */
  const daemonQueue = [];

  /** @param {Partial<SessionMeta>} patch */
  const update = (patch) => {
    meta = { ...meta, ...patch };
    emit({ kind: 'session', meta });
  };

  emit({ kind: 'session', meta });
  /** @type {import('bun').Subprocess<'pipe', 'pipe', 'pipe'> | null} */
  let child = null;
  try {
    // `--thinking` outranks the journal's level, so only a new conversation gets one.
    const from = resume ? ['--resume', resume] : fork ? ['--fork', fork] : thinking ? ['--thinking', thinking] : [];
    const configs = [OMP_OVERLAY, ...overlays.map((o) => o.file)].flatMap((file) => ['--config', file]);
    const packages = [RESEARCH, ...extensions].flatMap((dir) => ['-e', dir]);
    child = Bun.spawn([ompPath, '--mode', 'rpc-ui', ...configs, ...packages, '--append-system-prompt', appendSystemPrompt, ...from], {
      cwd,
      env: { ...process.env, ...env },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    update({ pid: child.pid });
  } catch (err) {
    finish(null, `could not run ${ompPath}: ${err instanceof Error ? err.message : err}`);
  }

  /** @param {number | null} exitCode @param {string | null} error */
  function finish(exitCode, error) {
    if (finished) return;
    finished = true;
    daemonQueue.length = 0;
    const active = activeAgentEnv;
    activeAgentEnv = null;
    for (const p of pending.values()) p.reject(new SessionNotRunning('omp exited before answering'));
    pending.clear();
    const failed = error !== null || (meta.status === 'starting' && exitCode !== 0);
    update({
      status: failed ? 'failed' : 'exited',
      pid: null,
      exitCode,
      error: error ?? (failed ? `omp exited with code ${exitCode} before it was ready` : null),
    });
    if (active) onEnvelopeEnded?.({ envelopeId: active.envelopeId, from: active.from, stopped: false, failed: true });
    closed.resolve();
  }

  /**
 * omp's history is cut by compaction; replace it with the journal's whole conversation, read synchronously to keep log order.
 * @param {Record<string, any>} frame @param {string} file
 */
  function withWholeHistory(frame, file) {
    /** @type {Record<string, any>[] | undefined} */
    let messages;
    try {
      messages = conversationOf(file, readFileSync(file, 'utf8'))?.messages;
    } catch {}
    if (messages?.length) frame.data = { ...frame.data, messages };
  }

  /** @param {string} file */
  function askHistory(file) {
    const sent = send(HISTORY_COMMAND);
    history = { id: sent.id, file };
    return sent.response;
  }

  /** @param {import('./frame-decoder.js').Decoded} decoded */
  function handle(decoded) {
    if (!decoded.ok) {
      emit({ kind: 'garbled', line: decoded.line.slice(0, MAX_GARBLED_CHARS), error: decoded.error });
      return;
    }
    const { frame } = decoded;
    if (history && frame.type === 'response' && frame.id === history.id && frame.success === true) withWholeHistory(frame, history.file);
    emit({ kind: 'frame', frame });
    if (frame.type === 'btw_record' && typeof frame.record?.id === 'string') {
      // A topic's newest turn is the one omp answers.
      const turns = [frame.record, ...(Array.isArray(frame.record.followUps) ? frame.record.followUps : [])];
      if (turns.at(-1)?.status === 'running') answering.add(frame.record.id);
      else answering.delete(frame.record.id);
    }
    if (frame.type === 'ready' && meta.status === 'starting') void setup();
    if (frame.type === 'host_tool_call' && typeof frame.id === 'string') void runHostTool(frame);
    const stateAsked = meta.status === 'ready' && changesState(frame) ? send({ type: 'get_state' }).response : null;
    stateAsked?.catch(() => {});
    if (meta.status === 'ready' && frame.type === 'response' && frame.success === true && LOGIN_CHANGING_COMMANDS.has(frame.command)) {
      send({ type: 'get_login_providers' }).response.catch(() => {});
    }
    // After a rewind, wait for `get_state` to name the journal omp moved to.
    if (meta.status === 'ready' && frame.type === 'response' && frame.success === true && frame.command === 'branch') {
      void stateAsked?.then(() => (meta.sessionFile ? askHistory(meta.sessionFile) : undefined)).catch(() => {});
    }
    if (frame.type === 'agent_start') turnRunning = true;
    if (frame.type === 'message_end' && frame.message?.role === 'assistant' && activeAgentEnv) {
      if (frame.message.stopReason === 'aborted') activeAgentEnv.stopped = true;
      else if (frame.message.stopReason === 'error' || frame.message.errorMessage) activeAgentEnv.failed = true;
    }
    if (frame.type === 'response' && frame.command === 'get_state' && frame.success) {
      const file = frame.data?.sessionFile;
      if (typeof file === 'string' && file !== meta.sessionFile) update({ sessionFile: file });
      const ompId = frame.data?.sessionId;
      if (typeof ompId === 'string' && ompId !== meta.ompId) update({ ompId });
      if (frame.data?.model && typeof frame.data.model.provider === 'string' && typeof frame.data.model.id === 'string') {
        models.currentModel = { provider: frame.data.model.provider, modelId: frame.data.model.id };
      }
      if (frame.data?.sessionName) named = true;
    }
    if (frame.type === 'session_info_update' && frame.title) named = true;
    if (frame.type === 'message_end' && frame.message?.role === 'user' && !named && !fork && !isContinueDirective(contentText(frame.message.content))) {
      send(RENAME, TITLE_REQUEST).response.catch(() => {});
    }
    if (frame.type === 'response' && typeof frame.id === 'string') {
      const waiter = pending.get(frame.id);
      pending.delete(frame.id);
      waiter?.resolve(/** @type {RpcResponse} */ (frame));
    }
    if (frame.type === 'agent_end' && handsTurnBack(frame)) {
      turnRunning = false;
      const settled = activeAgentEnv;
      activeAgentEnv = null;
      if (settled) onEnvelopeEnded?.({ envelopeId: settled.envelopeId, from: settled.from, stopped: settled.stopped, failed: settled.failed });
      drainDaemonQueue();
    }
  }

  /** Dispatches the next queued daemon envelope once omp's current turn has ended. */
  function drainDaemonQueue() {
    if (finished || turnRunning || activeAgentEnv || daemonQueue.length === 0) return;
    const next = /** @type {NonNullable<typeof daemonQueue[number]>} */ (daemonQueue.shift());
    if (next.envelopeId) {
      activeAgentEnv = { envelopeId: next.envelopeId, from: next.from, stopped: false, failed: false };
      turnRunning = true;
      onEnvelopeStarted?.({ envelopeId: next.envelopeId, from: next.from });
      send({ type: 'prompt', message: next.message }).response.then(
        (res) => {
          if (!res.success && activeAgentEnv?.envelopeId === next.envelopeId) {
            const failedEnv = activeAgentEnv;
            activeAgentEnv = null;
            turnRunning = false;
            onEnvelopeEnded?.({ envelopeId: failedEnv.envelopeId, from: failedEnv.from, stopped: false, failed: true });
            drainDaemonQueue();
          }
        },
        () => {},
      );
    } else {
      send({ type: 'prompt', message: next.message, ...(next.behavior ? { streamingBehavior: next.behavior } : {}) }).response.catch(() => {});
    }
  }

  /** @param {import('bun').Subprocess<'pipe', 'pipe', 'pipe'>} proc */
  async function pump(proc) {
    const stdout = (async () => {
      for await (const data of proc.stdout) decoder.push(data).forEach(handle);
      decoder.end().forEach(handle);
    })();
    let rest = '';
    for await (const text of proc.stderr.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + text).split('\n');
      rest = /** @type {string} */ (lines.pop());
      for (const line of lines) emit({ kind: 'stderr', line: line.replace(/\r$/, '') });
    }
    if (rest) emit({ kind: 'stderr', line: rest });
    await Promise.all([proc.exited, stdout]);
    const killed = proc.signalCode && proc.exitCode === null && meta.status === 'starting';
    finish(proc.exitCode, killed ? `omp was killed (${proc.signalCode})` : null);
  }
  if (child) void pump(child);

  /** @param {Record<string, unknown>} frame */
  function writeFrame(frame) {
    emit({ kind: 'sent', command: frame });
    child?.stdin.write(`${JSON.stringify(frame)}\n`);
    child?.stdin.flush();
  }

  /** @param {Record<string, unknown>} command @param {string} [prefix] @returns {{ id: string, response: Promise<RpcResponse> }} */
  function send(command, prefix = 'ac_') {
    const frame = { ...command, id: `${prefix}${++counter}` };
    if (finished) return { id: frame.id, response: Promise.reject(new SessionNotRunning(`session is ${meta.status}`)) };
    /** @type {PromiseWithResolvers<RpcResponse>} */
    const response = Promise.withResolvers();
    pending.set(frame.id, response);
    writeFrame(frame);
    return { id: frame.id, response: response.promise };
  }

  /** @param {Record<string, unknown>} command */
  function ask(command) {
    const sent = send(command);
    asking++;
    const answered = () => {
      asking--;
    };
    sent.response.then(answered, answered);
    return sent;
  }

  /** @param {Record<string, any>} frame */
  async function runHostTool(frame) {
    /** @type {HostToolResult} */
    let result;
    try {
      const args = frame.arguments && typeof frame.arguments === 'object' ? frame.arguments : {};
      result = await hostTools.call(meta, String(frame.toolName), args);
    } catch (err) {
      result = { text: `${frame.toolName} failed: ${err instanceof Error ? err.message : err}`, isError: true };
    }
    if (finished) return;
    const answer = { content: [{ type: 'text', text: result.text }], ...(result.details === undefined ? {} : { details: result.details }) };
    writeFrame({ type: 'host_tool_result', id: frame.id, result: answer, ...(result.isError ? { isError: true } : {}) });
  }

  async function setup() {
    // A refused setup command still leaves a usable session, so it becomes ready either way.
    const tools = hostTools.tools.length ? [{ type: 'set_host_tools', tools: hostTools.tools }] : [];
    // Unlike `--model` (fatal at startup if the model vanished), a refused `set_model` falls back to omp's default.
    const pick = model && !resume && !fork ? [{ type: 'set_model', provider: model.provider, modelId: model.modelId }] : [];
    const commands = [...SETUP_COMMANDS, ...pick, { type: 'get_state' }, ...tools];
    for (const command of commands) {
      const res = await send(command).response.catch(() => null);
      if (command.type === 'set_model' && res && !res.success) models.setModelError = res.error ?? 'set_model refused';
    }
    const from = resume ?? fork;
    if (from) await askHistory(from).catch(() => {});
    if (!finished) update({ status: 'ready' });
  }

  /** @param {Record<string, unknown>} command */
  function command(command) {
    if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
    return send(command);
  }

  return {
    meta: () => meta,
    async prompt(message, behavior = null, options = {}) {
      const from = options.from ?? 'user';
      const envelopeId = options.envelopeId ?? null;
      if (from === 'user' && !envelopeId) {
        if (activeAgentEnv) {
          const superseded = activeAgentEnv;
          activeAgentEnv = null;
          onSuperseded?.({ envelopeId: superseded.envelopeId, from: superseded.from });
        }
        const res = await command({ type: 'prompt', message, ...(behavior ? { streamingBehavior: behavior } : {}) }).response;
        return res.success ? { ok: true } : { ok: false, error: res.error ?? 'refused' };
      }
      if (envelopeId) {
        if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
        if (turnRunning || activeAgentEnv || daemonQueue.length > 0) {
          daemonQueue.push({ message, behavior: null, from, envelopeId });
          return { ok: true };
        }
        activeAgentEnv = { envelopeId, from, stopped: false, failed: false };
        turnRunning = true;
        onEnvelopeStarted?.({ envelopeId, from });
        const res = await command({ type: 'prompt', message }).response;
        if (!res.success) {
          if (activeAgentEnv?.envelopeId === envelopeId) activeAgentEnv = null;
          turnRunning = false;
          return { ok: false, error: res.error ?? 'refused' };
        }
        return { ok: true };
      }
      // Non-user delivery (schedule, telegram, review): waits in daemonQueue behind a running agent envelope.
      if (activeAgentEnv || daemonQueue.length > 0) {
        if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
        daemonQueue.push({ message, behavior, from, envelopeId: null });
        return { ok: true };
      }
      const res = await command({ type: 'prompt', message, ...(behavior ? { streamingBehavior: behavior } : {}) }).response;
      return res.success ? { ok: true } : { ok: false, error: res.error ?? 'refused' };
    },
    async stop() {
      const res = await command({ type: 'abort_and_restore_queue' }).response;
      /** @type {any[]} */
      const queued = [...(res.data?.steering ?? []), ...(res.data?.followUp ?? [])];
      return { stopped: res.success, restored: queued.map((m) => m?.text).filter((text) => typeof text === 'string') };
    },
    emitCockpit: (body) => emit({ kind: 'cockpit', ...body }),
    modelInfo: () => ({ currentModel: models.currentModel, setModelError: models.setModelError }),
    cancelQueued(predicate) {
      /** @type {Array<{ from: string, envelopeId: string | null }>} */
      const removed = [];
      for (let i = daemonQueue.length - 1; i >= 0; i--) {
        const item = { from: daemonQueue[i].from, envelopeId: daemonQueue[i].envelopeId };
        if (predicate(item)) {
          removed.unshift(item);
          daemonQueue.splice(i, 1);
        }
      }
      return removed;
    },
    command,
    async sideQuestion({ guess: guessing, ...command }) {
      if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
      if (guessing) {
        // omp would refuse it with an error every window shows.
        if (asking || answering.size) return null;
        const sent = ask(command);
        guess = sent.response.then(
          (res) => (res.success && typeof res.data?.record?.id === 'string' ? res.data.record.id : null),
          () => null,
        );
        return sent;
      }
      const held = guess;
      guess = null;
      asking++;
      try {
        // `btw_cancel` overtakes omp's command queue.
        const recordId = await held;
        if (recordId) await send({ type: 'btw_cancel', recordId }).response.catch(() => {});
      } finally {
        asking--;
      }
      return ask(command);
    },
    respondUi(response) {
      if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
      writeFrame({ ...response, type: 'extension_ui_response' });
    },
    async close() {
      if (finished || !child) return;
      const proc = child;
      proc.stdin.end(); // omp drains accepted work and exits on EOF
      const term = setTimeout(() => proc.kill('SIGTERM'), CLOSE_GRACE_MS);
      const kill = setTimeout(() => proc.kill('SIGKILL'), CLOSE_GRACE_MS * 2);
      await closed.promise;
      clearTimeout(term);
      clearTimeout(kill);
    },
  };
}
