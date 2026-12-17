import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { OMP_CAPABILITIES } from '../src/acp/profile.js';
import { addNote, applyEvent, askAnswers, conversationName, createTranscript, needsLogin, seedConversation } from '../src/omp/transcript.js';
import { CONTINUE_DIRECTIVE, composeAsk, composeSideQuestion } from '../src/omp/message.js';
import { sentPrompts } from '../src/omp/prompt-history.js';
import { branchEntry, rewindPoint } from '../src/omp/rewind.js';
import { slimFrame, withoutSpent } from '../src/omp/event-log.js';
import { setModelRates, tallyCost } from '../src/omp/spend.js';
/** @import { SessionEvent } from '../daemon/wire.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

// Sanitized fixtures shaped like frames recorded from omp 18.10 in `--mode rpc-ui` with
// `set_event_filter { messageUpdates: 'delta' }`.

let seq = 0;
/** @param {Record<string, any>} frame @returns {SessionEvent} */
const frame = (frame) => ({ kind: 'frame', frame, seq: ++seq, at: 0, session: 's1' });
/** @param {Record<string, any>} command @returns {SessionEvent} */
const sent = (command) => ({ kind: 'sent', command, seq: ++seq, at: 0, session: 's1' });

/** @param {SessionEvent[]} events */
function run(events) {
  const state = createTranscript();
  for (const event of events) applyEvent(state, event);
  return state;
}

/** @param {Transcript} state */
const kinds = (state) => state.items.map((i) => i.kind);

const usage = (total = 0.25) => ({ input: 4, output: 4, cacheRead: 0, cacheWrite: 0, totalTokens: 8, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } });

/** @param {any[]} content @param {Record<string, any>} [extra] */
const assistant = (content, extra = {}) => ({ role: 'assistant', content, api: 'messages', provider: 'acme', model: 'model-1', usage: usage(), stopReason: 'stop', timestamp: 1, ...extra });

/** @param {Record<string, any>} event @param {string} id */
const update = (event, id) => frame({ type: 'message_update', assistantMessageEvent: event, message: { role: 'assistant' }, messageId: id });

/** @param {Transcript} state @param {string} key */
function assistantItem(state, key) {
  const item = state.items.find((i) => i.key === key);
  assert.ok(item && item.kind === 'assistant', `no assistant item ${key}`);
  return item;
}

describe('assistant streaming', () => {
  test('a pre-filled message_start followed by deltas shows the text once', () => {
    const state = run([
      frame({ type: 'message_start', message: assistant([{ type: 'text', text: 'pong' }]), messageId: 'm1' }),
      update({ type: 'text_start', contentIndex: 0 }, 'm1'),
      update({ type: 'text_delta', contentIndex: 0, delta: 'po' }, 'm1'),
      update({ type: 'text_delta', contentIndex: 0, delta: 'ng' }, 'm1'),
    ]);
    assert.deepEqual(assistantItem(state, 'msg:m1').blocks, [{ kind: 'text', text: 'pong' }]);
    assert.deepEqual(kinds(state), ['assistant']);
  });

  test('thinking and text blocks assemble at their content index', () => {
    const state = run([
      frame({ type: 'message_start', message: assistant([]), messageId: 'm1' }),
      update({ type: 'thinking_start', contentIndex: 0 }, 'm1'),
      update({ type: 'thinking_delta', contentIndex: 0, delta: 'hmm' }, 'm1'),
      update({ type: 'thinking_end', contentIndex: 0, content: 'hmm.' }, 'm1'),
      update({ type: 'text_start', contentIndex: 1 }, 'm1'),
      update({ type: 'text_delta', contentIndex: 1, delta: 'Hi' }, 'm1'),
    ]);
    assert.deepEqual(assistantItem(state, 'msg:m1').blocks, [
      { kind: 'thinking', text: 'hmm.', redacted: false },
      { kind: 'text', text: 'Hi' },
    ]);
  });

  test('message_end replaces content that drifted during streaming', () => {
    const state = run([
      frame({ type: 'message_start', message: assistant([]), messageId: 'm1' }),
      update({ type: 'text_start', contentIndex: 0 }, 'm1'),
      update({ type: 'text_delta', contentIndex: 0, delta: 'Hel' }, 'm1'),
      update({ type: 'text_delta', contentIndex: 0, delta: 'Hel' }, 'm1'), // duplicated delta
      frame({ type: 'message_end', message: assistant([{ type: 'text', text: 'Hello' }]), messageId: 'm1' }),
    ]);
    const item = assistantItem(state, 'msg:m1');
    assert.deepEqual(item.blocks, [{ kind: 'text', text: 'Hello' }]);
    assert.equal(item.ended, true);
    assert.equal(item.stopReason, 'stop');
  });

  test('cost sums assistant usage once per message, pricing tokens recorded at nothing once their rates arrive', () => {
    const m = assistant([{ type: 'text', text: 'a' }], {
      provider: 'openai-codex', model: 'gpt-6.3-astra',
      usage: { input: 1_000_000, output: 1_000_000, cacheRead: 5_000_000, cacheWrite: 1_000_000, totalTokens: 8_000_000, cost: usage(0).cost },
    });
    const state = run([
      frame({ type: 'message_start', message: m, messageId: 'm1' }),
      frame({ type: 'message_end', message: m, messageId: 'm1' }),
      frame({ type: 'message_end', message: assistant([], { model: m.model, usage: usage(0.25) }), messageId: 'm2' }),
    ]);
    assert.equal(tallyCost(state.cost), 0.25);
    setModelRates({ 'openai-codex/gpt-6.3-astra': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 } });
    try {
      assert.equal(tallyCost(state.cost), 60.25);
    } finally {
      setModelRates({});
    }
  });

  test('a provider error is kept on the message', () => {
    const state = run([
      frame({ type: 'message_end', message: assistant([], { stopReason: 'error', errorMessage: 'overloaded' }), messageId: 'm1' }),
    ]);
    assert.equal(assistantItem(state, 'msg:m1').errorMessage, 'overloaded');
  });
});

