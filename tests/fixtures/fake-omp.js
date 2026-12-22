#!/usr/bin/env bun
/** Scripted stand-in for `omp --mode rpc-ui`, for daemon and browser tests, answering prompts by keyword. */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { isContinueDirective } from '../../src/omp/message.js';

const WIDE_TABLE_REPLY = [
  '### Tips around ours',
  'Each block below put our bundle between two others; the neighbours tipped far less than we did.',
  '| Before us | After us | Next landed |',
  '|---|---|---|',
  '| `0xe67e5d0f9a3c41b2e8d7f6a5c4b3a2918f7e6d5c4b3a29180f7e6d5c4b3a2918` (idx 29) | idx 30 tipped **0.038 gwei**, against our **33.6** | idx 900 |',
  '| `0x3b1f00c2d9e8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2` (idx 12) | idx 13 tipped **0.041 gwei**, against our **28.0** | idx 412 |',
  '',
  '- The builder ordered by tip per gas, so a bundle tipping a thousand times more than its neighbours always lands first in the block, whatever the gas price of the transactions around it.',
  '  - Nested: `bundle_attempts.was_sent_to_the_auction_and_landed_in_the_same_block_as_its_backrun` stays false for every one of these rows, which rules out the auction path.',
  '  - Nested again: the lines here are long enough to wrap several times in a narrow pane.',
  '- Last point, also long enough that it has to wrap at the pane width rather than at the width of the table above it.',
].join('\n');

