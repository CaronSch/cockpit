import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'bun:test';
import {
  agentAnswerText,
  agentPermissionText,
  agentPromptText,
  hasCockpitShow,
  parseDisposition,
  readFoldedAnswer,
  stripTrailingLine,
} from '../src/agents/protocol.js';
import { foldQuietRuns, quietTurn, scheduledRuns } from '../src/omp/scheduled-runs.js';
import { signalOf, waitsOnUser } from '../src/omp/activity.js';
import { applyEvent, createTranscript } from '../src/omp/transcript.js';
import { readOmpLaunchPolicy } from '../daemon/omp-policy.js';
import { memoryBlock, memoryDir } from '../daemon/memory/shared.js';
import { isAgentsFile, loadAgentsStore } from '../daemon/agents-store.js';
import { createAgents, isAllowedChildCwd, locationsInsideCwd } from '../daemon/agents.js';
import { createHub } from '../daemon/hub.js';
import { createDelivery } from '../daemon/deliver.js';
import { createHistory } from '../daemon/history.js';
import { loadHarnesses } from '../daemon/harnesses.js';
import { loadSettings } from '../daemon/settings.js';
import { loadUnread } from '../daemon/unread.js';
import { noteInterrupted, wakeInterrupted } from '../daemon/restart.js';
import { inventory } from '../daemon/backup-files.js';

const FAKE_OMP = resolve(import.meta.dir, 'fixtures/fake-omp.js');
const FAKE_AGY = resolve(import.meta.dir, 'fixtures/fake-agy.js');

/** @param {() => boolean} done */
async function until(done, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await Bun.sleep(10);
  }
}

test('disposition, cockpit: show, folded answers, and @ mention defusing', () => {
  const good = parseDisposition('Done checking.\ncockpit: you=quiet lead=folded\n');
  assert.deepEqual(good, {
    you: 'quiet',
    lead: 'folded',
    line: 'cockpit: you=quiet lead=folded',
    stripped: 'Done checking.',
  });

  // Wrong key order, extra tokens, or inside a fenced code block count as no line.
  assert.equal(parseDisposition('Done.\ncockpit: lead=folded you=quiet'), null);
  assert.equal(parseDisposition('Done.\ncockpit: you=quiet lead=folded extra'), null);
  assert.equal(parseDisposition('```text\ncockpit: you=quiet lead=folded'), null);
  // Closed code block before the trailing line still parses.
  const afterFence = parseDisposition('```js\nconst x = 1;\n```\ncockpit: you=notify lead=shown');
  assert.equal(afterFence?.you, 'notify');
  assert.equal(afterFence?.lead, 'shown');

  assert.equal(hasCockpitShow('Here is the result.\ncockpit: show'), true);
  assert.equal(hasCockpitShow('```\ncockpit: show'), false);
  assert.equal(stripTrailingLine('Answer\ncockpit: show\n', 'cockpit: show'), 'Answer');

  // Folded worker answer folds like a quiet run, unfolds on `cockpit: show`, and is never counted as a scheduled run.
  const foldedPrompt = agentAnswerText({ fromTitle: 'Worker A', harness: 'agy', fromId: '11111111-1111-4111-8111-111111111111', answer: 'Look at @/etc/hosts', folded: true });
  assert.ok(!foldedPrompt.includes(' @/etc/hosts'), 'defuses @ mention in routed answer');
  const parsedFolded = readFoldedAnswer(foldedPrompt);
  assert.equal(parsedFolded?.fromTitle, 'Worker A');
  assert.equal(parsedFolded?.harness, 'agy');

  /** @type {any[]} */
  const foldedTurn = [
    { key: 'u1', rev: 1, kind: 'user', text: foldedPrompt, images: 0, byAgent: false, continues: false, at: 1000, outcome: { failed: false, stopped: false, asked: false } },
    { key: 'a1', rev: 1, kind: 'assistant', blocks: [{ kind: 'text', text: 'Noted.' }], stopReason: 'stop', errorMessage: null, model: null, ended: true, at: 1001 },
  ];
  assert.equal(scheduledRuns(foldedTurn).length, 0, 'folded worker answer is never counted as a scheduled run');
  assert.equal(quietTurn(foldedTurn), true);
  assert.equal(foldQuietRuns(foldedTurn, { open: new Set(), streaming: false })[0].kind, 'runs');

  /** @type {any[]} */
  const unfoldedTurn = [
    foldedTurn[0],
    { key: 'a2', rev: 1, kind: 'assistant', blocks: [{ kind: 'text', text: 'Important finding.\ncockpit: show' }], stopReason: 'stop', errorMessage: null, model: null, ended: true, at: 1002 },
  ];
  assert.equal(quietTurn(unfoldedTurn), false, 'cockpit: show unfolds turn and marks unread');
  assert.equal(foldQuietRuns(unfoldedTurn, { open: new Set(), streaming: false })[0].kind, 'user');

  // Permission and prompt labels defuse @ mentions.
  const perm = agentPermissionText({ requestId: 's1:1', fromTitle: 'W', harness: 'agy', fromId: 'id1', kind: 'edit', rawInput: { path: '@/etc/passwd' }, locations: [{ path: '/tmp/a' }] });
  assert.ok(!perm.includes('"@/etc/passwd"'));
  const prompt = agentPromptText({ fromTitle: 'Lead', harness: 'omp', fromId: 'lead1', message: 'Check @secret.txt' });
  assert.ok(!prompt.includes(' @secret.txt'));
});

