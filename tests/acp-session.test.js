import { test, expect } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchAcp } from '../daemon/acp-session.js';
import { loadHarnesses } from '../daemon/harnesses.js';
import { ACP_BASE_CAPABILITIES, quirksFor } from '../src/acp/profile.js';
import { signalOf } from '../src/omp/activity.js';
import { withoutSpent } from '../src/omp/event-log.js';
import { composeMessage, splitAttachments } from '../src/omp/message.js';
import { applyEvent, createTranscript } from '../src/omp/transcript.js';
import { todoProgress } from '../src/omp/todos.js';
/** @import { AcpProfile } from '../daemon/harnesses.js' */
/** @import { SessionEventBody } from '../daemon/omp-session.js' */
/** @import { SessionEvent } from '../daemon/wire.js' */

const FAKE_AGY = resolve(import.meta.dir, 'fixtures/fake-agy.js');

/** @param {() => boolean} done */
async function until(done, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await Bun.sleep(10);
  }
}

/** @param {string} root @param {Partial<AcpProfile>} [overrides] @returns {AcpProfile} */
function fakeProfile(root, overrides = {}) {
  const base = overrides.base ?? 'agy';
  return {
    id: overrides.id ?? 'agy',
    name: overrides.name ?? 'Antigravity',
    builtin: overrides.builtin ?? true,
    base,
    provider: overrides.provider ?? (base === 'agy' ? 'google' : (overrides.id ?? 'custom')),
    command: overrides.command ?? [FAKE_AGY],
    installed: true,
    capabilities: ACP_BASE_CAPABILITIES,
    quirks: quirksFor(base),
    verifiedModes: overrides.verifiedModes ?? {},
    root: overrides.root ?? join(root, 'agy'),
    idMode: overrides.idMode ?? 'harness',
  };
}

let launched = 0;

/** A session on the fake ACP agent, and its stamped events. @param {string} root @param {string | null} [resume] @param {Partial<AcpProfile>} [overrides] */
async function start(root, resume = null, overrides = {}) {
  /** @type {SessionEvent[]} */
  const events = [];
  const profile = fakeProfile(root, overrides);
  // Each launch a session of its own, as the hub names them.
  const id = `s${++launched}`;
  const session = launchAcp({
    id,
    cwd: root,
    resume,
    profile,
    emit: (/** @type {SessionEventBody} */ e) => {
      const at = events.length + 1;
      events.push(/** @type {SessionEvent} */ ({ ...e, seq: at, at, session: id }));
      return at;
    },
  });
  await until(() => session.meta().status !== 'starting');
  return { session, events, profile };
}

/** Whether the turn under way ended: its prompt answered. @param {SessionEvent[]} events */
const turnsEnded = (events) => events.filter((e) => e.kind === 'acp' && e.answers === 'session/prompt').length;