/** omp's own provider names; `key` signs in with an API key, `accounts` are those already signed in. */
const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic (Claude Pro/Max)', accounts: [{ credentialId: 1, label: 'ada@example.com' }, { credentialId: 2, label: 'ops@example.com' }] },
  { id: 'openai-codex', name: 'ChatGPT Plus/Pro (Codex Subscription)', accounts: [{ credentialId: 3, label: 'ada@example.com' }] },
  { id: 'google-gemini-cli', name: 'Sign in with Google (AI Ultra)' },
  { id: 'gemini', name: 'Gemini API key', key: true },
  { id: 'zai', name: 'Z.AI (GLM Coding Plan · API key)', key: true },
  { id: 'kimi-code-global', name: 'Kimi Code (Global)' },
  { id: 'moonshot', name: 'Moonshot (Kimi API)', key: true },
  { id: 'openrouter', name: 'OpenRouter', key: true },
  { id: 'github-copilot', name: 'GitHub Copilot' },
  { id: 'cursor', name: 'Cursor (Claude, GPT, etc.)' },
  { id: 'xai', name: 'xAI API', key: true },
  { id: 'fireworks', name: 'Fireworks', key: true },
  { id: 'deepseek', name: 'DeepSeek', key: true },
  { id: 'together', name: 'Together', key: true },
  { id: 'ollama', name: 'Ollama (Local OpenAI-compatible)', key: true },
  { id: 'mistral', name: 'Mistral', key: true },
  { id: 'perplexity', name: 'Perplexity (Pro/Max)' },
  { id: 'amazon-bedrock', name: 'Amazon Bedrock', key: true, accounts: [{ credentialId: 4, type: 'api_key', label: 'AWS access key' }] },
];
/** Each account's five-hour use by credential id, as `usage --json` reports it. @type {Record<number, number>} */
const FIVE_HOUR_USED = { 1: 0.42, 2: 0.93, 3: 0.12 };
/** omp's default reserve: an account this close to its limit is passed over while another has room. */
const RESERVE = 0.1;
const args = process.argv.slice(2);
if (args[0] === 'usage' && args.includes('--json')) {
  const hours = (/** @type {number} */ h) => Date.now() + h * 3_600_000;
  /** @param {string} label @param {string} windowId @param {number} usedFraction @param {number} resetsAt */
  const limit = (label, windowId, usedFraction, resetsAt) => ({ id: label, label, scope: { windowId }, amount: { usedFraction }, window: { resetsAt } });
  const report = (/** @type {string} */ provider, /** @type {object} */ metadata, /** @type {object[]} */ limits) => ({ provider, metadata, limits });
  console.log(
    JSON.stringify({
      reports: [
        report('anthropic', { credentialId: 1, email: 'ada@example.com', orgName: 'Example', subscriptionPlan: 'Max 20x' }, [limit('5-hour', '5h', FIVE_HOUR_USED[1], hours(2.3)), limit('Weekly', '7d', 0.68, hours(70))]),
        report('anthropic', { credentialId: 2, email: 'ops@example.com', orgName: 'Example', subscriptionPlan: 'Max 5x' }, [limit('5-hour', '5h', FIVE_HOUR_USED[2], hours(0.8)), limit('Weekly', '7d', 0.37, hours(110))]),
        report('openai-codex', { credentialId: 3, email: 'ada@example.com', planType: 'pro' }, [limit('5-hour', '5h', FIVE_HOUR_USED[3], hours(4.1)), limit('Weekly', '7d', 0.4, hours(96))]),
      ],
      accountsWithoutUsage: [],
    }),
  );
  process.exit(0);
}
if (args.includes('--version')) {
  console.log('omp/fake');
  process.exit(0);
}
const authFile = process.env.FAKE_OMP_AUTH;
const signedIn = () => (authFile ? (existsSync(authFile) ? readFileSync(authFile, 'utf8').split('\n').filter(Boolean) : []) : ['keyed']);
if (args[0] === 'models' && args.includes('--json')) {
  console.log(JSON.stringify({ models: signedIn().flatMap((provider) => [`${provider}-model`, `${provider}-small`].map((id) => ({ provider, kind: 'chat', id, selector: `${provider}/${id}`, name: id }))) }));
  process.exit(0);
}
if (args[0] === 'login') {
  const providers = PROVIDERS.filter((p) => p.id !== 'amazon-bedrock');
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  /** @param {string} question */
  const ask = async (question) => {
    process.stdout.write(question);
    return String((await lines.next()).value ?? '').trim();
  };
  /** @param {string} message @returns {never} */
  const failLogin = (message) => {
    process.stderr.write(`Login failed: ${message}\n`);
    process.exit(1);
  };
  let provider = providers.find((p) => p.id === args[1]);
  if (args[1] && !provider) failLogin(`Unknown OAuth provider '${args[1]}'. Run \`omp login\` to pick one.`);
  if (!provider) {
    process.stdout.write(`Select a provider:\n\n${providers.map((p, i) => `  ${i + 1}. ${p.name}\n`).join('')}\n`);
    const choice = await ask(`Enter number (1-${providers.length}): `);
    provider = providers[Number.parseInt(choice, 10) - 1] ?? failLogin(`Invalid selection: ${choice}`);
  }
  if (provider.key) {
    process.stdout.write(`\nOpen this URL in your browser:\nhttps://keys.fake.example/${provider.id}\nCopy your API key from the ${provider.name} console\n\n`);
    if (!(await ask(`Paste your ${provider.name} API key (sk-...): `))) failLogin('no API key');
    process.stdout.write('Validating API key...\n');
  } else {
    process.stdout.write(`\nOpen this URL in your browser:\nhttps://login.fake.example/${provider.id}\n\n`);
    if ((await ask('Paste the authorization code (or full redirect URL): ')) !== 'good') failLogin('invalid authorization code');
  }
  if (authFile) writeFileSync(authFile, `${[...new Set([...signedIn(), provider.id])].join('\n')}\n`);
  process.stdout.write(`\nLogged in to ${provider.name}\n`);
  process.exit(0);
}
if (args.includes('-p')) {
  /** @param {string} text @param {string} [stopReason] @param {number} [timestamp] */
  const print = (text, stopReason = 'stop', timestamp = Date.now()) => {
    if (args[args.indexOf('--mode') + 1] !== 'json') throw new Error('Expected JSON print mode');
    const message = { role: 'assistant', content: [{ type: 'text', text }], provider: 'anthropic', model: 'helper', timestamp, stopReason,
      usage: { input: 5, output: 2, cacheRead: 30, cacheWrite: 3, cost: { total: 0.001 } } };
    console.log(JSON.stringify({ type: 'message_end', message }));
    console.log(JSON.stringify({ type: 'turn_end', message, toolResults: [] }));
  };
  const turn = args.at(-1) ?? '';
  if (args[args.indexOf('--system-prompt') + 1]?.startsWith('You title a fork')) {
    const prompt = turn.split('First message in the fork:\n')[1] ?? '';
    if (prompt.includes('untitled')) process.exit(1);
    print(`"Forked: ${prompt.split('\n')[0]}".`);
    process.exit(0);
  }
  if (args[args.indexOf('--system-prompt') + 1]?.startsWith('You predict the next message')) {
    print('"Looks good, go ahead."');
    process.exit(0);
  }
  if (args[args.indexOf('--system-prompt') + 1]?.startsWith('You remind a developer')) {
    if (turn.includes('recap fails')) {
      print('first request before the error', 'toolUse');
      process.stderr.write('Error: 529 overloaded\n');
      process.exit(1);
    }
    const asked = [...turn.matchAll(/\[user, (?:first message|later)\]\n(.*)/g)].map((m) => m[1]);
    print(`Here is the recap:\n**Goal:** ${asked.at(-1)}\n- Approach: echo it back.\nNow: ${turn.includes('still working') ? 'working' : 'done'}.`);
    process.exit(0);
  }
  if (args[args.indexOf('--system-prompt') + 1]?.startsWith("You find things in the user's past conversations")) {
    const words = (/** @type {string} */ text) => new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []);
    const asked = words(turn);
    const scored = readFileSync('index.tsv', 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t'))
      .map((cols) => ({ cols, score: [...words(`${cols[1]} ${cols[4]}`)].filter((w) => asked.has(w)).length }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0]?.score ? scored[0].cols : null;
    const at = Date.now();
    print('Searching the index', 'toolUse', at);
    print(best ? `It was in **${best[1] || best[4]}**, last active ${best[3]}.\n\nCONVERSATION: ${best[0]}` : 'Nothing in your conversations answers that.', 'stop', at);
    process.exit(0);
  }
  if (turn.includes('reviewer fails')) {
    process.stderr.write('Warning: MCP server "x" failed to connect\nError: 529 overloaded\n');
    process.exit(1);
  }
  print(turn.includes('decide') ? '- Picked SQLite over Postgres, as nothing needs a server.\nKept the old API as an alias.' : 'NONE');
  process.exit(0);
}
/** @param {string} flag */
const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
/** The `auth.accountPolicies` of every `--config` overlay, as omp merges them. @type {Array<{ provider?: string, account?: { email?: string }, priority?: number }>} */
const accountPolicies = args.flatMap((arg, i) => {
  if (arg !== '--config') return [];
  try {
    const policies = /** @type {any} */ (Bun.YAML.parse(readFileSync(args[i + 1], 'utf8')))?.auth?.accountPolicies;
    return Array.isArray(policies) ? policies : [];
  } catch {
    return [];
  }
});
/**
 * The account a session lands on: the highest-priority policy's with room above the reserve, else the first with room.
 * @param {string} provider @param {Array<{ credentialId: number, label: string }>} accounts
 */
function sessionAccount(provider, accounts) {
  const roomy = accounts.filter((a) => 1 - (FIVE_HOUR_USED[a.credentialId] ?? 0) > RESERVE);
  const ranked = accountPolicies.filter((p) => p.provider === provider).toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  for (const policy of ranked) {
    const found = roomy.find((a) => a.label === policy.account?.email);
    if (found) return found;
  }
  return roomy[0] ?? accounts[0];
}
const resumed = option('--resume');
const forkedFrom = option('--fork');

/** macOS's `/tmp` is `/private/tmp`. @param {string} dir */
const real = (dir) => {
  try {
    return realpathSync(dir);
  } catch {
    return resolve(dir);
  }
};
const WRITABLE = [tmpdir(), '/tmp'].map(real);
// Resuming rewrites the journal without ids, so a real conversation would be destroyed: only temp folders.
const inTemp = (/** @type {string} */ file) => {
  const dir = real(dirname(file));
  return WRITABLE.some((temp) => dir === temp || dir.startsWith(temp + sep));
};
if (resumed && !inTemp(resumed)) {
  process.stderr.write(`fake omp: refusing to resume ${resumed}: it only writes journals in a temp folder (${WRITABLE.join(', ')})\n`);
  process.exit(1);
}
const appendedPrompt = option('--append-system-prompt');

/** @param {string} file */
function readJournal(file) {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    process.stderr.write(`Error: Session "${file}" not found.\n`);
    process.exit(1);
  }
}
/** @type {Record<string, any>[]} */
const source = resumed ? readJournal(resumed) : forkedFrom ? readJournal(forkedFrom) : [];
const sourceHeader = source.find((entry) => entry.type === 'session');