test('omp launch policy reader handles yolo, write, always-ask, per-tool overrides, overlays, and corrupt configs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omp-policy-'));
  try {
    const agentDir = join(dir, 'agent');
    const cwd = join(dir, 'proj');
    await mkdir(join(cwd, '.omp'), { recursive: true });
    await mkdir(agentDir, { recursive: true });

    // Default (no files): omp defaults to yolo.
    assert.equal(readOmpLaunchPolicy({ cwd, agentDir, env: {} }), 'yolo');

    // Global write -> read.
    await writeFile(join(agentDir, 'config.yml'), 'tools:\n  approvalMode: write\n');
    assert.equal(readOmpLaunchPolicy({ cwd, agentDir, env: {} }), 'read');

    // Project overlay overrides to yolo.
    await writeFile(join(cwd, '.omp', 'config.yml'), 'tools:\n  approvalMode: yolo\n');
    assert.equal(readOmpLaunchPolicy({ cwd, agentDir, env: {} }), 'yolo');

    // Any per-tool rule forces ask.
    assert.equal(readOmpLaunchPolicy({ cwd, agentDir, overlays: [{ file: 'ov.yml', text: 'tools:\n  approval:\n    bash: prompt\n' }], env: {} }), 'ask');

    // always-ask* forces ask.
    await writeFile(join(cwd, '.omp', 'config.yml'), 'tools:\n  approvalMode: always-ask-remember\n');
    assert.equal(readOmpLaunchPolicy({ cwd, agentDir, env: {} }), 'ask');

    // Corrupt YAML fails safe to ask.
    await writeFile(join(cwd, '.omp', 'config.yml'), 'tools: [unclosed\n');
    assert.equal(readOmpLaunchPolicy({ cwd, agentDir, env: {} }), 'ask');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('shared project memory block supports read-only workers vs writable leads', () => {
  const dir = memoryDir('/tmp/my-repo', 'cockpit', { COCKPIT_STATE_DIR: '/tmp/state' });
  assert.ok(dir.startsWith('/tmp/state/memory/'));
  const ro = memoryBlock(dir, '- [Rule](rule.md) — check tests', { store: 'cockpit', readOnly: true });
  assert.ok(ro.includes('read only'));
  assert.ok(ro.includes('Do not write, edit, or delete'));
  assert.ok(!ro.includes('To save:'));
  assert.ok(ro.includes('- [Rule](rule.md) — check tests'));

  const rw = memoryBlock(dir, '- [Rule](rule.md) — check tests', { store: 'cockpit', readOnly: false });
  assert.ok(rw.includes('To save:'));
  assert.ok(rw.includes('Remove a memory'));
});

test('agents store persists links, envelopes, rewind aliases, omp events, and backup inventory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-store-'));
  try {
    const file = join(dir, 'agents.json');
    const store = await loadAgentsStore({ file });
    const parentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const childId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const rewoundId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    await store.setLink({
      child: childId,
      parent: parentId,
      group: 'g1',
      role: 'worker',
      startedBy: 'agent',
      at: 1000,
      title: 'Reviewer',
      harness: 'agy',
      cwd: dir,
      sessionFile: join(dir, 'child.jsonl'),
      mode: 'default',
      modeBy: 'default',
    });
    await store.addEnvelope({
      id: 'env_1',
      to: childId,
      from: parentId,
      replyTo: parentId,
      coordinator: parentId,
      group: 'g1',
      hops: 0,
      text: 'hello',
      mode: null,
      state: 'queued',
      at: 1000,
      settledAt: null,
      disposition: null,
      error: null,
    });
    await store.appendEvent(childId, { type: 'cockpit', at: 1005, event: 'disposition', envelopeId: 'env_1', you: 'quiet', lead: 'folded', line: 'cockpit: you=quiet lead=folded' });

    // Rewind moves childId -> rewoundId while old id still resolves.
    await store.moved(childId, rewoundId);
    assert.equal(store.resolveId(childId), rewoundId);
    assert.equal(store.linkOf(childId)?.child, rewoundId);
    assert.equal(store.envelope('env_1')?.to, rewoundId);
    assert.equal(store.eventsOf(childId).length, 1);

    // Reload from disk and validate backup inventory includes state/agents.json under metadata.
    const raw = JSON.parse(await Bun.file(file).text());
    assert.equal(isAgentsFile(raw), true);
    const reloaded = await loadAgentsStore({ file });
    assert.equal(reloaded.resolveId(childId), rewoundId);
    assert.equal(reloaded.linkOf(childId)?.title, 'Reviewer');

    const inv = await inventory({ state: dir, agent: join(dir, 'agent'), sessions: join(dir, 'sessions'), claude: join(dir, 'claude'), home: dir });
    assert.ok(inv.files.some((f) => f.path === 'state/agents.json' && f.group === 'metadata'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('symlink containment for child cwd and file permission locations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-cwd-'));
  try {
    const parent = join(dir, 'parent');
    const sub = join(parent, 'sub');
    const outside = join(dir, 'outside');
    await mkdir(sub, { recursive: true });
    await mkdir(outside, { recursive: true });
    await symlink(outside, join(parent, 'escape-link'));

    assert.equal(isAllowedChildCwd(parent, parent), true);
    assert.equal(isAllowedChildCwd(sub, parent), true);
    assert.equal(isAllowedChildCwd(outside, parent), false);
    assert.equal(isAllowedChildCwd(join(parent, 'escape-link'), parent), false);

    assert.equal(locationsInsideCwd([{ path: join(sub, 'new-file.txt') }], parent), true);
    assert.equal(locationsInsideCwd([{ path: join(parent, 'escape-link', 'file.txt') }], parent), false);
    assert.equal(locationsInsideCwd([{ path: join(outside, 'file.txt') }], parent), false);
    assert.equal(locationsInsideCwd([], parent), false);
    assert.equal(locationsInsideCwd(undefined, parent), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('escalation cockpit event triggers asks signal and transcript rendering', () => {
  const ev = /** @type {any} */ ({
    kind: 'cockpit',
    event: 'escalation',
    requestId: '1',
    question: 'Allow edit: notes.txt?',
    reason: 'parent did not answer within 5 min',
    seq: 10,
    at: 2000,
    session: 's1',
  });
  const sig = signalOf(ev);
  assert.deepEqual(sig, { kind: 'asks', question: 'Allow edit: notes.txt?', form: null });
  assert.equal(waitsOnUser(sig), true);

  const tr = createTranscript();
  applyEvent(tr, /** @type {any} */ ({ kind: 'cockpit', event: 'permission', requestId: '1', by: 'agent', agentId: 'p1', agentTitle: 'Lead', option: 'Allow', seq: 11, at: 2001, session: 's1' }));
  assert.ok(tr.items.some((i) => i.kind === 'note' && i.text.includes('answered by agent Lead (p1)')));
});

test('agents end-to-end: start, limits, freedom ceiling, disposition, peer hop cap, parent approvals, harness switch, and restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-e2e-'));
  const workDir = join(dir, 'work');
  const outsideDir = join(dir, 'outside');
  const agentDir = join(dir, 'omp-agent');
  const ompSessions = join(dir, 'omp-sessions');
  const agyRoot = join(dir, 'agy', 'sessions');
  const acpRoot = join(dir, 'acp', 'sessions');
  await mkdir(workDir, { recursive: true });
  await mkdir(outsideDir, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(ompSessions, { recursive: true });
  await mkdir(join(dir, 'memory'), { recursive: true });

  const settings = await loadSettings({ file: join(dir, 'settings.json') });
  await settings.set({
    agents: true,
    maxChildrenPerParent: 2,
    maxLiveWorkers: 3,
    agentHopCap: 2,
    approvalTimeoutMinutes: 1,
    harnessInstructions: { agy: true },
  });
  const unread = await loadUnread({ file: join(dir, 'unread.json') });
  const harnesses = await loadHarnesses({ file: join(dir, 'harnesses.json'), agyPath: FAKE_AGY, agyRoot, acpRoot });
  const history = createHistory({
    places: [
      { root: ompSessions, archive: join(dir, 'archive', 'sessions') },
      { root: agyRoot, archive: join(dir, 'archive', 'agy') },
      { root: acpRoot, archive: join(dir, 'archive', 'acp') },
    ],
  });
  const store = await loadAgentsStore({ file: join(dir, 'agents.json') });

  /** @type {ReturnType<typeof createAgents> | null} */
  let agents = null;
  const hub = createHub({
    ompPath: FAKE_OMP,
    harnesses,
    unread,
    agentDir,
    agentHooks: () => agents?.hubHooks ?? null,
    launchWith: (cwd, ctx) => ({
      appendSystemPrompt: ctx?.worker ? 'worker' : 'lead',
      env: { FAKE_OMP_SESSIONS: ompSessions },
      hostTools: ctx?.worker ? { tools: [], call: async () => ({ text: 'no', isError: true }) } : /** @type {any} */ (agents?.hostTools ?? { tools: [], call: async () => ({ text: 'no', isError: true }) }),
      extensions: [],
      overlays: [],
      thinking: null,
      model: ctx?.model ?? null,
    }),
  });
  const delivery = createDelivery({ hub, isArchived: (f) => history.isArchived(f) });
  agents = createAgents({ store, hub: () => hub, delivery: () => delivery, harnesses, settings, history, unread });
  agents.attachHub();

  try {
    // Start a yolo omp lead conversation.
    const leadMeta = hub.create({ cwd: workDir, resume: null, fork: null, harness: 'omp' });
    await until(() => hub.get(leadMeta.id)?.meta().status === 'ready');
    const lead = /** @type {import('../daemon/wire.js').SessionMeta} */ (hub.get(leadMeta.id)?.meta());
    assert.ok(lead.ompId);

    // 1. Reject cwd outside parent directory.
    const badCwd = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'agy', prompt: 'hi', cwd: outsideDir });
    assert.equal(badCwd.isError, true);
    assert.ok(badCwd.text.includes('must lie inside'));

    // 2. Reject invalid model on ACP start (and close failed session).
    const badModel = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'agy', prompt: 'hi', model: 'bad-model' });
    assert.equal(badModel.isError, true);
    assert.ok(badModel.text.includes('did not take'));

    // 3. Start ACP worker with harness switch on -> receives WORKER_INSTRUCTIONS via _meta.antigravity.systemPrompt.append,
    //    replies with `you=quiet lead=folded`, and routes a folded answer to lead without marking worker unread.
    const startQuiet = await agents.hostTools.call(lead, 'agents', {
      action: 'start',
      harness: 'agy',
      title: 'Quiet Worker',
      prompt: 'reply-exact:All checks green.\ncockpit: you=quiet lead=folded',
    });
    assert.equal(startQuiet.isError, undefined, startQuiet.text);
    const quietWorkerId = JSON.parse(startQuiet.text).id;
    await until(() => {
      const tr = hub.transcriptOf(lead.id);
      return Boolean(tr?.items.some((i) => i.kind === 'user' && i.text.includes('[Cockpit · quiet answer from Quiet Worker')));
    });
    assert.equal(unread.all()[quietWorkerId], undefined, 'you=quiet leaves worker unread unset');
    // Verify disposition stripped in worker transcript.
    const quietWorkerSession = hub.list().find((m) => m.ompId === quietWorkerId);
    assert.ok(quietWorkerSession);
    const workerTranscript = hub.transcriptOf(quietWorkerSession.id);
    const workerAssistant = workerTranscript?.items.find((i) => i.kind === 'assistant');
    assert.ok(workerAssistant && workerAssistant.kind === 'assistant');
    assert.equal(workerAssistant.blocks.find((b) => b.kind === 'text')?.text, 'All checks green.');

    // Verify per-harness switch passed WORKER_INSTRUCTIONS through _meta.antigravity.systemPrompt.append.
    const sendAppend = await agents.hostTools.call(lead, 'agents', { action: 'send', to: quietWorkerId, message: 'show-append' });
    assert.equal(sendAppend.isError, undefined, sendAppend.text);
    await until(() => {
      const tr = hub.transcriptOf(lead.id);
      return Boolean(tr?.items.some((i) => i.kind === 'user' && i.text.includes('delegated Cockpit worker agent')));
    });
    // `show-append` had no `you=quiet` line, so it defaulted to notifying; mark read before testing permission suppression.
    const markAt = unread.all()[quietWorkerId];
    assert.ok(markAt !== undefined, 'missing disposition defaults to you=notify');
    await unread.read(quietWorkerId, markAt);

    // 4. Parent permission approval (rules 1-7):
    //    a) edit inside cwd -> forwarded to yolo parent, child NOT marked unread yet, parent answers allow -> transcript notes "answered by agent".
    const sendAsk = await agents.hostTools.call(lead, 'agents', { action: 'send', to: quietWorkerId, message: 'ask' });
    assert.equal(sendAsk.isError, undefined, sendAsk.text);
    await until(() => agents.pendingPermissions().length === 1);
    assert.equal(unread.all()[quietWorkerId], undefined, 'child unread suppressed while parent may answer');
    const permToken = agents.pendingPermissions()[0].token;
    const ansRes = await agents.hostTools.call(lead, 'agents', { action: 'answer', request: permToken, option: 'allow' });
    assert.equal(ansRes.isError, undefined, ansRes.text);
    await until(() => {
      const tr = hub.transcriptOf(quietWorkerSession.id);
      return Boolean(tr?.items.some((i) => i.kind === 'note' && i.text.includes('answered by agent')));
    });

    //    b) edit outside cwd -> NOT forwarded to parent; child marked unread immediately!
    const sendOutside = await agents.hostTools.call(lead, 'agents', { action: 'send', to: quietWorkerId, message: 'ask-outside' });
    assert.equal(sendOutside.isError, undefined, sendOutside.text);
    await until(() => unread.all()[quietWorkerId] !== undefined);
    assert.equal(agents.pendingPermissions().length, 0, 'outside-cwd permission goes straight to user');
    // Stop that waiting turn so worker is idle again.
    await agents.hostTools.call(lead, 'agents', { action: 'stop', id: quietWorkerId });

    // 5. Peer exchange with hop cap = 2: start a second worker in same group, send A -> replyTo B.
    const startPeerA = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'agy', title: 'Peer A', role: 'peer', group: 'review-g', prompt: 'hello A' });
    assert.equal(startPeerA.isError, undefined, startPeerA.text);
    const peerA = JSON.parse(startPeerA.text).id;
    // Limit check: maxChildrenPerParent is 2, and we already have quietWorkerId + peerA live -> 3rd refused!
    const overLimit = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'agy', title: 'Peer B', role: 'peer', group: 'review-g', prompt: 'hello B' });
    assert.equal(overLimit.isError, true);
    assert.ok(overLimit.text.includes('limit reached'));

    // Close quietWorker so we can start Peer B under limit, then run peer exchange to hop cap.
    await hub.get(quietWorkerSession.id)?.close();
    const startPeerB = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'agy', title: 'Peer B', role: 'peer', group: 'review-g', prompt: 'hello B' });
    assert.equal(startPeerB.isError, undefined, startPeerB.text);
    const peerB = JSON.parse(startPeerB.text).id;
    await until(() => !hub.working(/** @type {string} */ (hub.list().find((m) => m.ompId === peerA)?.id)) && !hub.working(/** @type {string} */ (hub.list().find((m) => m.ompId === peerB)?.id)));

    const peerSend = await agents.hostTools.call(lead, 'agents', { action: 'send', to: peerA, replyTo: peerB, message: 'ping' });
    assert.equal(peerSend.isError, undefined, peerSend.text);
    await until(() => {
      const tr = hub.transcriptOf(lead.id);
      return Boolean(tr?.items.some((i) => i.kind === 'user' && i.text.includes('[Peer exchange reached hop cap (2)]')));
    });

    // 6. Access control: another lead cannot read/send/stop lead's children.
    const otherLeadMeta = hub.create({ cwd: workDir, resume: null, fork: null, harness: 'omp' });
    await until(() => hub.get(otherLeadMeta.id)?.meta().status === 'ready');
    const otherLead = /** @type {import('../daemon/wire.js').SessionMeta} */ (hub.get(otherLeadMeta.id)?.meta());
    const unauthRead = await agents.hostTools.call(otherLead, 'agents', { action: 'read', id: peerA });
    assert.equal(unauthRead.isError, true);
    assert.ok(unauthRead.text.includes('refused'));

    // 7. Freedom ceiling: a non-yolo (`write`) omp lead is refused starting `omp` and unverified `agy`.
    await writeFile(join(agentDir, 'config.yml'), 'tools:\n  approvalMode: write\n');
    const cautiousMeta = hub.create({ cwd: workDir, resume: null, fork: null, harness: 'omp' });
    await until(() => hub.get(cautiousMeta.id)?.meta().status === 'ready');
    const cautious = /** @type {import('../daemon/wire.js').SessionMeta} */ (hub.get(cautiousMeta.id)?.meta());
    const refusedOmp = await agents.hostTools.call(cautious, 'agents', { action: 'start', harness: 'omp', prompt: 'hi' });
    assert.equal(refusedOmp.isError, true);
    assert.ok(refusedOmp.text.includes('mode menu'));
    const refusedAgy = await agents.hostTools.call(cautious, 'agents', { action: 'start', harness: 'agy', prompt: 'hi' });
    assert.equal(refusedAgy.isError, true);
    assert.ok(refusedAgy.text.includes('verified asking mode'));

    // 8. Restart handling: worker session is filtered out of RESUME_MESSAGE and coordinator gets a stopped notice.
    const peerASession = hub.list().find((m) => m.ompId === peerA);
    assert.ok(peerASession?.sessionFile);
    await noteInterrupted(dir, [
      { sessionFile: peerASession.sessionFile, cwd: workDir },
      { sessionFile: '/tmp/non-worker.jsonl', cwd: workDir },
    ]);
    /** @type {string[]} */
    const woken = [];
    await wakeInterrupted(
      dir,
      async (target) => {
        woken.push(target.sessionFile ?? '');
      },
      (list) => agents.filterRestartInterrupted(list),
    );
    assert.deepEqual(woken, ['/tmp/non-worker.jsonl'], 'worker is NOT woken with RESUME_MESSAGE');
    await until(() => {
      const tr = hub.transcriptOf(lead.id);
      return Boolean(tr?.items.some((i) => i.kind === 'user' && i.text.includes('Cockpit daemon restart')));
    });
  } finally {
    agents.stop();
    await hub.closeAll();
    await rm(dir, { recursive: true, force: true });
  }
});