describe('tool cards', () => {
  const call = { type: 'toolCall', id: 'call_1', name: 'bash', arguments: { command: 'echo hi' }, intent: 'Running echo' };
  const lifecycle = () => [
    frame({ type: 'message_start', message: assistant([call], { stopReason: 'toolUse' }), messageId: 'm1' }),
    update({ type: 'toolcall_start', contentIndex: 0 }, 'm1'),
    update({ type: 'toolcall_delta', contentIndex: 0, delta: '{"command": "ech' }, 'm1'),
    update({ type: 'toolcall_end', contentIndex: 0, toolCall: call }, 'm1'),
    frame({ type: 'message_end', message: assistant([call], { stopReason: 'toolUse' }), messageId: 'm1' }),
    frame({ type: 'tool_execution_start', toolCallId: 'call_1', toolName: 'bash', args: { command: 'echo hi' }, intent: 'Running echo' }),
    frame({ type: 'tool_execution_update', toolCallId: 'call_1', toolName: 'bash', partialResult: { content: [{ type: 'text', text: 'h' }], details: {} } }),
  ];

  test('live output shows while the tool runs', () => {
    const state = run(lifecycle());
    const tool = state.tools.get('call_1');
    assert.equal(tool?.status, 'running');
    assert.equal(tool?.output, 'h');
    assert.equal(tool?.intent, 'Running echo');
  });

  test('the toolResult message folds into its card instead of rendering twice', () => {
    const state = run([
      ...lifecycle(),
      frame({ type: 'tool_execution_end', toolCallId: 'call_1', toolName: 'bash', result: { content: [{ type: 'text', text: 'hi\n' }], details: {} }, isError: false }),
      frame({ type: 'message_start', message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'bash', content: [{ type: 'text', text: 'hi\n' }], isError: false, timestamp: 2 }, messageId: 'm2' }),
      frame({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'bash', content: [{ type: 'text', text: 'hi\n' }], isError: false, timestamp: 2 }, messageId: 'm2' }),
    ]);
    assert.deepEqual(kinds(state), ['assistant']);
    const tool = state.tools.get('call_1');
    assert.equal(tool?.status, 'ok');
    assert.equal(tool?.result, 'hi\n');
    const block = assistantItem(state, 'msg:m1').blocks[0];
    assert.equal(block.kind === 'toolCall' && block.id, 'call_1');
  });

  test('a failing tool marks its card as an error', () => {
    const state = run([
      ...lifecycle(),
      frame({ type: 'tool_execution_end', toolCallId: 'call_1', toolName: 'bash', result: { content: [{ type: 'text', text: 'boom' }] }, isError: true }),
    ]);
    assert.equal(state.tools.get('call_1')?.status, 'error');
  });

  test('a tool run with no assistant message gets a card of its own', () => {
    const state = run([frame({ type: 'tool_execution_start', toolCallId: 'orphan', toolName: 'read', args: {} })]);
    assert.deepEqual(kinds(state), ['tool']);
  });

  test('a subagent a message revived ends with its revival’s job, which omp names apart from the agent', () => {
    // Shaped like omp 18.12's frames: a `task` spawning two subagents, a `wait` reporting the
    // first done, a message waking it, and its answer delivered as job `Alpha-2` of agent `Alpha`.
    /** @param {string} id @param {string} toolName @param {Record<string, any>} details */
    const result = (id, toolName, details) => {
      const message = { role: 'toolResult', toolCallId: id, toolName, content: [{ type: 'text', text: '' }], details, isError: false, timestamp: 2 };
      return frame({ type: 'message_end', message, messageId: `r_${id}` });
    };
    const progress = ['Alpha', 'Beta'].map((id, index) => ({ index, id, agent: 'task', status: 'pending' }));
    const delivery = { role: 'custom', customType: 'async-result', content: 'Background job Alpha-2 has completed.', display: true, timestamp: 3,
      details: { jobs: [{ jobId: 'Alpha-2', type: 'task', status: 'completed', agentId: 'Alpha', label: 'Alpha', durationMs: 1000 }] } };
    const state = run([
      result('spawn', 'task', { progress, async: { state: 'running', jobId: 'Alpha', type: 'task' } }),
      result('wait', 'wait', { jobs: [{ id: 'Alpha', type: 'task', status: 'completed', label: 'Alpha', agentUrlId: 'Alpha' }, { id: 'Beta', type: 'task', status: 'running', label: 'Beta', agentUrlId: 'Beta' }] }),
      result('ask', 'write', { message: { op: 'send', from: 'Main', to: 'Alpha', receipts: [{ to: 'Alpha', outcome: 'woken' }] } }),
    ]);
    assert.deepEqual([...state.jobs.keys()], ['Beta', 'Alpha']);
    applyEvent(state, frame({ type: 'message_end', message: delivery, messageId: 'd1' }));
    assert.deepEqual([...state.jobs.keys()], ['Beta']);
  });

  test('a message waking a peer, another conversation’s agent, is not a subagent at work', () => {
    // Shaped like omp 19.4's: `write agent://77838` to the agent of another omp, which it woke.
    const details = { message: { op: 'send', from: 'Main', to: '77838', receipts: [{ to: '77838', outcome: 'woken' }], toLabel: 'Searchers stalling on memory pressure' } };
    const message = { role: 'toolResult', toolCallId: 'ask', toolName: 'write', content: [{ type: 'text', text: 'Delivered to 77838.' }], details, isError: false, timestamp: 2 };
    const state = run([frame({ type: 'message_end', message, messageId: 'r_ask' })]);
    assert.deepEqual([...state.jobs.keys()], []);
  });

  test('a shell handed off keeps what its job printed, though omp numbers a conversation’s jobs from one again', () => {
    // Shaped like omp 19.4.0's journals: a `bash` backgrounded as `bg_1`, its output delivered once
    // it ended; then another `bg_1` (as 19.4.9 may name one again after a wake), which a `wait`
    // reports. Read from a journal, as asleep.
    /** @param {string} id */
    const started = (id) => ({ role: 'toolResult', toolCallId: id, toolName: 'bash', content: [{ type: 'text', text: '[backgrounded as bg_1]' }], details: { async: { state: 'running', jobId: 'bg_1', type: 'bash' } }, isError: false, timestamp: 2 });
    const delivery = { role: 'custom', customType: 'async-result', content: '<system-notice>\nBackground job bg_1 (make) has completed.\nbuilt\n</system-notice>', display: true, attribution: 'agent', timestamp: 3,
      details: { jobs: [{ jobId: 'bg_1', type: 'bash', status: 'completed', label: 'make', durationMs: 9 }] } };
    const waited = { role: 'toolResult', toolCallId: 'w', toolName: 'wait', content: [{ type: 'text', text: '## Completed (1)' }], isError: false, timestamp: 5,
      details: { op: 'wait', jobs: [{ id: 'bg_1', type: 'bash', status: 'failed', label: 'make test', resultText: '1 failed' }] } };
    const state = createTranscript();
    seedConversation(state, { messages: [started('a'), delivery, started('b'), waited], title: null, model: null, thinkingLevel: null });
    assert.deepEqual(state.tools.get('a')?.handoff, { job: 'bg_1', ended: 'completed', result: 'Background job bg_1 (make) has completed.\nbuilt' });
    assert.deepEqual(state.tools.get('b')?.handoff, { job: 'bg_1', ended: 'failed', result: '1 failed' });
  });

  test('a shell its agent cancelled from another shell ends with its job’s last progress', () => {
    // Shaped like omp 19.4's frames: `bash` backgrounded as `python3-watch-2`, then cancelled by
    // `cat /dev/null > proc://python3-watch-2/kill` in a later `bash`, whose result carries no
    // `proc` jobs, and no `async-result` follows. Only the job's last progress says it ended.
    const async = (/** @type {string} */ state) => ({ async: { state, jobId: 'python3-watch-2', type: 'bash' } });
    const handedOff = { role: 'toolResult', toolCallId: 'watch', toolName: 'bash', content: [{ type: 'text', text: '[backgrounded as python3-watch-2]' }], details: async('running'), isError: false, timestamp: 2 };
    const state = run([
      frame({ type: 'tool_execution_start', toolCallId: 'watch', toolName: 'bash', args: { command: 'python3 -u watch_cap.py' } }),
      frame({ type: 'message_end', message: handedOff, messageId: 'r_watch' }),
    ]);
    assert.deepEqual([...state.jobs.keys()], ['python3-watch-2']);
    applyEvent(state, frame({ type: 'tool_execution_update', toolCallId: 'watch', toolName: 'bash', partialResult: { content: [{ type: 'text', text: 'polling\n' }], details: async('running') } }));
    assert.deepEqual([...state.jobs.keys()], ['python3-watch-2']);
    applyEvent(state, frame({ type: 'tool_execution_update', toolCallId: 'watch', toolName: 'bash', partialResult: { content: [{ type: 'text', text: '[cancelled]\n' }], details: async('cancelled') } }));
    assert.deepEqual([...state.jobs.keys()], []);
    assert.deepEqual(state.tools.get('watch')?.handoff, { job: 'python3-watch-2', ended: 'cancelled', result: '[cancelled]\n' });
  });
});

