import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildMirrorArgs, isMirrorablePrompt, loadMirror, mirrorSessionId, parseMirrorConfig } from '../daemon/mirror.js';
import { composeMessage, improvePrompt, researchPrompt } from '../src/omp/message.js';
import { inventory, destination } from '../daemon/backup-files.js';
import { OMP_CAPABILITIES } from '../src/acp/profile.js';

const FAKE_MIRROR = resolve(import.meta.dir, 'fixtures/fake-mirror.js');

/** @param {string} dir @param {string} logFile */
async function loadTestMirror(dir, logFile) {
  await writeFile(
    join(dir, 'mirror.json'),
    JSON.stringify({
      version: 1,
      enabled: true,
      defaultOn: true,
      runner: 'pi',
      binary: FAKE_MIRROR,
      provider: 'shadow-p',
      model: 'shadow-m',
      maxConcurrent: 1,
      timeoutSec: 10,
      env: { FAKE_MIRROR_LOG: logFile },
    }),
  );
  return loadMirror({
    configFile: join(dir, 'mirror.json'),
    stateFile: join(dir, 'mirror-conversations.json'),
    ompPath: FAKE_MIRROR,
  });
}

describe('mirror config and helpers', () => {
  test('parseMirrorConfig validates required fields and sanitizes env keys', () => {
    assert.equal(parseMirrorConfig(null), null);
    assert.equal(parseMirrorConfig({ version: 2, runner: 'pi', provider: 'p', model: 'm' }), null);
    assert.equal(parseMirrorConfig({ runner: 'other', provider: 'p', model: 'm' }), null);
    const parsed = parseMirrorConfig({
      version: 1,
      runner: 'pi',
      provider: 'custom',
      model: 'demo-model',
      label: 'Custom Mirror',
      shortLabel: 'CM',
      env: { GOOD_KEY: '1', 'BAD-KEY': '2' },
    });
    assert.ok(parsed);
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.defaultOn, true);
    assert.equal(parsed.label, 'Custom Mirror');
    assert.equal(parsed.shortLabel, 'CM');
    assert.deepEqual(parsed.env, { GOOD_KEY: '1' });
  });

  test('isMirrorablePrompt skips blank, commands, and rewritten /research or /improve prompts', () => {
    assert.equal(isMirrorablePrompt(''), false);
    assert.equal(isMirrorablePrompt('   '), false);
    assert.equal(isMirrorablePrompt('/compact'), false);
    assert.equal(isMirrorablePrompt('!ls -la'), false);
    const research = researchPrompt('/research heat pumps vs gas');
    assert.ok(research);
    assert.equal(isMirrorablePrompt(research), false);
    assert.equal(isMirrorablePrompt(composeMessage(research, [{ quote: 'note', comment: 'check cost' }], ['/tmp/a.txt'])), false);
    assert.equal(isMirrorablePrompt(`${research}\n\nalso check maintenance`), false);
    const improve = improvePrompt({ id: 'i1', title: 'T', goal: 'G', setup: 'S' }, null);
    assert.equal(isMirrorablePrompt(improve), false);
    assert.equal(isMirrorablePrompt(`ordinary follow-up\n\n${improve}`), false);
    assert.equal(isMirrorablePrompt('inspect daemon/mirror.js'), true);
  });

  test('buildMirrorArgs enforces read-only flags for both pi and omp runners', () => {
    const pi = buildMirrorArgs({ runner: 'pi', provider: 'p', model: 'm', sessionDir: '/tmp/s', sessionId: 'id-1' });
    assert.ok(pi.includes('--tools'));
    assert.equal(pi[pi.indexOf('--tools') + 1], 'read,grep,find,ls');
    assert.ok(pi.includes('--no-mcp'));
    assert.ok(pi.includes('--no-extensions'));
    assert.ok(pi.includes('--offline'));

    const omp = buildMirrorArgs({ runner: 'omp', provider: 'p', model: 'm', sessionDir: '/tmp/s', sessionId: 'id-1' });
    assert.ok(omp.includes('--no-tools'));
    assert.equal(omp[omp.indexOf('--tools') + 1], 'read,grep,glob');
    assert.ok(omp.includes('--no-extensions'));
    assert.ok(omp.includes('--offline'));
  });

  test('mirrorSessionId is deterministic and UUID-shaped', () => {
    const a = mirrorSessionId('conv-1');
    const b = mirrorSessionId('conv-1');
    const c = mirrorSessionId('conv-2');
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('loadMirror lifecycle and safety', () => {
  test('unconfigured mirror returns null view and does nothing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cockpit-mirror-test-'));
    try {
      const mirror = await loadMirror({
        configFile: join(dir, 'mirror.json'),
        stateFile: join(dir, 'mirror-conversations.json'),
        ompPath: '/nonexistent/omp',
      });
      assert.equal(mirror.view(), null);
      assert.equal(mirror.trigger({
        meta: { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv-1', harness: 'omp', capabilities: OMP_CAPABILITIES },
        prompt: 'hello',
      }), null);
      await mirror.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('mirrors opted-in prompts read-only via stdin, skips same provider, inherits on fork, moves on rewind, and enforces concurrency', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cockpit-mirror-test-'));
    try {
      const logFile = join(dir, 'runs.jsonl');
      const mirror = await loadTestMirror(dir, logFile);

      /** @type {import('../daemon/wire.js').SessionMeta} */
      const meta1 = { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv_1', harness: 'omp', capabilities: OMP_CAPABILITIES };
      mirror.expect('s_1', undefined, { isNew: true });
      mirror.heard({ kind: 'session', meta: meta1, seq: 1, at: 1, session: 's_1' });
      assert.equal(mirror.enabledFor(meta1), true);

      // Same-provider session is skipped.
      assert.equal(mirror.trigger({ meta: meta1, prompt: 'self prompt', provider: 'SHADOW-P' }), null);

      // Normal prompt (including leading hyphen / file mention) pipes over stdin; concurrent second prompt is skipped.
      const running = mirror.trigger({ meta: meta1, prompt: '- @README.md explain the daemon', provider: 'anthropic' });
      assert.equal(mirror.trigger({ meta: meta1, prompt: 'second while busy', provider: 'anthropic' }), null);
      await running;

      const first = JSON.parse((await readFile(logFile, 'utf8')).trim());
      assert.equal(first.stdin, '- @README.md explain the daemon');
      assert.equal(first.active, '1');
      assert.equal(first.offline, '1');
      assert.equal(first.argv[first.argv.indexOf('--tools') + 1], 'read,grep,find,ls');

      await mirror.moved('conv_1', 'conv_1b');
      assert.equal(mirror.view()?.conversations['conv_1'], undefined);
      assert.equal(mirror.view()?.conversations['conv_1b'], true);

      /** @type {import('../daemon/wire.js').SessionMeta} */
      const forkedMeta = { id: 's_2', cwd: dir, resume: null, fork: '/tmp/x', sessionFile: null, status: 'ready', pid: 2, exitCode: null, error: null, startedAt: 2, ompId: 'conv_2', harness: 'omp', capabilities: OMP_CAPABILITIES };
      mirror.expect('s_2', undefined, { isNew: false, parentId: 'conv_1b' });
      mirror.heard({ kind: 'session', meta: forkedMeta, seq: 2, at: 2, session: 's_2' });
      assert.equal(mirror.enabledFor(forkedMeta), true);

      await mirror.setConversation('conv_2', false);
      assert.equal(mirror.trigger({ meta: forkedMeta, prompt: 'private prompt' }), null);

      await mirror.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('mirror refuses symlinked sessionsRoot and does not follow symlinks when pruning', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cockpit-mirror-symlink-'));
    try {
      const outside = join(dir, 'outside');
      const targetFile = join(outside, 'keep.txt');
      await Bun.write(targetFile, 'important');
      const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
      await utimes(targetFile, twoDaysAgo, twoDaysAgo);

      // 1. Symlinked sessionsRoot must abort without touching target or spawning.
      const logFile = join(dir, 'runs.jsonl');
      const sessionsRoot = join(dir, 'mirror-sessions');
      await symlink(outside, sessionsRoot);
      const mirror = await loadTestMirror(dir, logFile);
      /** @type {import('../daemon/wire.js').SessionMeta} */
      const meta = { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv_sym', harness: 'omp', capabilities: OMP_CAPABILITIES };
      await mirror.setConversation('conv_sym', true);
      await mirror.trigger({ meta, prompt: 'check symlink' });
      assert.equal(await Bun.file(logFile).exists(), false);
      assert.equal(await Bun.file(targetFile).exists(), true);

      // 2. Real sessionsRoot containing a symlink entry must not delete the symlink's target.
      await rm(sessionsRoot);
      await Bun.write(join(sessionsRoot, 'old.jsonl'), 'old');
      await utimes(join(sessionsRoot, 'old.jsonl'), twoDaysAgo, twoDaysAgo);
      await symlink(targetFile, join(sessionsRoot, 'link.jsonl'));
      await mirror.trigger({ meta, prompt: 'prune safely' });
      assert.equal(JSON.parse((await readFile(logFile, 'utf8')).trim()).stdin, 'prune safely');
      assert.equal(await Bun.file(join(sessionsRoot, 'old.jsonl')).exists(), false);
      assert.equal(await Bun.file(targetFile).exists(), true);
      await mirror.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('mirror config, state, and sessions files are excluded from backups', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cockpit-mirror-backup-'));
    try {
      const roots = { home, state: join(home, 'cockpit'), agent: join(home, 'omp', 'agent'), sessions: join(home, 'journals'), claude: join(home, 'claude') };
      await Bun.write(join(roots.state, 'mirror.json'), '{"version":1}');
      await Bun.write(join(roots.state, 'mirror-conversations.json'), '{"version":1,"conversations":{}}');
      await Bun.write(join(roots.state, 'mirror-sessions', 'shadow.jsonl'), '{}');
      const { files } = await inventory(roots);
      assert.deepEqual(files, []);
      assert.throws(() => destination(roots, 'state/mirror.json'), /backup path/);
      assert.throws(() => destination(roots, 'state/mirror-conversations.json'), /backup path/);
      assert.throws(() => destination(roots, 'state/mirror-sessions/shadow.jsonl'), /backup path/);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
