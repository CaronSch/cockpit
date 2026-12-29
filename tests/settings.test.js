import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSettingsPatch, loadSettings } from '../daemon/settings.js';

const dir = await mkdtemp(join(tmpdir(), 'ac-settings-test-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

test('memory starts in Cockpit’s own store in a new install only, never in one that ran before', async () => {
  const fresh = join(dir, 'fresh.json');
  assert.equal((await loadSettings({ file: fresh, firstRun: true })).all().memory, 'cockpit');
  assert.equal((await loadSettings({ file: fresh })).all().memory, 'cockpit');

  assert.equal((await loadSettings({ file: join(dir, 'never-written.json') })).all().memory, 'off');
  const existing = join(dir, 'existing.json');
  await Bun.write(existing, JSON.stringify({ version: 1, settings: { setupDone: true, plans: true } }));
  assert.equal((await loadSettings({ file: existing, firstRun: true })).all().memory, 'off');
});

test('a settings file saved while new conversations could start mirrored still loads', async () => {
  const file = join(dir, 'mirror-default.json');
  await Bun.write(file, JSON.stringify({ version: 1, settings: { setupDone: true, mirrorNewConversations: true } }));
  const loaded = (await loadSettings({ file })).all();
  assert.equal(loaded.setupDone, true);
  assert.equal('mirrorNewConversations' in loaded, false);
});

test('a settings file saved while Cockpit compacted idle conversations itself still loads', async () => {
  const file = join(dir, 'idle-compaction.json');
  await Bun.write(file, JSON.stringify({ version: 1, settings: { setupDone: true, idleCompaction: false } }));
  const loaded = (await loadSettings({ file })).all();
  assert.equal(loaded.setupDone, true);
  assert.equal('idleCompaction' in loaded, false);
});

test('another Git host is kept only as a name and an https link with one {n}', () => {
  const host = (/** @type {string} */ name, /** @type {string} */ pattern) => isSettingsPatch({ pullHosts: [{ name, pattern }] });
  assert.equal(host('Forge', 'https://git.example.com/#pulls?id={n}'), true);
  assert.equal(host('Forge', 'http://git.example.com/pulls/{n}'), false);
  assert.equal(host('Forge', 'https://git.example.com/pulls/'), false);
  assert.equal(host('Forge', 'https://git.example.com/{n}/{n}'), false);
  assert.equal(host(' ', 'https://git.example.com/pulls/{n}'), false);
  assert.equal(isSettingsPatch({ pullHosts: 'https://git.example.com/pulls/{n}' }), false);
});

test('the access switches kept before adding a device was the opt-in load fine and are dropped on the next save', async () => {
  for (const old of [{ remote: true }, { phones: true, computers: true }]) {
    const file = join(dir, `switches-${Object.keys(old).join('-')}.json`);
    await Bun.write(file, JSON.stringify({ version: 1, settings: { ...old, phoneUnlockMinutes: 30 } }));
    const store = await loadSettings({ file });
    assert.equal(store.all().phoneUnlockMinutes, 30, JSON.stringify(old));
    await store.set({ plans: false });
    const saved = (await Bun.file(file).json()).settings;
    assert.deepEqual(['remote', 'phones', 'computers'].filter((key) => key in saved), [], JSON.stringify(old));
  }
  assert.equal(isSettingsPatch({ phones: true }), false, 'nor does the API take them');
});