describe('frames the pane does not know', () => {
  test('an unknown frame type becomes an unrecognised item with its raw JSON', () => {
    const state = run([frame({ type: 'telepathy_update', mood: 'calm' })]);
    assert.equal(state.items.length, 1);
    const item = state.items[0];
    assert.equal(item.kind, 'unrecognised');
    assert.ok(item.kind === 'unrecognised' && item.label === 'telepathy_update' && item.raw.includes('"mood": "calm"'));
  });

  test('an unknown message role, stream event and UI method are surfaced too', () => {
    const state = run([
      frame({ type: 'message_end', message: { role: 'oracle', content: 'x', timestamp: 5 }, messageId: 'm9' }),
      update({ type: 'hologram_delta', contentIndex: 0 }, 'm10'),
      frame({ type: 'extension_ui_request', id: 'u1', method: 'teleport' }),
    ]);
    const labels = state.items.filter((i) => i.kind === 'unrecognised').map((i) => i.kind === 'unrecognised' && i.label);
    assert.deepEqual(labels, ['message role oracle', 'message_update hologram_delta', 'ui teleport']);
  });

  test('garbled stdout is kept, never dropped', () => {
    const state = createTranscript();
    applyEvent(state, { kind: 'garbled', line: '{not json', error: 'Unexpected token', seq: 1, at: 0, session: 's1' });
    const item = state.items[0];
    assert.ok(item.kind === 'unrecognised' && item.raw.includes('{not json') && item.raw.includes('Unexpected token'));
  });

  test('known bookkeeping frames add nothing to the transcript', () => {
    const state = run([
      frame({ type: 'ready', protocolVersion: 1 }),
      frame({ type: 'turn_start' }),
      frame({ type: 'session_settled' }),
      frame({ type: 'advisor_cost_changed' }),
      frame({ type: 'extension_ui_request', id: 'w', method: 'setWidget', widgetKey: 'k' }),
    ]);
    assert.deepEqual(kinds(state), []);
  });
});

