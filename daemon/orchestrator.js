/** Generic Streamable HTTP MCP bridge to an optional local or remote workflow/campaign orchestrator, kept private in `orchestrator.json`. */
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { defuseMentions } from '../src/omp/defuse-mentions.js';
import { asQuote } from '../src/omp/message.js';
import { resolvePath } from './files.js';
import { Refused } from './refused.js';
import { loadStateFile } from './state-file.js';
/** @import { ConversationTarget, SessionMeta } from './wire.js' */
/** @import { Delivery } from './deliver.js' */
/** @import { HostToolResult, HostTools } from './omp-session.js' */

const VERSION = 1;
const MCP_PROTOCOL_VERSION = '2025-06-18';
const POLL_MS = 3_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 10 * 60_000;
const KEEP_FINISHED_MS = 24 * 60 * 60 * 1000;
const MAX_TOOL_PAGES = 20;
const TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled', 'stopped', 'skipped']);

/**
 * Private local config kept in `~/.cockpit/orchestrator.json` (never included in backups or sent to the browser).
 * @typedef {{
 *   enabled: boolean,
 *   label: string,
 *   url: string,
 *   token: string | null,
 *   tokenFile: string | null,
 *   climbWorkflow: string | null,
 *   campaignIdPrefix: string | null,
 *   tools: {
 *     capabilities: string | null,
 *     environment: string | null,
 *     projects: string | null,
 *     workflow: string | null,
 *     campaign: string | null,
 *     threadList: string | null,
 *     threadRead: string | null,
 *     threadLaunch: string | null,
 *     threadSend: string | null,
 *     threadWait: string | null,
 *   },
 * }} OrchestratorConfig
 */

/** @typedef {{ wait: string, kind: string, title: string, choices: string[] }} OrchestratorQuestion */

/**
 * @typedef {{
 *   runId: string,
 *   workflow: string,
 *   title: string,
 *   campaignId: string | null,
 *   target: ConversationTarget,
 *   status: string,
 *   detail: string | null,
 *   headline: string | null,
 *   gainPct: number | null,
 *   pendingQuestions: OrchestratorQuestion[],
 *   notifiedQuestions: string[],
 *   deliveredTerminal: boolean,
 *   deliveryError: string | null,
 *   createdAt: number,
 *   updatedAt: number,
 * }} OrchestratorWatch
 */

/**
 * Safe summary pushed to the browser over SSE (never contains tokens, URLs, or private tool names).
 * @typedef {{
 *   label: string,
 *   connected: boolean,
 *   error: string | null,
 *   features: {
 *     workflows: boolean,
 *     campaigns: boolean,
 *     threads: boolean,
 *     climb: boolean,
 *   },
 *   campaigns: Array<Record<string, any>>,
 *   watches: OrchestratorWatch[],
 * }} OrchestratorView
 */

/** @param {any} v @returns {v is Record<string, any>} */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @param {unknown} v @param {number} max */
const cleanString = (v, max) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max) : '');

/** @param {unknown} v @returns {string | null} */
const optName = (v) => cleanString(v, 120) || null;

/** @param {any} data @returns {OrchestratorConfig | null} */
export function parseOrchestratorConfig(data) {
  if (!isRecord(data)) return null;
  if (data.version !== undefined && data.version !== VERSION) return null;
  const rawUrl = cleanString(data.url, 512);
  if (!rawUrl) return null;
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const label = cleanString(data.label, 48) || 'Orchestrator';
  const token = typeof data.token === 'string' && data.token.trim() ? data.token.trim() : null;
  const tokenFile = typeof data.tokenFile === 'string' && data.tokenFile.trim() ? data.tokenFile.trim() : null;
  const tools = isRecord(data.tools) ? data.tools : {};
  return {
    enabled: data.enabled !== false,
    label,
    url: parsed.href,
    token,
    tokenFile,
    climbWorkflow: optName(data.climbWorkflow),
    campaignIdPrefix: optName(data.campaignIdPrefix),
    tools: {
      capabilities: optName(tools.capabilities),
      environment: optName(tools.environment),
      projects: optName(tools.projects),
      workflow: optName(tools.workflow),
      campaign: optName(tools.campaign),
      threadList: optName(tools.threadList),
      threadRead: optName(tools.threadRead),
      threadLaunch: optName(tools.threadLaunch),
      threadSend: optName(tools.threadSend),
      threadWait: optName(tools.threadWait),
    },
  };
}

/** @param {any} t @returns {t is ConversationTarget} */
const isTarget = (t) => isRecord(t) && (t.sessionFile === null || typeof t.sessionFile === 'string') && (t.session === null || typeof t.session === 'string') && typeof t.cwd === 'string';

/** @param {any} w @returns {w is OrchestratorWatch} */
const isWatch = (w) =>
  isRecord(w) &&
  typeof w.runId === 'string' &&
  typeof w.workflow === 'string' &&
  typeof w.title === 'string' &&
  (w.campaignId === null || typeof w.campaignId === 'string') &&
  isTarget(w.target) &&
  typeof w.status === 'string' &&
  Array.isArray(w.pendingQuestions) &&
  Array.isArray(w.notifiedQuestions) &&
  typeof w.deliveredTerminal === 'boolean' &&
  (w.deliveryError === null || typeof w.deliveryError === 'string') &&
  Number.isFinite(w.createdAt) &&
  Number.isFinite(w.updatedAt);

