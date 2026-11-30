import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findWikiTarget, pickWikiTarget } from '../daemon/vaults.js';

test('a wiki link finds its note as Obsidian does: beside the note, then from the top, then the shortest path ending in it', () => {
  const files = ['Plan.md', 'Projects/Plan.md', 'Projects/Cockpit/Plan.md', 'Archive/Old/Ideas.md', 'Inbox/Ideas.md', 'Assets/chart.png'];
  assert.equal(pickWikiTarget(files, 'Plan', 'Projects/Cockpit'), 'Projects/Cockpit/Plan.md');
  assert.equal(pickWikiTarget(files, 'Plan', 'Inbox'), 'Plan.md');
  assert.equal(pickWikiTarget(files, 'projects/plan', ''), 'Projects/Plan.md');
  assert.equal(pickWikiTarget(files, 'ideas', ''), 'Inbox/Ideas.md');
  assert.equal(pickWikiTarget(files, 'chart.png', 'Inbox'), 'Assets/chart.png');
  assert.equal(pickWikiTarget(files, 'Nowhere', ''), null);
});

test('a wiki link names a note only in the vault its text is in, never outside it or in a hidden folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ac-vaults-'));
  try {
    const vault = join(root, 'Vault');
    for (const dir of ['.obsidian', 'Projects/Cockpit', 'Inbox', '.trash']) await mkdir(join(vault, dir), { recursive: true });
    for (const file of ['Plan.md', 'Projects/Plan.md', 'Projects/Cockpit/Plan.md', 'Inbox/Ideas.md', '.trash/Gone.md']) await writeFile(join(vault, file), '# note\n');
    await writeFile(join(root, 'secret.md'), 'outside the vault');
    /** @param {string} target @param {string} from */
    const found = async (target, from) => (await findWikiTarget(target, join(vault, from))).path;
    assert.equal(await found('Plan', 'Projects/Cockpit'), join(vault, 'Projects/Cockpit/Plan.md'));
    assert.equal(await found('Plan', 'Inbox'), join(vault, 'Plan.md'));
    assert.equal(await found('projects/plan', ''), join(vault, 'Projects/Plan.md'));
    assert.equal(await found('ideas', 'Projects'), join(vault, 'Inbox/Ideas.md'));
    for (const target of ['Gone', '.trash/Gone', '../secret', '../../../etc/passwd', '/etc/passwd']) assert.equal(await found(target, 'Inbox'), null, target);
    assert.deepEqual(await findWikiTarget('Plan', root), { vault: null, path: null });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