describe('notes', () => {
  test('notices, extension errors and stderr show as notes; stderr lines in a row share one', () => {
    const state = run([
      frame({ type: 'notice', level: 'warning', message: 'low disk', source: 'fs' }),
      frame({ type: 'extension_error', extensionPath: 'ext.ts', event: 'tool_call', error: 'bad' }),
      { kind: 'stderr', line: 'Decompression error: ZlibError', seq: 1, at: 0, session: 's1' },
      { kind: 'stderr', line: 'second', seq: 2, at: 0, session: 's1' },
    ]);
    assert.deepEqual(kinds(state), ['note', 'note', 'note']);
    const stderr = state.items[2];
    assert.ok(stderr.kind === 'note' && stderr.detail === 'Decompression error: ZlibError\nsecond');
  });

  test('an info notice is hidden as the messages omp does not display are; warnings and errors show', () => {
    const state = run([
      frame({ type: 'notice', level: 'info', message: 'xd://: github, linear', source: 'xdev' }),
      frame({ type: 'notice', level: 'warning', message: 'low disk', source: 'fs' }),
      frame({ type: 'notice', level: 'error', message: 'cannot save', source: 'session-persistence' }),
    ]);
    const notes = state.items.map((i) => i.kind === 'note' && { level: i.level, source: i.source, text: i.text, detail: i.detail, hidden: i.hidden });
    assert.deepEqual(notes, [
      { level: 'muted', source: 'xdev', text: '', detail: 'xd://: github, linear', hidden: true },
      { level: 'warning', source: 'fs', text: 'low disk', detail: null, hidden: false },
      { level: 'error', source: 'session-persistence', text: 'cannot save', detail: null, hidden: false },
    ]);
  });

  test('a message without a messageId shows once, whole, at its end', () => {
    const m = { role: 'custom', customType: 'mount-notice', content: 'tools changed', display: false, timestamp: 7 };
    const reply = assistant([{ type: 'text', text: 'Hello' }]);
    const state = run([
      frame({ type: 'message_start', message: m }),
      frame({ type: 'message_end', message: m }),
      frame({ type: 'message_start', message: assistant([]) }),
      frame({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'Hel' }, message: { role: 'assistant' } }),
      frame({ type: 'message_end', message: reply }),
    ]);
    assert.deepEqual(kinds(state), ['note', 'assistant']);
    const item = state.items[1];
    assert.ok(item.kind === 'assistant' && item.ended);
    assert.deepEqual(item.blocks, [{ kind: 'text', text: 'Hello' }]);
  });

  test('a failed command response and its prompt_result show one error', () => {
    const state = run([
      frame({ type: 'response', id: 'ac_4', command: 'prompt', success: false, error: 'no model' }),
      frame({ type: 'prompt_result', id: 'ac_4', agentInvoked: false, status: 'error', error: { message: 'no model', retryable: false }, sessionSettled: true }),
    ]);
    assert.equal(state.items.filter((i) => i.kind === 'note' && i.level === 'error').length, 1);
    assert.equal(state.lastError, 'no model');
  });

  test('a login under way is a note, from the command the daemon sent', () => {
    const state = run([sent({ type: 'login', providerId: 'anthropic', id: 'ac_7' })]);
    assert.ok(state.items[0].kind === 'note' && state.items[0].text === 'Logging in to anthropic…');
  });

  test('a compaction the daemon runs while idle is one line, running until omp answers, then sized by the next get_state', () => {
    const result = { summary: 'All of it, briefly.', firstKeptEntryId: 'e1', tokensBefore: 250_000 };
    const state = run([
      sent({ type: 'compact', id: 'ac_9' }),
      frame({ type: 'manual_compaction_start' }),
      frame({ type: 'manual_compaction_end', result, aborted: false }),
      frame({ type: 'response', id: 'ac_9', command: 'compact', success: true, data: result }),
      frame({ type: 'response', id: 'ac_10', command: 'get_state', success: true, data: { contextUsage: { tokens: 31_000, contextWindow: 1e6, percent: 3.1 } } }),
    ]);
    assert.deepEqual(
      state.items.map((i) => i.kind === 'compaction' && [i.cause, i.status, i.tokensBefore, i.tokensAfter, i.summary]),
      [['idle', 'done', 250_000, 31_000, 'All of it, briefly.']],
    );
    assert.equal(state.compacting, null);
  });

  test('omp compacting before it takes a prompt keeps the prompt shown, and in Up, until it adds it after the compaction', () => {
    const earlier = { role: 'user', content: [{ type: 'text', text: 'earlier question' }], attribution: 'user', timestamp: 1 };
    const prompt = { role: 'user', content: [{ type: 'text', text: 'huge question' }], attribution: 'user', timestamp: 2 };
    const state = run([
      frame({ type: 'response', id: 'ac_1', command: 'get_messages', success: true, data: { messages: [earlier, assistant([{ type: 'text', text: 'earlier answer' }])] } }),
      frame({ type: 'response', id: 'ac_2', command: 'get_state', success: true, data: { contextUsage: { tokens: 785_000, contextWindow: 1e6, percent: 78.5 } } }),
      sent({ type: 'prompt', message: 'huge question', id: 'ac_3' }),
      frame({ type: 'response', id: 'ac_3', command: 'prompt', success: true }),
      frame({ type: 'auto_compaction_start', reason: 'threshold', action: 'remote' }),
    ]);
    const line = state.items.at(-1);
    assert.ok(line?.kind === 'compaction' && line.status === 'running' && line.cause === 'limit' && line.tokensBefore === 785_000);
    assert.deepEqual(state.waiting.map((w) => w.text), ['huge question']);
    assert.deepEqual(sentPrompts(state.items, state.waiting), ['huge question', 'earlier question'], 'Up brings it back while omp holds it');

    applyEvent(state, frame({ type: 'auto_compaction_end', action: 'remote', result: { summary: 'S', firstKeptEntryId: 'e1', tokensBefore: 785_270 }, aborted: false, willRetry: false }));
    applyEvent(state, frame({ type: 'agent_start' }));
    applyEvent(state, frame({ type: 'message_start', message: prompt, messageId: 'msg-1' }));
    applyEvent(state, frame({ type: 'message_end', message: prompt, messageId: 'msg-1' }));
    assert.deepEqual(kinds(state), ['user', 'assistant', 'compaction', 'user'], 'everything said before the compaction stays, the prompt after it');
    assert.deepEqual(state.waiting, []);
    assert.deepEqual(sentPrompts(state.items, state.waiting), ['huge question', 'earlier question']);
  });

  test('a compaction omp retries another way after one fails stays one line, as does one read from a journal', () => {
    const state = run([
      frame({ type: 'auto_compaction_start', reason: 'overflow', action: 'snapcompact' }),
      frame({ type: 'auto_compaction_end', action: 'snapcompact', aborted: false, willRetry: false, errorMessage: 'too big; trying the next preferred compaction method.' }),
      frame({ type: 'auto_compaction_start', reason: 'overflow', action: 'remote' }),
      frame({ type: 'auto_compaction_end', action: 'remote', result: { summary: 'S', firstKeptEntryId: 'e1', tokensBefore: 9 }, aborted: false, willRetry: true }),
    ]);
    assert.deepEqual(state.items.map((i) => i.kind === 'compaction' && [i.cause, i.status, i.error]), [['overflow', 'done', null]]);
    const asleep = createTranscript();
    seedConversation(asleep, { messages: [{ role: 'compactionSummary', summary: 'S', tokensBefore: 9, tokensAfter: 3, timestamp: 1 }], title: null, model: null, thinkingLevel: null });
    assert.ok(asleep.items[0].kind === 'compaction' && asleep.items[0].status === 'done' && asleep.items[0].tokensAfter === 3);
  });

  test('the pane can add its own notes', () => {
    const state = createTranscript();
    addNote(state, 'error', 'daemon', 'unreachable');
    assert.ok(state.items[0].kind === 'note' && state.items[0].text === 'unreachable');
  });
});

