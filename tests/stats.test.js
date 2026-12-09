import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJournalStats } from '../daemon/stats-journals.js';
import { CONTINUE_DIRECTIVE } from '../src/omp/message.js';

const T0 = Date.UTC(2026, 11, 1, 9);
let seq = 0;
/** One journal entry, as omp writes them: type, id, parent, time first. @param {string} type @param {number} at @param {Record<string, unknown>} rest */
const entry = (type, at, rest) => `${JSON.stringify({ type, id: `e${++seq}`, parentId: null, timestamp: new Date(at).toISOString(), ...rest })}\n`;
/** @param {number} at @param {string} text */
const prompt = (at, text) => entry('message', at, { message: { role: 'user', content: [{ type: 'text', text }], attribution: 'user', timestamp: at } });
/** @param {number} at @param {string} stop @param {Array<Record<string, unknown>>} [calls] */
const reply = (at, stop, calls = []) =>
  entry('message', at, {
    message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }, ...calls.map((c) => ({ type: 'toolCall', ...c }))], provider: 'anthropic', model: 'm', usage: { input: 10, output: 100, cacheRead: 1000, cacheWrite: 50, cost: { total: 0.5 } }, stopReason: stop, timestamp: at - 2000 },
  });
/** @param {number} at @param {boolean} failed */
const result = (at, failed) => entry('message', at, { message: { role: 'toolResult', toolCallId: 't', toolName: 'bash', content: [{ type: 'text', text: 'x'.repeat(2000) }], isError: failed, timestamp: at } });
/** @param {string} title */
const titleLine = (title) => `${JSON.stringify({ type: 'title', v: 1, title, pad: ' '.repeat(40 - title.length) })}\n`;
/** @param {number} at @param {string | null} parent */
const header = (at, parent) => entry('session', at, { version: 3, cwd: '/work/app', ...(parent ? { parentSession: parent } : {}) });

test('journals are summed as they grow, each entry once however many journals copy it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-stats-test-'));
  const root = join(dir, 'sessions');
  const stateDir = join(dir, 'state');
  const project = join(root, '-work-app');
  await mkdir(join(project, 'conv'), { recursive: true });
  const conversation = join(project, 'conv.jsonl');
  const work = [
    header(T0, null),
    prompt(T0 + 1000, 'fix the build please'),
    reply(T0 + 5000, 'toolUse', [{ name: 'bash' }, { name: 'task', arguments: { tasks: [{ agent: 'scout' }, {}] } }]),
    result(T0 + 6000, true),
    prompt(T0 + 7000, 'also the tests'), // while it worked: a steer
    reply(T0 + 9000, 'stop'),
    prompt(T0 + 60_000, CONTINUE_DIRECTIVE),
  ];
  await writeFile(conversation, titleLine('Build') + work.join(''));
  const subagent = header(T0 + 5500, conversation) + prompt(T0 + 5600, 'your assignment') + reply(T0 + 8000, 'stop');
  await writeFile(join(project, 'conv', 'Scout.jsonl'), subagent);
  const reader = createJournalStats({ roots: [root], stateDir });

  let { totals, tools, agents } = await reader.scan();
  assert.deepEqual(
    { prompts: totals.prompts, steers: totals.steers, continues: totals.continues, words: totals.words, requests: totals.requests, subagentRequests: totals.subagentRequests, toolErrors: totals.toolErrors, subagents: totals.subagents, turns: totals.turns, agentMs: totals.agentMs },
    { prompts: 1, steers: 1, continues: 1, words: 7, requests: 3, subagentRequests: 1, toolErrors: 1, subagents: 2, turns: 1, agentMs: 8000 },
  );
  assert.deepEqual(tools.find((t) => t.name === 'bash'), { name: 'bash', calls: 1, errors: 1 });
  assert.deepEqual(agents, [{ name: 'scout', count: 1 }, { name: 'task', count: 1 }]);

  // A line still being written waits for its end; then it counts once.
  const next = reply(T0 + 70_000, 'stop');
  await appendFile(conversation, next.slice(0, 40));
  assert.equal((await reader.scan()).totals.requests, 3);
  await appendFile(conversation, next.slice(40));
  ({ totals } = await reader.scan());
  assert.equal(totals.requests, 4);
  assert.equal(totals.turns, 2, 'the continue began a turn of its own');

  // A fork copies the conversation's entries and its subagent's journal whole: only what is new counts.
  const forkAt = T0 + 100_000;
  await mkdir(join(project, 'fork'));
  await writeFile(join(project, 'fork.jsonl'), titleLine('Build, forked') + header(forkAt, conversation) + work.slice(1).join('') + next + prompt(forkAt + 1000, 'try another way') + reply(forkAt + 3000, 'stop'));
  await writeFile(join(project, 'fork', 'Scout.jsonl'), subagent);
  ({ totals } = await reader.scan());
  assert.deepEqual({ prompts: totals.prompts, requests: totals.requests, subagentRequests: totals.subagentRequests, conversations: totals.conversations, branched: totals.branched, cost: totals.cost }, { prompts: 2, requests: 5, subagentRequests: 1, conversations: 2, branched: 1, cost: 2.5 });

  // A title rewritten in place is taken up; and what was read is kept for the next reader.
  const text = await readFile(conversation, 'utf8');
  await writeFile(conversation, titleLine('Green build') + text.slice(titleLine('Build').length));
  const titled = await reader.scan();
  assert.ok(titled.conversations.some((c) => c.title === 'Green build'));
  await reader.save();
  const again = await createJournalStats({ roots: [root], stateDir }).scan();
  assert.equal(again.scan.read, 0);
  assert.deepEqual(again.totals, titled.totals);
});