test('an ACP conversation journals whole steps (never raw chunks), and woken restores config options and mode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-session-'));
  try {
    const first = await start(root);
    assert.equal(first.session.meta().status, 'ready', first.session.meta().error ?? 'not ready');
    const file = /** @type {string} */ (first.session.meta().sessionFile);
    expect(file.startsWith(join(root, 'agy'))).toBe(true);
    assert.deepEqual(await first.session.prompt('hello plan'), { ok: true });
    await until(() => turnsEnded(first.events) === 1);
    assert.deepEqual(await first.session.setOption('thought_level', 'low'), { ok: true });
    assert.deepEqual(await first.session.setMode('accept-edits'), { ok: true });
    await first.session.close();

    // Live events carry chunks, then the assembled step spends them in event-log.js.
    const liveChunks = first.events.filter((e) => e.kind === 'acp' && e.message.params?.update?.sessionUpdate === 'agent_message_chunk');
    assert.equal(liveChunks.length, 2);
    /** @type {SessionEvent[]} */
    let log = [];
    for (const e of first.events) {
      if (e.kind === 'session' && e.meta.status === 'exited') continue;
      log.push(e);
      log = withoutSpent(log, e);
    }
    assert.equal(log.filter((e) => e.kind === 'acp' && e.message.params?.update?.sessionUpdate === 'agent_message_chunk').length, 0, 'whole step spends its chunks');
    assert.equal(log.filter((e) => e.kind === 'cockpit' && e.event === 'step').length, 1);

    // Journal holds whole steps, never individual streamed chunks, and keeps mode + plan.
    const [header, ...entries] = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual([header.type, header.harness, header.version, header.id, header.cwd], ['session', 'agy', 1, first.session.meta().ompId, root]);
    assert.equal(entries.some((e) => e.type === 'acp' && e.message?.params?.update?.sessionUpdate === 'agent_message_chunk'), false, 'no raw chunks in journal');
    const step = entries.find((e) => e.type === 'cockpit' && e.event === 'step');
    assert.deepEqual(step?.blocks, [{ kind: 'text', text: 'echo: hello plan' }]);

    // Live and replayed-from-pruned-log transcripts match, including ACP plan as todos.
    const liveState = createTranscript();
    for (const e of first.events) if (e.kind !== 'session' || e.meta.status !== 'exited') applyEvent(liveState, e);
    assert.deepEqual(todoProgress(liveState.todo?.phases ?? []), { done: 1, total: 2, current: 'Write fix' });
    assert.equal(liveState.modes?.currentModeId, 'accept-edits');
    assert.equal(liveState.modes?.userSet, true);

    const prunedState = createTranscript();
    for (const e of log) applyEvent(prunedState, e);
    assert.deepEqual(
      prunedState.items.filter((i) => i.kind === 'assistant').map((i) => i.blocks),
      liveState.items.filter((i) => i.kind === 'assistant').map((i) => i.blocks),
    );

    // Woken, it restores both thinking level and mode.
    const second = await start(root, file);
    assert.equal(second.session.meta().status, 'ready', second.session.meta().error ?? 'not ready');
    assert.equal(second.session.meta().ompId, first.session.meta().ompId);
    assert.ok(second.events.some((e) => e.kind === 'acp' && e.dir === 'out' && e.message.method === 'session/set_config_option' && e.message.params.value === 'low'));
    assert.ok(second.events.some((e) => e.kind === 'acp' && e.dir === 'out' && e.message.method === 'session/set_mode' && e.message.params.modeId === 'accept-edits'));

    // Its next reply is a step of its own after the one its journal holds, never in that one's place.
    assert.deepEqual(await second.session.prompt('again'), { ok: true });
    await until(() => turnsEnded(second.events) === 1);
    const woken = createTranscript();
    for (const e of second.events) applyEvent(woken, e);
    assert.deepEqual(woken.items.filter((i) => i.kind === 'assistant').map((i) => i.kind === 'assistant' && i.blocks[0]), [{ kind: 'text', text: 'echo: hello plan' }, { kind: 'text', text: 'echo: again' }]);
    await second.session.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a user profile gets a Cockpit UUID, keeps the harness session id in the header, and resumes with it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-user-profile-'));
  try {
    const custom = { id: 'my-agent', name: 'My Agent', builtin: false, base: /** @type {const} */ ('generic'), root: join(root, 'acp', 'sessions'), idMode: /** @type {const} */ ('cockpit') };
    const first = await start(root, null, custom);
    assert.equal(first.session.meta().status, 'ready');
    const file = /** @type {string} */ (first.session.meta().sessionFile);
    const [header] = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(header.harness, 'my-agent');
    assert.equal(header.base, 'generic');
    assert.equal(header.id, first.session.meta().ompId);
    assert.ok(typeof header.acpSessionId === 'string' && header.acpSessionId !== header.id, 'Cockpit UUID differs from harness session id');
    await first.session.close();

    const second = await start(root, file, custom);
    assert.equal(second.session.meta().status, 'ready');
    assert.equal(second.session.meta().ompId, header.id);
    await second.session.prompt('resume-id');
    await until(() => turnsEnded(second.events) === 1);
    const step = second.events.find((e) => e.kind === 'cockpit' && e.event === 'step');
    assert.ok(step?.kind === 'cockpit' && step.event === 'step' && step.blocks[0]?.text.includes(`(resumed:${header.acpSessionId})`));
    await second.session.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('an agent without session/resume continues with session/load, its replay neither shown nor kept again', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-load-'));
  try {
    const loadOnly = { command: [FAKE_AGY, '--load-only'] };
    const first = await start(root, null, loadOnly);
    const file = /** @type {string} */ (first.session.meta().sessionFile);
    await first.session.close();
    const second = await start(root, file, loadOnly);
    assert.equal(second.session.meta().status, 'ready', second.session.meta().error ?? 'not ready');
    assert.ok(second.events.some((e) => e.kind === 'acp' && e.dir === 'out' && e.message.method === 'session/load'));
    assert.equal(second.events.some((e) => e.kind === 'acp' && e.message.params?.update?.content?.text === 'replayed'), false);
    await second.session.close();
    assert.equal((await readFile(file, 'utf8')).includes('replayed'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('prompts queued while busy drain in order, withhold handsBack until empty, and stop restores only user prompts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-queue-'));
  try {
    const { session, events } = await start(root);
    const asked = (/** @type {number} */ n) => until(() => events.filter((e) => e.kind === 'acp' && e.message.method === 'session/request_permission').length === n);

    // Prompt 1 blocks on a permission; queue prompt 2 behind it.
    await session.prompt('ask one');
    await asked(1);
    assert.deepEqual(await session.prompt('second message'), { ok: true });
    session.respondUi({ id: '1', value: 'Allow' });
    await until(() => turnsEnded(events) === 2);

    const promptAnswers = events.filter((e) => e.kind === 'acp' && e.answers === 'session/prompt');
    assert.equal(promptAnswers.length, 2);
    assert.deepEqual(signalOf(promptAnswers[0]), { kind: 'turnEnd', handsBack: false, resumes: false }, 'queued prompt suppresses handsBack');
    assert.deepEqual(signalOf(promptAnswers[1]), { kind: 'turnEnd', handsBack: true, resumes: false }, 'final drained prompt hands back');

    // Now block again, queue a user message and a scheduled delivery, then stop:
    // user message returns to draft (`restored`), scheduled delivery runs after the stop.
    await session.prompt('ask two');
    await asked(2);
    await session.prompt('user queued', 'followUp', { from: 'user' });
    await session.prompt('scheduled check', 'followUp', { from: 'schedule' });
    const stopped = await session.stop();
    assert.deepEqual(stopped, { stopped: true, restored: ['user queued'] });
    await until(() => turnsEnded(events) === 4);
    const steps = events.filter((e) => e.kind === 'cockpit' && e.event === 'step').map((e) => (e.kind === 'cockpit' && e.event === 'step' ? e.blocks[0]?.text : ''));
    assert.ok(steps.includes('echo: scheduled check'), 'scheduled delivery ran after stop');
    assert.ok(!steps.some((s) => s?.includes('user queued')), 'user prompt was restored, not sent');
    await session.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('capabilities are narrowed by initialize and configOptions, and unsupported journal versions refuse to resume', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-caps-'));
  try {
    const { session } = await start(root, null, { command: [FAKE_AGY, '--no-models', '--no-todo'] });
    assert.equal(session.meta().status, 'ready');
    assert.deepEqual([...session.meta().capabilities], ['queue', 'shell', 'btw', 'thinking']);
    await session.close();

    const future = join(root, 'future.jsonl');
    await writeFile(future, `${JSON.stringify({ type: 'session', harness: 'agy', version: 99, id: 'future-1', timestamp: new Date().toISOString(), cwd: root })}\n`);
    const bad = await start(root, future);
    assert.equal(bad.session.meta().status, 'failed');
    assert.match(bad.session.meta().error ?? '', /version 99/i);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('attachments go to ACP as image and resource_link and come back as attachments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-attach-'));
  try {
    const picture = join(root, 'shot one.png');
    const notes = join(root, 'notes.txt');
    await writeFile(picture, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(notes, 'alpha\n');
    const { session, events } = await start(root);
    await session.prompt(composeMessage('look', [], [picture, notes]));
    await until(() => turnsEnded(events) === 1);
    await session.close();
    const step = events.find((e) => e.kind === 'cockpit' && e.event === 'step');
    assert.deepEqual(step?.kind === 'cockpit' && step.event === 'step' ? step.blocks : null, [{ kind: 'text', text: 'echo: look [image, resource_link]' }]);
    const state = createTranscript();
    for (const event of events) applyEvent(state, event);
    const user = state.items.find((i) => i.kind === 'user');
    assert.deepEqual(user?.kind === 'user' && splitAttachments(user.text), { text: 'look', files: [picture, notes] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('harnesses store persists user profiles in harnesses.json and protects built-ins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'acp-harnesses-'));
  try {
    const file = join(root, 'harnesses.json');
    const harnesses = await loadHarnesses({ file, agyPath: FAKE_AGY, agyRoot: join(root, 'agy'), acpRoot: join(root, 'acp') });
    const added = await harnesses.add({ name: 'Neon Wrapper', command: [FAKE_AGY, '--neon'], base: 'agy' });
    assert.equal(added.id, 'neon-wrapper');
    assert.equal(added.base, 'agy');
    assert.equal(added.provider, 'google');
    assert.equal(added.installed, true);

    const reloaded = await loadHarnesses({ file, agyPath: FAKE_AGY, agyRoot: join(root, 'agy'), acpRoot: join(root, 'acp') });
    assert.equal(reloaded.acp('neon-wrapper')?.provider, 'google');
    await assert.rejects(() => reloaded.remove('agy'), /built-in/);
    await reloaded.remove('neon-wrapper');
    assert.equal(reloaded.acp('neon-wrapper'), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