describe('dialogs', () => {
  const confirm = { type: 'extension_ui_request', id: 'u1', method: 'confirm', title: 'Run?', message: 'rm -rf build' };

  test('a dialog disappears on cancel', () => {
    const state = run([frame(confirm), frame({ type: 'extension_ui_request', id: 'u2', method: 'cancel', targetId: 'u1' })]);
    assert.deepEqual(state.dialogs, []);
  });

  test('a dialog disappears once answered, and a repeated request does not duplicate it', () => {
    const state = run([frame(confirm), frame(confirm)]);
    assert.equal(state.dialogs.length, 1);
    applyEvent(state, sent({ type: 'extension_ui_response', id: 'u1', confirmed: true }));
    assert.deepEqual(state.dialogs, []);
  });

  test('ask answers have the exact rpc.md shape', () => {
    const questions = [
      { id: 'db', question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }], recommended: 1 },
      { id: 'features', question: 'Which features?', options: [{ label: 'Auth' }, { label: 'Billing' }, { label: 'Search' }], multi: true },
      { id: 'name', question: 'Name?', options: [{ label: 'a' }] },
    ];
    const answers = askAnswers(questions, {
      db: { selected: ['SQLite'], custom: '  DuckDB ' }, // single-select: free text wins over an option
      features: { selected: ['Auth', 'Search', 'Auth', 'Bogus'], custom: '' },
    });
    assert.deepEqual(answers, [
      { id: 'db', selectedOptions: [], customInput: 'DuckDB' },
      { id: 'features', selectedOptions: ['Auth', 'Search'] },
      { id: 'name', selectedOptions: [] },
    ]);
  });
});

