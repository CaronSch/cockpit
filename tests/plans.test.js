import { afterAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPlans } from '../daemon/plans.js';

const dir = await mkdtemp(join(tmpdir(), 'ac-plans-test-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

test('a plan moved by a rewind is read back by the next daemon: none where it was, whole where it went', async () => {
  const before = createPlans({ dir });
  const meta = /** @type {any} */ ({ ompId: 'conv-old', cwd: '/tmp/repo' });
  const started = await before.call(meta, { op: 'new', title: 'Ship it', plan: 'Do the thing.' });
  assert.match(started.text, /^Plan started/);
  await before.moved('conv-old', 'conv-new');

  // The rewound conversation's file now says it has no plan. A daemon reading it must take that as
  // none, not as a broken file: the throw that once followed went unhandled and ended the daemon.
  assert.deepEqual(await Bun.file(join(dir, 'conv-old.json')).json(), { version: 1, plan: null });
  const after = createPlans({ dir });
  assert.equal(await after.plan('conv-old'), null);
  assert.equal((await after.plan('conv-new'))?.title, 'Ship it');
  assert.deepEqual((await after.list()).map((p) => p.ompId), ['conv-new']);
});
