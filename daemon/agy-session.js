/**
 * One Antigravity CLI process (`agy acp`, Google's agent) holding one conversation: the daemon
 * speaks the Agent Client Protocol to it (JSON-RPC 2.0 over stdio) and reports everything it does as session events.
 * `session/resume` restores the agent's context but replays nothing, so the journal's traffic is emitted as one `acp-history` event.
 */
import { createWriteStream, readFileSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { splitAttachments } from '../src/omp/message.js';
import { IMAGE_TYPES } from '../src/scratchpad/blocks.js';
import { resolvePath } from './files.js';
import { journalEntries } from './conversation.js';
import { createFrameDecoder } from './frame-decoder.js';
import { SessionNotRunning } from './omp-session.js';
/** @import { AcpEntry, PromptBehavior, PromptResult, SessionMeta, StopResult } from './wire.js' */
/** @import { SessionEventBody } from './omp-session.js' */

const PROTOCOL_VERSION = 1;
/** Offer nothing, so the agent uses its own tools. */
const CLIENT_CAPABILITIES = Object.freeze({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
const METHOD_NOT_FOUND = -32601;
const AUTH_REQUIRED = -32000;
const CLOSE_GRACE_MS = 5000;
const MAX_GARBLED_CHARS = 64 * 1024;
const ONE_AT_A_TIME = 'Antigravity takes one message at a time: wait for its turn to end, or stop it.';

/**
 * A prompt as ACP content: text, then each attached file as an image or resource_link (an ACP agent doesn't resolve mentions itself).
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

/** @param {Record<string, any>[]} options @returns {Map<string, string>} */
const settingsOf = (options) => new Map(options.flatMap((o) => (typeof o?.id === 'string' && typeof o.currentValue === 'string' ? [[o.id, o.currentValue]] : [])));

/**
 * Journal path `<root>/<project>/<time>_<id>.jsonl`, named like omp's.
 * @param {string} root @param {string} cwd @param {string} id Antigravity's session id @param {number} at
 */
export const agyJournal = (root, cwd, id, at) => join(root, `-${cwd.replace(/^\//, '').replace(/[^\w.-]+/g, '-')}-`, `${new Date(at).toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`);

/**
 * @typedef {{
 *   meta(): SessionMeta,
 *   prompt(message: string, behavior?: PromptBehavior | null): Promise<PromptResult>,
 *   stop(): Promise<StopResult>,
 *   respondUi(response: Record<string, unknown>): void,
 *   setOption(configId: string, value: string): Promise<PromptResult>,
 *   close(): Promise<void>,
 * }} AgySession
 */

/** @typedef {{ jsonrpc: '2.0', id?: number | string, method?: string, params?: any, result?: any, error?: { code?: number, message?: string } }} AcpMessage */

/**
 * `emit` returns the timestamp it stamped, which the journal keeps too.
 * @param {{
 *   id: string, cwd: string, resume: string | null, root: string, agyPath: string,
 *   emit: (body: SessionEventBody) => number, now?: () => number,
 * }} options
 * @returns {AgySession}
 */
export function launchAgy({ id, cwd, resume, root, agyPath, emit, now = Date.now }) {
  /** @type {SessionMeta} */
  let meta = { id, cwd, resume, fork: null, sessionFile: resume, status: 'starting', pid: null, exitCode: null, error: null, startedAt: now(), ompId: null, harness: 'agy' };
  /** @type {Map<number, { method: string, done: PromiseWithResolvers<AcpMessage> }>} */
  const pending = new Map();
  /** @type {Map<string, { id: number | string, options: Record<string, any>[] }>} */
  const asked = new Map();
  const decoder = createFrameDecoder();
  let counter = 0;
  let finished = false;
  /** @type {string | null} */
  let sessionId = null;
  /** @type {Promise<AcpMessage> | null} */
  let turn = null;
  /** @type {import('node:fs').WriteStream | null} */
  let journal = null;
  /** @type {AcpEntry[]} */
  let early = [];
  /** @type {PromiseWithResolvers<void>} */
  const closed = Promise.withResolvers();

  /** @param {Partial<SessionMeta>} patch */
  const update = (patch) => {
    meta = { ...meta, ...patch };
    emit({ kind: 'session', meta });
  };
  emit({ kind: 'session', meta });

  /** @type {Map<string, string>} */
  let kept = new Map();
  if (resume) {
    const entries = journalEntries(readFileSync(resume, 'utf8'));
    sessionId = typeof entries[0]?.id === 'string' ? entries[0].id : null;
    const traffic = /** @type {AcpEntry[]} */ (entries.filter((e) => e.type === 'acp'));
    for (const { message } of traffic) {
      const options = message.result?.configOptions ?? (message.params?.update?.sessionUpdate === 'config_option_update' ? message.params.update.configOptions : null);
      if (Array.isArray(options)) kept = settingsOf(options);
    }
    emit({ kind: 'acp-history', entries: traffic });
    journal = openJournal(resume, 'a');
    update({ ompId: sessionId });
  }

  /** @type {import('bun').Subprocess<'pipe', 'pipe', 'pipe'> | null} */
  let child = null;
  try {
    child = Bun.spawn([agyPath, 'acp'], { cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
    update({ pid: child.pid });
  } catch (err) {
    finish(null, `could not run ${agyPath}: ${err instanceof Error ? err.message : err}`);
  }

  /** @param {number | null} exitCode @param {string | null} error */
  function finish(exitCode, error) {
    if (finished) return;
    finished = true;
    for (const p of pending.values()) p.done.reject(new SessionNotRunning('Antigravity exited before answering'));
    pending.clear();
    journal?.end();
    const failed = error !== null || (meta.status === 'starting' && exitCode !== 0);
    update({ status: failed ? 'failed' : 'exited', pid: null, exitCode, error: error ?? (failed ? `agy exited with code ${exitCode} before it was ready` : null) });
    closed.resolve();
  }

  /** @param {'in' | 'out'} dir @param {AcpMessage} message @param {string} [answers] */
  function record(dir, message, answers) {
    const at = emit({ kind: 'acp', dir, message, ...(answers ? { answers } : {}) });
    const entry = /** @type {AcpEntry} */ ({ type: 'acp', at, dir, message, ...(answers ? { answers } : {}) });
    if (journal) journal.write(`${JSON.stringify(entry)}\n`);
    else early.push(entry);
  }

  /** @param {AcpMessage} message @param {string} [answers] */
  function write(message, answers) {
    record('out', message, answers);
    child?.stdin.write(`${JSON.stringify(message)}\n`);
    child?.stdin.flush();
  }

  /** @param {string} method @param {Record<string, unknown>} params @returns {Promise<AcpMessage>} */
  function send(method, params) {
    if (finished) return Promise.reject(new SessionNotRunning(`session is ${meta.status}`));
    const id = ++counter;
    /** @type {PromiseWithResolvers<AcpMessage>} */
    const done = Promise.withResolvers();
    pending.set(id, { method, done });
    write({ jsonrpc: '2.0', id, method, params });
    return done.promise;
  }

  /** @param {import('./frame-decoder.js').Decoded} decoded */
  function handle(decoded) {
    if (!decoded.ok) return emit({ kind: 'garbled', line: decoded.line.slice(0, MAX_GARBLED_CHARS), error: decoded.error });
    const message = /** @type {AcpMessage} */ (decoded.frame);
    if (message.method === undefined && typeof message.id === 'number') {
      const request = pending.get(message.id);
      pending.delete(message.id);
      record('in', message, request?.method);
      request?.done.resolve(message);
      return;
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
    finish(proc.exitCode, proc.signalCode && proc.exitCode === null && meta.status === 'starting' ? `agy was killed (${proc.signalCode})` : null);
  }

  /** @param {string} what @param {AcpMessage} answer */
  function refusal(what, answer) {
    const said = answer.error?.message ?? 'refused';
    return answer.error?.code === AUTH_REQUIRED ? `${what}: ${said}. Sign in by running agy once in a Terminal window.` : `${what}: ${said}`;
  }

  async function setup() {
    const init = await send('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: CLIENT_CAPABILITIES, clientInfo: { name: 'cockpit', title: 'Cockpit', version: '1' } });
    if (init.error) return stopWith(refusal('Antigravity did not start', init));
    if (resume) {
      const resumed = await send('session/resume', { sessionId, cwd, mcpServers: [] });
      if (resumed.error) return stopWith(refusal('Antigravity did not resume the conversation', resumed));
      // Antigravity resumes on its defaults, so reapply the kept settings.
      const now = settingsOf(Array.isArray(resumed.result?.configOptions) ? resumed.result.configOptions : []);
      for (const [configId, value] of kept) {
        if (now.has(configId) && now.get(configId) !== value) await send('session/set_config_option', { sessionId, configId, value });
      }
    } else {
      const created = await send('session/new', { cwd, mcpServers: [] });
      if (created.error || typeof created.result?.sessionId !== 'string') return stopWith(refusal('Antigravity did not start a conversation', created));
      sessionId = created.result.sessionId;
      const file = agyJournal(root, cwd, created.result.sessionId, meta.startedAt);
      await mkdir(join(file, '..'), { recursive: true });
      journal = openJournal(file, 'wx');
      journal.write(`${JSON.stringify({ type: 'session', harness: 'agy', version: 1, id: sessionId, timestamp: new Date(meta.startedAt).toISOString(), cwd })}\n`);
      for (const entry of early) journal.write(`${JSON.stringify(entry)}\n`);
      update({ sessionFile: file, ompId: sessionId });
    }
    early = [];
    if (!finished) update({ status: 'ready' });
  }

  /** @param {string} error */
  function stopWith(error) {
    finish(null, error);
    child?.kill();
  }

  /**
   * A journal write failure ends the session, else the conversation would be lost on resume.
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

  /** @param {string} id @param {Record<string, unknown>} outcome */
  function answer(id, outcome) {
    const request = asked.get(id);
    if (!request) return;
    asked.delete(id);
    write({ jsonrpc: '2.0', id: request.id, result: { outcome } }, 'session/request_permission');
  }

  const ready = () => {
    if (meta.status !== 'ready') throw new SessionNotRunning(`session is ${meta.status}`);
  };

  return {
    meta: () => meta,
    async prompt(message) {
      ready();
      const prompt = await promptBlocks(message, cwd);
      if (turn) return { ok: false, error: ONE_AT_A_TIME };
      turn = send('session/prompt', { sessionId, prompt });
      const ended = () => {
        turn = null;
      };
      turn.then(ended, ended);
      return { ok: true };
    },
    async stop() {
      ready();
      const running = turn;
      if (!running) return { stopped: false, restored: [] };
      // ACP: the client must answer open permission requests as cancelled.
      for (const id of [...asked.keys()]) answer(id, { outcome: 'cancelled' });
      write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
      await running.catch(() => {});
      return { stopped: true, restored: [] };
    },
    respondUi(response) {
      ready();
      const id = String(response.id);
      const options = asked.get(id)?.options ?? [];
      // Dismissed means rejected: ACP's `cancelled` is for a turn being stopped.
      const option = response.cancelled === true ? options.find((o) => o.kind === 'reject_once') : options.find((o) => o.name === response.value);
      answer(id, option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' });
    },
    async setOption(configId, value) {
      ready();
      const res = await send('session/set_config_option', { sessionId, configId, value });
      return res.error ? { ok: false, error: res.error.message ?? 'refused' } : { ok: true };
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
