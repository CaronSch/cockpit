#!/usr/bin/env bun
/**
 * A scripted stand-in for `agy acp` (Google's Antigravity CLI), speaking ACP as agy 1.5.32 does,
 * for ACP session and agents tests. It knows thinking level (reset to `high` on new/resume),
 * model (unless FAKE_ACP_NO_MODELS=1), modes `default`/`accept-edits`/`plan` (reset to `default`
 * on new/resume, as agy 1.5.32 does), and `_meta.antigravity.systemPrompt.append`. A prompt
 * holding `ask` (or `ask-read`, `ask-exec`, `ask-outside`, `ask-noloc`, `ask-always-only`) asks a
 * permission first with resolved `toolCall.locations` and `rawInput`; one holding `plan` emits a
 * `plan` update; any other is echoed back in two chunks (to exercise whole-step journaling), with
 * the kinds of any attached blocks. With `--load-only` it offers `session/load` and not
 * `session/resume`, and a load replays a piece of the conversation first, as such agents do.
 */
import { join } from 'node:path';

const noModels = process.argv.includes('--no-models') || process.env.FAKE_ACP_NO_MODELS === '1';
const noTodo = process.argv.includes('--no-todo') || process.env.FAKE_ACP_NO_TODO === '1';
const loadOnly = process.argv.includes('--load-only');

const VALID_MODES = new Set(['default', 'accept-edits', 'plan']);

const settings = () => [
  ...(noModels
    ? []
    : [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-3-flash', name: 'Gemini 3 Flash' }] }]),
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: level, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
];
const modesState = () => ({
  currentModeId: mode,
  availableModes: [
    { id: 'default', name: 'Default', description: 'Ask before edits and commands, per your permission settings.' },
    { id: 'accept-edits', name: 'Accept edits', description: 'Approve file edits in the workspace without asking.' },
    { id: 'plan', name: 'Plan', description: 'Plan carefully before executing a task.' },
  ],
});

let level = 'high';
let model = 'gemini-4-neon';
let mode = 'default';
let asks = 0;
let lastResumeId = '';
let appendedPrompt = '';
let mcpConfig = /** @type {any} */ (null);
let sessionCwd = process.cwd();
/** The prompt under way: its request id, and what ends it. @type {{ id: number, end: (stopReason: string) => void } | null} */
let turn = null;
/** Permission requests waiting on the client, by id. @type {Map<string, (outcome: any) => void>} */
const waiting = new Map();

/** @param {Record<string, unknown>} message */
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
/** @param {string} sessionId @param {Record<string, unknown>} update */
const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });

/** @param {any} params */
function noteAppend(params) {
  const append = params?._meta?.antigravity?.systemPrompt?.append;
  appendedPrompt = typeof append === 'string' ? append : '';
}

