import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { conversationOf } from '../daemon/conversation.js';
import { applyEvent, createTranscript, seedConversation } from '../src/omp/transcript.js';
import { signalOf } from '../src/omp/activity.js';
import { foldQuietRuns, quietTurn, scheduledText } from '../src/omp/scheduled-runs.js';
import { todoProgress } from '../src/omp/todos.js';
/** @import { AcpJournalEntry, SessionEvent } from '../daemon/wire.js' */

let seq = 0;
/** An ACP message as the daemon reports it. @param {'in' | 'out'} dir @param {Record<string, any>} message @param {string} [answers] @param {{ more?: true, step?: string }} [extra] @returns {SessionEvent} */
const acp = (dir, message, answers, extra = {}) => ({ kind: 'acp', dir, message: { jsonrpc: '2.0', ...message }, ...(answers ? { answers } : {}), ...extra, seq: ++seq, at: seq, session: 's' });
/** @param {Record<string, any>} update @param {string} [step] */
const update = (update, step) => acp('in', { method: 'session/update', params: { sessionId: 'a', update } }, undefined, step ? { step } : {});
const prompt = (/** @type {number} */ id, /** @type {string} */ text) => acp('out', { id, method: 'session/prompt', params: { sessionId: 'a', prompt: [{ type: 'text', text }] } });
const call = { toolCallId: 'call-1', name: 'edit_file', title: 'notes.txt', kind: 'edit', rawInput: { Path: '/w/notes.txt' } };
const diff = [{ type: 'diff', path: '/w/notes.txt', oldText: 'a\n', newText: 'a\nb\n' }];

test('ACP messages become shared transcript items, follow plan updates as todos, and record modes and signals', () => {
  const state = createTranscript();
  state.acp = { base: 'agy', provider: 'google' };
  const signals = [
    acp('in', { id: 1, result: { sessionId: 'a', configOptions: [{ id: 'model', category: 'model', currentValue: 'neon', options: [{ value: 'neon', name: 'Neon' }] }], modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'auto', name: 'Auto' }] } } }, 'session/new'),
    prompt(3, 'Add b'),
    update({ sessionUpdate: 'agent_thought_chunk', messageId: 'step-1', content: { type: 'text', text: 'Plan it.' } }),
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'Adding ' } }),
    update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-1', content: { type: 'text', text: 'b.' } }),
    update({ sessionUpdate: 'plan', entries: [{ content: 'Edit file', status: 'in_progress' }, { content: 'Test', status: 'pending' }] }),
    update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' }),
    acp('in', { id: '1', method: 'session/request_permission', params: { sessionId: 'a', toolCall: { ...call, status: 'pending', content: diff }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } }),
  ].map((event) => (applyEvent(state, event), signalOf(event)));

  assert.deepEqual(signals, [null, { kind: 'turnStart' }, null, null, null, null, null, { kind: 'asks', question: 'Allow edit: notes.txt?', form: null }]);
  assert.equal(state.streaming, true);
  assert.equal(state.session.model?.provider, 'google');
  assert.equal(state.modes?.currentModeId, 'default');
  assert.deepEqual(todoProgress(state.todo?.phases ?? []), { done: 0, total: 2, current: 'Edit file' });
  assert.deepEqual(state.dialogs.map((d) => [d.id, d.method, d.title, d.options]), [['1', 'select', 'Allow edit: notes.txt?', ['Allow', 'Deny']]]);

  applyEvent(state, acp('out', { id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }, 'session/request_permission'));
  assert.deepEqual(state.dialogs, [], 'answered, the dialog goes');
  applyEvent(state, update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed', content: diff }));
  applyEvent(state, update({ sessionUpdate: 'current_mode_update', currentModeId: 'auto' }));
  applyEvent(state, update({ sessionUpdate: 'agent_message_chunk', messageId: 'step-2', content: { type: 'text', text: 'Done.' } }));
  const end = acp('in', { id: 3, result: { stopReason: 'end_turn' } }, 'session/prompt');
  applyEvent(state, end);
  assert.deepEqual(signalOf(end), { kind: 'turnEnd', handsBack: true, resumes: false });
  assert.equal(state.modes?.currentModeId, 'auto');
  assert.equal(state.streaming, false);

  const run = state.tools.get('call-1');
  assert.deepEqual([run?.name, run?.intent, run?.status, run?.result], ['edit_file', 'notes.txt', 'ok', '/w/notes.txt\n- a\n+ a\n+ b']);
});

