import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Refused } from '../daemon/refused.js';
import { createUpdates } from '../daemon/updates.js';

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

/** @param {string} cwd @param {string[]} args */
function git(cwd, ...args) {
  const run = Bun.spawnSync(['git', ...args], { cwd, env: GIT_ENV });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.toString().trim();
}

/** @param {string} repo @param {string} file @param {string} text */
async function commit(repo, file, text) {
  await writeFile(join(repo, file), text);
  git(repo, 'add', file);
  git(repo, 'commit', '-q', '-m', `change ${file}`);
}

const SETTLE_MS = 50;

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'ac-updates-test-'));
  const origin = join(dir, 'origin.git');
  const publisher = join(dir, 'publisher');
  const checkout = join(dir, 'checkout');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  git(dir, 'clone', '-q', origin, publisher);
  git(publisher, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  await commit(publisher, 'package.json', '{}\n');
  await commit(publisher, 'app.js', 'one\n');
  git(publisher, 'push', '-q', 'origin', 'main');
  git(dir, 'clone', '-q', origin, checkout);
  const counter = { restarts: 0 };
  const agents = { atWork: false };
  const updates = createUpdates({ root: checkout, restart: () => counter.restarts++, busy: () => agents.atWork, settleMs: SETTLE_MS });
  /** @param {string} [file] */
  const publish = async (file = 'app.js') => {
    await commit(publisher, file, `${Math.random()}\n`);
    git(publisher, 'push', '-q', 'origin', 'main');
  };
  return { checkout, updates, counter, agents, publish };
}

/** @param {Promise<unknown>} promise @param {number} status @param {RegExp} message */
async function refused(promise, status, message) {
  await assert.rejects(promise, (err) => err instanceof Refused && err.status === status && message.test(err.message));
}

describe('updates', () => {
  test('a newer main is offered once fetched, and taking it fast-forwards the checkout, then restarts', async () => {
    const { checkout, updates, counter, publish } = await setup();
    await publish();
    await publish();
    assert.equal((await updates.refresh())?.behind, 0, 'not fetched yet: refresh never asks GitHub');
    assert.deepEqual(await updates.check(), { behind: 2, blocked: null, updating: false, error: null, busy: false, scheduled: false });
    await updates.apply();
    assert.equal(git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'rev-parse', 'origin/main'));
    assert.equal(counter.restarts, 1);
  });

  test('uncommitted changes block the update, and leave the checkout alone', async () => {
    const { checkout, updates, counter, publish } = await setup();
    await publish();
    await writeFile(join(checkout, 'app.js'), 'edited\n');
    assert.match((await updates.check())?.blocked ?? '', /uncommitted changes/);
    const head = git(checkout, 'rev-parse', 'HEAD');
    await refused(updates.apply(), 409, /uncommitted changes/);
    assert.equal(git(checkout, 'rev-parse', 'HEAD'), head);
    assert.equal(counter.restarts, 0);
  });

  test('a checkout on another branch is not moved to main', async () => {
    const { checkout, updates, publish } = await setup();
    await publish();
    git(checkout, 'checkout', '-q', '-b', 'feat/x');
    assert.match((await updates.check())?.blocked ?? '', /on feat\/x, not main/);
    await refused(updates.apply(), 409, /feat\/x/);
  });

  test('commits main lacks block it: that would be a merge, not a fast-forward', async () => {
    const { checkout, updates, publish } = await setup();
    await publish();
    await commit(checkout, 'local.txt', 'mine\n');
    assert.match((await updates.check())?.blocked ?? '', /commits origin\/main does not/);
  });

});
