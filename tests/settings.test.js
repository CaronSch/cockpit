import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSettings } from '../daemon/settings.js';

const dir = await mkdtemp(join(tmpdir(), 'ac-settings-test-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

test('memory starts in Cockpit’s own store in a new install only, never in one that ran before', async () => {
  // A new install's first run: on, and written, so the next run (no longer the first) keeps it.
  const fresh = join(dir, 'fresh.json');
  assert.equal((await loadSettings({ file: fresh, firstRun: true })).all().memory, 'cockpit');
  assert.equal((await loadSettings({ file: fresh })).all().memory, 'cockpit');

  // An install that ran before must not start loading memory it never chose: with no settings
  // file (Setup skipped, nothing ever switched) and with one that predates the key.
  assert.equal((await loadSettings({ file: join(dir, 'never-written.json') })).all().memory, 'off');
  const existing = join(dir, 'existing.json');
  await Bun.write(existing, JSON.stringify({ version: 1, settings: { setupDone: true, plans: true } }));
  assert.equal((await loadSettings({ file: existing, firstRun: true })).all().memory, 'off');
});