let sessionId = (resumed && sourceHeader?.id) || randomUUID();
let startedAt = (resumed && sourceHeader?.timestamp) || new Date().toISOString();
let sessionFile = resumed ?? join(tmpdir(), 'fake-omp-sessions', `${sessionId}.jsonl`);
const cwd = (resumed && sourceHeader?.cwd) || process.cwd();
let parentSession = forkedFrom ? (sourceHeader?.id ?? null) : null;

/** @type {Record<string, any>[]} */
const messages = source.filter((entry) => entry.type === 'message').map((entry) => entry.message);
/** Kept flat: with ids, the daemon would read the journal as a tree. @type {Array<{ at: number, entry: Record<string, any> }>} */
const compactions = source.flatMap(({ id: _id, parentId: _parent, ...entry }, i) => (entry.type === 'compaction' ? [{ at: source.slice(0, i).filter((e) => e.type === 'message').length, entry }] : []));
let compacted = compactions.at(-1)?.at ?? 0;
let contextUsage = { tokens: 120, contextWindow: 1000, percent: 12 };
let model = { provider: 'fake', id: 'fake-model', name: 'Fake Model' };
const sourceModel = source.findLast((entry) => entry.type === 'model_change')?.model?.match(/^([^/]+)\/(.+)$/);
if (sourceModel) model = { provider: sourceModel[1], id: sourceModel[2], name: sourceModel[2] };
let thinkingLevel = 'off';
let msgCounter = 0;
/** @type {string | null} */
let sessionName = source.find((entry) => entry.type === 'title')?.title || null;
/** @type {Map<string, (answer: Record<string, any>) => void>} */
const dialogs = new Map();

function persist() {
  if (!resumed && !parentSession && !messages.some((m) => m.role === 'assistant')) return;
  const header = { type: 'session', version: 3, id: sessionId, timestamp: startedAt, cwd };
  /** @type {Record<string, any>[]} */
  const entries = messages.map((message) => ({ type: 'message', message }));
  for (const { at, entry } of compactions.toReversed()) entries.splice(at, 0, entry);
  const lines = [{ type: 'title', v: 1, title: sessionName ?? '' }, parentSession ? { ...header, parentSession } : header, ...entries];
  mkdirSync(dirname(sessionFile), { recursive: true });
  writeFileSync(sessionFile, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
}
if (!resumed) persist();

/** @param {Record<string, any>} frame */
const out = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
/** @param {string | undefined} id @param {string} command @param {unknown} [data] */
const ok = (id, command, data) => out({ id, type: 'response', command, success: true, ...(data === undefined ? {} : { data }) });
const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0.0125 } };
const longUsage = { input: 10, output: 5, cacheRead: 249_000, cacheWrite: 1000, totalTokens: 250_015, cttl: { ephemeral1h: 1000 }, cost: { total: 0.15 } };

/** @param {number} index */
const entryId = (index) => `e${index.toString(16).padStart(8, '0')}`;

/** @param {Record<string, any>} message */
function record(message) {
  const messageId = `msg-${++msgCounter}`;
  messages.push(message);
  persist();
  return messageId;
}

/** @param {string} text @param {string | null} [thinking] @param {{ stopReason: string, errorMessage?: string }} [ending] @param {Record<string, any>} [used] */
function streamAssistant(text, thinking = null, ending = { stopReason: 'stop' }, used = usage) {
  /** @type {Array<{ type: 'thinking', thinking: string } | { type: 'text', text: string }>} */
  const content = [...(thinking === null ? [] : [{ type: /** @type {const} */ ('thinking'), thinking }]), { type: /** @type {const} */ ('text'), text }];
  const final = { role: 'assistant', content, provider: model.provider, model: model.id, usage: used, ...ending, timestamp: Date.now() };
  const messageId = record(final);
  const pieces = (/** @type {string} */ body) => body.match(/.{1,6}/gs) ?? [];
  const bodyOf = (/** @type {(typeof content)[number]} */ block) => (block.type === 'thinking' ? block.thinking : block.text);
  // omp sends message_start once the first piece has streamed, holding that piece alone.
  const opening = { ...content[0], [content[0].type]: pieces(bodyOf(content[0]))[0] ?? '' };
  out({ type: 'message_start', message: { role: 'assistant', content: [opening], provider: model.provider, model: model.id, usage: used, stopReason: 'stop', timestamp: final.timestamp }, messageId });
  /** @param {Record<string, any>} event */
  const update = (event) => out({ type: 'message_update', assistantMessageEvent: event, message: { role: 'assistant' }, messageId });
  content.forEach((block, contentIndex) => {
    // Under the daemon's `delta` filter, a block's start carries it empty, its end its other fields.
    update({ type: `${block.type}_start`, contentIndex, block: { ...block, [block.type]: '' } });
    for (const delta of pieces(bodyOf(block))) update({ type: `${block.type}_delta`, contentIndex, delta });
    update({ type: `${block.type}_end`, contentIndex, content: bodyOf(block), block: { type: block.type } });
  });
  out({ type: 'message_end', message: final, messageId });
}

let toolCalls = 0;
/** @type {Record<string, any>[]} */
let todoPhases = [];