/**
 * Incrementally parses one Streamable HTTP MCP response (JSON or text/event-stream).
 * Server-initiated JSON-RPC requests on an open SSE stream are forwarded via `onRequest` immediately before EOF.
 * @param {Response} res
 * @param {{ expectedId?: string, onRequest?: (env: Record<string, any>) => void }} [opts]
 * @returns {Promise<Array<Record<string, any>>>}
 */
export async function readMcpPayloads(res, { expectedId, onRequest } = {}) {
  const type = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!type.includes('text/event-stream') || !res.body) {
    const text = await res.text();
    if (!text.trim()) return [];
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed.filter(isRecord) : isRecord(parsed) ? [parsed] : [];
    for (const env of list) if (env.id !== undefined && typeof env.method === 'string') onRequest?.(env);
    return list;
  }

  /** @type {Array<Record<string, any>>} */
  const out = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  /** @type {string[]} */
  let dataLines = [];
  let matched = false;

  const flush = () => {
    if (!dataLines.length) return;
    const joined = dataLines.join('\n').trim();
    dataLines = [];
    if (!joined) return;
    try {
      const parsed = JSON.parse(joined);
      const list = Array.isArray(parsed) ? parsed.filter(isRecord) : isRecord(parsed) ? [parsed] : [];
      for (const env of list) {
        if (env.id !== undefined && typeof env.method === 'string') onRequest?.(env);
        else {
          out.push(env);
          if (expectedId !== undefined && env.id === expectedId) matched = true;
        }
      }
    } catch {}
  };

  try {
    while (!matched) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line === '') flush();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        if (matched) break;
        nl = buffer.indexOf('\n');
      }
    }
    if (!matched) {
      buffer += decoder.decode();
      if (buffer) {
        for (const raw of buffer.split(/\r?\n/)) {
          if (raw === '') flush();
          else if (raw.startsWith('data:')) dataLines.push(raw.slice(5).trimStart());
        }
      }
      flush();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return out;
}

