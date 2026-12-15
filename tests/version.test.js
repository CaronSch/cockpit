import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cockpitVersion } from '../daemon/version.js';

// Use actual merges: dropping a docs-only commit or counting both parents silently renumbers
// every later release. Start at the package version, with a feature already in the base.
test('one release per PR, by impact and breadth of runtime changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cockpit-version-'));
  /** @param {...string} args */
  function git(...args) {
    const run = Bun.spawnSync(['git', ...args], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
    });
    if (!run.success) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.toString().trim();
  }
  /** @param {string} message @param {...string} files */
  async function commit(message, ...files) {
    for (const file of files) await Bun.write(join(root, file), message);
    if (files.length) git('add', '--', ...files);
    git('commit', '--allow-empty', '-m', message);
  }
  try {
    git('init', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    await commit('feat: before releases', 'src/app.js');
    const base = git('rev-parse', 'HEAD');
    const version = () => cockpitVersion(root, base);

    await commit('docs: examples (#1)', ...Array.from({ length: 12 }, (_, i) => `docs/${i}.md`));
    assert.equal(await version(), '0.1.1');
    git('checkout', '-b', 'feature');
    await commit('feat: something new', 'src/app.js');
    await commit('fix: adjust it', 'src/app.js');
    git('checkout', 'main');
    git('merge', '--no-ff', 'feature', '-m', 'Merge pull request #2 from test/feature\n\nfeat(ui): add a window');
    assert.equal(await version(), '0.2.0');

    await commit('fix: labels (#3)', 'index.html');
    await commit('fix: phone labels (#3)', 'phone.html');
    assert.equal(await version(), '0.2.1');
    await commit('refactor: share a parser (#4)', ...Array.from({ length: 10 }, (_, i) => `daemon/${i}.js`));
    assert.equal(await version(), '0.3.0');
    await commit('feat: use the parser (#5)');
    assert.equal(await version(), '0.4.0');
    await commit('refactor(api)!: change the format (#6)');
    assert.equal(await version(), '1.0.0');
    await commit('feat: another change (#7)\n\nBREAKING CHANGE: requires a new client');
    await commit('fix: correct a typo');
    await commit('fix: another typo');
    assert.equal(await version(), '2.0.2');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
