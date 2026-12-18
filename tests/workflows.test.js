/** Tests for Slice 3 workflows: handoff, compare, ACP `!`/`!!` shell, ACP `/btw`, ACP Stats, and folded worker labels. */
import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAgents } from '../daemon/agents.js';
import { loadAgentsStore } from '../daemon/agents-store.js';
import { launchAcp } from '../daemon/acp-session.js';
import { createAsides } from '../daemon/asides.js';
import { askAcpBtw } from '../daemon/btw.js';
import { createDelivery } from '../daemon/deliver.js';
import { createHandoff } from '../daemon/handoff.js';
import { loadHarnesses } from '../daemon/harnesses.js';
import { createHistory } from '../daemon/history.js';
import { createHub } from '../daemon/hub.js';
import { loadRecaps } from '../daemon/recaps.js';
import { loadSettings } from '../daemon/settings.js';
import { loadStats } from '../daemon/stats.js';
import { loadUnread } from '../daemon/unread.js';
import { agentAnswerText, agentPromptText } from '../src/agents/protocol.js';
import { shellParsed } from '../src/omp/message.js';
import { foldQuietRuns } from '../src/omp/scheduled-runs.js';
import { applyEvent, createTranscript } from '../src/omp/transcript.js';
/** @import { SessionEvent } from '../daemon/wire.js' */

const ROOT = resolve(import.meta.dir, '..');
const FAKE_OMP = join(ROOT, 'tests/fixtures/fake-omp.js');
const FAKE_AGY = join(ROOT, 'tests/fixtures/fake-agy.js');

/** @param {() => boolean} check @param {number} [timeoutMs] */
async function waitFor(check, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error('timed out waiting for condition');
}

/** @param {string} root */
async function makeStack(root) {
  const cwd = join(root, 'work');
  const ompDir = join(root, 'omp-sessions');
  const agyDir = join(root, 'agy-sessions');
  const acpDir = join(root, 'acp-sessions');
  const archiveDir = join(root, 'archive');
  await mkdir(cwd, { recursive: true });
  await mkdir(ompDir, { recursive: true });
  const unread = await loadUnread({ file: join(root, 'unread.json') });
  const settings = await loadSettings({ file: join(root, 'settings.json') });
  await settings.set({ agents: true });
  const harnesses = await loadHarnesses({ file: join(root, 'harnesses.json'), agyPath: FAKE_AGY, agyRoot: agyDir, acpRoot: acpDir });
  const store = await loadAgentsStore({ file: join(root, 'agents.json') });
  const history = createHistory({ places: [{ root: ompDir, archive: join(archiveDir, 'omp') }, { root: agyDir, archive: join(archiveDir, 'agy') }, { root: acpDir, archive: join(archiveDir, 'acp') }] });
  const asides = createAsides({ dir: join(root, 'asides') });
  const recaps = await loadRecaps({ file: join(root, 'recaps.json'), ask: async () => ({ goal: 'Ship feature', approach: 'Incremental', now: 'Testing' }) });
  /** @type {ReturnType<typeof createAgents> | null} */
  let agents = null;
  const hub = createHub({
    ompPath: FAKE_OMP,
    harnesses,
    unread,
    agentHooks: () => agents?.hubHooks ?? null,
    launchWith: () => ({ appendSystemPrompt: '', env: { COCKPIT_FAKE_SESSION_DIR: ompDir }, hostTools: { tools: [], call: async () => ({ text: '', isError: true }) }, extensions: [], overlays: [], thinking: null, model: null }),
  });
  const delivery = createDelivery({ hub, isArchived: (f) => history.isArchived(f) });
  agents = createAgents({ store, hub: () => hub, delivery: () => delivery, harnesses, settings, history, unread });
  agents.attachHub();
  const handoff = createHandoff({ hub, store, harnesses, recaps });
  return { cwd, ompDir, agyDir, acpDir, hub, store, harnesses, asides, recaps, agents, handoff };
}

