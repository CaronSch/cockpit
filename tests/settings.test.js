import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSettings } from '../daemon/settings.js';

const dir = await mkdtemp(join(tmpdir(), 'ac-settings-test-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

test('shared memory starts on in a new install and stays off in one whose settings predate it', async () => {
  const fresh = await loadSettings({ file: join(dir, 'fresh.json') });
  assert.equal(fresh.all().memory, true);

  // An install that has run agents has a settings file without the key: its agents must not start
  // loading memory it never chose, so the key it lacks reads as off.
  const existing = join(dir, 'existing.json');
  await Bun.write(existing, JSON.stringify({ version: 1, settings: { setupDone: true, plans: true } }));
  assert.equal((await loadSettings({ file: existing })).all().memory, false);

  // A new install's choice is kept as it is written, and so is a later change.
  await fresh.set({ setupDone: true });
  assert.equal((await Bun.file(join(dir, 'fresh.json')).json()).settings.memory, true);
  const reread = await loadSettings({ file: join(dir, 'fresh.json') });
  assert.equal(reread.all().memory, true);
  await reread.set({ memory: false });
  assert.equal((await loadSettings({ file: join(dir, 'fresh.json') })).all().memory, false);
});
