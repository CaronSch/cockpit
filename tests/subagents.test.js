import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSubagents, subagentOf } from '../daemon/subagents.js';
import { JournalRefused } from '../daemon/history.js';
import { asSent, childId, parentOf, subagentJournal } from '../src/omp/subagents.js';
import { runningWork } from '../src/omp/running-work.js';
import { appendMessages, createTranscript, startTool } from '../src/omp/transcript.js';

const T0 = Date.parse('2026-12-02T10:00:00.000Z');
/** @param {number} s */
const iso = (s) => new Date(T0 + s * 1000).toISOString();

const HEADER = { type: 'session', version: 3, id: 'sub-1', timestamp: iso(0), cwd: '/w' };
/** An assistant message calling tool `id`, its request having cost `cost`. @param {string} id @param {number} cost */
const calling = (id, cost) => ({
  type: 'message',
  message: { role: 'assistant', content: [{ type: 'toolCall', id, name: 'read', arguments: { path: id } }], stopReason: 'toolUse', usage: { input: 100, output: 20, cacheRead: 5000, cacheWrite: 30, cost: { total: cost } } },
});
/** @param {string} id */
const started = (id) => ({ type: 'custom', customType: 'tool_execution_start', data: { toolCallId: id, toolName: 'read', startedAt: iso(5), intent: `Reading ${id}` } });
/** @param {string} id */
const result = (id) => ({ type: 'message', message: { role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text: 'ok' }] } });
const exit = { type: 'custom', customType: 'session_exit', data: { reason: 'dispose', kind: 'normal', recordedAt: iso(60) } };

/**
 * A subagent's journal entries as omp writes them: the header, then each entry linked to the one
 * before, a second apart.
 * @param {Record<string, any>[]} entries
 */
function journal(entries) {
  /** @type {string | null} */
  let parentId = null;
  const linked = entries.map((e, i) => {
    const entry = { id: `e${i}`, parentId, timestamp: iso(i + 1), ...e };
    parentId = entry.id;
    return entry;
  });
  return [HEADER, ...linked];
}

/** Started on t1 (answered) and t2 (under way). */
const AT_WORK = [
  { type: 'session_init', agent: 'fable-reviewer' },
  { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Review X' }], attribution: 'agent' } },
  calling('t1', 0.01),
  started('t1'),
  result('t1'),
  calling('t2', 0.02),
  started('t2'),
];

describe('subagentOf', () => {
  test('one at work while its conversation is awake: the step it has not answered is under way', () => {
    const view = subagentOf('/s/p/c/Reviewer.jsonl', journal(AT_WORK), 0, true);
    assert.ok(view);
    assert.equal(view.subagent.status, 'running');
    assert.deepEqual(
      view.subagent.running.map((r) => r.toolCallId),
      ['t2'],
    );
    assert.equal(view.subagent.id, 'Reviewer');
    assert.equal(view.subagent.agent, 'fable-reviewer');
    assert.equal(view.subagent.endedAt, null);
    assert.equal(view.subagent.tools, 2);
    // What was sent, written to the cache and answered, per request; the cache read again is not work.
    assert.equal(view.subagent.tokens, 2 * (100 + 20 + 30));
    assert.ok(Math.abs(view.subagent.cost - 0.03) < 1e-9);
  });

  test('without its conversation awake and no end recorded, it was stopped: nothing is under way', () => {
    const view = subagentOf('/s/p/c/Reviewer.jsonl', journal(AT_WORK), 0, false);
    assert.equal(view?.subagent.status, 'stopped');
    assert.deepEqual(view?.subagent.running, []);
    assert.equal(view?.subagent.endedAt, Date.parse(iso(AT_WORK.length)));
  });

  test('a run ended in an answer is done, before omp disposes of it (it parks it)', () => {
    const answer = { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'counted' }], stopReason: 'stop' } };
    const entries = journal([...AT_WORK, result('t2'), answer]);
    const view = subagentOf('/s/p/c/Reviewer.jsonl', entries, 0, true);
    assert.equal(view?.subagent.status, 'done');
    assert.equal(view?.subagent.endedAt, Date.parse(/** @type {string} */ (entries.at(-1)?.timestamp)));
  });

  test('ended by omp, it is done, even while its conversation is awake', () => {
    const view = subagentOf('/s/p/c/Reviewer.jsonl', journal([...AT_WORK, result('t2'), exit]), 0, true);
    assert.equal(view?.subagent.status, 'done');
    assert.equal(view?.subagent.endedAt, Date.parse(iso(60)));
  });

  test('a message after its end set it going again', () => {
    const revived = { type: 'custom_message', customType: 'irc:incoming', content: 'more', display: true, details: { from: 'Main', message: 'one more thing' } };
    const view = subagentOf('/s/p/c/Reviewer.jsonl', journal([...AT_WORK, result('t2'), exit, revived]), 0, true);
    assert.equal(view?.subagent.status, 'running');
  });

  test('gives the messages from `from` on, and how many there are', () => {
    const all = subagentOf('/s/p/c/Reviewer.jsonl', journal(AT_WORK), 0, true);
    const rest = subagentOf('/s/p/c/Reviewer.jsonl', journal(AT_WORK), 2, true);
    assert.equal(all?.count, 4);
    assert.equal(rest?.count, 4);
    assert.equal(rest?.from, 2);
    assert.deepEqual(rest?.conversation.messages, all?.conversation.messages.slice(2));
  });

  test('a file without a session header is none', () => {
    assert.equal(subagentOf('/s/p/c/changes.jsonl', [{ type: 'change' }], 0, true), null);
  });
});

