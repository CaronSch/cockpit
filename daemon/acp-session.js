/**
 * One ACP agent process holding one conversation: stdio JSON-RPC, FIFO queue, modes and whole-step journals.
 *
 * Each conversation runs under a profile (`harnesses.js`): its command array, base (`agy` or
 * `generic`, which controls reducer quirks and instruction channels), provider, capabilities
 * (narrowed once `initialize` and session setup answer), journal root and id strategy (built-in
 * `agy` keeps its own session id; user profiles get a Cockpit UUID with the harness's own id in
 * the header for `session/resume`).
 *
 * Prompts arriving while a turn runs wait in a FIFO queue of envelopes and drain one by one:
 * while another envelope follows, the prompt's answer carries `more: true` so unread marks,
 * notifications and `onTurnEnded` wait until the queue empties. Stopping cancels the running
 * turn, returns the user's own queued messages to the draft, and lets non-user deliveries run
 * after the stop.
 *
 * Streamed text/thought chunks go on the wire live (`acp` events tagged with `step`), never into
 * the journal; when a step ends (a new step, a tool call, the prompt's answer, an abort or
 * process exit), the assembled step is emitted and journaled once as a `cockpit` `step` event,
 * which spends its chunks in `src/omp/event-log.js`.
 */
import { createWriteStream, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { narrowCapabilities } from '../src/acp/profile.js';
import { splitAttachments } from '../src/omp/message.js';
import { IMAGE_TYPES } from '../src/scratchpad/blocks.js';
import { journalEntries } from './conversation.js';
import { resolvePath } from './files.js';
import { createFrameDecoder } from './frame-decoder.js';
import { SessionNotRunning } from './omp-session.js';
/** @import { AcpEntry, AcpJournalEntry, CockpitEntry, CockpitEventBody, PromptBehavior, PromptResult, SessionMeta, StopResult } from './wire.js' */
/** @import { SessionEventBody } from './omp-session.js' */
/** @import { AcpProfile } from './harnesses.js' */

/** The ACP version Cockpit speaks. */
const PROTOCOL_VERSION = 1;
/** The ACP journal format version Cockpit writes and reads. */
export const ACP_JOURNAL_VERSION = 1;
/** What Cockpit offers the agent of its own: nothing, so the agent uses its own tools. */
const CLIENT_CAPABILITIES = Object.freeze({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
/** ACP's code for a request the agent made that the client does not answer. */
const METHOD_NOT_FOUND = -32601;
/** ACP's code for a session that needs its user to sign in first. */
const AUTH_REQUIRED = -32000;
const CLOSE_GRACE_MS = 5000;
const MAX_GARBLED_CHARS = 64 * 1024;

/**
 * A prompt as ACP content: its text, then each file attached to it (the mentions the message box
 * ends it with, src/omp/message.js) as a block of its own, a picture as an image, any other file
 * as a link the agent reads: omp reads a mention itself, an ACP agent takes what it is sent. A
 * path is read as omp reads a mention, from `cwd`.
 * @param {string} message @param {string} cwd
 */
async function promptBlocks(message, cwd) {
  const { text, files } = splitAttachments(message);
  const attached = await Promise.all(
    files.map(async (named) => {
      const path = resolvePath(named, cwd);
      const uri = pathToFileURL(path).href;
      const mimeType = IMAGE_TYPES[extname(path).toLowerCase()];
      return mimeType ? { type: 'image', mimeType, data: (await readFile(path)).toString('base64'), uri } : { type: 'resource_link', uri, name: basename(path) };
    }),
  );
  return [...(text ? [{ type: 'text', text }] : []), ...attached];
}

/** ACP config options as their values, by id. @param {Record<string, any>[]} options @returns {Map<string, string>} */
const settingsOf = (options) => new Map(options.flatMap((o) => (typeof o?.id === 'string' && typeof o.currentValue === 'string' ? [[o.id, o.currentValue]] : [])));

/** Text of one ACP content block. @param {any} content */
const chunkText = (content) => (content?.type === 'text' && typeof content.text === 'string' ? content.text : '');

/**
 * Where an ACP conversation's journal goes: `<root>/<project>/<time>_<id>.jsonl`, the project
 * folder named after its directory, as omp names its own (history.js lists both alike).
 * @param {string} root @param {string} cwd @param {string} id conversation id @param {number} at
 */
export const acpJournal = (root, cwd, id, at) => join(root, `-${cwd.replace(/^\//, '').replace(/[^\w.-]+/g, '-')}-`, `${new Date(at).toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`);

/**
 * `prompt`, `stop` and `respondUi` as every harness's session answers them (omp-session.js);
 * `setOption` sets an ACP config option (model, thinking level), `setMode` sets an ACP mode.
 * @typedef {{
 *   meta(): SessionMeta,
 *   prompt(message: string, behavior?: PromptBehavior | null, options?: { from?: string }): Promise<PromptResult>,
 *   stop(): Promise<StopResult>,
 *   respondUi(response: Record<string, unknown>): void,
 *   setOption(configId: string, value: string): Promise<PromptResult>,
 *   setMode(modeId: string, options?: { user?: boolean }): Promise<PromptResult>,
 *   close(): Promise<void>,
 * }} AcpSession
 */

/** @typedef {{ jsonrpc: '2.0', id?: number | string, method?: string, params?: any, result?: any, error?: { code?: number, message?: string } }} AcpMessage */
/** @typedef {{ id: string, from: string, message: string, blocks: Record<string, unknown>[] }} QueuedEnvelope */
/** @typedef {{ kind: 'text', text: string } | { kind: 'thinking', text: string, redacted: boolean }} StepBlock */

/**
 * Launches one ACP profile process in `cwd`. `resume` continues the conversation in that journal;
 * without it, a new one starts under `profile.root`. `emit` reports an event and returns the time
 * stamped on it, which the journal keeps too.
 * @param {{
 *   id: string, cwd: string, resume: string | null, profile: AcpProfile,
 *   emit: (body: SessionEventBody) => number, now?: () => number,
 * }} options
 * @returns {AcpSession}
 */
export function launchAcp({ id, cwd, resume, profile, emit, now = Date.now }) {
  /** @type {SessionMeta} */
  let meta = {
    id,
    cwd,
    resume,
    fork: null,
    sessionFile: resume,
    status: 'starting',
    pid: null,
    exitCode: null,
    error: null,
    startedAt: now(),
    ompId: null,
    harness: profile.id,
    capabilities: [...profile.capabilities],
    acp: { base: profile.base, provider: profile.provider },
  };
  /** @type {Map<number, { method: string, done: PromiseWithResolvers<AcpMessage> }>} */
  const pending = new Map();
  /** Permission requests waiting on the user, by their id as a dialog names it. @type {Map<string, { id: number | string, options: Record<string, any>[] }>} */
  const asked = new Map();
  const decoder = createFrameDecoder();
  let counter = 0;
  let stepCounter = 0;
  let envCounter = 0;
  let finished = false;
  /** Cockpit's conversation id (Antigravity's own id for built-in `agy`, a UUID for user profiles). @type {string | null} */
  let conversationId = null;
  /** The harness's own ACP session id for `session/resume`, `session/prompt`, etc. @type {string | null} */
  let acpSessionId = null;
  /** The turn under way: the answer to its `session/prompt`. @type {Promise<AcpMessage> | null} */
  let turn = null;
  /** FIFO of prompts waiting behind the running turn. @type {QueuedEnvelope[]} */
  const queue = [];
  /** The currently streaming reply step, flushed whole on step/turn end, tool call, abort or exit. @type {{ step: string, messageId: string | null, blocks: StepBlock[] } | null} */
  let openStep = null;
  /** Available modes reported by `session/new` or `session/resume`. @type {Array<{ id: string, name: string, description?: string }>} */
  let availableModes = [];
  /** Current mode id reported by the harness or set by Cockpit. @type {string | null} */
  let currentModeId = null;
  /** The journal, once there is one; what happened before goes in it as it opens. @type {import('node:fs').WriteStream | null} */
  let journal = null;
  /** @type {AcpJournalEntry[]} */
  let early = [];
  /** @type {PromiseWithResolvers<void>} */
  const closed = Promise.withResolvers();

  /** @param {Partial<SessionMeta>} patch */
  const update = (patch) => {
    meta = { ...meta, ...patch };
    emit({ kind: 'session', meta });
  };
  emit({ kind: 'session', meta });

  /** The settings the conversation last had, by id (ACP's config options), given back to it as it wakes. @type {Map<string, string>} */
  let kept = new Map();
  /** The mode the conversation last had, with whether the user set it, restored on resume. @type {{ modeId: string, userSet: boolean } | null} */
  let keptMode = /** @type {{ modeId: string, userSet: boolean } | null} */ (null);
  /** Error found before spawn (e.g. unsupported journal version). @type {string | null} */
  let preflightError = null;

  if (resume) {
    try {
      const entries = journalEntries(readFileSync(resume, 'utf8'));
      const header = entries.find((e) => e.type === 'session');
      if (header && header.version !== undefined && header.version !== ACP_JOURNAL_VERSION) {
        preflightError = `Unsupported journal version ${header.version}; update Cockpit to resume this conversation`;
      } else {
        conversationId = typeof header?.id === 'string' ? header.id : null;
        acpSessionId = typeof header?.acpSessionId === 'string' ? header.acpSessionId : conversationId;
        const traffic = /** @type {AcpJournalEntry[]} */ (entries.filter((e) => e.type !== 'session'));
        for (const entry of traffic) {
          const rec = /** @type {Record<string, any>} */ (entry);
          if (rec.type === 'acp') {
            const msg = rec.message;
            const options = msg?.result?.configOptions ?? (msg?.params?.update?.sessionUpdate === 'config_option_update' ? msg.params.update.configOptions : null);
            if (Array.isArray(options)) kept = settingsOf(options);
            if (typeof msg?.result?.modes?.currentModeId === 'string') {
              keptMode = { modeId: msg.result.modes.currentModeId, userSet: keptMode?.userSet ?? false };
            }
            if (msg?.params?.update?.sessionUpdate === 'current_mode_update' && typeof msg.params.update.currentModeId === 'string') {
              keptMode = { modeId: msg.params.update.currentModeId, userSet: keptMode?.userSet ?? false };
            }
          } else if (rec.type === 'cockpit' && rec.event === 'mode' && typeof rec.modeId === 'string') {
            keptMode = { modeId: rec.modeId, userSet: Boolean(rec.userSet) };
          }
        }
        emit({ kind: 'acp-history', entries: traffic });
        journal = openJournal(resume, 'a');
        update({ ompId: conversationId });
      }
    } catch (err) {
      preflightError = `could not read the conversation's journal (${resume}): ${err instanceof Error ? err.message : err}`;
    }
  }

  /** @type {import('bun').Subprocess<'pipe', 'pipe', 'pipe'> | null} */
  let child = null;
  if (preflightError) {
    finish(null, preflightError);
  } else if (!profile.command.length) {
    finish(null, `${profile.name} is not installed`);
  } else {
    try {
      child = Bun.spawn(profile.command, { cwd, env: { ...process.env }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      update({ pid: child.pid });
    } catch (err) {
      finish(null, `could not run ${profile.command[0]}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Appends an entry to the journal, or buffers it until the journal opens. @param {AcpJournalEntry} entry */
  function writeJournal(entry) {
    if (journal) journal.write(`${JSON.stringify(entry)}\n`);
    else early.push(entry);
  }

  /** Emits a `cockpit` event and optionally writes it to the journal. @param {CockpitEventBody} body @param {boolean} persist */
  function emitCockpit(body, persist) {
    const at = emit({ kind: 'cockpit', ...body });
    if (persist) writeJournal(/** @type {CockpitEntry} */ ({ type: 'cockpit', at, ...body }));
    return at;
  }

  /** Broadcasts the live queue snapshot (never journaled). */
  function emitQueue() {
    emitCockpit({ event: 'queue', queue: queue.map(({ id: eid, from, message }) => ({ id: eid, from, text: message })) }, false);
  }

  /** Flushes the open streaming reply step whole to the wire (spending its chunks) and journal. */
  function flushStep() {
    if (!openStep) return;
    const step = openStep;
    openStep = null;
    emitCockpit({ event: 'step', step: step.step, messageId: step.messageId, blocks: step.blocks }, true);
  }

  /** @param {number | null} exitCode @param {string | null} error */
  function finish(exitCode, error) {
    if (finished) return;
    flushStep();
    finished = true;
    queue.length = 0;
    for (const p of pending.values()) p.done.reject(new SessionNotRunning(`${profile.name} exited before answering`));
    pending.clear();
    journal?.end();
    const failed = error !== null || (meta.status === 'starting' && exitCode !== 0);
    update({ status: failed ? 'failed' : 'exited', pid: null, exitCode, error: error ?? (failed ? `${profile.name} exited with code ${exitCode} before it was ready` : null) });
    closed.resolve();
  }

  /**
   * Reports an ACP message and keeps it in the journal.
   * @param {'in' | 'out'} dir @param {AcpMessage} message @param {string} [answers] @param {{ more?: true }} [extra]
   */
  function record(dir, message, answers, extra) {
    const body = /** @type {Extract<SessionEventBody, { kind: 'acp' }>} */ ({
      kind: 'acp',
      dir,
      message,
      ...(answers ? { answers } : {}),
      ...(extra?.more ? { more: true } : {}),
    });
    const at = emit(body);
    const entry = /** @type {AcpEntry} */ ({
      type: 'acp',
      at,
      dir,
      message,
      ...(answers ? { answers } : {}),
      ...(extra?.more ? { more: true } : {}),
    });
    writeJournal(entry);
  }

  /** @param {AcpMessage} message @param {string} [answers] */
  function write(message, answers) {
    record('out', message, answers);
    child?.stdin.write(`${JSON.stringify(message)}\n`);
    child?.stdin.flush();
  }

  /** Sends a request; its answer, an error included. @param {string} method @param {Record<string, unknown>} params @returns {Promise<AcpMessage>} */
  function send(method, params) {
    if (finished) return Promise.reject(new SessionNotRunning(`session is ${meta.status}`));
    const reqId = ++counter;
    /** @type {PromiseWithResolvers<AcpMessage>} */
    const done = Promise.withResolvers();
    pending.set(reqId, { method, done });
    write({ jsonrpc: '2.0', id: reqId, method, params });
    return done.promise;
  }

  /** Starts one prompt turn on the harness. @param {QueuedEnvelope} env */
  function startTurn(env) {
    const running = send('session/prompt', { sessionId: acpSessionId, prompt: env.blocks });
    turn = running;
    running.catch(() => {
      if (turn === running) turn = null;
    });
  }

  /** Records available/current modes from `session/new` or `session/resume`. @param {any} modes */
  function readModes(modes) {
    if (!modes || typeof modes !== 'object') return;
    if (Array.isArray(modes.availableModes)) {
      availableModes = modes.availableModes.flatMap((/** @type {any} */ m) =>
        typeof m?.id === 'string'
          ? [{ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id, ...(typeof m.description === 'string' ? { description: m.description } : {}) }]
          : [],
      );
    }
    if (typeof modes.currentModeId === 'string') currentModeId = modes.currentModeId;
  }

  /** @param {import('./frame-decoder.js').Decoded} decoded */
  function handle(decoded) {
    if (!decoded.ok) return emit({ kind: 'garbled', line: decoded.line.slice(0, MAX_GARBLED_CHARS), error: decoded.error });
    const message = /** @type {AcpMessage} */ (decoded.frame);
    if (message.method === undefined && typeof message.id === 'number') {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (request?.method === 'session/prompt') {
        flushStep();
        const next = !finished && queue.length > 0 ? /** @type {QueuedEnvelope} */ (queue.shift()) : null;
        record('in', message, request.method, next ? { more: true } : undefined);
        turn = null;
        request.done.resolve(message);
        if (next) {
          emitQueue();
          startTurn(next);
        }
        return;
      }
      record('in', message, request?.method);
      request?.done.resolve(message);
      return;
    }

    // Streamed reply/thought chunks: emitted live tagged with `step`, journaled whole when the step ends.
    const updateBody = message.method === 'session/update' ? message.params?.update : null;
    if (updateBody?.sessionUpdate === 'agent_message_chunk' || updateBody?.sessionUpdate === 'agent_thought_chunk') {
      const msgId = profile.quirks.messageId && typeof updateBody.messageId === 'string' ? updateBody.messageId : null;
      if (openStep && msgId && openStep.messageId && msgId !== openStep.messageId) flushStep();
      if (!openStep) openStep = { step: `s${++stepCounter}`, messageId: msgId, blocks: [] };
      else if (msgId && !openStep.messageId) openStep.messageId = msgId;
      const kind = updateBody.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking';
      const text = chunkText(updateBody.content);
      const last = openStep.blocks.at(-1);
      if (last?.kind === kind) last.text += text;
      else openStep.blocks.push(kind === 'text' ? { kind, text } : { kind, text, redacted: false });
      emit({ kind: 'acp', dir: 'in', message, step: openStep.step });
      return;
    }

    // A tool call ends any narration step before it so the whole step lands ahead of the tool in the journal.
    if (updateBody?.sessionUpdate === 'tool_call') flushStep();
    if (updateBody?.sessionUpdate === 'current_mode_update' && typeof updateBody.currentModeId === 'string') {
      currentModeId = updateBody.currentModeId;
    }

    record('in', message);
    if (message.method === undefined || message.id === undefined) return;
    if (message.method === 'session/request_permission') {
      asked.set(String(message.id), { id: message.id, options: Array.isArray(message.params?.options) ? message.params.options : [] });
    } else {
      write({ jsonrpc: '2.0', id: message.id, error: { code: METHOD_NOT_FOUND, message: `Cockpit does not answer ${message.method}` } }, message.method);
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
    finish(proc.exitCode, proc.signalCode && proc.exitCode === null && meta.status === 'starting' ? `${profile.name} was killed (${proc.signalCode})` : null);
  }

  /** Why a request failed, as its user reads it. @param {string} what @param {AcpMessage} answer */
  function refusal(what, answer) {
    const said = answer.error?.message ?? 'refused';
    if (answer.error?.code === AUTH_REQUIRED) {
      const hint = profile.base === 'agy' ? 'Sign in by running agy once in a Terminal window.' : `Sign in to ${profile.name} in a Terminal window.`;
      return `${what}: ${said}. ${hint}`;
    }
    return `${what}: ${said}`;
  }

  async function setup() {
    const init = await send('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: CLIENT_CAPABILITIES, clientInfo: { name: 'cockpit', title: 'Cockpit', version: '1' } });
    if (init.error) return stopWith(refusal(`${profile.name} did not start`, init));
    const afterInit = narrowCapabilities(profile.capabilities, init.result);
    if (resume) {
      const resumed = await send('session/resume', { sessionId: acpSessionId, cwd, mcpServers: [] });
      if (resumed.error) return stopWith(refusal(`${profile.name} did not resume the conversation`, resumed));
      readModes(resumed.result?.modes);
      update({ capabilities: narrowCapabilities(afterInit, init.result, resumed.result) });
      // Harnesses such as agy reset config options and mode on `session/resume`: restore what was set.
      const nowOptions = settingsOf(Array.isArray(resumed.result?.configOptions) ? resumed.result.configOptions : []);
      for (const [configId, value] of kept) {
        if (nowOptions.has(configId) && nowOptions.get(configId) !== value) await send('session/set_config_option', { sessionId: acpSessionId, configId, value });
      }
      if (keptMode && keptMode.modeId !== currentModeId && availableModes.some((m) => m.id === keptMode?.modeId)) {
        const set = await send('session/set_mode', { sessionId: acpSessionId, modeId: keptMode.modeId });
        if (!set.error) {
          currentModeId = keptMode.modeId;
          emitCockpit({ event: 'mode', modeId: keptMode.modeId, userSet: keptMode.userSet }, false);
        }
      }
    } else {
      const created = await send('session/new', { cwd, mcpServers: [] });
      if (created.error || typeof created.result?.sessionId !== 'string') return stopWith(refusal(`${profile.name} did not start a conversation`, created));
      const newSessionId = /** @type {string} */ (created.result.sessionId);
      acpSessionId = newSessionId;
      conversationId = profile.idMode === 'cockpit' ? crypto.randomUUID() : newSessionId;
      readModes(created.result?.modes);
      const file = acpJournal(profile.root, cwd, conversationId, meta.startedAt);
      await mkdir(join(file, '..'), { recursive: true });
      journal = openJournal(file, 'wx');
      const header = {
        type: 'session',
        harness: profile.id,
        ...(profile.idMode === 'cockpit' ? { base: profile.base, acpSessionId } : {}),
        version: ACP_JOURNAL_VERSION,
        id: conversationId,
        timestamp: new Date(meta.startedAt).toISOString(),
        cwd,
      };
      journal.write(`${JSON.stringify(header)}\n`);
      for (const entry of early) journal.write(`${JSON.stringify(entry)}\n`);
      update({ sessionFile: file, ompId: conversationId, capabilities: narrowCapabilities(afterInit, init.result, created.result) });
    }
    early = [];
    if (!finished) update({ status: 'ready' });
  }

  /** Ends the session as failed, with why. @param {string} error */
  function stopWith(error) {
    finish(null, error);
    child?.kill();
  }

  /**
   * The journal at `file`, opened to add to (`a`) or to start (`wx`, never over another): a
   * conversation that cannot be kept ends, as one shown without it would lose what it said.
   * @param {string} file @param {'a' | 'wx'} flags
   */
  function openJournal(file, flags) {
    const stream = createWriteStream(file, { flags });
    stream.on('error', (err) => stopWith(`could not write the conversation's journal (${file}): ${err.message}`));
    return stream;
  }

  if (child) {
    void pump(child);
    setup().catch((err) => stopWith(err instanceof Error ? err.message : String(err)));
  }

  /** Answers permission request `reqId` (its dialog's). @param {string} reqId @param {Record<string, unknown>} outcome */
  function answer(reqId, outcome) {
    const request = asked.get(reqId);
    if (!request) return;
    asked.delete(reqId);
    write({ jsonrpc: '2.0', id: request.id, result: { outcome } }, 'session/request_permission');
  }

  const ready = () => {
    if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
  };

  return {
    meta: () => meta,
    async prompt(message, _behavior = null, options = {}) {
      ready();
      const blocks = await promptBlocks(message, cwd);
      const from = options.from ?? 'user';
      const envelope = { id: `e${++envCounter}`, from, message, blocks };
      if (turn) {
        queue.push(envelope);
        emitQueue();
        return { ok: true };
      }
      startTurn(envelope);
      return { ok: true };
    },
    async stop() {
      ready();
      const running = turn;
      if (!running) return { stopped: false, restored: [] };
      // User's own queued messages return to the draft; scheduled, Telegram and review deliveries stay queued.
      /** @type {string[]} */
      const restored = [];
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].from === 'user') restored.unshift(queue.splice(i, 1)[0].message);
      }
      if (restored.length) emitQueue();
      flushStep();
      // ACP: the client answers the permission requests still open as cancelled.
      for (const reqId of [...asked.keys()]) answer(reqId, { outcome: 'cancelled' });
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: acpSessionId } });
      await running.catch(() => {});
      return { stopped: true, restored };
    },
    respondUi(response) {
      ready();
      const reqId = String(response.id);
      const options = asked.get(reqId)?.options ?? [];
      // Dismissed, the request is refused: ACP's `cancelled` is for a turn being stopped.
      const option = response.cancelled === true ? options.find((o) => o.kind === 'reject_once') : options.find((o) => o.name === response.value);
      answer(reqId, option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' });
    },
    async setOption(configId, value) {
      ready();
      const res = await send('session/set_config_option', { sessionId: acpSessionId, configId, value });
      return res.error ? { ok: false, error: res.error.message ?? 'refused' } : { ok: true };
    },
    async setMode(modeId, options = {}) {
      ready();
      if (availableModes.length > 0 && !availableModes.some((m) => m.id === modeId)) {
        return { ok: false, error: `unknown mode: ${modeId}` };
      }
      const res = await send('session/set_mode', { sessionId: acpSessionId, modeId });
      if (res.error) return { ok: false, error: res.error.message ?? 'refused' };
      currentModeId = modeId;
      emitCockpit({ event: 'mode', modeId, userSet: options.user !== false }, true);
      return { ok: true };
    },
    async close() {
      if (finished || !child) return;
      const proc = child;
      proc.stdin.end();
      const term = setTimeout(() => proc.kill('SIGTERM'), CLOSE_GRACE_MS);
      const kill = setTimeout(() => proc.kill('SIGKILL'), CLOSE_GRACE_MS * 2);
      await closed.promise;
      clearTimeout(term);
      clearTimeout(kill);
    },
  };
}
