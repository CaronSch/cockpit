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
import { appendChunk } from '../src/acp/transcript.js';
import { splitAttachments } from '../src/omp/message.js';
import { IMAGE_TYPES } from '../src/scratchpad/blocks.js';
import { ACP_JOURNAL_VERSION, journalEntries, unreadableAcpJournal } from './conversation.js';
import { resolvePath } from './files.js';
import { createFrameDecoder } from './frame-decoder.js';
import { SessionNotRunning } from './omp-session.js';
/** @import { AcpEntry, AcpJournalEntry, CockpitEntry, CockpitEventBody, PromptBehavior, PromptResult, SessionMeta, StepBlock, StopResult } from './wire.js' */
/** @import { SessionEventBody } from './omp-session.js' */
/** @import { AcpProfile } from './harnesses.js' */

/** The ACP version Cockpit speaks. */
const PROTOCOL_VERSION = 1;
/** What Cockpit offers the agent of its own: nothing, so the agent uses its own tools. */
const CLIENT_CAPABILITIES = Object.freeze({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
/** ACP's code for a request the agent made that the client does not answer. */
const METHOD_NOT_FOUND = -32601;
/** ACP's code for a session that needs its user to sign in first. */
const AUTH_REQUIRED = -32000;
const CLOSE_GRACE_MS = 5000;
const MAX_GARBLED_CHARS = 64 * 1024;
const MAX_SHELL_BYTES = 64 * 1024;
const LOOPBACK_NO_PROXY = ['127.0.0.1', 'localhost', '::1'];

/** Merges loopback entries into `NO_PROXY` / `no_proxy` without dropping existing entries. @param {Record<string, string | undefined>} baseEnv @returns {Record<string, string | undefined>} */
export function envWithLoopbackNoProxy(baseEnv) {
  /** @param {string | undefined} current */
  const merge = (current) => {
    const parts = (current ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const seen = new Set(parts.map((p) => p.toLowerCase()));
    for (const host of LOOPBACK_NO_PROXY) {
      if (!seen.has(host)) {
        parts.push(host);
        seen.add(host);
      }
    }
    return parts.join(',');
  };
  const existing = baseEnv.NO_PROXY ?? baseEnv.no_proxy;
  const merged = merge(existing);
  return { ...baseEnv, NO_PROXY: merged, no_proxy: merged };
}

/** Replaces every occurrence of `secret` in a string or JSON-compatible value with `[REDACTED]`. @template T @param {T} value @param {string | null} secret @returns {T} */
export function redactSecret(value, secret) {
  if (!secret) return value;
  if (typeof value === 'string') return /** @type {T} */ (value.includes(secret) ? value.replaceAll(secret, '[REDACTED]') : value);
  if (Array.isArray(value)) return /** @type {T} */ (value.map((v) => redactSecret(v, secret)));
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactSecret(v, secret);
    return /** @type {T} */ (out);
  }
  return value;
}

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

/**
 * Where an ACP conversation's journal goes: `<root>/<project>/<time>_<id>.jsonl`, the project
 * folder named after its directory, as omp names its own (history.js lists both alike).
 * @param {string} root @param {string} cwd @param {string} id conversation id @param {number} at
 */
export const acpJournal = (root, cwd, id, at) => join(root, `-${cwd.replace(/^\//, '').replace(/[^\w.-]+/g, '-')}-`, `${new Date(at).toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`);

/**
 * `prompt`, `stop` and `respondUi` as every harness's session answers them (omp-session.js);
 * `setOption` sets an ACP config option (model, thinking level), `setMode` sets an ACP mode,
 * `answerPermission` lets a parent agent answer a live permission request once, `emitCockpit`
 * appends a daemon event, and `queueInfo`/`modeInfo`/`cancelQueued` support agent routing.
 * @typedef {{
 *   meta(): SessionMeta,
 *   prompt(message: string, behavior?: PromptBehavior | null, options?: { from?: string, envelopeId?: string, raw?: boolean, mode?: string | null }): Promise<PromptResult>,
 *   shell(command: string, options?: { exclude?: boolean }): Promise<{ ok: true, id: string } | { ok: false, error: string }>,
 *   stop(): Promise<StopResult>,
 *   respondUi(response: Record<string, unknown>): void,
 *   setOption(configId: string, value: string): Promise<PromptResult>,
 *   setMode(modeId: string, options?: { userSet?: boolean }): Promise<PromptResult>,
 *   modeInfo(): { currentModeId: string | null, availableModes: Array<{ id: string, name: string, description: string | null }>, userSet: boolean },
 *   modelInfo(): { currentModel: string | null, availableModels: Array<{ value: string, name: string }> },
 *   answerPermission(reqId: string, kind: 'allow_once' | 'reject_once', by: { agentId: string, agentTitle: string | null }): { ok: boolean, error?: string, option?: string },
 *   pendingPermission(reqId: string): { id: number | string, options: Record<string, any>[], params: Record<string, any> } | null,
 *   emitCockpit(body: CockpitEventBody, persist?: boolean): number,
 *   cancelQueued(predicate: (env: { id: string, from: string, envelopeId: string | null }) => boolean): Array<{ id: string, from: string, envelopeId: string | null }>,
 *   close(): Promise<void>,
 * }} AcpSession
 */

/** @typedef {{ jsonrpc: '2.0', id?: number | string, method?: string, params?: any, result?: any, error?: { code?: number, message?: string } }} AcpMessage */
/** @typedef {{ id: string, from: string, envelopeId: string | null, message: string, blocks: Record<string, unknown>[], mode: string | null }} QueuedEnvelope */

/**
 * Launches one ACP profile process in `cwd`. `resume` continues the conversation in that journal;
 * without it, a new one starts under `profile.root`. `emit` reports an event and returns the time
 * stamped on it, which the journal keeps too. `systemPromptAppend` is sent through the profile's
 * instruction channel (for `agy`, `_meta.antigravity.systemPrompt.append`) on new and resume.
 * @param {{
 *   id: string, cwd: string, resume: string | null, profile: AcpProfile,
 *   emit: (body: SessionEventBody) => number, now?: () => number,
 *   systemPromptAppend?: string | null,
 *   mcpServers?: Record<string, unknown>[],
 *   redact?: string | null,
 *   onCancel?: () => void,
 *   onRespondUi?: (response: Record<string, unknown>) => boolean,
 *   restoreMode?: (kept: { modeId: string, userSet: boolean } | null, current: string | null, available: ReadonlySet<string>) => { modeId: string, userSet: boolean } | null,
 *   beforeEnvelope?: (env: { from: string, envelopeId: string | null, mode: string | null }) => Promise<{ ok: true } | { ok: false, error: string }>,
 *   onPermission?: (reqId: string, params: Record<string, any>) => void,
 *   onModeUpdate?: (modeId: string) => void,
 *   onTurnSettled?: (info: { envelopeId: string | null, from: string, stopReason: string | null, error: string | null }) => void,
 * }} options
 * @returns {AcpSession}
 */
export function launchAcp({ id, cwd, resume, profile, emit, now = Date.now, systemPromptAppend = null, mcpServers = [], redact = null, onCancel, onRespondUi, restoreMode, beforeEnvelope, onPermission, onModeUpdate, onTurnSettled }) {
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
  /** Permission requests waiting on the user or parent, by their id as a dialog names it. @type {Map<string, { id: number | string, options: Record<string, any>[], params: Record<string, any> }>} */
  const asked = new Map();
  const decoder = createFrameDecoder();
  let counter = 0;
  let stepCounter = 0;
  let envCounter = 0;
  let shellCounter = 0;
  let finished = false;
  let embeddedContext = false;
  /** Currently running local `!` / `!!` shell process, if any. @type {{ id: string, command: string, exclude: boolean, proc: import('bun').Subprocess<'ignore', 'pipe', 'pipe'>, cancelled: boolean } | null} */
  let activeShell = null;
  /** Completed `!` (non-excluded) shell outputs waiting to attach to the next user prompt. @type {Array<{ id: string, command: string, output: string, exitCode: number | null, truncated: boolean }>} */
  const pendingShellContext = [];
  /** Cockpit's conversation id (Antigravity's own id for built-in `agy`, a UUID for user profiles). @type {string | null} */
  let conversationId = null;
  /** The harness's own ACP session id for `session/resume`, `session/prompt`, etc. @type {string | null} */
  let acpSessionId = null;
  /** The turn under way: the answer to its `session/prompt` and the envelope being run. @type {{ done: Promise<AcpMessage>, env: QueuedEnvelope } | null} */
  let turn = null;
  /** FIFO of prompts waiting behind the running turn. @type {QueuedEnvelope[]} */
  const queue = [];
  /** The currently streaming reply step, flushed whole on step/turn end, tool call, abort or exit. @type {{ step: string, messageId: string | null, blocks: StepBlock[] } | null} */
  let openStep = null;
  /** The ids of the modes the agent offers (`session/new`, `session/resume`), for checking a pick or a restore. @type {Set<string>} */
  let modeIds = new Set();
  /** Modes reported by `session/new` or `session/resume`. @type {Array<{ id: string, name: string, description: string | null }>} */
  let availableModes = [];
  /** Whether the user set the current mode in the window. */
  let modeUserSet = false;
  /** Latest model option reported by `session/new`, `session/resume`, `set_config_option` or `config_option_update`. @type {{ currentModel: string | null, availableModels: Array<{ value: string, name: string }> }} */
  let modelsState = { currentModel: null, availableModels: [] };
  /** While `session/load` replays the conversation the journal already holds: its updates are neither shown nor kept again. */
  let replaying = false;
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
      if (header && unreadableAcpJournal(header)) {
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
      const spawnEnv = mcpServers.length ? envWithLoopbackNoProxy(process.env) : process.env;
      child = Bun.spawn(profile.command, { cwd, env: spawnEnv, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      update({ pid: child.pid });
    } catch (err) {
      finish(null, redactSecret(`could not run ${profile.command[0]}: ${err instanceof Error ? err.message : err}`, redact));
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

  /** Kills an active `!` / `!!` shell and its child process group. @param {import('bun').Subprocess<'ignore', 'pipe', 'pipe'>} proc */
  function killShell(proc) {
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      try {
        proc.kill('SIGTERM');
      } catch {}
    }
  }

  /** @param {number | null} exitCode @param {string | null} error */
  function finish(exitCode, error) {
    if (finished) return;
    flushStep();
    finished = true;
    if (activeShell) {
      activeShell.cancelled = true;
      killShell(activeShell.proc);
    }
    queue.length = 0;
    for (const p of pending.values()) p.done.reject(new SessionNotRunning(`${profile.name} exited before answering`));
    pending.clear();
    journal?.end();
    const safeError = error !== null ? redactSecret(error, redact) : null;
    const failed = safeError !== null || (meta.status === 'starting' && exitCode !== 0);
    update({ status: failed ? 'failed' : 'exited', pid: null, exitCode, error: safeError ?? (failed ? `${profile.name} exited with code ${exitCode} before it was ready` : null) });
    closed.resolve();
  }

  /**
   * Reports an ACP message and keeps it in the journal.
   * @param {'in' | 'out'} dir @param {AcpMessage} message @param {string} [answers] @param {boolean} [more] another queued prompt follows this `session/prompt` answer
   */
  function record(dir, message, answers, more = false) {
    const safeMessage = redact ? redactSecret(message, redact) : message;
    const fields = { dir, message: safeMessage, ...(answers ? { answers } : {}), ...(more ? { more: /** @type {const} */ (true) } : {}) };
    const at = emit({ kind: 'acp', ...fields });
    writeJournal(/** @type {AcpEntry} */ ({ type: 'acp', at, ...fields }));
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

  /** Starts one prompt turn on the harness, checking mode / ceiling before sending. @param {QueuedEnvelope} env */
  async function startTurn(env) {
    if (beforeEnvelope) {
      const check = await beforeEnvelope({ from: env.from, envelopeId: env.envelopeId, mode: env.mode }).catch((err) => ({
        ok: /** @type {const} */ (false),
        error: err instanceof Error ? err.message : String(err),
      }));
      if (!check.ok) {
        onTurnSettled?.({ envelopeId: env.envelopeId, from: env.from, stopReason: null, error: check.error });
        if (!finished && queue.length > 0) {
          const next = /** @type {QueuedEnvelope} */ (queue.shift());
          emitQueue();
          void startTurn(next);
        }
        return;
      }
    }
    if (finished) return;
    const running = send('session/prompt', { sessionId: acpSessionId, prompt: env.blocks });
    const entry = { done: running, env };
    turn = entry;
    running.catch(() => {
      if (turn === entry) turn = null;
    });
  }

  /** Records the modes `session/new` or `session/resume` reported. @param {any} modes */
  function readModes(modes) {
    if (Array.isArray(modes?.availableModes)) {
      availableModes = modes.availableModes.flatMap((/** @type {any} */ m) =>
        typeof m?.id === 'string'
          ? [{ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id, description: typeof m.description === 'string' && m.description ? m.description : null }]
          : [],
      );
      modeIds = new Set(availableModes.map((m) => m.id));
    }
    if (typeof modes?.currentModeId === 'string') currentModeId = modes.currentModeId;
  }

  /** Records model options from ACP `configOptions`. @param {unknown} options */
  function readModels(options) {
    if (!Array.isArray(options)) return;
    const model = options.find((/** @type {any} */ o) => o?.category === 'model' && typeof o?.currentValue === 'string');
    if (!model) return;
    modelsState = {
      currentModel: model.currentValue,
      availableModels: (Array.isArray(model.options) ? model.options : []).flatMap((/** @type {any} */ v) =>
        typeof v?.value === 'string' ? [{ value: v.value, name: typeof v.name === 'string' ? v.name : v.value }] : [],
      ),
    };
  }

  /** @param {import('./frame-decoder.js').Decoded} decoded */
  function handle(decoded) {
    if (!decoded.ok) return emit({ kind: 'garbled', line: redactSecret(decoded.line.slice(0, MAX_GARBLED_CHARS), redact), error: redactSecret(decoded.error, redact) });
    const message = /** @type {AcpMessage} */ (redact ? redactSecret(decoded.frame, redact) : decoded.frame);
    if (message.method === undefined && typeof message.id === 'number') {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (request?.method === 'session/prompt') {
        flushStep();
        const finishedEnv = turn?.env ?? null;
        const next = !finished && queue.length > 0 ? /** @type {QueuedEnvelope} */ (queue.shift()) : null;
        record('in', message, request.method, next !== null);
        turn = null;
        request.done.resolve(message);
        if (finishedEnv) {
          onTurnSettled?.({
            envelopeId: finishedEnv.envelopeId,
            from: finishedEnv.from,
            stopReason: typeof message.result?.stopReason === 'string' ? message.result.stopReason : null,
            error: message.error?.message ?? null,
          });
        }
        if (next) {
          emitQueue();
          void startTurn(next);
        }
        return;
      }
      if (Array.isArray(message.result?.configOptions)) readModels(message.result.configOptions);
      record('in', message, request?.method);
      request?.done.resolve(message);
      return;
    }

    // Streamed reply/thought chunks: emitted live tagged with `step`, journaled whole when the step ends.
    const updateBody = message.method === 'session/update' ? message.params?.update : null;
    if (replaying && updateBody) return;
    if (updateBody?.sessionUpdate === 'agent_message_chunk' || updateBody?.sessionUpdate === 'agent_thought_chunk') {
      const msgId = profile.quirks.messageId && typeof updateBody.messageId === 'string' ? updateBody.messageId : null;
      if (openStep && msgId && openStep.messageId && msgId !== openStep.messageId) flushStep();
      // Named by the session too: a conversation woken again counts its steps afresh, after those its journal holds.
      if (!openStep) openStep = { step: `${id}:s${++stepCounter}`, messageId: msgId, blocks: [] };
      else if (msgId && !openStep.messageId) openStep.messageId = msgId;
      appendChunk(openStep.blocks, updateBody);
      emit({ kind: 'acp', dir: 'in', message, step: openStep.step });
      return;
    }

    // A tool call ends any narration step before it so the whole step lands ahead of the tool in the journal.
    if (updateBody?.sessionUpdate === 'tool_call') flushStep();
    if (updateBody?.sessionUpdate === 'config_option_update') readModels(updateBody.configOptions);
    if (updateBody?.sessionUpdate === 'current_mode_update' && typeof updateBody.currentModeId === 'string') {
      currentModeId = updateBody.currentModeId;
      onModeUpdate?.(updateBody.currentModeId);
    }

    if (message.method === 'session/request_permission' && message.id !== undefined) {
      const reqId = String(message.id);
      const params = message.params ?? {};
      asked.set(reqId, { id: message.id, options: Array.isArray(params.options) ? params.options : [], params });
      // Notify permission hook before emitting the event so parent-delegated requests hold the `asks` signal.
      onPermission?.(reqId, params);
      record('in', message);
      return;
    }

    record('in', message);
    if (message.method === undefined || message.id === undefined) return;
    write({ jsonrpc: '2.0', id: message.id, error: { code: METHOD_NOT_FOUND, message: `Cockpit does not answer ${message.method}` } }, message.method);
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
      for (const line of lines) emit({ kind: 'stderr', line: redactSecret(line.replace(/\r$/, ''), redact) });
    }
    if (rest) emit({ kind: 'stderr', line: redactSecret(rest, redact) });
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
    embeddedContext = init.result?.agentCapabilities?.promptCapabilities?.embeddedContext === true;
    const metaPayload =
      systemPromptAppend && profile.quirks.instructionChannel === 'agy-meta'
        ? { _meta: { antigravity: { systemPrompt: { append: systemPromptAppend } } } }
        : {};
    if (resume) {
      // An agent continues a conversation with `session/resume` where it offers it, else with
      // `session/load`, which first replays the conversation the journal already holds.
      const agent = init.result?.agentCapabilities;
      const method = agent?.sessionCapabilities?.resume ? 'session/resume' : agent?.loadSession ? 'session/load' : null;
      if (!method) return stopWith(`${profile.name} cannot continue a conversation`);
      replaying = method === 'session/load';
      const resumed = await send(method, { sessionId: acpSessionId, cwd, mcpServers, ...metaPayload });
      replaying = false;
      if (resumed.error) return stopWith(refusal(`${profile.name} did not resume the conversation`, resumed));
      readModes(resumed.result?.modes);
      readModels(resumed.result?.configOptions);
      update({ capabilities: narrowCapabilities(profile.capabilities, init.result, resumed.result) });
      // Harnesses such as agy reset config options and mode on `session/resume`: restore what was set.
      const nowOptions = settingsOf(Array.isArray(resumed.result?.configOptions) ? resumed.result.configOptions : []);
      for (const [configId, value] of kept) {
        if (nowOptions.has(configId) && nowOptions.get(configId) !== value) await send('session/set_config_option', { sessionId: acpSessionId, configId, value });
      }
      const targetMode = restoreMode ? restoreMode(keptMode, currentModeId, modeIds) : keptMode;
      if (targetMode && targetMode.modeId !== currentModeId && modeIds.has(targetMode.modeId)) {
        const set = await send('session/set_mode', { sessionId: acpSessionId, modeId: targetMode.modeId });
        if (!set.error) {
          currentModeId = targetMode.modeId;
          modeUserSet = targetMode.userSet;
          emitCockpit({ event: 'mode', modeId: targetMode.modeId, userSet: targetMode.userSet }, false);
        }
      } else if (targetMode && targetMode.modeId === currentModeId) {
        modeUserSet = targetMode.userSet;
      }
    } else {
      const created = await send('session/new', { cwd, mcpServers, ...metaPayload });
      if (created.error || typeof created.result?.sessionId !== 'string') return stopWith(refusal(`${profile.name} did not start a conversation`, created));
      const newSessionId = /** @type {string} */ (created.result.sessionId);
      acpSessionId = newSessionId;
      conversationId = profile.idMode === 'cockpit' ? crypto.randomUUID() : newSessionId;
      readModes(created.result?.modes);
      readModels(created.result?.configOptions);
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
      update({ sessionFile: file, ompId: conversationId, capabilities: narrowCapabilities(profile.capabilities, init.result, created.result) });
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

  /** Answers permission request `reqId` (its dialog's) once; returns whether this call won. @param {string} reqId @param {Record<string, unknown>} outcome */
  function answer(reqId, outcome) {
    const request = asked.get(reqId);
    if (!request) return false;
    asked.delete(reqId);
    write({ jsonrpc: '2.0', id: request.id, result: { outcome } }, 'session/request_permission');
    return true;
  }

  const ready = () => {
    if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
  };

  return {
    meta: () => meta,
    async prompt(message, _behavior = null, options = {}) {
      ready();
      // Routed agent text never attaches files or interprets commands (`options.raw`).
      /** @type {Record<string, unknown>[]} */
      const blocks = options.raw ? [{ type: 'text', text: message }] : await promptBlocks(message, cwd);
      const from = options.from ?? 'user';
      if (from === 'user' && !options.raw && pendingShellContext.length > 0) {
        const attached = pendingShellContext.splice(0, pendingShellContext.length);
        for (const item of attached) {
          const text = `$ ${item.command}${item.exitCode !== null && item.exitCode !== 0 ? ` (exit ${item.exitCode})` : ''}\n${item.output}${item.truncated ? '\n[output truncated]' : ''}`;
          blocks.push(
            embeddedContext
              ? { type: 'resource', resource: { uri: `cockpit://shell/${item.id}`, mimeType: 'text/plain', text } }
              : { type: 'text', text: `[Cockpit · shell output]\n${text}` },
          );
        }
      }
      const envelope = { id: `e${++envCounter}`, from, envelopeId: options.envelopeId ?? null, message, blocks, mode: options.mode ?? null };
      if (turn) {
        queue.push(envelope);
        emitQueue();
        return { ok: true };
      }
      void startTurn(envelope);
      return { ok: true };
    },
    async shell(command, { exclude = false } = {}) {
      ready();
      if (activeShell) return { ok: false, error: 'another shell command is already running' };
      const cmd = command.trim();
      if (!cmd) return { ok: false, error: 'shell command is empty' };
      const shellId = `${id}:sh${++shellCounter}`;
      let proc;
      try {
        proc = Bun.spawn(['/bin/sh', '-c', cmd], { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true });
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      const run = { id: shellId, command: cmd, exclude, proc, cancelled: false };
      activeShell = run;
      emitCockpit({ event: 'shell', id: shellId, command: cmd, exclude, status: 'running' }, false);
      void (async () => {
        const chunks = /** @type {Uint8Array[]} */ ([]);
        let total = 0;
        let truncated = false;
        const collect = async (/** @type {ReadableStream<Uint8Array>} */ stream) => {
          for await (const chunk of stream) {
            if (total < MAX_SHELL_BYTES) {
              const take = chunk.subarray(0, MAX_SHELL_BYTES - total);
              chunks.push(take);
              total += take.length;
              if (take.length < chunk.length) truncated = true;
            } else {
              truncated = true;
            }
          }
        };
        const [, , exitCode] = await Promise.all([collect(proc.stdout), collect(proc.stderr), proc.exited]);
        if (activeShell === run) activeShell = null;
        const output = new TextDecoder().decode(Buffer.concat(chunks));
        const status = run.cancelled ? 'cancelled' : exitCode === 0 ? 'ok' : 'error';
        if (!finished) {
          emitCockpit({ event: 'shell', id: shellId, command: cmd, exclude, status, output, exitCode, truncated, error: null }, true);
          if (!exclude && !run.cancelled) pendingShellContext.push({ id: shellId, command: cmd, output, exitCode, truncated });
        }
      })().catch((err) => {
        if (activeShell === run) activeShell = null;
        if (!finished) {
          emitCockpit({ event: 'shell', id: shellId, command: cmd, exclude, status: 'error', output: '', exitCode: null, truncated: false, error: err instanceof Error ? err.message : String(err) }, true);
        }
      });
      return { ok: true, id: shellId };
    },
    async stop() {
      ready();
      let stoppedShell = false;
      if (activeShell) {
        activeShell.cancelled = true;
        stoppedShell = true;
        killShell(activeShell.proc);
      }
      onCancel?.();
      const running = turn;
      if (!running) return { stopped: stoppedShell, restored: [] };
      // User's own queued messages return to the draft; scheduled, Telegram and review deliveries stay queued.
      // Queued agent envelopes are cancelled separately by the caller (`cancelQueued`) so senders are notified.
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
      await running.done.catch(() => {});
      return { stopped: true, restored };
    },
    respondUi(response) {
      ready();
      if (onRespondUi?.(response)) return;
      const reqId = String(response.id);
      const options = asked.get(reqId)?.options ?? [];
      // Dismissed, the request is refused: ACP's `cancelled` is for a turn being stopped.
      const option = response.cancelled === true ? options.find((o) => o.kind === 'reject_once') : options.find((o) => o.name === response.value);
      if (answer(reqId, option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' })) {
        emitCockpit({ event: 'permission', requestId: reqId, by: 'user', option: option?.name ?? (response.cancelled ? 'deny' : 'cancel') }, true);
      }
    },
    answerPermission(reqId, kind, by) {
      if (meta.status !== 'ready') return { ok: false, error: `session is ${meta.status}` };
      const req = asked.get(reqId);
      if (!req) return { ok: false, error: 'permission request is already answered or no longer pending' };
      const option = req.options.find((o) => o?.kind === kind && typeof o?.optionId === 'string');
      if (!option) return { ok: false, error: `request does not offer ${kind}` };
      if (!answer(reqId, { outcome: 'selected', optionId: option.optionId })) {
        return { ok: false, error: 'permission request was already answered' };
      }
      const label = String(option.name ?? option.optionId);
      emitCockpit({ event: 'permission', requestId: reqId, by: 'agent', agentId: by.agentId, agentTitle: by.agentTitle, option: label }, true);
      return { ok: true, option: label };
    },
    pendingPermission: (reqId) => asked.get(reqId) ?? null,
    emitCockpit: (body, persist = true) => emitCockpit(body, persist),
    cancelQueued(predicate) {
      /** @type {Array<{ id: string, from: string, envelopeId: string | null }>} */
      const removed = [];
      for (let i = queue.length - 1; i >= 0; i--) {
        const item = { id: queue[i].id, from: queue[i].from, envelopeId: queue[i].envelopeId };
        if (predicate(item)) {
          removed.unshift(item);
          queue.splice(i, 1);
        }
      }
      if (removed.length) emitQueue();
      return removed;
    },
    async setOption(configId, value) {
      ready();
      const res = await send('session/set_config_option', { sessionId: acpSessionId, configId, value });
      return res.error ? { ok: false, error: res.error.message ?? 'refused' } : { ok: true };
    },
    async setMode(modeId, options = {}) {
      ready();
      const userSet = options.userSet ?? true;
      if (modeIds.size > 0 && !modeIds.has(modeId)) return { ok: false, error: `unknown mode: ${modeId}` };
      const res = await send('session/set_mode', { sessionId: acpSessionId, modeId });
      if (res.error) return { ok: false, error: res.error.message ?? 'refused' };
      currentModeId = modeId;
      modeUserSet = userSet;
      emitCockpit({ event: 'mode', modeId, userSet }, true);
      return { ok: true };
    },
    modeInfo: () => ({ currentModeId, availableModes, userSet: modeUserSet }),
    modelInfo: () => modelsState,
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
