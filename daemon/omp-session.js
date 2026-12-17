/**
 * One omp process in RPC mode: launch, protocol setup, command/response correlation and
 * lifecycle, with everything it does reported as session events.
 *
 * It also asks for a title. omp names sessions by itself only in its TUI, so once a prompt of
 * a session with no name is in its conversation, the daemon sends `/rename` with no title, as a
 * user would: omp's title model names the conversation in the background while the agent works
 * on the turn. (Sent any earlier, omp has nothing to name.) omp declines a prompt with nothing
 * to name it by ("hi", "test"), so the daemon asks again with each prompt until it is named. Its
 * request carries an id of its own (`TITLE_REQUEST`), so windows fold away omp's answer to it,
 * which the user did not ask for (omp/transcript.js).
 * A fork is not asked: it has its source's name, and omp's title model reads a conversation's
 * opening request, which a fork shares with its source; forks.js names it from its own first
 * prompt instead. A bare continue (`.`, omp/message.js) names nothing: the title waits for a
 * prompt that says something.
 *
 * The daemon gives the agent tools of its own (omp's RPC host tools, `HostTools`: the
 * `schedule` tool, schedule.js, the `report_problem` tool, problems.js, the `connectors` tool,
 * connectors.js, and the `plan` tool, plans.js), which omp asks the daemon to run when the agent
 * calls one. And it gives omp what
 * `/research` runs on (research/): the skill saying how deep research is done, the subagent the
 * searching is handed to, and the guard on it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conversationOf } from './conversation.js';
import { isContinueDirective } from '../src/omp/message.js';
import { OMP_CAPABILITIES } from '../src/acp/profile.js';
import { TITLE_REQUEST, contentText } from '../src/omp/transcript.js';
import { createFrameDecoder } from './frame-decoder.js';
/** @import { PromptBehavior, PromptResult, RpcResponse, SessionEvent, SessionMeta, StopResult } from './wire.js' */
/** @import { ModelPick } from './settings.js' */

/** A SessionEvent before the hub stamps it. @typedef {SessionEvent extends infer E ? E extends any ? Omit<E, 'seq' | 'at' | 'session'> : never : never} SessionEventBody */

/**
 * Sent by the daemon before a session counts as ready, so every widget sees the same
 * protocol (lossless v2 framing, delta-only message updates, `ask` dialogs enabled), and the
 * log holds the session's state (and so the journal it writes) and which providers omp is
 * logged in to (does its model need a login?) before anything else asks.
 */
const SETUP_COMMANDS = Object.freeze([
  { type: 'negotiate_protocol', protocolVersion: 2 },
  { type: 'set_event_filter', events: null, messageUpdates: 'delta' },
  { type: 'set_ask_dialog', enabled: true },
  { type: 'get_login_providers' },
]);

/**
 * Appended to every session's system prompt (`--append-system-prompt`): an agent window shows
 * the agent's text, while its thinking and tool calls sit in collapsed cards or are hidden, so
 * the agent is asked to say what it is doing as it goes (Claude Code's own wording), and told
 * what the window can show (diagrams, charts, images), and to schedule a check it would
 * otherwise ask its user to come back for (the `schedule` tool: schedule.js). It takes the place
 * of any APPEND_SYSTEM.md the user has: omp reads one or the other. With plans on, the ask to
 * keep one for a large task follows it (plans.js `withPlans`); with "I have ADHD" on, that
 * project's rules follow (adhd.js); they give way to it where they disagree (their "a rule
 * fights the harness").
 */
export const APPEND_SYSTEM_PROMPT =
  "Your text output is what the user reads between tool calls; they usually can't see your thinking or the raw tool results. Write it for a teammate who stepped away and is catching up, not for a log file: they don't know the codenames or shorthand you created along the way, and they didn't watch your process unfold. Before your first tool call, say in a sentence what you're about to do; while working, give brief updates when you find something load-bearing or change direction.\n\n" +
  "The user reads your replies in a rich view, not a terminal: markdown tables, TeX math ($…$, $$…$$), diagrams, charts and images all render. Visuals are very welcome, and cheap: add one whenever it would make something clearer.\n" +
  '- Diagrams (flows, sequences, architecture, states, timelines): a ```mermaid block in your reply. Draw flowcharts left to right (flowchart LR) and keep node labels to a few words; put details in the text around the diagram. Put every node or link label holding punctuation (. / = : and the like) in double quotes: A["/sign-in/create"], A -. "tag v1.1.72" .-> B. Keep colons out of timeline times (11h50, not 11:50).\n' +
  '- Charts of numbers: a ```vega-lite block holding a Vega-Lite JSON spec, its data inline ("data": {"values": [...]}); for many points, write them to a JSON or CSV file and use "data": {"url": "/absolute/path.json"}.\n' +
  "- Anything else (screenshots, plots you render yourself): an image file, shown with ![what it shows](/absolute/path/to/image.png) (png, jpeg, gif, webp or avif).\n" +
  "Everything shown must be on this machine: remote URLs are not loaded.\n\n" +
  "When something has to happen later (CI to finish, a deploy to settle, a review to come in, a long job), schedule the check yourself with the schedule tool rather than asking the user to ping you or come back.\n\n" +
  'Name a pull request or issue with its repository, as owner/name#123 or its full GitHub URL, never a bare #123: the user often works across several repositories, and the view links a bare number to the repository of the directory you started in.';

