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

/** How long no agent must be at work before a scheduled update is taken, here. */
const SETTLE_MS = 50;

/**
 * GitHub (a bare `origin`), someone pushing to its `main`, and Cockpit's checkout cloned from
 * it, with the updates of that checkout; `restarts` counts the restarts it asked for, and
 * `agents.atWork` is whether an agent is at work, as main.js tells it from the hub.
 */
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
  /** Pushes a new commit to `main` on GitHub. @param {string} [file] */
  const publish = async (file = 'app.js') => {
    await commit(publisher, file, `${Math.random()}\n`);
    git(publisher, 'push', '-q', 'origin', 'main');
  };
  return { checkout, updates, counter, agents, publish };
}

/** Waits until `done` holds, failing after a few seconds. @param {() => boolean} done */
async function until(done) {
  for (const start = Date.now(); !done(); await Bun.sleep(10)) {
    if (Date.now() - start > 5000) assert.fail('timed out');
  }
}

/** Long enough for a scheduled update to have been taken, had it been due. */
const longAfterSettling = () => Bun.sleep(SETTLE_MS * 8);

/** @param {Promise<unknown>} promise @param {number} status @param {RegExp} message */
async function refused(promise, status, message) {
  await assert.rejects(promise, (err) => err instanceof Refused && err.status === status && message.test(err.message));
}

describe('updates', () => {
  test('nothing is offered while the checkout has all of main', async () => {
    const { updates } = await setup();
    assert.deepEqual(await updates.check(), { behind: 0, blocked: null, updating: false, error: null, busy: false, scheduled: false });
    await refused(updates.apply(), 409, /up to date/);
  });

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

  test('a pull made by hand ends the offer on the next refresh, without fetching', async () => {
    const { checkout, updates, publish } = await setup();
    await publish();
    assert.equal((await updates.check())?.behind, 1);
    git(checkout, 'merge', '-q', '--ff-only', 'origin/main');
    assert.equal((await updates.refresh())?.behind, 0);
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

  test('an update that changes dependencies is offered, but not taken from here', async () => {
    const { updates, counter, publish } = await setup();
    await publish('package.json');
    const state = await updates.check();
    assert.equal(state?.behind, 1);
    assert.match(state?.blocked ?? '', /dependencies/);
    await refused(updates.apply(), 409, /dependencies/);
    assert.equal(counter.restarts, 0);
  });

  test('a directory that is no git checkout offers nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ac-updates-none-'));
    const updates = createUpdates({ root: dir, restart: () => assert.fail('restarted') });
    assert.equal(await updates.check(), null);
    await refused(updates.apply(), 409, /up to date/);
  });

  describe('scheduled', () => {
    test('while an agent is at work it waits, and is taken once none has been for a while', async () => {
      const { checkout, updates, counter, agents, publish } = await setup();
      await publish();
      agents.atWork = true;
      assert.equal((await updates.check())?.busy, true);
      assert.equal((await updates.schedule(true))?.scheduled, true);
      await longAfterSettling();
      assert.equal(counter.restarts, 0, 'not taken while an agent is at work');
      agents.atWork = false;
      updates.activityChanged();
      assert.equal(updates.state()?.busy, false);
      await until(() => counter.restarts === 1);
      assert.equal(git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'rev-parse', 'origin/main'));
      assert.equal(updates.state()?.scheduled, false);
    });

    test('cancelled before the agents finish, it is never taken', async () => {
      const { checkout, updates, counter, agents, publish } = await setup();
      await publish();
      agents.atWork = true;
      await updates.check();
      await updates.schedule(true);
      assert.equal((await updates.schedule(false))?.scheduled, false);
      const head = git(checkout, 'rev-parse', 'HEAD');
      agents.atWork = false;
      updates.activityChanged();
      await longAfterSettling();
      assert.equal(counter.restarts, 0);
      assert.equal(git(checkout, 'rev-parse', 'HEAD'), head);
    });

    test('an agent set to work while it waits to be taken starts the wait over', async () => {
      const { updates, counter, agents, publish } = await setup();
      await publish();
      await updates.check();
      await updates.schedule(true); // no agent at work: taken in SETTLE_MS, unless one starts
      agents.atWork = true;
      updates.activityChanged();
      await longAfterSettling();
      assert.equal(counter.restarts, 0, 'not taken: an agent started before the wait was over');
      agents.atWork = false;
      updates.activityChanged();
      await until(() => counter.restarts === 1);
    });

    test('none is scheduled when there is no update to take, or it is blocked', async () => {
      const { updates, publish } = await setup();
      await updates.check();
      await refused(updates.schedule(true), 409, /up to date/);
      await publish('package.json');
      await updates.check();
      await refused(updates.schedule(true), 409, /dependencies/);
      assert.equal(updates.state()?.scheduled, false);
    });
  });
});
