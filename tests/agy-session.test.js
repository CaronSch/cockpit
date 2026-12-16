import { test, expect } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchAgy } from '../daemon/agy-session.js';
import { composeMessage, splitAttachments } from '../src/omp/message.js';
import { applyEvent, createTranscript } from '../src/omp/transcript.js';
/** @import { SessionEventBody } from '../daemon/omp-session.js' */

const FAKE_AGY = resolve(import.meta.dir, 'fixtures/fake-agy.js');

/** @param {() => boolean} done */
async function until(done, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await Bun.sleep(10);
  }
}

/** A session on the fake agy, and what it emitted, each with the time stamped on it. @param {string} root @param {string | null} resume */
async function start(root, resume = null) {
  /** @type {Array<SessionEventBody & { at: number }>} */
  const events = [];
  const session = launchAgy({ id: 's', cwd: root, resume, root: join(root, 'agy'), agyPath: FAKE_AGY, emit: (e) => events.push({ ...e, at: events.length + 1 }) });
  await until(() => session.meta().status !== 'starting');
  assert.equal(session.meta().status, 'ready', session.meta().error ?? 'not ready');
  return { session, events };
}

/** Whether the turn under way ended: its prompt answered. @param {SessionEventBody[]} events */
const turnsEnded = (events) => events.filter((e) => e.kind === 'acp' && e.answers === 'session/prompt').length;

test('an Antigravity conversation is kept in its journal, and woken shows it again with the settings it had', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agy-session-'));
  const first = await start(root);
  const file = /** @type {string} */ (first.session.meta().sessionFile);
  expect(file.startsWith(join(root, 'agy'))).toBe(true);
  assert.deepEqual(await first.session.prompt('hello'), { ok: true });
  await until(() => turnsEnded(first.events) === 1);
  assert.deepEqual(await first.session.setOption('thought_level', 'low'), { ok: true });
  await first.session.close();

  const [header, ...entries] = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual([header.type, header.harness, header.id, header.cwd], ['session', 'agy', first.session.meta().ompId, root]);
  // Everything said, both ways, and what happened before the journal could be opened.
  assert.ok(entries.some((e) => e.dir === 'out' && e.message.method === 'initialize'));
  assert.ok(entries.some((e) => e.dir === 'in' && e.message.params?.update?.content?.text === 'echo: hello'));
  // Each with the time it was shown at, so what is read back is what was shown (decision reviews and comments find theirs).
  assert.deepEqual(entries.map((e) => e.at), first.events.flatMap((e) => (e.kind === 'acp' ? [e.at] : [])));

  // Woken, it is the same conversation: the journal's traffic shown first, the thinking level as it was.
  const second = await start(root, file);
  assert.equal(second.session.meta().ompId, first.session.meta().ompId);
  const history = second.events.find((e) => e.kind === 'acp-history');
  assert.ok(history?.kind === 'acp-history' && history.entries.some((e) => e.dir === 'out' && e.message.params?.prompt?.[0]?.text === 'hello'));
  assert.ok(second.events.some((e) => e.kind === 'acp' && e.dir === 'out' && e.message.method === 'session/set_config_option' && e.message.params.value === 'low'));
  assert.deepEqual(await second.session.prompt('again'), { ok: true });
  await until(() => turnsEnded(second.events) === 1);
  await second.session.close();
  const after = (await readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(after.filter((e) => e.type === 'session').length, 1, 'one journal, added to');
  assert.ok(after.some((e) => e.message?.params?.update?.content?.text === 'echo: again'));
});

test('a permission is answered by the option its dialog picked, and stopping answers one still open as cancelled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agy-session-'));
  const { session, events } = await start(root);
  /** @param {number} n */
  const asked = (n) => until(() => events.filter((e) => e.kind === 'acp' && e.message.method === 'session/request_permission').length === n);
  const said = () => events.flatMap((e) => (e.kind === 'acp' && e.message.params?.update?.content?.text ? [e.message.params.update.content.text] : []));

  await session.prompt('ask to edit');
  await asked(1);
  // One message at a time: ACP has no steering.
  assert.equal((await session.prompt('and this')).ok, false);
  session.respondUi({ id: '1', value: 'Deny' });
  await until(() => turnsEnded(events) === 1);
  assert.deepEqual(said(), ['answered: deny']);

  await session.prompt('ask again');
  await asked(2);
  assert.deepEqual(await session.stop(), { stopped: true, restored: [] });
  assert.deepEqual(said(), ['answered: deny', 'answered: cancelled']);
  const answers = events.filter((e) => e.kind === 'acp' && e.dir === 'out' && e.answers === 'session/request_permission');
  assert.deepEqual(answers.map((e) => e.kind === 'acp' && e.message.result.outcome), [{ outcome: 'selected', optionId: 'deny' }, { outcome: 'cancelled' }]);
  await session.close();
});

test('files attached to a prompt go to Antigravity as an image and a link, and come back as attachments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agy-session-'));
  const picture = join(root, 'shot one.png');
  const notes = join(root, 'notes.txt');
  await writeFile(picture, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(notes, 'alpha\n');
  const { session, events } = await start(root);
  await session.prompt(composeMessage('look', [], [picture, notes]));
  await until(() => turnsEnded(events) === 1);
  await session.close();
  const said = events.flatMap((e) => (e.kind === 'acp' && e.message.params?.update?.content?.text ? [e.message.params.update.content.text] : []));
  assert.deepEqual(said, ['echo: look [image, resource_link]']);
  // The window shows the prompt as it was written: its text, the files as attachments.
  const state = createTranscript();
  for (const event of events) if (event.kind === 'acp') applyEvent(state, { ...event, seq: 0, at: 0, session: 's' });
  const user = state.items.find((i) => i.kind === 'user');
  assert.deepEqual(user?.kind === 'user' && splitAttachments(user.text), { text: 'look', files: [picture, notes] });
});