/** omp settings every session runs with, over the user's own (`--config`): plain titles. */
const OMP_OVERLAY = join(import.meta.dir, 'omp-overlay.yml');
/**
 * What deep research runs on, given to every session as an extension package (`-e` of a
 * directory): omp takes the skill and the subagent in its `skills/` and `agents/`, and loads the
 * extension beside them (gatherer-guard.js) into every session and subagent.
 */
const RESEARCH = join(import.meta.dir, 'research');
/** Memory's extension package (memory/project-memory.js and its skills), given while memory is on. */
export const MEMORY = join(import.meta.dir, 'memory');

/** Successful responses after which omp is logged in to other providers. */
const LOGIN_CHANGING_COMMANDS = new Set(['login', 'logout']);

/**
 * Added to the setup of a session started from a journal (resumed or forked): omp streams
 * none of the conversation so far, so its answer puts that history in the log, ahead of
 * anything the session does once it is ready. Sent again after a rewind (`branch`), whose
 * conversation omp does not stream either: windows replace theirs with that answer.
 */
const HISTORY_COMMAND = Object.freeze({ type: 'get_messages' });

/** Successful responses after which `get_state` reports something else. */
const STATE_CHANGING_COMMANDS = new Set(['set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level', 'login', 'new_session', 'switch_session', 'fork', 'branch', 'compact']);

/**
 * The commands windows send that only read omp's state, so the phone's page sends them without
 * its passkey (daemon/server.js); a command not named here asks for it.
 */
export const READ_COMMANDS = new Set(['get_branch_messages', 'get_available_models', 'get_available_thinking_levels', 'get_login_providers']);

/**
 * Frames after which `get_state` reports something else: a turn's end (context use, todos), a
 * compaction's end (context use: a `/compact` the user typed ends no turn), the model or thinking
 * level changing, and omp emptying the todo list (`todo_auto_clear`).
 */
const STATE_CHANGING_FRAMES = new Set(['agent_end', 'auto_compaction_end', 'manual_compaction_end', 'model_changed', 'thinking_level_changed', 'config_update', 'todo_auto_clear']);

/** @param {Record<string, any>} frame */
const changesState = (frame) =>
  frame.type === 'response' ? frame.success === true && STATE_CHANGING_COMMANDS.has(frame.command) : STATE_CHANGING_FRAMES.has(frame.type);

const RENAME = Object.freeze({ type: 'prompt', message: '/rename' });
const CLOSE_GRACE_MS = 5000;
const MAX_GARBLED_CHARS = 64 * 1024;

export class SessionNotRunning extends Error {}

/**
 * `command` throws SessionNotRunning unless the session is ready; otherwise it returns the
 * id the daemon gave the request (omp echoes it on its response frame) and the response.
 * `sideQuestion` does the same for a `btw`, which omp answers one at a time, refusing a second
 * with an error every window shows. One marked `guess` (a shell command's progress guess,
 * src/omp/shell-progress.js) is anybody's to take over: any other first cancels the guess omp is
 * answering, from whichever page or window it came, and a guess is not sent at all (null) while
 * another side question is on its way or being answered.
 *
 * `prompt` and `stop` are what every harness's session answers, and `respondUi`: the rest is
 * omp's own. `prompt` answers once the agent took the message (`behavior`: steer the turn under
 * way, or follow it), `stop` once it stopped the turn, with the queued messages it gave back.
 * @typedef {{
 *   meta(): SessionMeta,
 *   prompt(message: string, behavior?: PromptBehavior | null, options?: { from?: string }): Promise<PromptResult>,
 *   stop(): Promise<StopResult>,
 *   command(command: Record<string, unknown>): { id: string, response: Promise<RpcResponse> },
 *   sideQuestion(command: Record<string, unknown>): Promise<{ id: string, response: Promise<RpcResponse> } | null>,
 *   respondUi(response: Record<string, unknown>): void,
 *   close(): Promise<void>,
 * }} OmpSession
 */

