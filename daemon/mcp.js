/**
 * Cockpit Streamable HTTP MCP server (`/mcp`, loopback-only) for ACP lead conversations.
 *
 * Exposes Cockpit's tools (`agents`, `ask`, `schedule`, `plan`, `report_problem`, `telegram`)
 * under bare tool names to user-started ACP sessions whose profile has *May lead* on. Workers
 * never receive MCP credentials. Each session launch gets a fresh random bearer secret verified in
 * constant time and revoked when the process exits or *May lead* turns off.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { checkMcpRequest } from './guard.js';
/** @import { HostToolResult, HostTools } from './omp-session.js' */
/** @import { Hub } from './hub.js' */
/** @import { SettingsStore } from './settings.js' */
/** @import { SessionMeta } from './wire.js' */

const PROTOCOL_VERSION = '2025-03-26';
const DEFAULT_ASK_TIMEOUT_MS = 45_000;

/** @typedef {{ id: string, text: string, options?: string[], multiple?: boolean, other?: boolean }} NeutralQuestion */
/** @typedef {{ id: string, selectedOptions: string[], customInput?: string }} AskAnswer */

/** Neutral structured `ask` tool schema shared with MCP leads (no omp-only fields). */
const ASK_TOOL = Object.freeze({
  name: 'ask',
  description:
    'Ask the user one or more structured questions in their Cockpit window and wait for their reply. ' +
    'Use when a choice or clarification is needed before proceeding.',
  inputSchema: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Short identifier for this question' },
            text: { type: 'string', description: 'The question to ask the user' },
            options: { type: 'array', items: { type: 'string' }, description: 'Suggested answers (optional)' },
            multiple: { type: 'boolean', description: 'Allow selecting several options' },
            other: { type: 'boolean', description: 'Allow free-text input (default true)' },
          },
          required: ['id', 'text'],
        },
      },
    },
    required: ['questions'],
    additionalProperties: false,
  },
});

/** Formats a user's structured `ask` answers as plain text for the model. @param {readonly { id: string, question: string }[]} questions @param {readonly AskAnswer[]} answers @param {boolean} cancelled */
export function formatAskAnswers(questions, answers, cancelled) {
  if (cancelled) return 'User dismissed the question without answering.';
  const byId = new Map(answers.map((a) => [a.id, a]));
  return questions
    .map((q) => {
      const ans = byId.get(q.id);
      const parts = [...(ans?.selectedOptions ?? []), ...(ans?.customInput?.trim() ? [ans.customInput.trim()] : [])];
      return `- ${q.id} (${q.question}): ${parts.length ? parts.join(', ') : '(no answer)'}`;
    })
    .join('\n');
}

/** Parses and normalises neutral `ask` tool arguments. @param {Record<string, any>} args */
function parseAskQuestions(args) {
  if (!Array.isArray(args?.questions) || args.questions.length === 0) return null;
  /** @type {Array<{ id: string, question: string, multi: boolean, options: Array<{ label: string }> }>} */
  const out = [];
  for (let i = 0; i < args.questions.length; i++) {
    const raw = args.questions[i];
    if (!raw || typeof raw !== 'object' || typeof raw.text !== 'string' || !raw.text.trim()) return null;
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `q${i + 1}`;
    const options = Array.isArray(raw.options)
      ? raw.options.filter((/** @type {unknown} */ o) => typeof o === 'string' && o.trim()).map((/** @type {string} */ o) => ({ label: o.trim() }))
      : [];
    out.push({ id, question: raw.text.trim(), multi: raw.multiple === true, options });
  }
  return out;
}

/** Constant-time string comparison. @param {string} a @param {string} b */
function safeEqual(a, b) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Builds Cockpit's local Streamable HTTP MCP server.
 * @param {{
 *   hub: () => Hub,
 *   settings: SettingsStore,
 *   toolsFor: (meta: SessionMeta) => HostTools,
 *   instructionsFor?: (meta: SessionMeta) => string | null,
 *   port: () => number,
 *   askTimeoutMs?: number,
 *   version?: string,
 * }} deps
 */