describe('createSubagents().journal', () => {
  const subagents = createSubagents({ isConversation: (j) => j === '/s/proj/conv.jsonl', isAwake: () => false });
  /** @param {unknown} file */
  const refused = (file) => assert.throws(() => subagents.journal(file), (err) => err instanceof JournalRefused && err.status === 400);

  test("takes a subagent's journal in a conversation's folder, at any depth", () => {
    assert.deepEqual(subagents.journal('/s/proj/conv/Reviewer.jsonl'), { file: '/s/proj/conv/Reviewer.jsonl', conversation: '/s/proj/conv.jsonl' });
    assert.deepEqual(subagents.journal('/s/proj/conv/Reviewer/Reviewer.Child.jsonl'), { file: '/s/proj/conv/Reviewer/Reviewer.Child.jsonl', conversation: '/s/proj/conv.jsonl' });
  });

  test('refuses the conversation itself, paths out of its folder, lock files and anything not a journal', () => {
    refused('/s/proj/conv.jsonl');
    refused('/s/proj/conv/../other/Reviewer.jsonl');
    refused('/s/proj/other/Reviewer.jsonl');
    refused('/s/proj/conv/.Reviewer.jsonl');
    refused('/s/proj/conv/Reviewer.md');
    refused('');
    refused(null);
  });
});