/** @param {string} name @param {Record<string, any>} args @param {string} intent */
function startTool(name, args, intent) {
  const toolCallId = `tool-${++toolCalls}`;
  const call = { type: 'toolCall', id: toolCallId, name, arguments: args, intent };
  const assistant = { role: 'assistant', content: [call], provider: model.provider, model: model.id, usage, stopReason: 'toolUse', timestamp: Date.now() };
  const messageId = record(assistant);
  const opened = { type: 'toolCall', id: toolCallId, name, arguments: {} };
  out({ type: 'message_start', message: { ...assistant, content: [opened], stopReason: 'stop' }, messageId });
  /** @param {Record<string, any>} event */
  const update = (event) => out({ type: 'message_update', assistantMessageEvent: { ...event, contentIndex: 0 }, message: { role: 'assistant' }, messageId });
  update({ type: 'toolcall_start', block: opened });
  update({ type: 'toolcall_delta', delta: JSON.stringify(args) });
  update({ type: 'toolcall_end', toolCall: call });
  out({ type: 'message_end', message: assistant, messageId });
  out({ type: 'tool_execution_start', toolCallId, toolName: name, args, intent: call.intent });
  return toolCallId;
}

/** @param {string} toolCallId @param {string} name @param {Record<string, any>} result @param {boolean} isError */
function endTool(toolCallId, name, result, isError) {
  out({ type: 'tool_execution_end', toolCallId, toolName: name, result, isError });
  const toolResult = { role: 'toolResult', toolCallId, toolName: name, content: result.content, details: result.details, isError, timestamp: Date.now() };
  const resultId = record(toolResult);
  out({ type: 'message_start', message: toolResult, messageId: resultId });
  out({ type: 'message_end', message: toolResult, messageId: resultId });
}

/** @param {string} name @param {Record<string, any>} args @param {string} intent @param {Record<string, any>} result */
function runTool(name, args, intent, result) {
  const toolCallId = startTool(name, args, intent);
  out({ type: 'tool_execution_update', toolCallId, toolName: name, args, partialResult: result });
  endTool(toolCallId, name, result, false);
}

/** @type {Map<string, Record<string, any>>} */
const hostTools = new Map();
/** @type {Map<string, (answer: Record<string, any>) => void>} */
const hostCalls = new Map();

/** @param {string} name @param {Record<string, any>} args @returns {Promise<string>} */
async function hostToolCall(name, args) {
  const toolCallId = startTool(name, args, `Using ${name}`);
  /** @type {Record<string, any>} */
  let answer = { result: { content: [{ type: 'text', text: `Tool ${name} not found` }] }, isError: true };
  if (hostTools.has(name)) {
    const id = `host-${toolCallId}`;
    out({ type: 'host_tool_call', id, toolCallId, toolName: name, arguments: args });
    answer = await new Promise((resolve) => hostCalls.set(id, resolve));
  }
  endTool(toolCallId, name, answer.result, answer.isError === true);
  return answer.result.content.map((/** @type {any} */ c) => c.text).join('\n');
}

const toolCall = () => runTool('bash', { command: 'echo hi' }, 'Running echo', { content: [{ type: 'text', text: 'hi\n' }], details: {} });

async function countdownCall() {
  const args = { command: 'for i in 5 4 3 2 1 0; do echo "T-$i"; sleep 0.5; done', cwd: process.cwd() };
  const toolCallId = startTool('bash', args, 'Counting down');
  let text = '';
  for (let i = 5; i >= 0; i--) {
    text += `T-${i}\n`;
    out({ type: 'tool_execution_update', toolCallId, toolName: 'bash', args, partialResult: { content: [{ type: 'text', text }], details: {} } });
    await Bun.sleep(500);
  }
  endTool(toolCallId, 'bash', { content: [{ type: 'text', text }], details: {} }, false);
}

function backgroundCall() {
  const result = { content: [{ type: 'text', text: '[backgrounded as deploy-1, deadline 900s total; result arrives as follow-up; never poll]' }], details: { async: { state: 'running', jobId: 'deploy-1', type: 'bash' }, timeoutSeconds: 900 } };
  runTool('bash', { command: './deploy.sh' }, 'Deploying', result);
  setTimeout(() => {
    const delivery = { role: 'custom', customType: 'async-result', content: 'deploy-1 completed', display: true, details: { jobs: [{ jobId: 'deploy-1', status: 'completed' }] }, timestamp: Date.now() };
    const deliveryId = record(delivery);
    out({ type: 'message_start', message: delivery, messageId: deliveryId });
    out({ type: 'message_end', message: delivery, messageId: deliveryId });
  }, 2000);
}

function spawnCall() {
  const progress = ['Alpha', 'Beta'].map((id, index) => ({ index, id, agent: 'task', status: 'pending' }));
  runTool('task', { tasks: [] }, 'Spawning two agents', { content: [{ type: 'text', text: 'Spawned 2 background agents using task.' }], details: { results: [], progress, async: { state: 'running', jobId: 'Alpha', type: 'task' } } });
}

function reviveCall() {
  const message = { op: 'send', from: 'Main', to: 'Alpha', receipts: [{ to: 'Alpha', outcome: 'revived' }] };
  runTool('write', { path: 'agent://Alpha', content: 'One more thing' }, 'Asking Alpha', { content: [{ type: 'text', text: 'Queued for Alpha (was parked; revived).' }], details: { message } });
}

function killCall() {
  const jobs = ['Alpha', 'Beta'].map((id) => ({ id, type: 'task', status: 'cancelled' }));
  runTool('write', { path: 'proc://all/kill', content: '' }, 'Cancelling agents', { content: [{ type: 'text', text: 'Cancelled.' }], details: { proc: { op: 'cancel', jobs } } });
}

function todoCall() {
  const tasks = [
    { content: 'Read the code', status: 'completed' },
    { content: 'Write the fix', status: 'in_progress' },
    { content: 'Run the tests', status: 'pending' },
  ];
  todoPhases = [{ name: 'Fix', tasks }];
  runTool('todo', { op: 'start', task: 'Write the fix' }, 'Writing the fix', { content: [{ type: 'text', text: 'Fix: 1/3 done' }], details: { op: 'start', phases: todoPhases } });
}