describe('derived state', () => {
  test('streaming follows agent_start and a yielded agent_end', () => {
    const state = run([frame({ type: 'agent_start' })]);
    assert.equal(state.streaming, true);
    applyEvent(state, frame({ type: 'agent_end', messages: [], yielded: false }));
    assert.equal(state.streaming, true);
    applyEvent(state, frame({ type: 'agent_end', messages: [], yielded: true }));
    assert.equal(state.streaming, false);
  });

  test('omp’s nerd-font icons, which browsers draw as a box, are dropped from the session’s name and from command output', () => {
    const state = run([
      frame({ type: 'session_info_update', title: '\u{F056E} Fix the login flow', sessionId: 'x' }),
      frame({ type: 'command_output', text: 'Session renamed to \u{F056E} Fix the login flow.' }),
    ]);
    assert.equal(state.session.name, 'Fix the login flow');
    const output = state.items.at(-1);
    assert.equal(output?.kind === 'note' ? output.text : null, 'Session renamed to Fix the login flow.');
  });

  test('one line of command output is a quiet note; several lines are an answer shown open', () => {
    const state = run([
      frame({ type: 'command_output', text: 'Session renamed to Login fix.\n' }),
      frame({ type: 'command_output', text: 'Workspace directories:\n  /work (working directory)' }),
    ]);
    const [line, lines] = state.items.slice(-2).map((i) => (i.kind === 'note' ? [i.level, i.source, i.text, i.detail] : null));
    assert.deepEqual(line, ['muted', 'command', 'Session renamed to Login fix.', null]);
    assert.deepEqual(lines, ['info', 'command', '', 'Workspace directories:\n  /work (working directory)']);
  });

  test('a side question’s answer builds up beside the chat and never enters it', () => {
    const record = { id: 'b1', leafId: null, question: composeAsk('the parser', 'why?'), answer: '', status: 'running', createdAt: 1, updatedAt: 1 };
    const state = run([
      frame({ type: 'btw_record', record }),
      frame({ type: 'btw_delta', recordId: 'b1', delta: 'Because ' }),
      frame({ type: 'btw_delta', recordId: 'b1', delta: 'it was' }),
    ]);
    assert.deepEqual(state.sideAnswers.get('b1'), [{ answer: 'Because it was', status: 'running', error: null }]);
    applyEvent(state, frame({ type: 'btw_record', record: { ...record, answer: 'Because it was.', status: 'complete' } }));
    assert.deepEqual(state.sideAnswers.get('b1'), [{ answer: 'Because it was.', status: 'complete', error: null }]);
    assert.deepEqual(kinds(state), []);
  });

  test('a /btw question is an item of the transcript, its answer streaming in; one about a quote is not', () => {
    const record = { id: 'b2', leafId: null, question: composeSideQuestion('what does it return?'), answer: '', status: 'running', createdAt: 1, updatedAt: 1 };
    const state = run([frame({ type: 'btw_record', record }), frame({ type: 'btw_delta', recordId: 'b2', delta: 'A string' })]);
    const side = (/** @type {import('../src/omp/transcript.js').Transcript} */ s) => s.items.flatMap((i) => (i.kind === 'side' ? [[i.question, i.answer, i.status]] : []));
    assert.deepEqual(side(state), [['what does it return?', 'A string', 'running']]);
    applyEvent(state, frame({ type: 'btw_record', record: { ...record, answer: 'A string.', status: 'complete' } }));
    assert.deepEqual(side(state), [['what does it return?', 'A string.', 'complete']]);
  });

  test('a follow-up adds a turn to its topic, streams into it, and can fail or be cancelled', () => {
    const first = { id: 'b1', leafId: null, question: composeAsk('the parser', 'why?'), answer: 'Because.', status: 'complete', createdAt: 1, updatedAt: 1 };
    const turn = (/** @type {Record<string, unknown>} */ patch) => ({ question: 'and?', answer: '', status: 'running', createdAt: 2, updatedAt: 2, ...patch });
    const state = run([
      frame({ type: 'btw_record', record: first }),
      frame({ type: 'btw_record', record: { ...first, followUps: [turn({})] } }),
      frame({ type: 'btw_delta', recordId: 'b1', delta: 'Also ' }),
      frame({ type: 'btw_delta', recordId: 'b1', delta: 'this' }),
    ]);
    const done = { answer: 'Because.', status: 'complete', error: null };
    assert.deepEqual(state.sideAnswers.get('b1'), [done, { answer: 'Also this', status: 'running', error: null }]);

    const failed = turn({ answer: 'Also this', status: 'error', error: 'Provider error' });
    applyEvent(state, frame({ type: 'btw_record', record: { ...first, followUps: [failed] } }));
    assert.deepEqual(state.sideAnswers.get('b1'), [done, { answer: 'Also this', status: 'error', error: 'Provider error' }]);

    // Asked again after the failure, then cancelled before it answered.
    applyEvent(state, frame({ type: 'btw_record', record: { ...first, followUps: [failed, turn({ status: 'cancelled' })] } }));
    assert.deepEqual(state.sideAnswers.get('b1'), [
      done,
      { answer: 'Also this', status: 'error', error: 'Provider error' },
      { answer: '', status: 'cancelled', error: null },
    ]);
    assert.deepEqual(kinds(state), []);
  });

  test('queue, commands, status strip, editor text and login URL', () => {
    const state = run([
      frame({ type: 'queue_update', steering: ['use the parser'], followUp: [] }),
      frame({ type: 'available_commands_update', commands: [{ name: 'model', aliases: ['models'], description: 'Pick', source: 'builtin', input: { hint: '<id>' } }] }),
      frame({ type: 'extension_ui_request', id: 'a', method: 'setStatus', statusKey: 'git', statusText: 'main' }),
      frame({ type: 'extension_ui_request', id: 'b', method: 'setWidget', widgetKey: 'w', widgetLines: ['one'] }),
      frame({ type: 'extension_ui_request', id: 'c', method: 'set_editor_text', text: 'draft' }),
      frame({ type: 'extension_ui_request', id: 'd', method: 'open_url', url: 'https://example.com/auth', instructions: 'Sign in' }),
    ]);
    assert.deepEqual(state.queue, { steering: ['use the parser'], followUp: [] });
    assert.deepEqual(state.commands, [{ name: 'model', aliases: ['models'], description: 'Pick', hint: '<id>' }]);
    assert.deepEqual(state.statuses, { git: 'main' });
    assert.deepEqual(state.widgets, { w: ['one'] });
    assert.deepEqual(state.editorText, { seq: 1, text: 'draft' });
    assert.equal(state.openUrl?.url, 'https://example.com/auth');
    applyEvent(state, frame({ type: 'extension_ui_request', id: 'e', method: 'setWidget', widgetKey: 'w' }));
    assert.deepEqual(state.widgets, {});
  });

  test('get_state responses fill the toolbar info', () => {
    const state = run([
      frame({
        type: 'response',
        id: 'ac_5',
        command: 'get_state',
        success: true,
        data: {
          model: { provider: 'acme', id: 'model-1', name: 'Model One' },
          thinkingLevel: 'medium',
          contextUsage: { tokens: 10, contextWindow: 1000, percent: 1.5 },
          sessionFile: '/s/a.jsonl',
          sessionName: '\u{F056E} Fix the login flow',
        },
      }),
    ]);
    assert.deepEqual(state.session, {
      model: { provider: 'acme', id: 'model-1', name: 'Model One' },
      thinkingLevel: 'medium',
      contextPercent: 1.5,
      contextTokens: 10,
      name: 'Fix the login flow',
    });
  });
});