/** @param {any} message */
async function handle(message) {
  const { id, method, params } = message;
  if (method === undefined) return waiting.get(String(id))?.(message.result?.outcome);
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            ...(loadOnly ? {} : { sessionCapabilities: { resume: {} } }),
            promptCapabilities: { image: true, embeddedContext: true },
            ...(noTodo ? { plan: false } : {}),
            _meta: { antigravity: { systemPrompt: { append: true }, turnUsage: true } },
          },
        },
      });
    case 'session/new':
      level = 'high';
      mode = 'default';
      if (typeof params?.cwd === 'string') sessionCwd = params.cwd;
      noteAppend(params);
      mcpConfig = Array.isArray(params?.mcpServers) ? params.mcpServers[0] ?? null : null;
      return send({ id, result: { sessionId: crypto.randomUUID(), configOptions: settings(), modes: modesState() } });
    case 'session/load':
    case 'session/resume':
      if (method === 'session/load') update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed' } });
      level = 'high';
      mode = 'default';
      if (typeof params?.cwd === 'string') sessionCwd = params.cwd;
      noteAppend(params);
      mcpConfig = Array.isArray(params?.mcpServers) ? params.mcpServers[0] ?? null : null;
      lastResumeId = String(params?.sessionId ?? '');
      return send({ id, result: { configOptions: settings(), modes: modesState() } });
    case 'session/set_config_option':
      if (params.configId === 'thought_level') level = params.value;
      if (params.configId === 'model') {
        if (params.value !== 'gemini-4-neon' && params.value !== 'gemini-3-flash') {
          return send({ id, error: { code: -32602, message: `unknown model: ${params.value}` } });
        }
        model = params.value;
      }
      return send({ id, result: { configOptions: settings() } });
    case 'session/set_mode':
      if (!VALID_MODES.has(params.modeId)) return send({ id, error: { code: -32602, message: `unknown mode: ${params.modeId}` } });
      mode = params.modeId;
      update(params.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: mode });
      return send({ id, result: {} });
    case 'session/cancel':
      return turn?.end('cancelled');
    case 'session/prompt': {
      const text = params.prompt.map((/** @type {any} */ b) => b.text).join('');
      const { promise, resolve } = Promise.withResolvers();
      turn = { id, end: resolve };
      if (text.includes('fail-turn')) {
        turn = null;
        return send({ id, error: { code: -32001, message: 'simulated turn failure' } });
      }
      const modeSwitch = /switch-mode:([a-z0-9-]+)/.exec(text);
      if (modeSwitch) {
        mode = modeSwitch[1];
        update(params.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: mode });
      }
      if (text.includes('ask')) {
        const asked = `${++asks}`;
        waiting.set(asked, (outcome) => {
          waiting.delete(asked);
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: `answered: ${outcome?.optionId ?? outcome?.outcome}` } });
          resolve('end_turn');
        });
        const isRead = text.includes('ask-read');
        const isExec = text.includes('ask-exec');
        const isOutside = text.includes('ask-outside');
        const noLoc = text.includes('ask-noloc');
        const alwaysOnly = text.includes('ask-always-only');
        const kind = isExec ? 'execute' : isRead ? 'read' : 'edit';
        const locPath = isOutside ? '/etc/hosts' : join(sessionCwd, 'notes.txt');
        const toolCall = {
          toolCallId: `call-${asks}`,
          title: isExec ? 'echo hi' : isOutside ? '/etc/hosts' : 'notes.txt',
          kind,
          status: 'pending',
          rawInput: isExec ? { command: 'echo hi' } : { path: locPath },
          ...(!isExec && !noLoc ? { locations: [{ path: locPath }] } : {}),
        };
        const options = alwaysOnly
          ? [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }]
          : [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
        send({ id: asked, method: 'session/request_permission', params: { sessionId: params.sessionId, toolCall, options } });
      } else {
        if (text.includes('plan')) {
          update(params.sessionId, {
            sessionUpdate: 'plan',
            entries: [
              { content: 'Read code', status: 'completed' },
              { content: 'Write fix', status: 'in_progress' },
            ],
          });
        }
        if (text.includes('slow-turn')) await Bun.sleep(150);
        const replyMatch = /reply-exact:([\s\S]+)$/.exec(text);
        if (replyMatch) {
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: replyMatch[1] } });
        } else {
          const with_ = params.prompt.filter((/** @type {any} */ b) => b.type !== 'text').map((/** @type {any} */ b) => b.type);
          const resources = params.prompt
            .filter((/** @type {any} */ b) => b.type === 'resource' && typeof b.resource?.text === 'string')
            .map((/** @type {any} */ b) => b.resource.text);
          const suffix =
            `${with_.length ? ` [${with_.join(', ')}]` : ''}` +
            `${resources.length ? ` (res:${resources.join('|')})` : ''}` +
            `${text.includes('resume-id') ? ` (resumed:${lastResumeId})` : ''}` +
            `${text.includes('show-append') ? ` (append:${appendedPrompt})` : ''}` +
            `${text.includes('show-mcp') ? ` (mcp:${mcpConfig ? `${mcpConfig.url}|${mcpConfig.headers?.[0]?.value ?? ''}` : 'none'})` : ''}` +
            `${text.includes('show-noproxy') ? ` (noproxy:${process.env.NO_PROXY ?? ''})` : ''}`;
          // Stream in two chunks to exercise whole-step journaling and event-log chunk spending.
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: 'echo: ' } });
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: `${text}${suffix}` } });
        }
        resolve('end_turn');
      }
      const stopReason = await promise;
      turn = null;
      return send({
        id,
        result: {
          stopReason,
          usage: { inputTokens: 1200, outputTokens: 45, cachedReadTokens: 800, cachedWriteTokens: 0, totalTokens: 2045 },
        },
      });
    }
    default:
      return send({ id, error: { code: -32601, message: `fake agy: no ${method}` } });
  }
}

let rest = '';
for await (const chunk of Bun.stdin.stream().pipeThrough(new TextDecoderStream())) {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop() ?? '';
  for (const line of lines) if (line.trim()) void handle(JSON.parse(line));
}
