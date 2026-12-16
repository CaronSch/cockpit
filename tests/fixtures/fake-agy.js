#!/usr/bin/env bun
/**
 * A scripted stand-in for `agy acp` (Google's Antigravity CLI), speaking ACP as agy 1.5.32 does,
 * for the agy session's tests (tests/agy-session.test.js). It knows one setting, the thinking
 * level, which a new or resumed conversation starts at `high`, as agy does. A prompt holding
 * `ask` asks a permission first and says which option it got; one holding `wait` runs until it
 * is cancelled; any other is echoed back, with the kinds of the blocks that came with its text.
 */
const settings = () => [
  { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: level, options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
];
let level = 'high';
let asks = 0;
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
      return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
    case 'session/new':
      return send({ id, result: { sessionId: crypto.randomUUID(), configOptions: settings() } });
    case 'session/resume':
      return send({ id, result: { configOptions: settings() } });
    case 'session/set_config_option':
      if (params.configId === 'thought_level') level = params.value;
      return send({ id, result: { configOptions: settings() } });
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
          update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: `answered: ${outcome?.optionId ?? outcome?.outcome}` } });
          resolve('end_turn');
        });
        const options = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
        send({ id: asked, method: 'session/request_permission', params: { sessionId: params.sessionId, toolCall: { toolCallId: 'call-1', title: 'notes.txt', kind: 'edit', status: 'pending' }, options } });
      } else if (!text.includes('wait')) {
        const with_ = params.prompt.filter((/** @type {any} */ b) => b.type !== 'text').map((/** @type {any} */ b) => b.type);
        update(params.sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: `echo: ${text}${with_.length ? ` [${with_.join(', ')}]` : ''}` } });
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