describe('Slice 3 workflows', () => {
  test('shellParsed distinguishes ! (in context) and !! (excluded)', () => {
    assert.deepEqual(shellParsed('!ls -la'), { command: 'ls -la', exclude: false });
    assert.deepEqual(shellParsed('!!pwd'), { command: 'pwd', exclude: true });
    assert.deepEqual(shellParsed('!'), { command: '', exclude: false });
    assert.deepEqual(shellParsed('!!'), { command: '', exclude: true });
    assert.equal(shellParsed('hello'), null);
  });

  test('ACP ! shell attaches output as resource on next prompt, !! stays out of context, and stop cancels active shell', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s3-shell-'));
    const cwd = join(root, 'work');
    await mkdir(cwd, { recursive: true });
    const profile = {
      id: 'agy',
      name: 'Antigravity',
      kind: /** @type {const} */ ('acp'),
      base: /** @type {const} */ ('agy'),
      provider: 'google',
      command: [FAKE_AGY],
      installed: true,
      builtin: true,
      root: join(root, 'agy'),
      idMode: /** @type {const} */ ('harness'),
      capabilities: /** @type {const} */ (['queue', 'shell', 'btw', 'models', 'thinking', 'todo']),
      quirks: { toolNameField: true, toolArgsField: true, messageId: true, instructionChannel: /** @type {const} */ ('agy-meta') },
      verifiedModes: Object.freeze({}),
    };
    const transcript = createTranscript();
    let seq = 0;
    const session = launchAcp({
      id: 's1',
      cwd,
      resume: null,
      profile,
      emit: (body) => {
        const at = Date.now();
        applyEvent(transcript, /** @type {SessionEvent} */ ({ ...body, seq: ++seq, at, session: 's1' }));
        return at;
      },
    });
    try {
      await waitFor(() => session.meta().status === 'ready');
      // 1. ! command runs, folds into BashItem, and attaches to next prompt as resource.
      const r1 = await session.shell('echo hello-from-shell', { exclude: false });
      assert.equal(r1.ok, true);
      await waitFor(() => transcript.items.some((i) => i.kind === 'bash' && i.status === 'ok' && i.output.includes('hello-from-shell')));
      // 2. !! command runs, folds into BashItem, and is NOT attached to next prompt.
      const r2 = await session.shell('echo secret-excluded', { exclude: true });
      assert.equal(r2.ok, true);
      await waitFor(() => transcript.items.some((i) => i.kind === 'bash' && i.status === 'ok' && i.output.includes('secret-excluded')));
      // 3. Send a user prompt: only ! output is attached as an ACP resource block.
      await session.prompt('check shell');
      await waitFor(() =>
        transcript.items.some(
          (i) =>
            i.kind === 'assistant' &&
            i.ended &&
            i.blocks.some((b) => b.kind === 'text' && b.text.includes('hello-from-shell')),
        ),
      );
      const replyText = transcript.items
        .filter((i) => i.kind === 'assistant')
        .flatMap((i) => i.blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])))
        .join('\n');
      assert.ok(replyText.includes('[resource]'), 'expected resource block attachment');
      assert.ok(replyText.includes('hello-from-shell'));
      assert.ok(!replyText.includes('secret-excluded'), '!! output must stay out of agent context');

      // 4. stop() cancels a running shell command.
      const r3 = await session.shell('sleep 10', { exclude: true });
      assert.equal(r3.ok, true);
      await waitFor(() => transcript.items.some((i) => i.kind === 'bash' && i.status === 'running'));
      const stopped = await session.stop();
      assert.equal(stopped.stopped, true);
      await waitFor(() => transcript.items.some((i) => i.kind === 'bash' && i.status === 'cancelled'));
    } finally {
      await session.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('handoff continues in another harness, leaves source untouched, and grants no agents authority', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s3-handoff-'));
    const stack = await makeStack(root);
    try {
      const src = stack.hub.create({ cwd: stack.cwd, resume: null, fork: null, harness: 'agy' });
      await waitFor(() => stack.hub.get(src.id)?.meta().status === 'ready');
      await stack.hub.get(src.id)?.prompt('Remember SECRET_TOKEN and @"foo.txt"');
      await waitFor(() => {
        const t = stack.hub.transcriptOf(src.id);
        return Boolean(t && !t.streaming && t.items.some((i) => i.kind === 'assistant' && i.ended));
      });
      const srcCountBefore = stack.hub.transcriptOf(src.id)?.items.length ?? 0;

      const { session: dest } = await stack.handoff.handoff({ fromSession: src.id, cwd: stack.cwd, harness: 'agy' });
      assert.equal(dest.status, 'ready');
      assert.notEqual(dest.ompId, stack.hub.get(src.id)?.meta().ompId);

      // Link is recorded as provenance-only handoff.
      const link = dest.ompId ? stack.store.linkOf(dest.ompId) : null;
      assert.equal(link?.role, 'handoff');
      assert.equal(link?.startedBy, 'user');

      // Wait for destination's handoff prompt to finish and verify defused context arrived.
      await waitFor(() => {
        const t = stack.hub.transcriptOf(dest.id);
        return Boolean(t && !t.streaming && t.items.some((i) => i.kind === 'assistant' && i.ended));
      });
      const destPrompt = stack.hub.transcriptOf(dest.id)?.items.find((i) => i.kind === 'user');
      assert.ok(destPrompt?.kind === 'user');
      assert.ok(destPrompt.text.startsWith('[Cockpit · handoff from '));
      assert.ok(destPrompt.text.includes('SECRET_TOKEN'));
      assert.ok(destPrompt.text.includes('\u2060@"foo.txt"'), 'handoff context must defuse @ mentions with word joiner');

      // Source conversation was not touched.
      assert.equal(stack.hub.transcriptOf(src.id)?.items.length, srcCountBefore);

      // Provenance link grants no `agents` authority to source.
      const readRes = await stack.agents.hostTools.call(/** @type {any} */ (stack.hub.get(src.id)?.meta()), 'agents', {
        action: 'read',
        id: dest.ompId,
      });
      assert.equal(readRes.isError, true);
    } finally {
      await stack.hub.closeAll();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('compare fans out one prompt across harnesses with a shared provenance group', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s3-compare-'));
    const stack = await makeStack(root);
    try {
      const { group, sessions } = await stack.handoff.compare({
        cwd: stack.cwd,
        prompt: 'Compare approach A vs B',
        targets: [{ harness: 'agy' }, { harness: 'agy', model: 'gemini-3-flash' }],
      });
      assert.ok(group.startsWith('cmp_'));
      assert.equal(sessions.length, 2);
      for (const meta of sessions) {
        const link = meta.ompId ? stack.store.linkOf(meta.ompId) : null;
        assert.equal(link?.role, 'compare');
        assert.equal(link?.group, group);
        assert.equal(link?.startedBy, 'user');
      }
      // Second session switched model before prompt.
      const second = stack.hub.get(sessions[1].id);
      assert.ok(second && 'modelInfo' in second);
      assert.equal(second.modelInfo().currentModel, 'gemini-3-flash');

      // Failed target cleans up any other started session cleanly.
      await assert.rejects(
        () => stack.handoff.compare({ cwd: stack.cwd, prompt: 'test', targets: [{ harness: 'agy' }, { harness: 'agy', model: 'no-such-model' }] }),
        /unknown model|did not switch/i,
      );
    } finally {
      await stack.hub.closeAll();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('ACP /btw answers via helper with model label, persists aside, and leaves conversation untouched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s3-btw-'));
    const stack = await makeStack(root);
    try {
      const s = stack.hub.create({ cwd: stack.cwd, resume: null, fork: null, harness: 'agy' });
      await waitFor(() => stack.hub.get(s.id)?.meta().status === 'ready');
      await stack.hub.get(s.id)?.prompt('Working on widget layout');
      await waitFor(() => {
        const t = stack.hub.transcriptOf(s.id);
        return Boolean(t && !t.streaming && t.items.some((i) => i.kind === 'assistant' && i.ended));
      });
      const beforeItems = stack.hub.transcriptOf(s.id)?.items.length ?? 0;

      let seenInput = '';
      /** @type {import('../daemon/model-helper.js').RunModelHelper} */
      const fakeHelper = async (_feature, input, opts) => {
        seenInput = input;
        opts.onModel?.('anthropic/claude-haiku-4-5');
        return 'It uses flexbox columns.';
      };

      const res = await askAcpBtw({ session: s.id, question: 'What layout is used?', hub: stack.hub, asides: stack.asides, runHelper: fakeHelper });
      assert.ok(seenInput.includes('Working on widget layout'));
      assert.equal(res.model, 'anthropic/claude-haiku-4-5');
      assert.ok(res.answer.includes('It uses flexbox columns.'));
      assert.ok(res.answer.includes('_Answered by anthropic/claude-haiku-4-5_'));

      // Persisted to asides, conversation transcript untouched.
      const id = stack.hub.get(s.id)?.meta().ompId ?? '';
      const saved = await stack.asides.list(id);
      assert.equal(saved.length, 1);
      assert.equal(saved[0].question, 'What layout is used?');
      assert.equal(stack.hub.transcriptOf(s.id)?.items.length, beforeItems);

      // Selection Ask (`quote` set) is NOT saved to `/btw` asides.
      const quoted = await askAcpBtw({ session: s.id, question: 'Why?', quote: 'widget layout', hub: stack.hub, asides: stack.asides, runHelper: fakeHelper });
      assert.ok(quoted.answer.includes('_Answered by anthropic/claude-haiku-4-5_'));
      assert.equal((await stack.asides.list(id)).length, 1);
    } finally {
      await stack.hub.closeAll();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('Stats reads ACP journals (usage from session/prompt only, ignores usage_update, excludes agent prompts from user count)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s3-stats-'));
    const agyDir = join(root, 'agy', '-work-');
    await mkdir(agyDir, { recursive: true });
    const now = Date.now();
    const lines = [
      { type: 'session', harness: 'agy', version: 1, id: 'conv-acp-1', timestamp: new Date(now - 5000).toISOString(), cwd: '/tmp/work' },
      { type: 'acp', at: now - 4900, dir: 'in', answers: 'session/new', message: { jsonrpc: '2.0', id: 2, result: { sessionId: 'conv-acp-1', configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-4-neon' }] } } },
      // User prompt
      { type: 'acp', at: now - 4000, dir: 'out', message: { jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'conv-acp-1', prompt: [{ type: 'text', text: 'Explain this module please' }] } } },
      // Context window usage_update MUST NOT be counted as token usage!
      { type: 'acp', at: now - 3500, dir: 'in', message: { jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 999999, size: 1000000 } } } },
      { type: 'acp', at: now - 3400, dir: 'in', message: { jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1', name: 'read_file' } } } },
      { type: 'acp', at: now - 3200, dir: 'in', message: { jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', name: 'read_file', status: 'failed' } } } },
      { type: 'acp', at: now - 3000, dir: 'in', answers: 'session/prompt', message: { jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn', usage: { inputTokens: 1500, outputTokens: 200, cachedReadTokens: 500, cachedWriteTokens: 0 } } } },
      // Local ! shell line
      { type: 'cockpit', at: now - 2500, event: 'shell', id: 's1:sh1', command: 'ls', exclude: false, status: 'ok', output: 'a.js', exitCode: 0, truncated: false, error: null },
      // Agent-routed prompt MUST NOT count as a user prompt and MUST attribute spend to `agents`
      { type: 'acp', at: now - 2000, dir: 'out', message: { jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'conv-acp-1', prompt: [{ type: 'text', text: agentPromptText({ fromTitle: 'Lead', harness: 'omp', fromId: 'lead-1', message: 'Check tests' }) }] } } },
      { type: 'acp', at: now - 1000, dir: 'in', answers: 'session/prompt', message: { jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn', usage: { inputTokens: 800, outputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0 } } } },
    ];
    await writeFile(join(agyDir, '2026-12-18_conv-acp-1.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);

    const stats = await loadStats({ file: join(root, 'stats.json'), roots: [join(root, 'agy')], stateDir: root });
    try {
      const report = await stats.report();
      assert.ok(report.journals, report.journalsError ?? 'expected journals');
      const j = report.journals;
      // Only 1 user prompt (agent-routed prompt excluded).
      assert.equal(j.totals.prompts, 1);
      assert.equal(j.totals.requests, 2);
      assert.equal(j.totals.input, 2300);
      assert.equal(j.totals.output, 300);
      assert.equal(j.totals.cacheRead, 500);
      assert.equal(j.totals.toolCalls, 1);
      assert.equal(j.totals.toolErrors, 1);
      assert.equal(j.totals.shells, 1);
      // Harness breakdown includes `agy` and marks unpriced requests (not silently priced at $0).
      const agy = j.harnesses.find((h) => h.name === 'agy');
      assert.ok(agy);
      assert.equal(agy.prompts, 1);
      assert.equal(agy.requests, 2);
      assert.equal(agy.unpricedRequests, 2);
      // Feature breakdown separates `sessions` (2200 tokens) and `agents` (900 tokens).
      const day = j.days[0];
      assert.equal(day.features.sessions?.tokens, 2200);
      assert.equal(day.features.agents?.tokens, 900);
    } finally {
      await stats.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('foldQuietRuns distinguishes folded worker answers from scheduled checks', () => {
    const foldedText = agentAnswerText({ fromTitle: 'Reviewer', harness: 'agy', fromId: 'w1', answer: 'Looks good.', folded: true });
    /** @type {import('../src/omp/transcript.js').Item[]} */
    const items = [
      { key: 'u1', rev: 0, kind: 'user', text: foldedText, images: 0, byAgent: false, continues: false, at: 1000, outcome: { failed: false, stopped: false, asked: false } },
      { key: 'a1', rev: 0, kind: 'assistant', blocks: [{ kind: 'text', text: 'Noted.' }], stopReason: 'stop', errorMessage: null, model: null, ended: true, at: 1500 },
    ];
    const folded = foldQuietRuns(items, { open: new Set(), streaming: false });
    assert.equal(folded.length, 1);
    assert.equal(folded[0].kind, 'runs');
    assert.equal(folded[0].runs[0].kind, 'worker');
    assert.equal(folded[0].runs[0].from, 'Reviewer (agy)');
  });
});
