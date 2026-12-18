#!/usr/bin/env bun
/**
 * A scripted stand-in for `agy acp` (Google's Antigravity CLI), speaking ACP as agy 1.5.32 does,
 * for the ACP session's tests (tests/acp-session.test.js). It knows thinking level (reset to
 * `high` on new/resume), model (unless FAKE_ACP_NO_MODELS=1), and modes `default`/`auto` (reset to
 * `default` on new/resume, as agy does). A prompt holding `ask` asks a permission first and says
 * which option it got; one holding `plan` emits a `plan` update; any other is echoed back in two
 * chunks (to exercise whole-step journaling), with the kinds of any attached blocks. With
 * `--load-only` it offers `session/load` and not `session/resume`, and a load replays a piece of
 * the conversation first, as such agents do.
 */
const noModels = process.argv.includes('--no-models') || process.env.FAKE_ACP_NO_MODELS === '1';
const noTodo = process.argv.includes('--no-todo') || process.env.FAKE_ACP_NO_TODO === '1';
const loadOnly = process.argv.includes('--load-only');

const settings = () => [
  ...(noModels
    ? []
    : [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-3-flash', name: 'Gemini 3 Flash' }] }]),
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: level, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
];
const modesState = () => ({
  currentModeId: mode,
  availableModes: [
    { id: 'default', name: 'Default', description: 'Asks before editing or running commands' },
    { id: 'auto', name: 'Auto', description: 'Acts without asking' },
  ],
});

let level = 'high';
let model = 'gemini-4-neon';
let mode = 'default';
let asks = 0;
let lastResumeId = '';
/** The prompt under way: its request id, and what ends it. @type {{ id: number, end: (stopReason: string) => void } | null} */
let turn = null;
/** Permission requests waiting on the client, by id. @type {Map<string, (outcome: any) => void>} */
const waiting = new Map();

/** @param {Record<string, unknown>} message */
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
/** @param {string} sessionId @param {Record<string, unknown>} update */
const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });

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
          agentCapabilities: { loadSession: true, ...(loadOnly ? {} : { sessionCapabilities: { resume: {} } }), ...(noTodo ? { plan: false } : {}) },
        },
      });
    case 'session/new':
      level = 'high';
      mode = 'default';
      return send({ id, result: { sessionId: crypto.randomUUID(), configOptions: settings(), modes: modesState() } });
    case 'session/load':
    case 'session/resume':
      if (method === 'session/load') update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed' } });
      level = 'high';
      mode = 'default';
      lastResumeId = String(params?.sessionId ?? '');
      return send({ id, result: { configOptions: settings(), modes: modesState() } });
    case 'session/set_config_option':
      if (params.configId === 'thought_level') level = params.value;
      if (params.configId === 'model') model = params.value;
      return send({ id, result: { configOptions: settings() } });
    case 'session/set_mode':
      if (params.modeId !== 'default' && params.modeId !== 'auto') return send({ id, error: { code: -32602, message: `unknown mode: ${params.modeId}` } });
      mode = params.modeId;
      update(params.sessionId, { sessionUpdate: 'current_mode_update', currentModeId: mode });
      return send({ id, result: {} });
    case 'session/cancel':
      return turn?.end('cancelled');
    case 'session/prompt': {
      const text = params.prompt.map((/** @type {any} */ b) => b.text).join('');
      const { promise, resolve } = Promise.withResolvers();
      turn = { id, end: resolve };
      if (text.includes('ask')) {
        const asked = `${++asks}`;
        waiting.set(asked, (outcome) => {
          waiting.delete(asked);
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: `answered: ${outcome?.optionId ?? outcome?.outcome}` } });
          resolve('end_turn');
        });
        const options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
        send({ id: asked, method: 'session/request_permission', params: { sessionId: params.sessionId, toolCall: { toolCallId: 'call-1', title: 'notes.txt', kind: 'edit', status: 'pending' }, options } });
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
        const with_ = params.prompt.filter((/** @type {any} */ b) => b.type !== 'text').map((/** @type {any} */ b) => b.type);
        const suffix = `${with_.length ? ` [${with_.join(', ')}]` : ''}${text.includes('resume-id') ? ` (resumed:${lastResumeId})` : ''}`;
        // Stream in two chunks to exercise whole-step journaling and event-log chunk spending.
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: 'echo: ' } });
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: `step-${id}`, content: { type: 'text', text: `${text}${suffix}` } });
        resolve('end_turn');
      }
      const stopReason = await promise;
      turn = null;
      return send({ id, result: { stopReason } });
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