test('generic profile uses its own provider and ignores agy-only tool name quirks', () => {
  const state = createTranscript();
  state.acp = { base: 'generic', provider: 'my-acp' };
  applyEvent(state, acp('in', { id: 1, result: { sessionId: 'a', configOptions: [{ id: 'model', category: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'Model 1' }] }] } }, 'session/new'));
  assert.equal(state.session.model?.provider, 'my-acp');
  applyEvent(state, update({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'agy_only_name', kind: 'read', title: 'README.md', status: 'completed' }));
  assert.equal(state.tools.get('c1')?.name, 'read', 'generic profile uses standard ACP kind instead of agy name');
});

test('Phase 1 chunk-only journals, unknown journal entry kinds, and unsupported versions are handled safely', () => {
  const state = createTranscript();
  /** @type {AcpJournalEntry[]} */
  const entries = [
    { type: 'acp', at: 1, dir: 'out', message: { jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId: 'a', prompt: [{ type: 'text', text: 'Hi' }] } } },
    { type: 'acp', at: 2, dir: 'in', message: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'a', update: { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Legacy reply' } } } } },
    { type: 'future_entry', at: 3, detail: 'hello' },
  ];
  applyEvent(state, { kind: 'acp-history', entries, seq: ++seq, at: seq, session: 's' });
  assert.equal(state.streaming, false);
  assert.ok(state.items.some((i) => i.kind === 'assistant' && i.blocks[0]?.kind === 'text' && i.blocks[0].text === 'Legacy reply'));
  assert.ok(state.items.some((i) => i.kind === 'unrecognised' && i.label === 'journal future_entry'));

  const future = conversationOf('/tmp/future.jsonl', `${JSON.stringify({ type: 'session', harness: 'agy', version: 2, id: 'x', timestamp: '2026-12-17T00:00:00Z', cwd: '/w' })}\n`);
  assert.equal(future?.unsupportedVersion, 2);
  const flagged = createTranscript();
  if (future) seedConversation(flagged, future);
  assert.ok(flagged.items.some((i) => i.kind === 'note' && i.level === 'error' && i.text.includes('version 2')));
});

test('quiet-run folding reads harness-neutral turn outcomes for ACP errors, stops, permissions and MCP ask calls', () => {
  const quietPrompt = (/** @type {string} */ id, /** @type {string} */ text) => scheduledText({ id, quiet: true, when: 'set now', title: 'Check', prompt: text });

  // 1. Quiet ACP run that succeeds folds cleanly.
  const okState = createTranscript();
  applyEvent(okState, prompt(1, quietPrompt('00000001', 'Check CI')));
  applyEvent(okState, { kind: 'cockpit', event: 'step', step: 's1', messageId: null, blocks: [{ kind: 'text', text: 'All green' }], seq: ++seq, at: seq, session: 's' });
  applyEvent(okState, acp('in', { id: 1, result: { stopReason: 'end_turn' } }, 'session/prompt'));
  assert.equal(quietTurn(okState.items), true);
  assert.equal(foldQuietRuns(okState.items, { open: new Set(), streaming: false })[0]?.kind, 'runs');

  // 2. Quiet ACP run that fails or is cancelled does NOT fold and is NOT quiet.
  const errState = createTranscript();
  applyEvent(errState, prompt(2, quietPrompt('00000002', 'Check CI')));
  applyEvent(errState, acp('in', { id: 2, error: { code: -32000, message: 'boom' } }, 'session/prompt'));
  assert.equal(quietTurn(errState.items), false);
  assert.equal(foldQuietRuns(errState.items, { open: new Set(), streaming: false })[0]?.kind, 'user');

  const stopState = createTranscript();
  applyEvent(stopState, prompt(3, quietPrompt('00000003', 'Check CI')));
  applyEvent(stopState, acp('in', { id: 3, result: { stopReason: 'cancelled' } }, 'session/prompt'));
  assert.equal(quietTurn(stopState.items), false);
  assert.equal(foldQuietRuns(stopState.items, { open: new Set(), streaming: false })[0]?.kind, 'user');

  // 3. Quiet ACP run that invokes an MCP-prefixed `ask` tool does NOT fold.
  const askState = createTranscript();
  askState.acp = { base: 'agy', provider: 'google' };
  applyEvent(askState, prompt(4, quietPrompt('00000004', 'Check CI')));
  applyEvent(askState, update({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'mcp__cockpit__ask', title: 'Question', kind: 'other', status: 'completed' }));
  applyEvent(askState, acp('in', { id: 4, result: { stopReason: 'end_turn' } }, 'session/prompt'));
  assert.equal(foldQuietRuns(askState.items, { open: new Set(), streaming: false })[0]?.kind, 'user');
});