describe('bash and resume', () => {
  test('a `!cmd` run renders from the sent command and its response', () => {
    const state = run([
      sent({ type: 'bash', command: 'ls', id: 'ac_7' }),
      frame({ type: 'response', id: 'ac_7', command: 'bash', success: true, data: { output: 'a\nb\n', exitCode: 0, cancelled: false, truncated: false } }),
    ]);
    const item = state.items[0];
    assert.ok(item.kind === 'bash');
    assert.equal(item.status, 'ok');
    assert.equal(item.output, 'a\nb\n');
  });

  const history = [
    { role: 'user', content: [{ type: 'text', text: 'old question' }], timestamp: 1 },
    assistant([{ type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a' } }]),
    { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'file' }], isError: false, timestamp: 2 },
  ];
  /** @param {string | null} resume @returns {SessionEvent} */
  const session = (resume) => ({
    kind: 'session',
    meta: { id: 's1', cwd: '/w', resume, fork: null, sessionFile: resume, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 0, ompId: null, harness: 'omp', capabilities: OMP_CAPABILITIES },
    seq: ++seq,
    at: 0,
    session: 's1',
  });
  const messagesReply = (/** @type {string} */ id) => frame({ type: 'response', id, command: 'get_messages', success: true, data: { messages: history } });

  test('a resumed session is seeded from get_messages ahead of live notes', () => {
    const state = run([session('/s/old.jsonl'), frame({ type: 'notice', level: 'info', message: 'hello' }), messagesReply('ac_3')]);
    assert.deepEqual(kinds(state), ['user', 'assistant', 'note']);
    assert.equal(state.tools.get('c1')?.status, 'ok');
  });

  test('a reply aborted before it said anything leaves only the Aborted note, live or from a journal', () => {
    const aborted = (/** @type {string} */ errorMessage) => assistant([], { stopReason: 'aborted', errorMessage });
    const notes = (/** @type {Transcript} */ state) => state.items.map((i) => (i.kind === 'note' ? `${i.level} ${i.source}: ${i.text}` : i.kind));
    const live = run([
      frame({ type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'go' }] }, messageId: 'u1' }),
      frame({ type: 'message_start', message: assistant([]), messageId: 'a1' }),
      frame({ type: 'message_end', message: aborted('Interrupted by user'), messageId: 'a1' }),
      frame({ type: 'prompt_result', id: 'p1', status: 'aborted' }),
    ]);
    assert.deepEqual(notes(live), ['user', 'muted prompt: Aborted']);

    // As omp's journals keep them: stopped by the user, or ended with its process.
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'go' }], timestamp: 1 },
      aborted('Interrupted by user'),
      { role: 'user', content: [{ type: 'text', text: 'again' }], timestamp: 2 },
      aborted('Previous OMP process exited before completing the turn.'),
      { role: 'user', content: [{ type: 'text', text: 'think' }], timestamp: 3 },
      assistant([{ type: 'thinking', thinking: 'hmm' }], { stopReason: 'aborted', errorMessage: 'Request was aborted' }),
    ];
    const asleep = createTranscript();
    seedConversation(asleep, { messages, title: null, model: null, thinkingLevel: null });
    assert.deepEqual(notes(asleep), ['user', 'muted prompt: Aborted', 'user', 'muted prompt: Aborted', 'user', 'assistant']);
  });

  test('after a rewind, the history omp answers with replaces the transcript, cost kept', () => {
    const live = (/** @type {string} */ id, /** @type {any} */ message) => frame({ type: 'message_end', message, messageId: id });
    const state = run([
      session('/s/old.jsonl'),
      messagesReply('ac_3'),
      live('msg-1', { role: 'user', content: [{ type: 'text', text: 'new question' }] }),
      live('msg-2', assistant([{ type: 'text', text: 'new answer' }])),
      frame({ type: 'notice', level: 'info', message: 'hello' }),
    ]);
    const cost = tallyCost(state.cost);
    assert.equal(kinds(state).length, 5);
    // The daemon asks again after omp's `branch`; that answer is the conversation as it now stands.
    applyEvent(state, frame({ type: 'response', id: 'ac_9', command: 'branch', success: true, data: { text: 'new question', cancelled: false } }));
    applyEvent(state, messagesReply('ac_10'));
    assert.deepEqual(kinds(state), ['user', 'assistant']);
    assert.equal(state.items[0].kind === 'user' && state.items[0].text, 'old question');
    assert.equal(tallyCost(state.cost), cost, 'the rewound turns were paid for all the same, and once');
    assert.equal(state.rewinds, 1);
    // A second rewind's items get keys of their own, and a later answer seeds as before.
    applyEvent(state, frame({ type: 'response', id: 'ac_11', command: 'branch', success: true, data: { text: 'old question', cancelled: false } }));
    applyEvent(state, frame({ type: 'response', id: 'ac_12', command: 'get_messages', success: true, data: { messages: [] } }));
    assert.deepEqual(kinds(state), []);
    applyEvent(state, live('msg-3', { role: 'user', content: [{ type: 'text', text: 'again' }] }));
    assert.deepEqual(kinds(state), ['user']);
  });
});

describe('conversation name', () => {
  /** @param {string} text @param {string} [attribution] */
  const user = (text, attribution = 'user') => frame({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text }], attribution }, messageId: `u-${text}` });

  test('an untitled conversation is named by the user’s first prompt, on one line', () => {
    const state = run([user('steer here', 'agent'), user('fix the\nlogin bug'), user('and tests')]);
    assert.equal(conversationName(state), 'fix the login bug');
    assert.equal(conversationName(run([])), null);
  });

  test('omp’s title, once the user names the session, wins over the first prompt', () => {
    const state = run([user('fix the login bug'), frame({ type: 'session_info_update', title: 'Login fix', sessionId: 'x' })]);
    assert.equal(conversationName(state), 'Login fix');
  });
});

