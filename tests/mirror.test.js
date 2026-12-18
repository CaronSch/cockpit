import { test, describe, beforeEach, afterEach } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadMirror, mirrorArgs } from '../daemon/mirror.js';
import { inherited } from '../src/omp/fork-family.js';
import { inventory, destination } from '../daemon/backup-files.js';

const FAKE_OMP = resolve(import.meta.dir, 'fixtures/fake-mirror.js');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

/** @type {string} */
let dir;
/** @type {string} */
let log;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'cockpit-mirror-')));
  log = join(dir, 'runs.jsonl');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** @param {{ provider: string, modelId: string } | null} target */
const mirrorWith = (target) =>
  loadMirror({ stateFile: join(dir, 'mirror-conversations.json'), ompPath: FAKE_OMP, settings: { all: () => /** @type {any} */ ({ mirrorModel: target && { ...target, name: 'M' } }) } });

/** @returns {Promise<Array<{ argv: string[], stdin: string, cwd: string }>>} */
const runs = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

/** @param {string} ompId @returns {import('../daemon/wire.js').SessionMeta} */
const meta = (ompId) => /** @type {any} */ ({ id: `s-${ompId}`, ompId, cwd: dir });

describe('prompt mirroring', () => {
  test('a mirror gets read-only tools and none of the user’s agent instructions', () => {
    const args = mirrorArgs({ provider: 'p', modelId: 'org/m' }, '/sessions', A);
    const after = (/** @type {string} */ flag) => args[args.indexOf(flag) + 1];
    assert.equal(after('--model'), 'p/org/m');
    assert.ok(args.includes('--no-tools'));
    assert.equal(after('--tools'), 'read,grep,glob');
    for (const flag of ['--no-context-files', '--no-rules', '--no-skills']) assert.ok(args.includes(flag), flag);
    assert.equal(after('--session-id'), mirrorArgs({ provider: 'q', modelId: 'n' }, '/other', A)[args.indexOf('--session-id') + 1], 'one mirror session per conversation');
  });

  test('a mirrored prompt runs in the conversation’s directory, and the choice is kept', async () => {
    const mirror = await mirrorWith({ provider: 'p', modelId: 'm' });
    await mirror.prompted(meta(A), 'look at x', 'anthropic');
    const [run] = await runs();
    assert.equal(run.stdin, 'look at x');
    assert.equal(run.cwd, dir);
    assert.equal(mirror.choices()[A], true);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'mirror-conversations.json'), 'utf8')), { version: 1, conversations: { [A]: true } });
  });

  test('nothing runs when the toggle is off, for the target’s own provider, or for a command', async () => {
    const mirror = await mirrorWith({ provider: 'p', modelId: 'm' });
    await mirror.prompted(meta(A), false, 'anthropic');
    await mirror.prompted(meta(B), 'same model', 'p');
    await mirror.prompted(meta(B), '/compact', 'anthropic');
    assert.deepEqual(await runs(), []);
    assert.deepEqual(mirror.choices(), { [A]: false, [B]: true });
  });

  test('with no mirror model set nothing is mirrored or kept', async () => {
    const mirror = await mirrorWith(null);
    await mirror.prompted(meta(A), 'hello', 'anthropic');
    assert.deepEqual(await runs(), []);
    assert.equal(await Bun.file(join(dir, 'mirror-conversations.json')).exists(), false);
  });

  test('the latest choice comes last, for a new conversation to start with', async () => {
    const mirror = await mirrorWith({ provider: 'p', modelId: 'm' });
    await mirror.choose(A, true);
    await mirror.choose(B, false);
    assert.equal(Object.values(mirror.choices()).at(-1), false);
    await mirror.prompted(meta(A), 'again', 'anthropic');
    assert.deepEqual(Object.entries(JSON.parse(await readFile(join(dir, 'mirror-conversations.json'), 'utf8')).conversations).at(-1), [A, true]);
  });

  test('a rewound conversation keeps its choice under its new id', async () => {
    const mirror = await mirrorWith({ provider: 'p', modelId: 'm' });
    await mirror.choose(A, true);
    await mirror.moved(A, B);
    assert.deepEqual(mirror.choices(), { [B]: true });
  });

  test('a fork without a choice of its own follows the nearest conversation it was forked from', () => {
    const C = '33333333-3333-4333-8333-333333333333';
    const forks = { [B]: { parent: A, title: null }, [C]: { parent: B, title: null } };
    assert.equal(inherited(forks, { [A]: true }, C), true);
    assert.equal(inherited(forks, { [A]: true, [B]: false }, C), false);
    assert.equal(inherited(forks, {}, C), undefined);
  });

  test('mirror choices and sessions stay out of backups', async () => {
    const roots = { home: dir, state: join(dir, 'cockpit'), agent: join(dir, 'omp', 'agent'), sessions: join(dir, 'journals'), claude: join(dir, 'claude') };
    await Bun.write(join(roots.state, 'mirror-conversations.json'), '{"version":1,"conversations":{}}');
    await Bun.write(join(roots.state, 'mirror-sessions', 'shadow.jsonl'), '{}');
    assert.deepEqual((await inventory(roots)).files, []);
    for (const path of ['state/mirror-conversations.json', 'state/mirror-sessions/shadow.jsonl']) assert.throws(() => destination(roots, path), /backup path/);
  });
});