/**
 * What a tool the daemon runs for omp answers the agent: `text`, `details` for whoever reads the
 * tool's result, `isError` when the call is refused.
 * @typedef {{ text: string, details?: unknown, isError?: boolean }} HostToolResult
 */
/**
 * Tools the daemon gives an omp (omp's RPC host tools): `tools` are their definitions, sent with
 * `set_host_tools` as the session is set up, and the agent calls them as its own; omp then asks
 * the daemon to run one (`host_tool_call`), and `call` answers, for the session as it is then.
 * @typedef {{ tools: readonly Record<string, unknown>[], call(meta: SessionMeta, name: string, args: Record<string, unknown>): Promise<HostToolResult> }} HostTools
 */

/** @type {HostTools} */
export const NO_HOST_TOOLS = Object.freeze({ tools: [], call: () => Promise.resolve({ text: 'no such tool', isError: true }) });

/**
 * The tools of several providers as one: each call goes to the provider whose tool it is.
 * @param {...HostTools} providers
 * @returns {HostTools}
 */
export const allHostTools = (...providers) => ({
  tools: providers.flatMap((p) => p.tools),
  call: (meta, name, args) => (providers.find((p) => p.tools.some((tool) => tool.name === name)) ?? NO_HOST_TOOLS).call(meta, name, args),
});

/**
 * How an omp is launched, for the life of the process: `appendSystemPrompt` is appended to its
 * system prompt (the workbench's own, with whatever the daemon's settings add: plans.js, adhd.js),
 * `env` is added to the daemon's environment for it (browser.js), `hostTools` are the
 * daemon's tools it is given (schedule.js, problems.js and connectors.js, and plans.js while plans
 * are on), `extensions` the extension packages it loads beside deep research's (`MEMORY` while
 * memory is on), and `overlays` the settings overlays loaded after the workbench's own, in order, a
 * later one winning, each with the text it holds: Cockpit's account order (accounts.js) and its
 * project's connector choices (connectors.js), each only when it changes something. `thinking`
 * and `model` are for fresh conversations only: resumed and forked conversations keep their journal's settings.
 * @typedef {{ appendSystemPrompt: string, env: Readonly<Record<string, string>>, hostTools: HostTools, extensions: readonly string[], overlays: Array<{ file: string, text: string }>, thinking: string | null, model: ModelPick | null }} LaunchWith
 */

/**
 * `resume` continues a journal; `fork` starts a new one from a copy of it (omp's `--fork`
 * only reads the source). At most one of them is set. `hostTools` are the daemon's tools the
 * agent may call.
 * @param {{
 *   id: string, cwd: string, resume: string | null, fork: string | null, ompPath: string,
 *   emit: (body: SessionEventBody) => void, now?: () => number, hostTools?: HostTools,
 * } & Partial<LaunchWith>} options
 * @returns {OmpSession}
 */