let dialogCount = 0;
/** @param {Record<string, any>} request @returns {Promise<Record<string, any>>} */
function dialog(request) {
  const id = `ui-${++dialogCount}`;
  out({ type: 'extension_ui_request', id, ...request });
  if (request.method === 'form') forms.add(id);
  return new Promise((resolve) => dialogs.set(id, resolve));
}
/** Open `form` dialogs: a message from the user closes them, as it closes omp's `ask`. */
const forms = new Set();

function abortedReply() {
  const aborted = { role: 'assistant', content: [], provider: model.provider, model: model.id, usage, stopReason: 'aborted', errorMessage: 'Interrupted by user', timestamp: Date.now() };
  const messageId = record(aborted);
  out({ type: 'message_start', message: aborted, messageId });
  out({ type: 'message_end', message: aborted, messageId });
}

const ASK_FORM =
  '<form><p>Sessions live in memory and are lost on restart. Two places keep them today:</p>' +
  '<ul><li>the API server, for signed-in users</li><li>the worker, for its jobs</li></ul>' +
  '<table><tr><th>Store</th><th>Needs</th></tr><tr><td>Postgres</td><td>the database we run</td></tr><tr><td>SQLite</td><td>one file</td></tr></table>' +
  '<fieldset><legend>Which database?</legend><label><input type="radio" name="database" value="Postgres" checked> Postgres</label><label><input type="radio" name="database" value="SQLite"> SQLite</label></fieldset>' +
  '<fieldset><legend>Which features?</legend><label><input type="checkbox" name="features" value="auth"> Auth</label><label><input type="checkbox" name="features" value="billing" checked> Billing</label></fieldset>' +
  '<label>Session lifetime (days) <input type="number" name="ttl_days" value="30" min="1"></label></form>';

/** @returns {Promise<{ answer: string } | { error: string } | null>} */
async function askTool() {
  const toolCallId = startTool('ask', { html: ASK_FORM }, 'Choosing a database');
  const reply = await dialog({ method: 'form', html: ASK_FORM });
  if (reply.interrupted) {
    endTool(toolCallId, 'ask', { content: [{ type: 'text', text: 'Ask interrupted by message' }], details: {} }, true);
    return { error: 'interrupted by your message' };
  }
  if (reply.cancelled) {
    endTool(toolCallId, 'ask', { content: [{ type: 'text', text: 'Ask tool was cancelled by the user' }], details: {} }, true);
    return null;
  }
  const data = reply.data;
  const error = formRefusal(data);
  if (error) {
    endTool(toolCallId, 'ask', { content: [{ type: 'text', text: error }], details: {} }, true);
    return { error };
  }
  const answer = String(data.database ?? '');
  const text = `User answers:\n${JSON.stringify(data, null, 2)}`;
  const named = answer === 'Postgres' || answer === 'SQLite' ? answer : `Other: ${answer}`;
  endTool(toolCallId, 'ask', { content: [{ type: 'text', text }], details: { answers: [{ name: 'database', question: 'Which database?', answer: named }] } }, false);
  return { answer };
}

/** @param {any} data */
function formRefusal(data) {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return 'Form dialog response must carry a data object';
  const unknown = Object.keys(data).find((name) => !['database', 'features', 'ttl_days'].includes(name));
  if (unknown) return `Form dialog data carries unknown field ${JSON.stringify(unknown)}`;
  if (data.database !== undefined && typeof data.database !== 'string') return 'Form field "database" must carry one string, not an array';
  if (data.features !== undefined && !Array.isArray(data.features)) return 'Form field "features" must carry an array of strings';
  return null;
}

// omp 19 announces pre-prompt compaction before the prompt shows.
async function compactFirst() {
  out({ type: 'auto_compaction_start', reason: 'threshold', action: 'remote' });
  await Bun.sleep(COMPACTION_MS);
  const summary = '## Goal\nCarry on with what the user asked, after a long conversation.\n\n## Progress\n- The user and the agent talked at length.';
  const result = { summary, shortSummary: 'Remote compaction', firstKeptEntryId: entryId(messages.length - 1), tokensBefore: 785_270, details: { readFiles: ['src/app.js'], modifiedFiles: [] } };
  compactions.push({ at: messages.length, entry: { type: 'compaction', timestamp: new Date().toISOString(), ...result, tokensAfter: 81_222, method: 'remote' } });
  compacted = messages.length;
  contextUsage = { tokens: 81_222, contextWindow: 1_000_000, percent: 8.1 };
  persist();
  out({ type: 'auto_compaction_end', action: 'remote', result, aborted: false, willRetry: false });
}

const COMPACTION_MS = 4000;

/** @type {{ stop: () => void } | null} */
let turn = null;
/** @type {Array<{ text: string, queue: 'steering' | 'followUp' }>} */
const held = [];
const sayQueue = () =>
  out({ type: 'queue_update', steering: held.filter((h) => h.queue === 'steering').map((h) => h.text), followUp: held.filter((h) => h.queue === 'followUp').map((h) => h.text), liveSteered: 0 });

/** Steering messages, handed to the agent as omp does once the tool calls in flight finish. */
function takeSteers() {
  const steers = held.filter((h) => h.queue === 'steering');
  if (!steers.length) return [];
  held.splice(0, held.length, ...held.filter((h) => h.queue !== 'steering'));
  sayQueue();
  return steers.map(({ text }) => {
    const user = { role: 'user', content: [{ type: 'text', text }], steering: true, attribution: 'user', timestamp: Date.now() };
    const messageId = record(user);
    out({ type: 'message_start', message: user, messageId });
    out({ type: 'message_end', message: user, messageId });
    return text;
  });
}

/** @param {string | undefined} id @param {string} text */
async function runTurn(id, text) {
  const stopped = Promise.withResolvers();
  turn = { stop: () => stopped.resolve(undefined) };
  await runPrompt(id, text, stopped.promise);
  turn = null;
  if (!held.length) return;
  const next = held.splice(0).map((h) => h.text).join('\n\n');
  sayQueue();
  void runTurn(undefined, next);
}

/** @param {Promise<unknown>} stopped */
async function lingerCall(stopped) {
  const args = { command: 'sleep 20', cwd: process.cwd() };
  const toolCallId = startTool('bash', args, 'Waiting a while');
  const early = await Promise.race([Bun.sleep(20_000).then(() => false), stopped.then(() => true)]);
  endTool(toolCallId, 'bash', { content: [{ type: 'text', text: early ? 'Interrupted' : 'done' }], details: {} }, early);
  return early;
}