describe('createSubagents().watch', () => {
  /** Resolves once `ok()` holds, polling; fails after 3 s. @param {() => boolean} ok */
  const until = async (ok) => {
    for (const end = Date.now() + 3000; !ok(); await Bun.sleep(10)) if (Date.now() > end) throw new Error('timed out');
  };

  test('tells as the journal appears and as it grows, until it is stopped', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ac-subagents-'));
    try {
      const file = join(dir, 'Reviewer.jsonl');
      const subagents = createSubagents({ isConversation: () => true, isAwake: () => true, pollMs: 15 });
      let told = 0;
      const stop = subagents.watch(file, () => told++);
      await Bun.sleep(60);
      assert.equal(told, 0); // nothing there, nothing changed
      await writeFile(file, '{}\n');
      await until(() => told === 1);
      await appendFile(file, '{}\n');
      await until(() => told === 2);
      stop();
      await appendFile(file, '{}\n');
      await Bun.sleep(80);
      assert.equal(told, 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('subagent ids', () => {
  test("a subagent's journal is in its parent's folder, named by its id, as omp lays them out", () => {
    // As omp wrote them: `<conv>/EthRpcServices.jsonl`, and its own subagent's beside it in `<conv>/EthRpcServices/`.
    assert.equal(subagentJournal('/s/proj/conv.jsonl', 'EthRpcServices'), '/s/proj/conv/EthRpcServices.jsonl');
    assert.equal(subagentJournal('/s/proj/conv/EthRpcServices.jsonl', 'EthRpcServices.BscAuctionHub'), '/s/proj/conv/EthRpcServices/EthRpcServices.BscAuctionHub.jsonl');
  });

  test('its parent is the subagent whose id it extends, else the main agent', () => {
    assert.equal(parentOf('Reviewer'), 'Main');
    assert.equal(parentOf('EthRpcServices.BscAuctionHub'), 'EthRpcServices');
  });

  test("a subagent's own subagents are named after it; a job names them in full already", () => {
    assert.equal(childId(null, 'Reviewer'), 'Reviewer');
    assert.equal(childId('EthRpcServices', 'BscAuctionHub'), 'EthRpcServices.BscAuctionHub');
    assert.equal(childId('EthRpcServices', 'EthRpcServices.BscAuctionHub'), 'EthRpcServices.BscAuctionHub');
  });
});

describe('asSent', () => {
  test('a message another agent wrote shows as its prompt, from it', () => {
    const { message, from } = asSent({ role: 'custom', customType: 'irc:incoming', content: '<irc>…</irc>', details: { from: 'Main', message: 'Also check Y' }, timestamp: T0 }, 'Main');
    assert.equal(from, 'Main');
    assert.deepEqual(message, { role: 'user', content: 'Also check Y', attribution: 'agent', timestamp: T0 });
  });

  test('a prompt carrying an IRC message is that message, from its sender', () => {
    const text = '[Wait interrupted by message]\n<irc from="parent" agent="Orchestrator">\nRename the branch first.\n</irc>';
    const { message, from } = asSent({ role: 'user', content: text, attribution: 'agent' }, 'Main');
    assert.equal(from, 'Orchestrator');
    assert.equal(message.content, 'Rename the branch first.');
  });

  test("any other prompt an agent sent is its parent's; omp's own nudges are omp's", () => {
    assert.equal(asSent({ role: 'user', content: 'Complete assignment', attribution: 'agent' }, 'Lead').from, 'Lead');
    assert.equal(asSent({ role: 'user', content: 'Continue', synthetic: true }, 'Lead').from, 'omp');
  });

  test('nothing else is sent by an agent', () => {
    assert.equal(asSent({ role: 'user', content: 'hi' }, 'Main').from, null);
    assert.equal(asSent({ role: 'assistant', content: [] }, 'Main').from, null);
  });
});

describe('subagents a subagent runs', () => {
  test('are followed from its journal: started by a task result, ended by their async result', () => {
    const state = createTranscript();
    const call = { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'task', arguments: { tasks: [{ name: 'Child' }] } }], stopReason: 'toolUse', timestamp: T0 };
    const handedOff = { role: 'toolResult', toolCallId: 't1', toolName: 'task', content: [{ type: 'text', text: 'started' }], details: { async: { state: 'running', jobId: 'Lead.Child', type: 'task' } }, timestamp: T0 + 1000 };
    appendMessages(state, [call, handedOff], 0);
    assert.deepEqual(
      runningWork(state).map((w) => [w.agent, w.startedAt]),
      [['Lead.Child', T0 + 1000]],
    );
    const ended = { role: 'custom', customType: 'async-result', content: 'done', display: true, details: { jobs: [{ jobId: 'Lead.Child', type: 'task', status: 'completed' }] }, timestamp: T0 + 9000 };
    appendMessages(state, [ended], 2);
    assert.deepEqual(runningWork(state), []);
  });

  test('a task call waited on shows a chip for each subagent it runs', () => {
    const state = createTranscript();
    appendMessages(state, [{ role: 'assistant', content: [{ type: 'toolCall', id: 't1', name: 'task', arguments: { tasks: [{ name: 'A' }, { name: 'B' }] } }], stopReason: 'toolUse', timestamp: T0 }], 0);
    state.streaming = true;
    startTool(state, { toolCallId: 't1', toolName: 'task', intent: null, startedAt: T0 });
    assert.deepEqual(
      runningWork(state).map((w) => w.agent),
      ['A', 'B'],
    );
  });
});