export function launchOmp({ id, cwd, resume, fork, ompPath, emit, now = Date.now, appendSystemPrompt = APPEND_SYSTEM_PROMPT, env = {}, hostTools = NO_HOST_TOOLS, extensions = [], overlays = [], thinking = null, model = null }) {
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
  /** The history asked for last, and the journal holding all of it: at setup the one resumed or forked, after a rewind the one omp moved to. @type {{ id: string, file: string } | null} */
  let history = null;
  /** The last progress guess sent: resolves with omp's id for its topic, or null if omp did not take it. @type {Promise<string | null> | null} */
  let guess = null;
  /** Side questions sent and not answered yet, or making way to be sent. */
  let asking = 0;
  /** The side topics omp is answering now, as its `btw_record` frames say. @type {Set<string>} */
  const answering = new Set();

  /** @param {Partial<SessionMeta>} patch */
  const update = (patch) => {
    meta = { ...meta, ...patch };
    emit({ kind: 'session', meta });
  };

  emit({ kind: 'session', meta });
  /** @type {import('bun').Subprocess<'pipe', 'pipe', 'pipe'> | null} */
  let child = null;
  try {
    // `--thinking` outranks the level a journal holds, so only a new conversation is given one.
    const from = resume ? ['--resume', resume] : fork ? ['--fork', fork] : thinking ? ['--thinking', thinking] : [];
    // omp loads overlays in order, a later one winning: the daemon's own over the workbench's.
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
    for (const p of pending.values()) p.reject(new SessionNotRunning('omp exited before answering'));
    pending.clear();
    const failed = error !== null || (meta.status === 'starting' && exitCode !== 0);
    update({
      status: failed ? 'failed' : 'exited',
      pid: null,
      exitCode,
      error: error ?? (failed ? `omp exited with code ${exitCode} before it was ready` : null),
    });
    closed.resolve();
  }

  /**
   * Puts the whole conversation in omp's answer to the history asked for: omp answers with its
   * context, which a compaction cut down to a summary and the latest messages, while the window
   * should show everything said. The journal has it all (`conversation.js`); read at once, so the
   * answer keeps its place in the log. Unreadable, omp's answer stands.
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

  /** Asks omp for the conversation, which journal `file` holds whole. @param {string} file */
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
    // Every window shows the session's state from the log: the daemon asks for it again
    // whenever it changes, once for all of them.
    const stateAsked = meta.status === 'ready' && changesState(frame) ? send({ type: 'get_state' }).response : null;
    stateAsked?.catch(() => {});
    if (meta.status === 'ready' && frame.type === 'response' && frame.success === true && LOGIN_CHANGING_COMMANDS.has(frame.command)) {
      send({ type: 'get_login_providers' }).response.catch(() => {});
    }
    // After a rewind, once `get_state` names the journal omp moved the conversation to.
    if (meta.status === 'ready' && frame.type === 'response' && frame.success === true && frame.command === 'branch') {
      void stateAsked?.then(() => (meta.sessionFile ? askHistory(meta.sessionFile) : undefined)).catch(() => {});
    }
    if (frame.type === 'response' && frame.command === 'get_state' && frame.success) {
      const file = frame.data?.sessionFile;
      if (typeof file === 'string' && file !== meta.sessionFile) update({ sessionFile: file });
      const ompId = frame.data?.sessionId;
      if (typeof ompId === 'string' && ompId !== meta.ompId) update({ ompId });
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
  }

  /**
   * Reads omp's stdout as frames and its stderr as lines; reports the exit once both ended.
   * @param {import('bun').Subprocess<'pipe', 'pipe', 'pipe'>} proc
   */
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

  /**
   * Sends `command` to omp, its id `<prefix><n>` (`ac_` for most, `TITLE_REQUEST` for the
   * daemon's own title requests).
   * @param {Record<string, unknown>} command @param {string} [prefix] @returns {{ id: string, response: Promise<RpcResponse> }}
   */
  function send(command, prefix = 'ac_') {
    const frame = { ...command, id: `${prefix}${++counter}` };
    if (finished) return { id: frame.id, response: Promise.reject(new SessionNotRunning(`session is ${meta.status}`)) };
    /** @type {PromiseWithResolvers<RpcResponse>} */
    const response = Promise.withResolvers();
    pending.set(frame.id, response);
    writeFrame(frame);
    return { id: frame.id, response: response.promise };
  }

  /** Sends side question `command`, counted in `asking` until omp answers it. @param {Record<string, unknown>} command */
  function ask(command) {
    const sent = send(command);
    asking++;
    const answered = () => {
      asking--;
    };
    sent.response.then(answered, answered);
    return sent;
  }

  /**
   * Runs the daemon's tool the agent called, and gives omp its answer; a tool that throws is a
   * refused call, its message the agent's to read.
   * @param {Record<string, any>} frame omp's `host_tool_call`
   */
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
    // A refused setup command leaves its failure in the log; the session still works on
    // the protocol omp does support, so it becomes ready either way.
    const tools = hostTools.tools.length ? [{ type: 'set_host_tools', tools: hostTools.tools }] : [];
    // A model can disappear from omp's catalog. Unlike `--model` (fatal at startup), a
    // refused `set_model` leaves the session usable with omp's configured default.
    const pick = model && !resume && !fork ? [{ type: 'set_model', provider: model.provider, modelId: model.modelId }] : [];
    const commands = [...SETUP_COMMANDS, ...pick, { type: 'get_state' }, ...tools];
    for (const command of commands) await send(command).response.catch(() => {});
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
    async prompt(message, behavior = null) {
      const res = await command({ type: 'prompt', message, ...(behavior ? { streamingBehavior: behavior } : {}) }).response;
      return res.success ? { ok: true } : { ok: false, error: res.error ?? 'refused' };
    },
    async stop() {
      const res = await command({ type: 'abort_and_restore_queue' }).response;
      /** @type {any[]} */
      const queued = [...(res.data?.steering ?? []), ...(res.data?.followUp ?? [])];
      return { stopped: res.success, restored: queued.map((m) => m?.text).filter((text) => typeof text === 'string') };
    },
    command,
    async sideQuestion({ guess: guessing, ...command }) {
      if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
      if (guessing) {
        // omp would refuse it, with an error every window of the conversation shows: it waits its turn.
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
      asking++; // no guess goes ahead of this question while it makes way
      try {
        // `btw_cancel` overtakes omp's command queue; one for a guess already over cancels nothing.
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