/** @param {string | undefined} id @param {string} text @param {Promise<unknown>} stopped */
async function runPrompt(id, text, stopped) {
  if (/huge/.test(text)) await compactFirst();
  const firstMessage = messages.length;
  out({ type: 'agent_start' });
  out({ type: 'turn_start' });
  const user = { role: 'user', content: [{ type: 'text', text }], attribution: 'user', timestamp: Date.now() };
  const userId = record(user);
  out({ type: 'message_start', message: user, messageId: userId });
  out({ type: 'message_end', message: user, messageId: userId });
  if (isContinueDirective(text)) {
    streamAssistant('Carrying on where I left off.');
    return endTurn(id, firstMessage, 'completed');
  }
  if (/mystery/.test(text)) out({ type: 'mystery_frame', payload: 42 });
  if (/notice/.test(text)) {
    out({ type: 'notice', level: 'info', message: 'xd://: github (12 tools); linear (8 tools)', source: 'xdev' });
    out({ type: 'notice', level: 'warning', message: 'Memory retention failed', source: 'Hindsight' });
  }
  if (/garble/.test(text)) process.stdout.write('this line is not json\n');
  if (/prefill/.test(text)) out({ type: 'extension_ui_request', id: `ui-${Date.now()}-e`, method: 'set_editor_text', text: 'Prefilled by the agent' });
  if (/tool/.test(text)) toolCall();
  if (/countdown/.test(text)) await countdownCall();
  if (/todo/.test(text)) todoCall();
  if (/background/.test(text)) backgroundCall();
  if (/spawn/.test(text)) spawnCall();
  if (/revive/.test(text)) reviveCall();
  if (/kill/.test(text)) killCall();
  if (/linger/.test(text) && (await lingerCall(stopped))) {
    abortedReply();
    return endTurn(id, firstMessage, 'aborted');
  }
  if (/slow/.test(text)) {
    streamAssistant('Let me check first.', null, { stopReason: 'toolUse' });
    toolCall();
    await Bun.sleep(1500);
  }
  const hostTool = /^(schedule|plan|report_problem) (\{.*\})$/s.exec(text);
  if (hostTool) {
    streamAssistant(await hostToolCall(hostTool[1], JSON.parse(hostTool[2])));
  } else if (text.startsWith('say:')) {
    streamAssistant(text.slice('say:'.length).trim());
  } else if (/ask/.test(text)) {
    const asked = await askTool();
    if (asked === null) {
      abortedReply();
      return endTurn(id, firstMessage, 'aborted');
    }
    const steered = takeSteers();
    const heard = steered.length ? `\n\nAnd I read: ${steered.join(' / ')}` : '';
    streamAssistant('error' in asked ? `I could not read your answer: ${asked.error}.${heard}` : `You picked **${asked.answer}**.${heard}`);
  } else if (/approve/.test(text)) {
    const answer = await dialog({ method: 'confirm', title: 'Allow this command?', message: 'rm -rf build' });
    streamAssistant(answer.cancelled ? 'Approval cancelled.' : answer.confirmed ? 'Approved: going ahead.' : 'Denied: not running it.');
  } else if (/interrupt/.test(text) && /early/.test(text)) {
    abortedReply();
  } else if (/interrupt/.test(text)) {
    streamAssistant('I was about to', null, { stopReason: 'aborted', errorMessage: 'Interrupted by user' });
  } else if (/wide/.test(text) && /table/.test(text)) {
    streamAssistant(WIDE_TABLE_REPLY);
  } else if (/table/.test(text)) {
    streamAssistant('Here it is:\n| When | What happens | Code |\n|---|---|---|\n| Now | Stuff happened | `tracked.rs:67` |');
  } else if (/style/.test(text)) {
    streamAssistant(appendedPrompt?.includes('ADHD MODE ACTIVE') ? 'Writing in ADHD mode.' : 'Writing as usual.');
  } else {
    streamAssistant(`You said: **${text}**\n\n- one\n- two`, /think/.test(text) ? 'Weighing what to say.' : null, undefined, /long/.test(text) ? longUsage : usage);
  }
  endTurn(id, firstMessage, /interrupt/.test(text) ? 'aborted' : 'completed');
}

/** @param {string | undefined} id @param {number} firstMessage @param {'completed' | 'aborted'} status */
function endTurn(id, firstMessage, status) {
  out({ type: 'turn_end', message: messages.at(-1), toolResults: [] });
  out({ type: 'extension_ui_request', id: `ui-${Date.now()}-w`, method: 'setWidget', widgetKey: 'autoresearch' }); // omp clears it every turn
  out({ type: 'agent_end', messages: messages.slice(firstMessage), isTerminal: true, yielded: true });
  out({ type: 'prompt_result', id, agentInvoked: true, status, sessionSettled: true });
  out({ type: 'session_settled' });
}

// With no title omp generates one in the background, so the answer precedes the outcome.
/** @param {string | undefined} id @param {string} title */
function rename(id, title) {
  const apply = () => {
    const said = messages.filter((m) => m.role === 'user').map((m) => String(m.content?.[0]?.text ?? ''));
    const topic = said.find((text) => !/^\s*hi\s*$/i.test(text));
    const name = title || (topic ? `About ${topic.split(/\s+/).slice(0, 4).join(' ')}` : null);
    if (!name) return out({ type: 'command_output', text: 'Could not generate a session title. Use /rename <title> to set one.' });
    sessionName = name;
    persist();
    out({ type: 'session_info_update', title: name, sessionId });
    out({ type: 'command_output', text: `Session renamed to ${name}.` });
  };
  if (title) apply();
  ok(id, 'prompt', { agentInvoked: false });
  if (!title) setTimeout(apply, 50);
}

/** @type {Map<string, Record<string, any>>} */
const topics = new Map();
/** @type {{ record: Record<string, any>, timer?: ReturnType<typeof setTimeout> } | null} */
let sideQuestion = null;