export function createMcpServer({ hub: getHub, settings, toolsFor, instructionsFor = () => null, port, askTimeoutMs = DEFAULT_ASK_TIMEOUT_MS, version = '1' }) {
  /** Active per-launch secrets: secret -> { sessionId, harness, mcpSessionId }. @type {Map<string, { secret: string, sessionId: string, harness: string, mcpSessionId: string }>} */
  const tokens = new Map();
  /** Pending structured `ask` dialogs per sessionId (at most one active per session). @type {Map<string, { id: string, questions: Array<{ id: string, question: string, multi: boolean, options: Array<{ label: string }> }>, resolve: (text: string) => void, timer: ReturnType<typeof setTimeout>, timedOut: boolean }>} */
  const pendingAsks = new Map();
  let askSeq = 0;

  /** Issues a per-launch MCP bearer secret for `sessionId` (never for workers). @param {string} sessionId @param {string} harness */
  function issue(sessionId, harness) {
    revokeSession(sessionId);
    const secret = randomBytes(32).toString('hex');
    const mcpSessionId = `cockpit-${randomBytes(8).toString('hex')}`;
    tokens.set(secret, { secret, sessionId, harness, mcpSessionId });
    return {
      secret,
      url: `http://127.0.0.1:${port()}/mcp`,
      serverConfig: {
        type: 'http',
        name: 'cockpit',
        url: `http://127.0.0.1:${port()}/mcp`,
        headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
      },
    };
  }

  /** Revokes any secret bound to `sessionId` and cancels any open `ask`. @param {string} sessionId */
  function revokeSession(sessionId) {
    for (const [secret, rec] of tokens) {
      if (rec.sessionId === sessionId) tokens.delete(secret);
    }
    cancelAsk(sessionId, 'Session closed before the user answered.');
  }

  /** Revokes every secret for harness `harnessId` (called when *May lead* is turned off). @param {string} harnessId */
  function revokeHarness(harnessId) {
    for (const [secret, rec] of tokens) {
      if (rec.harness === harnessId) {
        tokens.delete(secret);
        cancelAsk(rec.sessionId, 'May lead was turned off for this harness.');
      }
    }
  }

  /** Cancels any pending `ask` on `sessionId` (e.g. on `session/cancel` or exit). @param {string} sessionId @param {string} [reason] */
  function cancelAsk(sessionId, reason = 'The turn was stopped before the user answered.') {
    const active = pendingAsks.get(sessionId);
    if (!active) return;
    pendingAsks.delete(sessionId);
    clearTimeout(active.timer);
    const session = getHub().get(sessionId);
    if (session && 'emitCockpit' in session) {
      session.emitCockpit({ event: 'ask-answered', id: active.id, cancelled: true }, true);
    }
    if (!active.timedOut) active.resolve(reason);
  }

  /**
   * Answers an open MCP `ask` dialog from `respondUi` (returns true if `id` matched an MCP ask).
   * If the MCP call already timed out, delivers the formatted reply as the session's next prompt.
   * @param {string} sessionId @param {Record<string, any>} response
   */
  function answerAsk(sessionId, response) {
    const active = pendingAsks.get(sessionId);
    const reqId = typeof response.id === 'string' ? response.id : '';
    if (!active || active.id !== reqId) return false;
    pendingAsks.delete(sessionId);
    clearTimeout(active.timer);
    const cancelled = response.cancelled === true;
    const answers = Array.isArray(response.answers) ? /** @type {AskAnswer[]} */ (response.answers) : [];
    const session = getHub().get(sessionId);
    if (session && 'emitCockpit' in session) {
      session.emitCockpit({ event: 'ask-answered', id: active.id, answers, cancelled }, true);
    }
    const formatted = formatAskAnswers(active.questions, answers, cancelled);
    if (!active.timedOut) {
      active.resolve(formatted);
    } else if (session && !cancelled) {
      void session.prompt(`[Cockpit · reply to your question]\n\n${formatted}`, null, { from: 'user', raw: true }).catch(() => {});
    }
    return true;
  }

  /** Verifies a bearer token in constant time and returns its bound sessionId, or null. @param {string} candidate */
  function verifyBearer(candidate) {
    /** @type {string | null} */
    let matched = null;
    for (const [secret, rec] of tokens) {
      if (safeEqual(candidate, secret)) matched = rec.sessionId;
    }
    return matched;
  }

  /** Looks up the MCP session header id for `sessionId`. @param {string} sessionId */
  function mcpSessionIdOf(sessionId) {
    for (const rec of tokens.values()) {
      if (rec.sessionId === sessionId) return rec.mcpSessionId;
    }
    return 'cockpit-mcp';
  }

  /** Executes the structured `ask` tool for `meta`. @param {SessionMeta} meta @param {Record<string, any>} args @returns {Promise<HostToolResult>} */
  async function callAsk(meta, args) {
    const questions = parseAskQuestions(args);
    if (!questions) return { text: 'ask requires a non-empty `questions` array with { id, text, options?, multiple?, other? }', isError: true };
    if (pendingAsks.has(meta.id)) return { text: 'another question is already waiting for the user in this conversation', isError: true };
    const session = getHub().get(meta.id);
    if (!session || !('emitCockpit' in session)) return { text: 'session cannot show dialogs', isError: true };

    const id = `mcp-ask-${++askSeq}`;
    /** @type {PromiseWithResolvers<string>} */
    const done = Promise.withResolvers();
    const record = {
      id,
      questions,
      resolve: done.resolve,
      timedOut: false,
      timer: setTimeout(() => {
        if (pendingAsks.get(meta.id) !== record) return;
        record.timedOut = true;
        done.resolve('asked: the reply comes as your next message');
      }, askTimeoutMs),
    };
    record.timer.unref?.();
    pendingAsks.set(meta.id, record);
    session.emitCockpit({ event: 'ask', id, questions }, true);
    const text = await done.promise;
    return { text };
  }

  /** Lists MCP tools available to `meta` under bare names with neutral JSON schemas. @param {SessionMeta} meta */
  function listTools(meta) {
    const host = toolsFor(meta);
    const mapped = host.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.parameters ?? { type: 'object', properties: {} },
    }));
    return [ASK_TOOL, ...mapped];
  }

  /** Dispatches one `tools/call` for `meta`. @param {SessionMeta} meta @param {string} name @param {Record<string, any>} args */
  async function callTool(meta, name, args) {
    if (name === 'ask') return callAsk(meta, args);
    const host = toolsFor(meta);
    if (!host.tools.some((t) => t.name === name)) return { text: `unknown tool: ${name}`, isError: true };
    return host.call(meta, name, args ?? {});
  }

  /**
   * Handles one HTTP request to `/mcp` on the loopback listener.
   * @param {Request} req @param {readonly string[]} names
   */
  async function handleRequest(req, names) {
    const verdict = checkMcpRequest({ headers: req.headers, names, verifyBearer });
    if (!verdict.ok) {
      return Response.json({ error: verdict.error }, { status: verdict.status, headers: { 'cache-control': 'no-store' } });
    }
    const { sessionId } = verdict;
    const mcpSessionId = mcpSessionIdOf(sessionId);
    const baseHeaders = { 'cache-control': 'no-store', 'mcp-session-id': mcpSessionId };

    if (req.method === 'GET') {
      return new Response(null, { status: 405, headers: { ...baseHeaders, allow: 'POST, DELETE' } });
    }
    if (req.method === 'DELETE') {
      return new Response(null, { status: 204, headers: baseHeaders });
    }
    if (req.method !== 'POST') {
      return new Response(null, { status: 405, headers: { ...baseHeaders, allow: 'POST, DELETE' } });
    }

    /** @type {any} */
    let body;
    try {
      body = await req.json();
    } catch {
      return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400, headers: baseHeaders });
    }

    // Notifications (no `id`) get 202 Accepted per MCP Streamable HTTP spec.
    if (body?.id === undefined) {
      return new Response(null, { status: 202, headers: baseHeaders });
    }

    const session = getHub().get(sessionId);
    const meta = session?.meta();
    if (!meta || (meta.status !== 'starting' && meta.status !== 'ready')) {
      return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'session is not running' } }, { status: 409, headers: baseHeaders });
    }
    // Live enforcement: if May lead was turned off for this harness, refuse.
    if (!settings.all().harnessMayLead?.[meta.harness]) {
      revokeHarness(meta.harness);
      return Response.json({ error: 'May lead is turned off for this harness' }, { status: 401, headers: { 'cache-control': 'no-store' } });
    }

    const { id, method, params = {} } = body;
    /** @param {unknown} result */
    const ok = (result) => Response.json({ jsonrpc: '2.0', id, result }, { headers: baseHeaders });
    /** @param {number} code @param {string} message */
    const fail = (code, message) => Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { headers: baseHeaders });

    switch (method) {
      case 'initialize': {
        const instructions = instructionsFor(meta);
        return ok({
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'cockpit', version },
          ...(instructions ? { instructions } : {}),
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: listTools(meta) });
      case 'tools/call': {
        const name = typeof params?.name === 'string' ? params.name : '';
        const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
        if (!name) return fail(-32602, 'tools/call requires name');
        try {
          const res = await callTool(meta, name, args);
          return ok({
            content: [{ type: 'text', text: res.text }],
            ...(res.isError ? { isError: true } : {}),
          });
        } catch (err) {
          return ok({
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          });
        }
      }
      default:
        return fail(-32601, `Method not found: ${String(method)}`);
    }
  }

  return {
    issue,
    revokeSession,
    revokeHarness,
    cancelAsk,
    answerAsk,
    verifyBearer,
    handleRequest,
    hasPendingAsk: (/** @type {string} */ sessionId) => pendingAsks.has(sessionId),
    activeTokenCount: () => tokens.size,
  };
}

/** @typedef {ReturnType<typeof createMcpServer>} McpServer */
