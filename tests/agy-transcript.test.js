import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { applyEvent, createTranscript } from '../src/omp/transcript.js';
import { signalOf } from '../src/omp/activity.js';
/** @import { AcpEntry, SessionEvent } from '../daemon/wire.js' */

let seq = 0;
/** An ACP message as the daemon reports it. @param {'in' | 'out'} dir @param {Record<string, any>} message @param {string} [answers] @returns {SessionEvent} */
const acp = (dir, message, answers) => ({ kind: 'acp', dir, message: { jsonrpc: '2.0', ...message }, ...(answers ? { answers } : {}), seq: ++seq, at: seq, session: 's' });
/** @param {Record<string, any>} update */
const update = (update) => acp('in', { method: 'session/update', params: { sessionId: 'a', update } });
const prompt = (/** @type {number} */ id, /** @type {string} */ text) => acp('out', { id, method: 'session/prompt', params: { sessionId: 'a', prompt: [{ type: 'text', text }] } });
const call = { toolCallId: 'call-1', name: 'edit_file', title: 'notes.txt', kind: 'edit', rawInput: { Path: '/w/notes.txt' } };
const diff = [{ type: 'diff', path: '/w/notes.txt', oldText: 'a\n', newText: 'a\nb\n' }];

test("Antigravity's messages become the items an omp turn makes, and say when the turn starts, asks and ends", () => {
  const state = createTranscript();
  const signals = [
    prompt(3, 'Add b'),
    update({ sessionUpdate: 'agent_thought_chunk', messageId: 'step-1', content: { type: 'text', text: 'Plan it.' } }),
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'Adding ' } }),
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'b.' } }),
    update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' }),
    acp('in', { id: '1', method: 'session/request_permission', params: { sessionId: 'a', toolCall: { ...call, status: 'pending', content: diff }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } }),
  ].map((event) => (applyEvent(state, event), signalOf(event)));
  assert.deepEqual(signals, [{ kind: 'turnStart' }, null, null, null, null, { kind: 'asks', question: 'Allow edit: notes.txt?', form: null }]);
  assert.equal(state.streaming, true);
  assert.deepEqual(state.dialogs.map((d) => [d.id, d.method, d.title, d.options]), [['1', 'select', 'Allow edit: notes.txt?', ['Allow', 'Deny']]]);
  assert.equal(state.tools.get('call-1')?.status, 'pending');

  applyEvent(state, acp('out', { id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }, 'session/request_permission'));
  assert.deepEqual(state.dialogs, [], 'answered, the dialog goes');
  applyEvent(state, update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed', content: diff }));
  applyEvent(state, update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-2', content: { type: 'text', text: 'Done.' } }));
  const end = acp('in', { id: 3, result: { stopReason: 'end_turn' } }, 'session/prompt');
  applyEvent(state, end);
  assert.deepEqual(signalOf(end), { kind: 'turnEnd', handsBack: true, resumes: false });

  assert.equal(state.streaming, false);
  assert.deepEqual(
    state.items.map((i) => (i.kind === 'user' ? ['user', i.text] : i.kind === 'assistant' ? ['assistant', i.blocks.map((b) => (b.kind === 'text' || b.kind === 'thinking' ? `${b.kind}:${b.text}` : b.kind)), i.ended] : [i.kind])),
    [['user', 'Add b'], ['assistant', ['thinking:Plan it.', 'text:Adding b.'], true], ['tool'], ['assistant', ['text:Done.'], true]],
  );
  const run = state.tools.get('call-1');
  assert.deepEqual([run?.name, run?.intent, run?.status, run?.result], ['edit_file', 'notes.txt', 'ok', '/w/notes.txt\n- a\n+ a\n+ b']);
});

test('history replayed leaves no turn running and no question open; a stopped turn and an unknown update show', () => {
  const state = createTranscript();
  /** @type {AcpEntry[]} */
  const entries = [prompt(5, 'Run it'), acp('in', { id: '2', method: 'session/request_permission', params: { sessionId: 'a', toolCall: call, options: [] } })].map(
    (e) => /** @type {AcpEntry} */ ({ type: 'acp', at: e.at, dir: e.kind === 'acp' ? e.dir : 'in', message: e.kind === 'acp' ? e.message : {} }),
  );
  applyEvent(state, { kind: 'acp-history', entries, seq: ++seq, at: seq, session: 's' });
  assert.equal(state.streaming, false);
  assert.deepEqual(state.dialogs, []);

  applyEvent(state, prompt(6, 'Again'));
  applyEvent(state, update({ sessionUpdate: 'something_new', detail: 1 }));
  applyEvent(state, acp('in', { id: 6, result: { stopReason: 'cancelled' } }, 'session/prompt'));
  const tail = state.items.slice(-2).map((i) => (i.kind === 'note' ? ['note', i.text] : i.kind === 'unrecognised' ? ['unrecognised', i.label] : [i.kind]));
  assert.deepEqual(tail, [['unrecognised', 'acp update something_new'], ['note', 'Aborted']]);
});