/** @param {Record<string, any>} record @param {Record<string, any>} patch @returns {Record<string, any>} */
function patchLatestTurn(record, patch) {
  const followUps = record.followUps;
  return followUps?.length ? { ...record, followUps: [...followUps.slice(0, -1), { ...followUps.at(-1), ...patch }] } : { ...record, ...patch };
}

/** @param {string | undefined} id @param {string} question @param {string | undefined} recordId */
function btw(id, question, recordId) {
  const fail = (/** @type {string} */ error) => out({ id, type: 'response', command: 'btw', success: false, error });
  if (sideQuestion) return fail('A /btw question is still running; cancel it first');
  const previous = recordId === undefined ? undefined : topics.get(recordId);
  if (recordId !== undefined && !previous) return fail(`Unknown /btw topic: ${recordId}`);
  const now = Date.now();
  const turn = { question, answer: '', status: 'running', createdAt: now, updatedAt: now };
  /** @type {Record<string, any>} */
  const record = previous ? { ...previous, followUps: [...(previous.followUps ?? []), turn] } : { ...turn, id: `btw-${now}`, leafId: 'leaf-1' };
  const current = { record, timer: /** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined) };
  sideQuestion = current;
  topics.set(record.id, record);
  out({ type: 'btw_record', record });
  ok(id, 'btw', { record });
  const quoted = /^> (.*)$/m.exec(record.question)?.[1] ?? 'that';
  const answer = previous ? `More on **${quoted}**: it came up once.` : `**${quoted}** is what the conversation said.`;
  current.timer = setTimeout(() => {
    if (/fail/.test(question)) return finishSideQuestion({ status: 'error', error: 'Provider error: overloaded' });
    for (const delta of answer.match(/.{1,8}/gs) ?? []) {
      current.record = patchLatestTurn(current.record, { answer: (current.record.followUps?.at(-1) ?? current.record).answer + delta });
      out({ type: 'btw_delta', recordId: record.id, delta });
    }
    finishSideQuestion({ answer, status: 'complete' });
  }, /slow/.test(question) ? 1500 : 0);
}

/** @param {Record<string, any>} patch */
function finishSideQuestion(patch) {
  if (!sideQuestion) return;
  clearTimeout(sideQuestion.timer);
  const record = patchLatestTurn(sideQuestion.record, { ...patch, updatedAt: Date.now() });
  topics.set(record.id, record);
  out({ type: 'btw_record', record });
  sideQuestion = null;
}

if (/slow-start/.test(process.cwd())) await Bun.sleep(1500);
out({ type: 'ready', protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864, supportsBashExcludeFromContext: true });
out({ type: 'extension_ui_request', id: 'ui-start-w', method: 'setWidget', widgetKey: 'autoresearch' });
out({ type: 'advisor_cost_changed' });
out({
  type: 'available_commands_update',
  commands: [
    { name: 'model', aliases: ['models'], description: 'Show current model selection', source: 'builtin' },
    {
      name: 'compact',
      description: 'Compact the conversation',
      input: { hint: '[soft|remote|snapcompact] [focus]' },
      subcommands: [{ name: 'soft', description: 'Summarize locally with the active model (skip server compaction)', usage: '[focus]' }],
      source: 'builtin',
    },
    { name: 'rename', description: 'Rename the current session (omit title to generate)', input: { hint: '[title]' }, source: 'builtin' },
    { name: 'dirs', description: "List this session's workspace directories", source: 'builtin' },
  ],
});

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  if (!line.trim()) return;
  const cmd = JSON.parse(line);
  const { id, type } = cmd;
  switch (type) {
    case 'extension_ui_response':
      dialogs.get(cmd.id)?.(cmd);
      dialogs.delete(cmd.id);
      forms.delete(cmd.id);
      return;
    case 'set_host_tools':
      hostTools.clear();
      for (const tool of cmd.tools) hostTools.set(tool.name, tool);
      return ok(id, type, { toolNames: [...hostTools.keys()] });
    case 'host_tool_result':
      hostCalls.get(cmd.id)?.(cmd);
      hostCalls.delete(cmd.id);
      return;
    case 'negotiate_protocol':
      return ok(id, type, { protocolVersion: 2 });
    case 'set_event_filter':
      return ok(id, type, { events: cmd.events, messageUpdates: cmd.messageUpdates ?? 'full' });
    case 'set_ask_dialog':
      return ok(id, type, { enabled: cmd.enabled });
    case 'get_state':
      return ok(id, type, {
        model,
        thinkingLevel,
        isStreaming: false,
        isCompacting: false,
        steeringMode: 'one-at-a-time',
        followUpMode: 'one-at-a-time',
        interruptMode: 'immediate',
        sessionFile,
        sessionId,
        ...(sessionName ? { sessionName } : {}),
        ...(appendedPrompt ? { appendedPrompt } : {}), // fake-only
        browserEnv: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('PI_BROWSER_'))), // fake-only
        autoCompactionEnabled: true,
        queuedMessageCount: 0,
        hasPendingAsyncWork: false,
        isSettled: true,
        queuedMessages: { steering: [], followUp: [], liveSteered: 0 },
        messageCount: messages.length,
        contextUsage,
        goal: null,
        todoPhases,
      });
    case 'get_messages':
      return ok(id, type, { messages: messages.slice(compacted) });
    case 'get_branch_messages':
      return ok(id, type, {
        messages: messages.flatMap((m, i) => {
          const text = String(m.content?.[0]?.text ?? '');
          return m.role === 'user' ? [{ entryId: entryId(i), text: /drift/.test(text) ? `${text} (reworded elsewhere)` : text }] : [];
        }),
      });
    case 'branch': {
      const at = messages.findIndex((m, i) => m.role === 'user' && entryId(i) === cmd.entryId);
      if (at === -1) return out({ id, type: 'response', command: type, success: false, error: `Entry ${cmd.entryId} not found` });
      const text = String(messages[at].content?.[0]?.text ?? '');
      messages.splice(at);
      while ((compactions.at(-1)?.at ?? 0) > at) compactions.pop();
      compacted = compactions.at(-1)?.at ?? 0;
      parentSession = sessionFile;
      sessionId = randomUUID();
      startedAt = new Date().toISOString();
      sessionFile = join(dirname(sessionFile), `${startedAt.replace(/[:.]/g, '-')}_${sessionId}.jsonl`);
      persist();
      return ok(id, type, { text, cancelled: false });
    }
    case 'get_available_models':
      return ok(id, type, {
        models: [
          { provider: 'amazon-bedrock', id: 'anthropic.claude-opus-5-5', name: 'Claude Opus 5.5' },
          { provider: 'bedrock-mantle', id: 'openai.gpt-oss', name: 'GPT OSS 120B' },
          { provider: 'fake', id: 'fake-model', name: 'Fake Model' },
          { provider: 'fake', id: 'fake-large', name: 'Fake Large' },
          { provider: 'keyed', id: 'keyed-model', name: 'Keyed Model' },
          { provider: 'anthropic', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
          { provider: 'anthropic', id: 'claude-sonnet-5', name: 'Claude Sonnet 5 (latest)' },
          { provider: 'openai-codex', id: 'gpt-6-astra', name: 'GPT-6 Astra' },
          { provider: 'google', id: 'gemini-3-pro', name: 'Gemini 3 Pro' },
          { provider: 'deepseek', id: 'deepseek-v4', name: 'DeepSeek V4' },
          { provider: 'openrouter', id: 'x-ai/grok-5', name: 'xAI: Grok 5' },
        ],
      });
    case 'set_model':
      if (cmd.modelId === 'unavailable') return out({ id, type: 'response', command: type, success: false, error: 'Model not found' });
      model = { provider: cmd.provider, id: cmd.modelId, name: cmd.modelId };
      out({ type: 'model_changed' }); // no payload, emitted while the model is set
      return ok(id, type, model);
    case 'get_available_thinking_levels':
      return ok(id, type, { levels: ['off', 'low', 'medium', 'high', 'xhigh', 'max'] });
    case 'set_thinking_level':
      thinkingLevel = cmd.level;
      out({ type: 'thinking_level_changed', thinkingLevel });
      return ok(id, type);
    case 'get_login_providers':
      return ok(id, type, {
        providers: [
          { id: 'fake', name: 'Fake Provider', available: true, authenticated: false },
          { id: 'keyed', name: 'Keyed Provider', available: true, authenticated: true },
          ...PROVIDERS.map((p) => ({ id: p.id, name: p.name, available: true, authenticated: Boolean(p.accounts) })),
        ],
      });
    case 'get_logout_accounts': {
      const accounts = PROVIDERS.find((p) => p.id === cmd.providerId)?.accounts ?? [];
      const using = sessionAccount(cmd.providerId, accounts);
      return ok(id, type, { accounts: accounts.map((a) => ({ provider: cmd.providerId, type: 'oauth', ...a, active: a === using })) });
    }
    case 'bash': {
      // omp answers only when the command finishes.
      const result = { exitCode: 0, cancelled: false, workingDir: process.cwd(), output: 'hi\n', truncated: false, totalLines: 2, totalBytes: 3, outputLines: 2, outputBytes: 3 };
      return void setTimeout(() => ok(id, type, result), /sleep/.test(cmd.command) ? 600 : 0);
    }
    case 'abort':
      return ok(id, type);
    case 'btw':
      return btw(id, String(cmd.question ?? ''), cmd.recordId);
    case 'btw_cancel': {
      const cancelled = sideQuestion !== null && (cmd.recordId === undefined || sideQuestion.record.id === cmd.recordId);
      if (cancelled) finishSideQuestion({ status: 'cancelled' });
      return ok(id, type, { cancelled });
    }
    case 'compact': {
      const result = { summary: 'The user and the agent talked at length.', shortSummary: 'A long talk', firstKeptEntryId: entryId(messages.length - 1), tokensBefore: longUsage.totalTokens };
      out({ type: 'manual_compaction_start' });
      out({ type: 'manual_compaction_end', result, aborted: false });
      return ok(id, type, result);
    }
    case 'abort_and_restore_queue':
      held.length = 0;
      out({ type: 'queue_update', steering: [], followUp: [], liveSteered: 0 });
      return ok(id, type, { steering: [], followUp: [] });
    case 'abort_and_deliver_queue':
      if (!turn || !held.length) return ok(id, type, { aborted: false });
      turn.stop();
      return ok(id, type, { aborted: true });
    case 'remove_queued_message': {
      const at = held.findIndex((h) => h.text === String(cmd.message) && h.queue === cmd.queue);
      if (at !== -1) held.splice(at, 1);
      sayQueue();
      return ok(id, type, { removed: at !== -1 });
    }
    case 'promote_queued_message': {
      const found = held.find((h) => h.text === String(cmd.message) && h.queue === 'followUp');
      if (found) found.queue = 'steering';
      sayQueue();
      return ok(id, type, { promoted: Boolean(found) });
    }
    case 'prompt':
      if (/^\/rename(\s|$)/.test(cmd.message)) return rename(id, cmd.message.slice('/rename'.length).trim());
      if (cmd.message.trim() === '/dirs') {
        out({ type: 'command_output', text: `Workspace directories:\n  ${process.cwd()} (working directory)` });
        return ok(id, type, { agentInvoked: false });
      }
      ok(id, type);
      if (turn && cmd.streamingBehavior) {
        held.push({ text: cmd.message, queue: cmd.streamingBehavior === 'followUp' ? 'followUp' : 'steering' });
        // As omp's `ask` does: the user's message closes an open question, and its answers are lost.
        if (cmd.streamingBehavior !== 'followUp') {
          for (const dialogId of forms) {
            out({ type: 'extension_ui_request', id: `ui-cancel-${dialogId}`, method: 'cancel', targetId: dialogId });
            dialogs.get(dialogId)?.({ interrupted: true });
            dialogs.delete(dialogId);
          }
          forms.clear();
        }
        return sayQueue();
      }
      return void runTurn(id, cmd.message);
    default:
      return out({ id, type: 'response', command: type, success: false, error: `Unknown command: ${type}` });
  }
});
lines.on('close', () => process.exit(0));
