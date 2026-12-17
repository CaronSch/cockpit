import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createJournalStats } from '../daemon/stats-journals.js';
import { loadStats } from '../daemon/stats.js';
import { createModelHelper } from '../daemon/model-helper.js';
import { askAgent } from '../daemon/ask.js';
import { askRecap } from '../daemon/recaps.js';
import { scheduledText } from '../src/omp/scheduled-runs.js';
import { dayKey } from '../src/stats/derive.js';
import { CONTINUE_DIRECTIVE, researchPrompt } from '../src/omp/message.js';
import { onUnpricedModel, setModelRates } from '../src/omp/spend.js';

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
  assert.deepEqual(again.days[0].features, {
    sessions: { cost: 2, tokens: 4640 },
    subagents: { cost: 0.5, tokens: 1160 },
  });
});

test('daily spend keeps scheduled and research turns separate from sessions and their side calls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-stats-features-'));
  const root = join(dir, 'sessions');
  const project = join(root, 'work');
  const file = join(project, 'session.jsonl');
  const day = new Date(2026, 11, 1, 23, 59, 50).getTime();
  const side = (/** @type {string} */ purpose, /** @type {number} */ at, /** @type {number} */ cost) =>
    entry('model_usage', at, { purpose, provider: 'openai', model: 'side', usage: { input: 15, output: 5, cost: { total: cost } } });
  const scheduled = scheduledText({ id: '0a1b2c3d', quiet: true, when: 'set earlier, sent now', title: 'Check CI', prompt: 'Are the checks green?' });
  try {
    await mkdir(project, { recursive: true });
    const reader = createJournalStats({ roots: [root], stateDir: dir });
    await writeFile(file, header(day, null) + prompt(day + 1000, scheduled) + reply(day + 6000, 'toolUse', [{ name: 'bash' }]));
    assert.deepEqual((await reader.scan()).days[0].features, { scheduled: { cost: 0.5, tokens: 1160 } });
    await reader.save();
    await appendFile(file, [
      side('btw', day + 8000, 0.25),
      reply(day + 11_000, 'error'), // request started before midnight
      reply(day + 13_000, 'toolUse'), // retried without another user prompt
      prompt(day + 14_000, 'also read the build log'), // scheduled and interactive inputs now share context
      reply(day + 16_000, 'stop'),
      prompt(day + 17_000, researchPrompt('/research How did this change?') ?? ''),
      reply(day + 20_000, 'stop'),
      side('compaction:remote', day + 21_000, 0.125),
      side('future-omp-purpose', day + 22_000, 0),
      prompt(day + 23_000, 'review the output'),
      reply(day + 26_000, 'stop'),
    ].join(''));
    const { days } = await createJournalStats({ roots: [root], stateDir: dir }).scan();
    assert.deepEqual(days.map((d) => [d.day, d.features]), [
      [dayKey(day), { scheduled: { cost: 1, tokens: 2320 }, btw: { cost: 0.25, tokens: 20 } }],
      [dayKey(day + 20_000), { scheduled: { cost: 0.5, tokens: 1160 }, mixed: { cost: 0.5, tokens: 1160 }, research: { cost: 0.5, tokens: 1160 },
        compaction: { cost: 0.125, tokens: 20 }, unattributed: { cost: 0, tokens: 20 }, sessions: { cost: 0.5, tokens: 1160 } }],
    ]);
    for (const d of days) {
      assert.equal(Object.values(d.features).reduce((cost, spend) => cost + spend.cost, 0), d.cost);
      assert.equal(Object.values(d.models).reduce((cost, spend) => cost + spend.cost, 0), d.cost);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('spend omp recorded at nothing is priced at looked-up rates, once known, across cached journals; recorded costs stay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-stats-rates-'));
  const root = join(dir, 'sessions');
  const project = join(root, '-work-app');
  const options = { roots: [root], stateDir: join(dir, 'state') };
  /** @type {string[]} */
  const unpriced = [];
  onUnpricedModel((model) => unpriced.push(model));
  try {
    await mkdir(project, { recursive: true });
    const tokens = { input: 1_000_000, output: 1_000_000, cacheRead: 5_000_000, cacheWrite: 1_000_000 };
    await writeFile(join(project, 'conv.jsonl'), [
      header(T0, null),
      prompt(T0 + 1000, 'estimate this turn'),
      entry('message', T0 + 4000, { message: {
        role: 'assistant', content: [{ type: 'text', text: 'ok' }],
        provider: 'openai-codex', model: 'gpt-6.3-astra', timestamp: T0 + 2000,
        stopReason: 'stop', usage: { ...tokens, cost: { total: 0 } },
      } }),
    ].join(''));
    const reader = createJournalStats(options);
    assert.equal((await reader.scan()).totals.cost, 0);
    assert.deepEqual(unpriced, ['openai-codex/gpt-6.3-astra']);
    await reader.save();
    setModelRates({ 'openai-codex/gpt-6.3-astra': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 } });
    const stats = await createJournalStats(options).scan({
      [dayKey(T0)]: { recaps: { 'openai-codex/gpt-6.2-sol': { requests: 1, ...tokens, cost: 15 } } },
    });
    assert.equal(stats.scan.read, 0);
    assert.equal(stats.totals.cost, 75);
    assert.equal(stats.conversations[0]?.cost, 60);
    assert.deepEqual(stats.days[0]?.features, {
      sessions: { cost: 60, tokens: 8_000_000 },
      recaps: { cost: 15, tokens: 8_000_000 },
    });
  } finally {
    setModelRates({});
    onUnpricedModel(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('helper spend counts each model request once, including tool rounds and failed runs, across restarts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-stats-helpers-'));
  const file = join(dir, 'stats.json');
  const options = { file, roots: [], stateDir: dir };
  await writeFile(file, JSON.stringify({ version: 1, since: T0, counts: {}, days: {} })); // existing install
  let stats = await loadStats({ ...options, now: () => T0 });
  try {
    const fake = new URL('./fixtures/fake-omp.js', import.meta.url).pathname;
    const runHelper = createModelHelper(fake, stats.recordHelperUsage);
    const result = await askAgent('Find the index', { runHelper, history: { async list() { return []; } } });
    assert.equal(result.answer, 'Nothing in your conversations answers that.');
    await assert.rejects(askRecap('recap fails', { runHelper }), /529 overloaded/);
    await stats.close();
    const stored = await readFile(file, 'utf8');
    assert.doesNotMatch(stored, /Find the index|recap fails|Nothing in your conversations/);
    stats = await loadStats(options);
    const { helperSince, journals } = await stats.report();
    assert.equal(helperSince, T0);
    assert.ok(journals);
    assert.equal(journals.totals.helperRequests, 3);
    assert.deepEqual(journals.models.map(({ name, requests, cost }) => ({ name, requests, cost })), [{ name: 'anthropic/helper', requests: 3, cost: 0.003 }]);
    assert.deepEqual(Object.assign({}, ...journals.days.map((d) => d.features)), {
      'spotlight-ask': { cost: 0.002, tokens: 80 }, recaps: { cost: 0.001, tokens: 40 },
    });
    assert.equal(journals.conversations.length, 0);
  } finally {
    await stats.close();
    await rm(dir, { recursive: true, force: true });
  }
});