/** Deterministic campaign ID derived from a workflow run ID. @param {string} runId @param {string} [prefix] */
export function campaignIdForRun(runId, prefix = 'camp-') {
  const p = prefix.replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'camp-';
  const cleaned = runId.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (cleaned.length > 0 && cleaned.length <= 60 && cleaned === runId) return `${p}${cleaned}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < runId.length; i += 1) {
    hash ^= runId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const suffix = (hash >>> 0).toString(16).padStart(8, '0');
  const head = (cleaned || 'run').slice(0, 51).replace(/-+$/g, '') || 'run';
  return `${p}${head}-${suffix}`;
}

/** Extracts text or structured data from an MCP CallToolResult. @param {any} raw */
function unwrapToolResult(raw) {
  if (!isRecord(raw)) throw new Refused(502, 'orchestrator returned an unreadable tool response');
  const firstText = Array.isArray(raw.content)
    ? raw.content.find((/** @type {any} */ part) => isRecord(part) && typeof part.text === 'string')?.text ?? ''
    : '';
  if (raw.isError === true) {
    let message = firstText || 'orchestrator tool call failed';
    try {
      const parsed = JSON.parse(firstText);
      if (typeof parsed?.message === 'string' && parsed.message.trim()) message = parsed.message.trim();
    } catch {}
    const status = /revision.?conflict/i.test(message) ? 409 : /not found/i.test(message) ? 404 : 400;
    throw new Refused(status, message);
  }
  if (raw.structuredContent !== undefined) return raw.structuredContent;
  if (firstText) {
    try {
      return JSON.parse(firstText);
    } catch {
      return { text: firstText };
    }
  }
  return {};
}

/**
 * Minimal Streamable HTTP MCP client with incremental SSE handling, session init, and one-shot reconnect.
 * @param {OrchestratorConfig} cfg
 * @param {string} baseDir
 * @param {AbortSignal} stopSignal
 */
function createMcpClient(cfg, baseDir, stopSignal) {
  /** @type {string | null} */
  let sessionId = null;
  /** @type {string | null} */
  let protocolVersion = null;
  /** @type {Promise<void> | null} */
  let initializing = null;
  let nextId = 1;

  async function authHeader() {
    if (cfg.token) return `Bearer ${cfg.token}`;
    if (cfg.tokenFile) {
      const text = (await readFile(resolvePath(cfg.tokenFile, baseDir), 'utf8')).trim();
      if (text) return `Bearer ${text}`;
    }
    return null;
  }

  function reset() {
    sessionId = null;
    protocolVersion = null;
  }

  /** @param {Record<string, unknown>} body @param {number} timeoutMs @param {string} [expectedId] */
  async function post(body, timeoutMs, expectedId) {
    const auth = await authHeader();
    /** @type {Record<string, string>} */
    const headers = {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      ...(auth ? { authorization: auth } : {}),
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      ...(protocolVersion ? { 'mcp-protocol-version': protocolVersion } : {}),
    };
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.any([stopSignal, AbortSignal.timeout(timeoutMs)]),
    });
    const nextSession = res.headers.get('mcp-session-id');
    if (nextSession) sessionId = nextSession;
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).trim().slice(0, 200);
      throw Object.assign(new Error(`orchestrator HTTP ${res.status}${detail ? `: ${detail}` : ''}`), { httpStatus: res.status });
    }
    return readMcpPayloads(res, {
      expectedId,
      onRequest: (env) => {
        const reply = env.method === 'ping' ? { jsonrpc: '2.0', id: env.id, result: {} } : { jsonrpc: '2.0', id: env.id, error: { code: -32601, message: 'Method not found' } };
        void post(reply, 5_000).catch(() => {});
      },
    });
  }

  async function ensureSession() {
    if (sessionId) return;
    initializing ??= (async () => {
      const id = `cockpit-init-${nextId++}`;
      const envelopes = await post(
        {
          jsonrpc: '2.0',
          id,
          method: 'initialize',
          params: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: 'cockpit', version: '1.0.0' },
          },
        },
        DEFAULT_TIMEOUT_MS,
        id,
      );
      const answer = envelopes.find((e) => e.id === id);
      if (!answer || answer.error) throw new Error(answer?.error?.message ?? 'orchestrator MCP initialize failed');
      if (typeof answer.result?.protocolVersion === 'string') protocolVersion = answer.result.protocolVersion;
      await post({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, DEFAULT_TIMEOUT_MS).catch(() => {});
    })().finally(() => {
      initializing = null;
    });
    await initializing;
  }

  /** @param {string} method @param {Record<string, unknown>} params @param {number} [timeoutMs] */
  async function rpc(method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await ensureSession();
        const id = `cockpit-${nextId++}`;
        const envelopes = await post({ jsonrpc: '2.0', id, method, params }, timeoutMs, id);
        const answer = envelopes.find((e) => e.id === id);
        if (!answer) throw new Refused(502, `orchestrator returned no response for ${method}`);
        if (answer.error) {
          const msg = typeof answer.error.message === 'string' ? answer.error.message : JSON.stringify(answer.error);
          if (attempt === 0 && /session/i.test(msg)) {
            reset();
            continue;
          }
          throw new Refused(400, msg);
        }
        return answer.result;
      } catch (err) {
        const status = /** @type {{ httpStatus?: number }} */ (err)?.httpStatus;
        if (attempt === 0 && (status === 400 || status === 404)) {
          reset();
          continue;
        }
        if (err instanceof Refused) throw err;
        throw new Refused(502, err instanceof Error ? err.message : String(err));
      }
    }
    throw new Refused(502, 'orchestrator request failed');
  }

  return {
    async listTools() {
      /** @type {Array<{ name: string, description: string }>} */
      const all = [];
      /** @type {string | undefined} */
      let cursor;
      for (let page = 0; page < MAX_TOOL_PAGES; page++) {
        const result = await rpc('tools/list', cursor ? { cursor } : {});
        const list = Array.isArray(result?.tools) ? result.tools : [];
        for (const t of list) if (isRecord(t)) all.push({ name: String(t.name ?? ''), description: String(t.description ?? '') });
        if (typeof result?.nextCursor !== 'string' || !result.nextCursor || result.nextCursor === cursor) break;
        cursor = result.nextCursor;
      }
      return all;
    },
    /** @param {string} name @param {Record<string, unknown>} args @param {number} [timeoutMs] */
    callTool: async (name, args, timeoutMs = DEFAULT_TIMEOUT_MS) => unwrapToolResult(await rpc('tools/call', { name, arguments: args }, timeoutMs)),
  };
}

/** Formats an external orchestrator wakeup message safely (defusing `@` file mentions). @param {string} header @param {Array<string | null | undefined>} lines */
function safeNotice(header, lines) {
  const quoted = lines.filter((l) => typeof l === 'string' && l.trim()).map((l) => asQuote(/** @type {string} */ (l)));
  return defuseMentions([header, ...quoted].join('\n\n'));
}

/**
 * Loads the optional private orchestrator config (`configFile`) and active run watches (`watchFile`).
 * @param {{
 *   configFile: string,
 *   watchFile: string,
 *   delivery: Delivery,
 * }} options
 */
export async function loadOrchestrator({ configFile, watchFile, delivery }) {
  const configStore = await loadStateFile({
    file: configFile,
    what: 'an orchestrator config file',
    initial: /** @type {OrchestratorConfig | null} */ (null),
    read: (data) => parseOrchestratorConfig(data),
    write: (cfg) => ({ version: VERSION, ...(cfg ?? {}) }),
  });
  const watchStore = await loadStateFile({
    file: watchFile,
    what: 'an orchestrator watches file',
    initial: /** @type {readonly OrchestratorWatch[]} */ ([]),
    read: (data) => (data?.version === VERSION && Array.isArray(data.watches) && data.watches.every(isWatch) ? /** @type {readonly OrchestratorWatch[]} */ (data.watches) : null),
    write: (watches) => ({ version: VERSION, watches }),
  });

  const rawCfg = configStore.get();
  const cfg = rawCfg?.enabled ? rawCfg : null;
  const stopController = new AbortController();
  const mcp = cfg ? createMcpClient(cfg, dirname(configFile), stopController.signal) : null;

  let connected = false;
  /** @type {string | null} */
  let lastError = null;
  /** @type {Array<{ name: string, description: string }>} */
  let discoveredTools = [];
  /** @type {Array<Record<string, any>>} */
  let campaigns = [];
  /** @type {Set<(view: OrchestratorView | null) => void>} */
  const listeners = new Set();
  let lastViewKey = '';
  /** @type {Promise<void> | null} */
  let pollInFlight = null;
  /** @type {Promise<void> | null} */
  let pollQueued = null;

  /** @returns {OrchestratorView | null} */
  function view() {
    if (!cfg) return null;
    const names = new Set(discoveredTools.map((t) => t.name));
    const has = (/** @type {string | null} */ name) => Boolean(name && (!discoveredTools.length || names.has(name)));
    return {
      label: cfg.label,
      connected,
      error: lastError,
      features: {
        workflows: has(cfg.tools.workflow),
        campaigns: has(cfg.tools.campaign),
        threads: has(cfg.tools.threadList) || has(cfg.tools.threadRead) || has(cfg.tools.threadLaunch),
        climb: Boolean(cfg.climbWorkflow && has(cfg.tools.workflow)),
      },
      campaigns,
      watches: [...watchStore.get()],
    };
  }

  function emit() {
    const next = view();
    const key = JSON.stringify(next);
    if (key === lastViewKey) return;
    lastViewKey = key;
    for (const fn of listeners) fn(next);
  }
  watchStore.subscribe(emit);

  /** @param {keyof OrchestratorConfig['tools']} slot */
  function toolName(slot) {
    if (!cfg || !mcp) throw new Refused(404, 'orchestrator is not configured');
    const name = cfg.tools[slot];
    if (!name) throw new Refused(404, `orchestrator tool "${slot}" is not configured`);
    return name;
  }

  /** Refreshes tool discovery from the connected orchestrator. */
  async function discover() {
    if (!cfg || !mcp) return;
    try {
      discoveredTools = await mcp.listTools();
      connected = true;
      lastError = null;
    } catch (err) {
      connected = false;
      lastError = err instanceof Error ? err.message : String(err);
    }
    emit();
  }

  /** @param {Record<string, unknown>} args @param {number} [timeoutMs] */
  const callWorkflow = async (args, timeoutMs = DEFAULT_TIMEOUT_MS) => {
    const name = toolName('workflow');
    return /** @type {NonNullable<typeof mcp>} */ (mcp).callTool(name, args, timeoutMs);
  };
  /** @param {Record<string, unknown>} args @param {number} [timeoutMs] */
  const callCampaign = async (args, timeoutMs = DEFAULT_TIMEOUT_MS) => {
    const name = toolName('campaign');
    return /** @type {NonNullable<typeof mcp>} */ (mcp).callTool(name, args, timeoutMs);
  };

  /** Returns capabilities, projects, environment, and discovered tool metadata. */
  async function info() {
    if (!cfg || !mcp) throw new Refused(404, 'orchestrator is not configured');
    await discover();
    if (!connected) throw new Refused(502, lastError ?? 'orchestrator is unreachable');
    const names = new Set(discoveredTools.map((t) => t.name));
    /** @param {keyof OrchestratorConfig['tools']} slot @param {Record<string, unknown>} [args] */
    const maybe = async (slot, args = {}) => {
      const name = cfg.tools[slot];
      if (!name || !names.has(name)) return null;
      return mcp.callTool(name, args).catch(() => null);
    };
    const [capabilities, projects, environment, campaignHealth] = await Promise.all([
      maybe('capabilities'),
      maybe('projects'),
      maybe('environment'),
      maybe('campaign', { action: 'health' }),
    ]);
    return {
      label: cfg.label,
      connected,
      climbWorkflow: cfg.climbWorkflow,
      features: view()?.features ?? { workflows: false, campaigns: false, threads: false, climb: false },
      capabilities,
      projects,
      environment,
      campaignHealth: campaignHealth?.health ?? null,
      tools: discoveredTools,
    };
  }

  /** Registers a watched workflow run (preserving the original conversation binding if already watched). @param {{ runId: string, workflow: string, title?: string, campaignId?: string | null, target: ConversationTarget }} entry */
  async function watchRun({ runId, workflow, title = workflow, campaignId = null, target }) {
    const ts = Date.now();
    const current = watchStore.get();
    const existing = current.find((w) => w.runId === runId);
    if (existing) return existing;
    /** @type {OrchestratorWatch} */
    const next = {
      runId,
      workflow,
      title,
      campaignId,
      target,
      status: 'running',
      detail: null,
      headline: null,
      gainPct: null,
      pendingQuestions: [],
      notifiedQuestions: [],
      deliveredTerminal: false,
      deliveryError: null,
      createdAt: ts,
      updatedAt: ts,
    };
    await watchStore.set([next, ...current]);
    void pollNow();
    return next;
  }

  /** Starts a workflow run and watches it when a target is given. @param {Record<string, unknown>} raw @param {ConversationTarget | null} [target] */
  async function startWorkflow(raw, target = null) {
    if (!cfg || !mcp) throw new Refused(404, 'orchestrator is not configured');
    const name = (typeof raw.workflow === 'string' && raw.workflow.trim()) || cfg.climbWorkflow;
    if (!name) throw new Refused(400, 'workflow name is required');
    const input = isRecord(raw.input) ? raw.input : {};
    const key = (typeof raw.idempotencyKey === 'string' && raw.idempotencyKey.trim()) || `cockpit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const result = await callWorkflow({ action: 'start', workflow: name, input, idempotencyKey: key });
    const run = isRecord(result?.run) ? result.run : null;
    const runId = typeof run?.runId === 'string' ? run.runId : null;
    if (runId && target && raw.watch !== false) {
      const isClimb = Boolean(cfg.climbWorkflow && name === cfg.climbWorkflow);
      const title = (typeof raw.title === 'string' && raw.title.trim()) || (typeof run?.title === 'string' && run.title) || name;
      await watchRun({
        runId,
        workflow: name,
        title,
        campaignId: isClimb ? campaignIdForRun(runId, cfg.campaignIdPrefix ?? 'camp-') : null,
        target,
      });
    }
    return result;
  }

  /** @param {string} runId @param {string} wait @param {Record<string, unknown>} value */
  async function signalWorkflow(runId, wait, value) {
    const res = await callWorkflow({ action: 'signal', runId, wait, value });
    void pollNow();
    return res;
  }

  /** @param {string} runId @param {string} [reason] */
  async function cancelWorkflow(runId, reason) {
    const res = await callWorkflow({ action: 'cancel', runId, ...(reason ? { reason } : {}) });
    void pollNow();
    return res;
  }

  /** @param {string} runId */
  async function resumeWorkflow(runId) {
    const res = await callWorkflow({ action: 'resume', runId });
    const current = watchStore.get();
    if (current.some((w) => w.runId === runId)) {
      await watchStore.set(
        current.map((w) =>
          w.runId === runId
            ? { ...w, status: 'running', pendingQuestions: [], notifiedQuestions: [], deliveredTerminal: false, deliveryError: null, updatedAt: Date.now() }
            : w,
        ),
      );
    }
    void pollNow();
    return res;
  }

  /** @param {string} runId */
  const readWorkflow = (runId) => callWorkflow({ action: 'read', runId });

  /** @param {Record<string, unknown>} [filter] */
  const listWorkflows = (filter = {}) => callWorkflow({ action: 'list', ...filter });

  /** @param {string} [kind] */
  const listQuestions = (kind) => callWorkflow({ action: 'questions', ...(kind ? { kind } : {}) });

  /** Queries campaign daemon health directly. */
  const campaignHealth = () => callCampaign({ action: 'health' });

  /** Explicitly refreshes and returns the campaign list, propagating remote failures. */
  async function listCampaigns() {
    const listed = await callCampaign({ action: 'list' });
    campaigns = Array.isArray(listed?.campaigns) ? listed.campaigns : [];
    lastError = null;
    emit();
    return campaigns;
  }

  /** @param {{ campaignId: string, includeDiff?: boolean, includeVerify?: boolean }} opts */
  const getCampaign = ({ campaignId, includeDiff = false, includeVerify = false }) =>
    callCampaign({ action: 'get', campaign_id: campaignId, include_diff: includeDiff, include_verify: includeVerify });

  /** @param {{ campaignId: string, expectedRevision: number, verb: string, addSecs?: number }} opts */
  async function controlCampaign({ campaignId, expectedRevision, verb, addSecs }) {
    const res = await callCampaign({
      action: 'control',
      campaign_id: campaignId,
      expected_revision: expectedRevision,
      verb,
      ...(addSecs !== undefined ? { add_secs: addSecs } : {}),
    });
    void pollNow();
    return res;
  }

  /** @param {{ campaignId: string, expectedRevision: number, text: string }} opts */
  async function steerCampaign({ campaignId, expectedRevision, text }) {
    const res = await callCampaign({ action: 'steer', campaign_id: campaignId, expected_revision: expectedRevision, text });
    void pollNow();
    return res;
  }

  /** @param {string} campaignId */
  const verifyCampaign = (campaignId) => callCampaign({ action: 'verify', campaign_id: campaignId });

  /** @param {Record<string, unknown>} args */
  const probeCampaign = (args) => callCampaign({ action: 'probe', ...args }, LONG_TIMEOUT_MS);

  /** @param {Record<string, unknown>} args */
  const startCampaign = (args) => callCampaign({ action: 'start', ...args }, 60_000);

  /** @param {Record<string, unknown>} args */
  const submitCandidate = (args) => callCampaign({ action: 'submit', ...args }, LONG_TIMEOUT_MS);

  /** @param {string} action @param {Record<string, unknown>} args */
  async function callThread(action, args) {
    /** @type {Record<string, keyof OrchestratorConfig['tools']>} */
    const map = { list: 'threadList', read: 'threadRead', launch: 'threadLaunch', send: 'threadSend', wait: 'threadWait' };
    const slot = map[action];
    if (!slot) throw new Refused(400, `unknown thread action: ${action}`);
    const name = toolName(slot);
    return /** @type {NonNullable<typeof mcp>} */ (mcp).callTool(name, args, action === 'wait' ? LONG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
  }

  /** Delivers pending question or terminal wakeups sequentially, recording success only after acceptance. @param {OrchestratorWatch} watch @param {boolean} questionsKnown */
  async function deliverNotifications(watch, questionsKnown) {
    const notifiedQuestions = questionsKnown
      ? watch.notifiedQuestions.filter((k) => watch.pendingQuestions.some((q) => `${q.wait}:${q.kind}` === k))
      : [...watch.notifiedQuestions];
    let deliveredTerminal = watch.deliveredTerminal;
    let deliveryError = watch.deliveryError;

    for (const q of watch.pendingQuestions) {
      if (stopController.signal.aborted) break;
      const qKey = `${q.wait}:${q.kind}`;
      if (notifiedQuestions.includes(qKey)) continue;
      const latestTarget = watchStore.get().find((w) => w.runId === watch.runId)?.target ?? watch.target;
      const msg = safeNotice(
        'An orchestrator workflow run is waiting for a decision. Confirm with the user, then reply using orchestrator_workflow(action: "signal") with the Run ID and Wait quoted below.',
        [
          `Run ID: ${watch.runId}`,
          `Wait: ${q.wait}`,
          `Run: ${watch.title}`,
          `Question: ${q.title}`,
          q.choices.length ? `Choices: ${q.choices.join(', ')}` : null,
          watch.headline ? `Current result: ${watch.headline}` : null,
        ],
      );
      try {
        await delivery.deliver(latestTarget, msg);
        notifiedQuestions.push(qKey);
        deliveryError = null;
      } catch (err) {
        deliveryError = err instanceof Error ? err.message : String(err);
        break;
      }
    }

    if (TERMINAL_RUN_STATUSES.has(watch.status) && !deliveredTerminal && !stopController.signal.aborted) {
      const latestTarget = watchStore.get().find((w) => w.runId === watch.runId)?.target ?? watch.target;
      const msg = safeNotice('An orchestrator workflow run has ended.', [
        `Run ID: ${watch.runId}`,
        `Status: ${watch.status}`,
        `Run: ${watch.title}`,
        watch.headline ? `Result: ${watch.headline}` : null,
        watch.detail ? `Detail: ${watch.detail}` : null,
      ]);
      try {
        await delivery.deliver(latestTarget, msg);
        deliveredTerminal = true;
        deliveryError = null;
      } catch (err) {
        deliveryError = err instanceof Error ? err.message : String(err);
      }
    }

    return { notifiedQuestions, deliveredTerminal, deliveryError };
  }

  /** Refreshes campaigns and active watches, merging results into the latest store snapshot. */
  async function pollOnce() {
    if (stopController.signal.aborted || !cfg || !mcp) return;
    if (!connected) {
      await discover();
      if (!connected || stopController.signal.aborted) return;
    }
    const names = new Set(discoveredTools.map((t) => t.name));
    if (cfg.tools.campaign && names.has(cfg.tools.campaign)) {
      try {
        const listed = await callCampaign({ action: 'list' });
        campaigns = Array.isArray(listed?.campaigns) ? listed.campaigns : [];
        lastError = null;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    const active = watchStore.get().filter((w) => !TERMINAL_RUN_STATUSES.has(w.status) || !w.deliveredTerminal);
    const hasWorkflowTool = Boolean(cfg.tools.workflow && names.has(cfg.tools.workflow));
    /** @type {Map<string, OrchestratorQuestion[]>} */
    const questionsByRun = new Map();
    let questionsKnown = false;
    if (hasWorkflowTool && active.some((w) => !TERMINAL_RUN_STATUSES.has(w.status))) {
      const qRes = await listQuestions().catch(() => null);
      if (qRes !== null) {
        questionsKnown = true;
        const list = Array.isArray(qRes?.questions) ? qRes.questions : [];
        for (const q of list) {
          if (!isRecord(q) || typeof q.runId !== 'string') continue;
          const bucket = questionsByRun.get(q.runId) ?? [];
          bucket.push({
            wait: String(q.name ?? q.wait ?? ''),
            kind: String(q.kind ?? 'approval'),
            title: String(q.title ?? q.name ?? 'Decision required'),
            choices: Array.isArray(q.choices) ? q.choices.map(String) : [],
          });
          questionsByRun.set(q.runId, bucket);
        }
      }
    }

    /** @type {Map<string, OrchestratorWatch>} */
    const updates = new Map();
    const snapshotUpdated = new Map(active.map((w) => [w.runId, w.updatedAt]));
    const at = Date.now();
    for (const watch of active) {
      if (stopController.signal.aborted) break;
      let next = watch;
      if (!TERMINAL_RUN_STATUSES.has(watch.status) && hasWorkflowTool) {
        const detail = await readWorkflow(watch.runId).catch(() => null);
        const run = isRecord(detail?.run) ? detail.run : null;
        if (run) {
          const status = typeof run.status === 'string' ? run.status : watch.status;
          const title = typeof run.title === 'string' && run.title ? run.title : watch.title;
          const runDetail = typeof run.detail === 'string' ? run.detail : null;
          const campaign = watch.campaignId ? campaigns.find((c) => c.campaign_id === watch.campaignId) : null;
          const headline = typeof campaign?.claim_headline === 'string' ? campaign.claim_headline : watch.headline;
          const gainPct = typeof campaign?.best_gain_pct === 'number' ? campaign.best_gain_pct : watch.gainPct;
          const pendingQuestions = TERMINAL_RUN_STATUSES.has(status) ? [] : (questionsByRun.get(watch.runId) ?? (questionsKnown ? [] : watch.pendingQuestions));
          next = { ...watch, status, title, detail: runDetail, headline, gainPct, pendingQuestions };
        }
      }
      const deliveryState = await deliverNotifications(next, questionsKnown || TERMINAL_RUN_STATUSES.has(next.status));
      next = { ...next, ...deliveryState };
      if (
        next.status !== watch.status ||
        next.title !== watch.title ||
        next.detail !== watch.detail ||
        next.headline !== watch.headline ||
        next.gainPct !== watch.gainPct ||
        JSON.stringify(next.pendingQuestions) !== JSON.stringify(watch.pendingQuestions) ||
        JSON.stringify(next.notifiedQuestions) !== JSON.stringify(watch.notifiedQuestions) ||
        next.deliveredTerminal !== watch.deliveredTerminal ||
        next.deliveryError !== watch.deliveryError
      ) {
        updates.set(watch.runId, { ...next, updatedAt: at });
      }
    }

    // Persist accepted updates even if shutdown interrupted mid-poll so restarts never duplicate wakeups.
    const latest = watchStore.get();
    const expired = latest.filter((w) => !TERMINAL_RUN_STATUSES.has(w.status) || !w.deliveredTerminal || at - w.updatedAt < KEEP_FINISHED_MS);
    if (updates.size > 0 || expired.length !== latest.length) {
      await watchStore.set(
        expired.map((w) => {
          const patch = updates.get(w.runId);
          return patch && w.updatedAt === snapshotUpdated.get(w.runId) ? { ...patch, target: w.target } : w;
        }),
      );
    }
    if (!stopController.signal.aborted) emit();
  }

  /** Runs one bounded refresh pass, coalescing overlapping calls into at most one follow-up pass. @returns {Promise<void>} */
  function pollNow() {
    if (stopController.signal.aborted || !cfg) return Promise.resolve();
    if (!pollInFlight) {
      pollInFlight = pollOnce().finally(() => {
        pollInFlight = null;
      });
      return pollInFlight;
    }
    pollQueued ??= pollInFlight
      .catch(() => {})
      .then(() => {
        pollQueued = null;
        return stopController.signal.aborted ? undefined : pollNow();
      });
    return pollQueued;
  }

  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  function start() {
    if (timer || !cfg) return;
    void pollNow();
    timer = setInterval(() => {
      if (pollInFlight || pollQueued) return;
      if (watchStore.get().some((w) => !TERMINAL_RUN_STATUSES.has(w.status) || !w.deliveredTerminal)) {
        void pollNow();
      }
    }, POLL_MS);
    timer.unref();
  }

  async function stop() {
    stopController.abort();
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    await pollInFlight?.catch(() => {});
    await pollQueued?.catch(() => {});
  }

  /** A rewind moved a conversation's journal. @param {string} from @param {string} to */
  function moved(from, to) {
    const current = watchStore.get();
    if (!current.some((w) => w.target.sessionFile === from)) return Promise.resolve();
    return watchStore.set(current.map((w) => (w.target.sessionFile === from ? { ...w, target: { ...w.target, sessionFile: to } } : w)));
  }

  return {
    configured: () => cfg !== null,
    view,
    start,
    stop,
    pollNow,
    info,
    startWorkflow,
    readWorkflow,
    listWorkflows,
    listQuestions,
    signalWorkflow,
    cancelWorkflow,
    resumeWorkflow,
    campaignHealth,
    listCampaigns,
    getCampaign,
    controlCampaign,
    steerCampaign,
    verifyCampaign,
    probeCampaign,
    startCampaign,
    submitCandidate,
    callThread,
    moved,
    /** @param {(view: OrchestratorView | null) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadOrchestrator>>} OrchestratorStore */

/** @param {string} message @returns {HostToolResult} */
const fail = (message) => ({ text: message, isError: true });

/** @param {unknown} value @returns {HostToolResult} */
const okJson = (value) => ({ text: JSON.stringify(value, null, 2), details: value });

const ORCHESTRATOR_TOOLS = Object.freeze([
  {
    name: 'orchestrator_info',
    label: 'Orchestrator info',
    description:
      'Inspect the connected external workflow/campaign orchestrator: available providers and models, registered projects, host load, campaign daemon health, and discovered tools.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    loadMode: 'deferred',
  },
  {
    name: 'orchestrator_workflow',
    label: 'Orchestrator workflow',
    description:
      'Drive durable workflow runs on the connected orchestrator (list, read, questions, start, signal, resume, cancel). Starting with watch=true (default) links the run to this conversation so approvals and completion wake this chat automatically.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'questions', 'start', 'signal', 'resume', 'cancel'] },
        workflow: { type: 'string', description: 'Workflow name for start (defaults to configured climb workflow)' },
        input: { type: 'object', description: 'Workflow input payload for start' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key for start' },
        title: { type: 'string', description: 'Optional display title for watched run' },
        watch: { type: 'boolean', description: 'Link the started run to this conversation for automatic wakeups (default true)' },
        runId: { type: 'string', description: 'Run ID for read, signal, resume, cancel' },
        wait: { type: 'string', description: 'Wait/question name for signal' },
        value: { type: 'object', description: 'Signal payload, e.g. {"choice": "export"}' },
        reason: { type: 'string', description: 'Optional reason for cancel' },
        status: { type: 'string', description: 'Optional status filter for list' },
        tag: { type: 'string', description: 'Optional tag filter for list' },
        limit: { type: 'integer', description: 'Optional page size for list' },
        kind: { type: 'string', description: 'Optional question kind filter for questions' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    loadMode: 'deferred',
  },
  {
    name: 'orchestrator_campaign',
    label: 'Orchestrator campaign',
    description:
      'Inspect or control optimization campaigns on the connected orchestrator (health, list, get, verify, probe, start, submit, control, steer). Use include_diff/include_verify on get to retrieve patches and signed receipts.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['health', 'list', 'get', 'verify', 'probe', 'start', 'submit', 'control', 'steer'] },
        campaign_id: { type: 'string' },
        expected_revision: { type: 'integer' },
        include_diff: { type: 'boolean' },
        include_verify: { type: 'boolean' },
        verb: { type: 'string', enum: ['pause', 'resume', 'update_budget', 'consolidate', 'stop', 'export_draft'] },
        add_secs: { type: 'integer' },
        text: { type: 'string', description: 'Steering note for steer' },
        params: { type: 'object', description: 'Additional spec or candidate submission fields for probe, start, or submit' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    loadMode: 'deferred',
  },
  {
    name: 'orchestrator_thread',
    label: 'Orchestrator thread',
    description:
      'Collaborate with agent threads on the connected orchestrator: list threads, read transcripts, launch a thread, send a message, or wait for completion.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'launch', 'send', 'wait'] },
        params: { type: 'object', description: 'Arguments passed to the underlying thread tool' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    loadMode: 'deferred',
  },
]);

/** @param {OrchestratorStore} orchestrator @returns {HostTools} */
export function orchestratorTools(orchestrator) {
  return {
    tools: ORCHESTRATOR_TOOLS,
    /** @param {SessionMeta} meta @param {string} name @param {Record<string, unknown>} args */
    async call(meta, name, args) {
      try {
        if (name === 'orchestrator_info') return okJson(await orchestrator.info());
        if (name === 'orchestrator_workflow') {
          const action = String(args.action ?? '');
          if (action === 'list') {
            const filter = {
              ...(typeof args.status === 'string' ? { status: args.status } : {}),
              ...(typeof args.tag === 'string' ? { tag: args.tag } : {}),
              ...(Number.isInteger(args.limit) ? { limit: args.limit } : {}),
            };
            return okJson(await orchestrator.listWorkflows(filter));
          }
          if (action === 'read') {
            if (typeof args.runId !== 'string' || !args.runId) return fail('runId is required');
            return okJson(await orchestrator.readWorkflow(args.runId));
          }
          if (action === 'questions') return okJson(await orchestrator.listQuestions(typeof args.kind === 'string' ? args.kind : undefined));
          if (action === 'start') {
            const target = { sessionFile: meta.sessionFile, session: meta.id, cwd: meta.cwd };
            return okJson(await orchestrator.startWorkflow(args, target));
          }
          if (action === 'signal') {
            if (typeof args.runId !== 'string' || typeof args.wait !== 'string' || !isRecord(args.value)) return fail('runId, wait, and value are required');
            return okJson(await orchestrator.signalWorkflow(args.runId, args.wait, args.value));
          }
          if (action === 'resume') {
            if (typeof args.runId !== 'string' || !args.runId) return fail('runId is required');
            return okJson(await orchestrator.resumeWorkflow(args.runId));
          }
          if (action === 'cancel') {
            if (typeof args.runId !== 'string' || !args.runId) return fail('runId is required');
            return okJson(await orchestrator.cancelWorkflow(args.runId, typeof args.reason === 'string' ? args.reason : undefined));
          }
          return fail(`Unsupported workflow action: ${action}`);
        }
        if (name === 'orchestrator_campaign') {
          const action = String(args.action ?? '');
          if (action === 'health') return okJson(await orchestrator.campaignHealth());
          if (action === 'list') return okJson({ campaigns: await orchestrator.listCampaigns() });
          if (action === 'get') {
            if (typeof args.campaign_id !== 'string' || !args.campaign_id) return fail('campaign_id is required');
            return okJson(
              await orchestrator.getCampaign({
                campaignId: args.campaign_id,
                includeDiff: args.include_diff === true,
                includeVerify: args.include_verify === true,
              }),
            );
          }
          if (action === 'verify') {
            if (typeof args.campaign_id !== 'string' || !args.campaign_id) return fail('campaign_id is required');
            return okJson(await orchestrator.verifyCampaign(args.campaign_id));
          }
          if (action === 'control') {
            if (typeof args.campaign_id !== 'string' || !Number.isInteger(args.expected_revision) || typeof args.verb !== 'string') {
              return fail('campaign_id, expected_revision, and verb are required');
            }
            return okJson(
              await orchestrator.controlCampaign({
                campaignId: args.campaign_id,
                expectedRevision: /** @type {number} */ (args.expected_revision),
                verb: args.verb,
                addSecs: Number.isInteger(args.add_secs) ? /** @type {number} */ (args.add_secs) : undefined,
              }),
            );
          }
          if (action === 'steer') {
            if (typeof args.campaign_id !== 'string' || !Number.isInteger(args.expected_revision) || typeof args.text !== 'string' || !args.text.trim()) {
              return fail('campaign_id, expected_revision, and non-empty text are required');
            }
            return okJson(
              await orchestrator.steerCampaign({
                campaignId: args.campaign_id,
                expectedRevision: /** @type {number} */ (args.expected_revision),
                text: args.text.trim(),
              }),
            );
          }
          const extra = isRecord(args.params) ? args.params : {};
          if (action === 'probe') return okJson(await orchestrator.probeCampaign(extra));
          if (action === 'start') return okJson(await orchestrator.startCampaign(extra));
          if (action === 'submit') {
            return okJson(await orchestrator.submitCandidate({ ...(typeof args.campaign_id === 'string' ? { campaign_id: args.campaign_id } : {}), ...extra }));
          }
          return fail(`Unsupported campaign action: ${action}`);
        }
        if (name === 'orchestrator_thread') {
          const action = String(args.action ?? '');
          const params = isRecord(args.params) ? args.params : {};
          return okJson(await orchestrator.callThread(action, params));
        }
        return fail(`No such tool: ${name}`);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  };
}
