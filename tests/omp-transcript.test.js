import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { applyEvent, createTranscript } from '../src/omp/transcript.js';
import { briefEvent, slimFrame, withoutSpent } from '../src/omp/event-log.js';
import { answerNote } from '../src/omp/message.js';
/** @import { SessionEvent } from '../daemon/wire.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

// Fixtures shaped like omp 18.10 `--mode rpc-ui` frames with `set_event_filter { messageUpdates: 'delta' }`.

let seq = 0;
/** @param {Record<string, any>} frame @returns {SessionEvent} */
const frame = (frame) => ({ kind: 'frame', frame, seq: ++seq, at: 0, session: 's1' });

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
      update({ type: 'text_delta', contentIndex: 0, delta: 'Hel' }, 'm1'),
      frame({ type: 'message_end', message: assistant([{ type: 'text', text: 'Hello' }]), messageId: 'm1' }),
    ]);
    const item = assistantItem(state, 'msg:m1');
    assert.deepEqual(item.blocks, [{ kind: 'text', text: 'Hello' }]);
    assert.equal(item.ended, true);
    assert.equal(item.stopReason, 'stop');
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

describe('the event log a window replays', () => {
    /** @param {SessionEvent[]} events */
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
    /** @param {Transcript} state */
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

describe('what a phone is sent of a step', () => {
  const long = (/** @type {string} */ c) => c.repeat(5000);
  const output = (/** @type {string} */ text) => ({ content: [{ type: 'text', text }] });

  test('its start, marked cut, and never less than the phone already shows', () => {
    const state = createTranscript();
    const take = (/** @type {Record<string, any>} */ body) => applyEvent(state, briefEvent(frame(body)));
    const call = { type: 'toolCall', id: 'c1', name: 'edit', arguments: { input: `[src/a.js#1A2B]\n${long('x')}\n[src/b.js]\ny` } };
    const thought = { type: 'thinking', thinking: long('t') };
    take({ type: 'message_end', message: assistant([thought, call], { timestamp: 7 }), messageId: 'm1' });
    const run = state.tools.get('c1');
    assert.ok(run);
    assert.deepEqual(run.args, { input: '[src/a.js#1A2B]\n[src/b.js]' }, 'the files an edit names');
    const [block] = assistantItem(state, 'msg:m1').blocks;
    assert.ok(block.kind === 'thinking' && block.cut === '7:0' && block.text.length < 5000);
    take({ type: 'tool_stream_update', toolCallId: 'c1', toolName: 'edit', update: output(long('s')) });
    assert.ok(run.output.startsWith('ss') && run.output.length < 5000);

    take({ type: 'tool_execution_update', toolCallId: 'c1', toolName: 'edit', partialResult: output(long('o')) });
    assert.ok(run.cut > 0 && run.output.length < 5000);
    // The user opened the step, and the page read it whole.
    Object.assign(run, { output: long('o'), cut: 0 });
    take({ type: 'tool_execution_end', toolCallId: 'c1', toolName: 'edit', result: output(long('o') + 'end') });
    assert.ok(run.cut > 0);
    assert.equal(run.result, long('o'));
    take({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'c1', toolName: 'edit', ...output('failed'), isError: true, timestamp: 8 }, messageId: 'm2' });
    assert.equal(run.result, 'failed');
  });

  test('a thought that streamed whole stays so; one whose end came while the phone was away is still cut', () => {
    const thought = long('t');
    for (const heard of [5000, 200]) {
      const state = createTranscript();
      const take = (/** @type {SessionEvent} */ event) => applyEvent(state, briefEvent(event));
      take(frame({ type: 'message_start', message: assistant([]), messageId: 'm1' }));
      take(update({ type: 'thinking_delta', contentIndex: 0, delta: thought.slice(0, heard) }, 'm1'));
      take(frame({ type: 'message_end', message: assistant([{ type: 'thinking', thinking: thought }], { timestamp: 7 }), messageId: 'm1' }));
      assert.deepEqual(assistantItem(state, 'msg:m1').blocks, [{ kind: 'thinking', text: thought.slice(0, heard), redacted: false, ...(heard < 5000 ? { cut: '7:0' } : {}) }]);
    }
  });
});

describe('omp’s idle compaction marker', () => {
  /** @param {Record<string, number | string>} details @param {string} id */
  const marker = (details, id) => frame({ type: 'message_end', message: { role: 'custom', customType: 'idle-compaction-marker', content: '', display: true, details }, messageId: id });

  test('completes the compaction line its events left without a result, never adding a second', () => {
    const state = run([
      frame({ type: 'auto_compaction_start', reason: 'idle' }),
      frame({ type: 'auto_compaction_end', result: null }),
      marker({ method: 'summary', trigger: 'idle-timer', tokensBefore: 400_000, tokensFreed: 340_000 }, 'k1'),
    ]);
    const lines = state.items.filter((i) => i.kind === 'compaction');
    assert.equal(lines.length, 1);
    assert.deepEqual([lines[0].kind === 'compaction' && lines[0].status, lines[0].kind === 'compaction' && lines[0].cause], ['done', 'idle']);
    assert.deepEqual(lines[0].kind === 'compaction' && [lines[0].tokensBefore, lines[0].tokensAfter], [400_000, 60_000]);
    assert.equal(state.items.some((i) => i.kind === 'note'), false);
  });

  test('stands as its own line after anything else, named by its trigger', () => {
    const state = run([marker({ method: 'summary', trigger: 'cold-resume', tokensBefore: 300_000, tokensAfter: 50_000 }, 'k2')]);
    const line = state.items.at(-1);
    assert.deepEqual(line?.kind === 'compaction' && [line.cause, line.status, line.tokensBefore, line.tokensAfter], ['cold', 'done', 300_000, 50_000]);
  });
});

describe('an answer to the agent’s question', () => {
  /** @param {string} id @param {Record<string, any>} result @param {boolean} [isError] */
  const askResult = (id, result, isError = false) => [
    frame({ type: 'message_end', message: assistant([{ type: 'toolCall', id, name: 'ask', arguments: { html: '<form></form>' } }], { stopReason: 'toolUse' }), messageId: `a-${id}` }),
    frame({ type: 'message_end', message: { role: 'toolResult', toolCallId: id, toolName: 'ask', content: [{ type: 'text', text: result.text }], details: result.details, isError, timestamp: 2 }, messageId: `r-${id}` }),
  ];
  const answers = (/** @type {Transcript} */ state) => state.items.flatMap((i) => (i.kind === 'answer' ? [[i.outcome, i.answers.map((a) => `${a.question} = ${a.picked.join(' | ')}`)]] : []));

  test('keeps each question and the answer in words', () => {
    const state = run(askResult('c1', { text: 'User answers: {}', details: { answers: [{ name: 'db', question: 'Which database?', answer: 'Postgres: relational' }] } }));
    assert.deepEqual(answers(state), [['answered', ['Which database? = Postgres: relational']]]);
  });

  test('splits a question’s several picks only where the raw answer agrees, as a label may hold a comma', () => {
    const text = 'User answers:\n' + JSON.stringify({ auth: ['password', 'oauth'], region: 'eu' });
    const state = run(askResult('c4', { text, details: { answers: [
      { name: 'auth', question: 'Which auth flows?', answer: 'Email + password, OAuth (Google, GitHub)' },
      { name: 'region', question: 'Where?', answer: 'Europe, mostly' },
    ] } }));
    assert.deepEqual(answers(state), [['answered', ['Which auth flows? = Email + password | OAuth (Google, GitHub)', 'Where? = Europe, mostly']]]);
  });

  test('says a dismissed question was dismissed, and an error that is not one stays a failed step', () => {
    const state = run([
      ...askResult('c2', { text: 'Ask tool was cancelled by the user', details: {} }, true),
      ...askResult('c3', { text: 'Form field "database" must carry one string', details: {} }, true),
    ]);
    assert.deepEqual(answers(state), [['cancelled', []]]);
  });

  test('takes in the note sent after the answers, even past the reply to them, but not past another message', () => {
    const said = (/** @type {string} */ id, /** @type {string} */ text) =>
      frame({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text }], attribution: 'user', timestamp: 3 }, messageId: id });
    const state = run([
      ...askResult('c5', { text: 'User answers: {}', details: { answers: [{ name: 'db', question: 'Which database?', answer: 'SQLite' }] } }),
      frame({ type: 'message_end', message: assistant([{ type: 'text', text: 'SQLite it is.' }]), messageId: 'a-c5' }),
      said('n1', answerNote('Keep it in one file')),
      frame({ type: 'message_end', message: assistant([{ type: 'text', text: 'Noted.' }]), messageId: 'a-n1' }),
      said('n2', answerNote('Late')),
    ]);
    const answer = state.items.find((i) => i.kind === 'answer');
    assert.equal(answer?.kind === 'answer' && answer.note, 'Keep it in one file');
    assert.deepEqual(state.items.flatMap((i) => (i.kind === 'user' ? [[i.key, i.withAnswer]] : [])), [['msg:n1', true], ['msg:n2', false]]);
  });
});