describe('a `.` sent: omp’s continue directive', () => {
  /** As omp has a prompt the pane sent: a user message, attributed to the user. @param {string} text @param {number} timestamp */
  const prompt = (text, timestamp) => ({ role: 'user', content: [{ type: 'text', text }], attribution: 'user', timestamp });
  const said = (/** @type {string} */ text) => assistant([{ type: 'text', text }]);
  const conversation = [prompt('fix the login bug', 1), said('Fixing it.'), prompt(CONTINUE_DIRECTIVE, 2), said('Carrying on.')];

  /** @param {Transcript} state */
  function assertNotAPrompt(state) {
    const directive = state.items.find((i) => i.kind === 'user' && i.text.trim() === CONTINUE_DIRECTIVE.trim());
    assert.ok(directive?.kind === 'user' && directive.continues && directive.byAgent, 'kept, flagged as the agent’s');
    assert.equal(conversationName(state), 'fix the login bug');
    assert.deepEqual(sentPrompts(state.items), ['fix the login bug'], 'Up never brings it back');
    assert.equal(rewindPoint(state.items, directive.key), null, 'no Rewind on it');
  }

  test('live, it is no prompt of the user’s: not the name, not in Up’s history, not a rewind point', () => {
    const live = run(conversation.flatMap((message, i) => [frame({ type: 'message_start', message, messageId: `msg-${i}` }), frame({ type: 'message_end', message, messageId: `msg-${i}` })]));
    assertNotAPrompt(live);
  });

  test('from the journal of an asleep conversation, the same', () => {
    const asleep = createTranscript();
    seedConversation(asleep, { messages: conversation, title: null, model: null, thinkingLevel: null });
    assertNotAPrompt(asleep);
  });

  test('a conversation that starts with one is named by the first prompt after it', () => {
    const state = createTranscript();
    seedConversation(state, { messages: [prompt(CONTINUE_DIRECTIVE, 1), said('Carrying on.'), prompt('and tests', 2)], title: null, model: null, thinkingLevel: null });
    assert.equal(conversationName(state), 'and tests');
  });

  test('rewinding to a prompt before it still finds omp’s entry, which counts it among the user messages', () => {
    const state = createTranscript();
    seedConversation(state, { messages: conversation, title: null, model: null, thinkingLevel: null });
    const first = state.items.find((i) => i.kind === 'user');
    const point = first && rewindPoint(state.items, first.key);
    assert.ok(point);
    const listed = [
      { entryId: 'e1', text: 'fix the login bug' },
      { entryId: 'e2', text: CONTINUE_DIRECTIVE },
    ];
    assert.equal(branchEntry(listed, point), 'e1');
  });
});

describe('needsLogin', () => {
  /** @param {Record<string, unknown>} frame @returns {SessionEvent} */
  const ev = (frame) => ({ kind: 'frame', frame, seq: 1, at: 1, session: 's1' });
  const state = (/** @type {string | null} */ provider, /** @type {Array<{ id: string, authenticated: boolean }> | null} */ providers) => {
    const t = createTranscript();
    if (providers) applyEvent(t, ev({ type: 'response', command: 'get_login_providers', success: true, data: { providers } }));
    applyEvent(t, ev({ type: 'response', command: 'get_state', success: true, data: provider ? { model: { provider, id: 'm', name: 'M' } } : {} }));
    return t;
  };

  test('without a model, or with one whose login provider is logged out', () => {
    assert.equal(needsLogin(state(null, null)), true);
    assert.equal(needsLogin(state('fake', [{ id: 'fake', authenticated: false }])), true);
  });

  test('not with a logged-in provider, a provider omp does not log in to (keys), or before omp said', () => {
    assert.equal(needsLogin(state('keyed', [{ id: 'keyed', authenticated: true }])), false);
    assert.equal(needsLogin(state('openrouter', [{ id: 'fake', authenticated: false }])), false);
    assert.equal(needsLogin(state('fake', null)), false);
  });
});

describe('the event log a window replays', () => {
  /** The log the daemon would keep of `events` (hub.js `emit`). @param {SessionEvent[]} events */
  function kept(events) {
    /** @type {SessionEvent[]} */
    let log = [];
    for (const event of events) {
      const slim = event.kind === 'frame' ? { ...event, frame: slimFrame(event.frame) } : event;
      log.push(slim);
      log = withoutSpent(log, slim);
    }
    return log;
  }
  /** What a window shows: the transcript's items (but for `rev`, which only counts redraws) and its tools' output. @param {Transcript} state */
  const shown = (state) => JSON.stringify([state.items.map(({ rev: _rev, ...item }) => item), [...state.tools.values()].map((t) => [t.id, t.status, t.output, t.result])]);

  test('a background subagent’s progress after its call ended keeps only the newest, and shows the same', () => {
    const progress = (/** @type {string} */ text) => frame({ type: 'tool_execution_update', toolCallId: 't1', toolName: 'task', partialResult: { content: [{ type: 'text', text }], details: { trace: 'x'.repeat(1000) } } });
    const events = [
      frame({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'task', args: { agent: 'scout' } }),
      frame({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'task', result: { content: [{ type: 'text', text: 'started' }], details: { async: { state: 'running', jobId: 'j1' } } } }),
      progress('one'),
      progress('one two'),
      progress('one two three'),
    ];
    const log = kept(events);
    assert.equal(log.filter((e) => e.kind === 'frame' && e.frame.type === 'tool_execution_update').length, 1);
    assert.equal(shown(run(log)), shown(run(events)));
  });

  test('messages lose what omp keeps for itself, and show the same', () => {
    const message = assistant([{ type: 'thinking', thinking: 'Hmm.', thinkingSignature: 'opaque' }, { type: 'text', text: 'Done.' }], { inputTransformations: [{ type: 'thinking_dropped', path: 'messages.0', reason: 'x' }], requestControls: { tools: {} } });
    const tool = { role: 'toolResult', toolCallId: 'c1', toolName: 'bash', content: [{ type: 'text', text: 'ok' }], details: { trace: { units: [] }, wallTimeMs: 3 }, isError: false, timestamp: 2 };
    const events = [frame({ type: 'response', command: 'get_messages', success: true, data: { messages: [message, tool] } }), frame({ type: 'message_end', message })];
    const log = kept(events);
    for (const field of ['inputTransformations', 'requestControls', 'thinkingSignature', 'trace']) assert.ok(!JSON.stringify(log).includes(field), field);
    assert.equal(shown(run(log)), shown(run(events)));
  });
});