test('parent exit escalates pending permission immediately, and omp workers wake without host tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agents-omp-worker-'));
  const workDir = join(dir, 'work');
  const agentDir = join(dir, 'omp-agent');
  const ompSessions = join(dir, 'omp-sessions');
  const agyRoot = join(dir, 'agy', 'sessions');
  const acpRoot = join(dir, 'acp', 'sessions');
  await mkdir(workDir, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(ompSessions, { recursive: true });

  const settings = await loadSettings({ file: join(dir, 'settings.json') });
  await settings.set({ agents: true });
  const unread = await loadUnread({ file: join(dir, 'unread.json') });
  const harnesses = await loadHarnesses({ file: join(dir, 'harnesses.json'), agyPath: FAKE_AGY, agyRoot, acpRoot });
  const history = createHistory({
    places: [
      { root: ompSessions, archive: join(dir, 'archive', 'sessions') },
      { root: agyRoot, archive: join(dir, 'archive', 'agy') },
      { root: acpRoot, archive: join(dir, 'archive', 'acp') },
    ],
  });
  const store = await loadAgentsStore({ file: join(dir, 'agents.json') });

  /** @type {boolean[]} */
  const workerFlags = [];
  /** @type {ReturnType<typeof createAgents> | null} */
  let agents = null;
  const hub = createHub({
    ompPath: FAKE_OMP,
    harnesses,
    unread,
    agentDir,
    agentHooks: () => agents?.hubHooks ?? null,
    launchWith: (_cwd, ctx) => {
      workerFlags.push(Boolean(ctx?.worker));
      return {
        appendSystemPrompt: ctx?.worker ? 'worker' : 'lead',
        env: { FAKE_OMP_SESSIONS: ompSessions },
        hostTools: ctx?.worker ? { tools: [], call: async () => ({ text: 'no', isError: true }) } : /** @type {any} */ (agents?.hostTools ?? { tools: [], call: async () => ({ text: 'no', isError: true }) }),
        extensions: [],
        overlays: [],
        thinking: null,
        model: ctx?.model ?? null,
      };
    },
  });
  const delivery = createDelivery({ hub, isArchived: (f) => history.isArchived(f) });
  agents = createAgents({ store, hub: () => hub, delivery: () => delivery, harnesses, settings, history, unread });
  agents.attachHub();

  try {
    const leadMeta = hub.create({ cwd: workDir, resume: null, fork: null, harness: 'omp' });
    await until(() => hub.get(leadMeta.id)?.meta().status === 'ready');
    const lead = /** @type {import('../daemon/wire.js').SessionMeta} */ (hub.get(leadMeta.id)?.meta());
    assert.deepEqual(workerFlags, [false]);

    // 1. Start an omp worker: launched with worker=true, and woken after sleep with worker=true too.
    const startedOmp = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'omp', title: 'Omp Worker', prompt: 'say:omp worker done' });
    assert.equal(startedOmp.isError, undefined, startedOmp.text);
    const ompWorkerId = JSON.parse(startedOmp.text).id;
    assert.equal(workerFlags[0], false);
    assert.ok(workerFlags.length >= 2 && workerFlags.slice(1).every((f) => f === true), `expected worker=true launches, got ${JSON.stringify(workerFlags)}`);
    await until(() => {
      const tr = hub.transcriptOf(lead.id);
      return Boolean(tr?.items.some((i) => i.kind === 'user' && i.text.includes('omp worker done')));
    });
    const ompWorkerSession = hub.list().find((m) => m.ompId === ompWorkerId);
    assert.ok(ompWorkerSession);
    await hub.get(ompWorkerSession.id)?.close();

    // Wake omp worker via `send`: must STILL launch with worker=true!
    const beforeWake = workerFlags.length;
    const sendWoken = await agents.hostTools.call(lead, 'agents', { action: 'send', to: ompWorkerId, message: 'say:woken worker reply' });
    assert.equal(sendWoken.isError, undefined, sendWoken.text);
    assert.ok(workerFlags.length > beforeWake && workerFlags.slice(beforeWake).every((f) => f === true), 'woken omp worker keeps worker=true (no lead tools)');
    await until(() => {
      const tr = hub.transcriptOf(lead.id);
      return Boolean(tr?.items.some((i) => i.kind === 'user' && i.text.includes('woken worker reply')));
    });

    // 2. Parent exit escalates a pending ACP child permission immediately.
    const startedAgy = await agents.hostTools.call(lead, 'agents', { action: 'start', harness: 'agy', title: 'Ask Worker', prompt: 'ask' });
    assert.equal(startedAgy.isError, undefined, startedAgy.text);
    const agyWorkerId = JSON.parse(startedAgy.text).id;
    await until(() => agents.pendingPermissions().length === 1);
    assert.equal(unread.all()[agyWorkerId], undefined);
    // Close lead while permission is pending -> escalates immediately and marks child unread!
    await hub.get(lead.id)?.close();
    await until(() => unread.all()[agyWorkerId] !== undefined);
    const agySession = hub.list().find((m) => m.ompId === agyWorkerId);
    assert.ok(agySession);
    const agyTranscript = hub.transcriptOf(agySession.id);
    assert.ok(agyTranscript?.items.some((i) => i.kind === 'note' && i.text.includes('Escalated to you')));
  } finally {
    agents.stop();
    await hub.closeAll();
    await rm(dir, { recursive: true, force: true });
  }
});
