import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildMirrorArgs, isMirrorablePrompt, loadMirror, mirrorSessionId, parseMirrorConfig } from '../daemon/mirror.js';
import { inventory, destination } from '../daemon/backup-files.js';

const FAKE_MIRROR = resolve(import.meta.dir, 'fixtures/fake-mirror.js');

/** @param {string} file @param {number} expected @param {number} [timeoutMs] */
async function waitLines(file, expected, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await readFile(file, 'utf8').catch(() => '');
    const lines = text.trim() ? text.trim().split('\n') : [];
    if (lines.length >= expected) return lines.map((l) => JSON.parse(l));
    await Bun.sleep(25);
  }
  const text = await readFile(file, 'utf8').catch(() => '');
  throw new Error(`expected ${expected} log lines in ${file}, got: ${text}`);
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

  test('isMirrorablePrompt skips blank, slash commands, and shell commands', () => {
    assert.equal(isMirrorablePrompt(''), false);
    assert.equal(isMirrorablePrompt('   '), false);
    assert.equal(isMirrorablePrompt('/compact'), false);
    assert.equal(isMirrorablePrompt('!ls -la'), false);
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
        sessionsRoot: join(dir, 'sessions'),
      });
      assert.equal(mirror.view(), null);
      assert.equal(mirror.trigger({
        meta: { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv-1', harness: 'omp' },
        prompt: 'hello',
      }), false);
      await mirror.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('mirrors opted-in prompts read-only via stdin, skips same provider, inherits on fork, moves on rewind, and enforces concurrency', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cockpit-mirror-test-'));
    try {
      const logFile = join(dir, 'runs.jsonl');
      const sessionsRoot = join(dir, 'shadow-sessions');
      await writeFile(
        join(dir, 'mirror.json'),
        JSON.stringify({
          version: 1,
          enabled: true,
          defaultOn: true,
          label: 'Test Target',
          shortLabel: 'TT',
          runner: 'pi',
          binary: FAKE_MIRROR,
          provider: 'shadow-p',
          model: 'shadow-m',
          maxConcurrent: 1,
          timeoutSec: 10,
          env: { FAKE_MIRROR_LOG: logFile, FAKE_MIRROR_DELAY_MS: '120' },
        }),
      );
      const mirror = await loadMirror({
        configFile: join(dir, 'mirror.json'),
        stateFile: join(dir, 'mirror-conversations.json'),
        ompPath: FAKE_MIRROR,
        sessionsRoot,
      });

      await Bun.write(join(sessionsRoot, 'stale.jsonl'), 'old');
      const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
      await utimes(join(sessionsRoot, 'stale.jsonl'), twoDaysAgo, twoDaysAgo);

      /** @type {import('../daemon/wire.js').SessionMeta} */
      const meta1 = { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv_1', harness: 'omp' };
      mirror.expect('s_1', undefined, { isNew: true });
      mirror.heard({ kind: 'session', meta: meta1, seq: 1, at: 1, session: 's_1' });
      assert.equal(mirror.enabledFor(meta1), true);

      // Same-provider session is skipped.
      assert.equal(mirror.trigger({ meta: meta1, prompt: 'self prompt', provider: 'shadow-p' }), false);

      // Normal prompt (including leading hyphen / file mention) pipes over stdin; concurrent second prompt is skipped.
      assert.equal(mirror.trigger({ meta: meta1, prompt: '- @README.md explain the daemon', provider: 'anthropic' }), true);
      assert.equal(mirror.trigger({ meta: meta1, prompt: 'second while busy', provider: 'anthropic' }), false);

      const [first] = await waitLines(logFile, 1);
      assert.equal(first.stdin, '- @README.md explain the daemon');
      assert.equal(first.active, '1');
      assert.equal(first.offline, '1');
      assert.equal(first.argv[first.argv.indexOf('--tools') + 1], 'read,grep,find,ls');
      assert.equal(await Bun.file(join(sessionsRoot, 'stale.jsonl')).exists(), false);

      while (mirror.activeCount() > 0) await Bun.sleep(15);
      await mirror.moved('conv_1', 'conv_1b');
      assert.equal(mirror.view()?.conversations['conv_1'], undefined);
      assert.equal(mirror.view()?.conversations['conv_1b'], true);

      /** @type {import('../daemon/wire.js').SessionMeta} */
      const forkedMeta = { id: 's_2', cwd: dir, resume: null, fork: '/tmp/x', sessionFile: null, status: 'ready', pid: 2, exitCode: null, error: null, startedAt: 2, ompId: 'conv_2', harness: 'omp' };
      mirror.expect('s_2', undefined, { isNew: false, parentId: 'conv_1b' });
      mirror.heard({ kind: 'session', meta: forkedMeta, seq: 2, at: 2, session: 's_2' });
      assert.equal(mirror.enabledFor(forkedMeta), true);

      await mirror.setConversation('conv_2', false);
      assert.equal(mirror.trigger({ meta: forkedMeta, prompt: 'private prompt' }), false);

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

      const logFile = join(dir, 'runs.jsonl');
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
          env: { FAKE_MIRROR_LOG: logFile },
        }),
      );

      // 1. Symlinked sessionsRoot must abort without touching target or spawning.
      const linkedRoot = join(dir, 'linked-sessions');
      await symlink(outside, linkedRoot);
      const m1 = await loadMirror({
        configFile: join(dir, 'mirror.json'),
        stateFile: join(dir, 'mirror-conversations.json'),
        ompPath: FAKE_MIRROR,
        sessionsRoot: linkedRoot,
      });
      /** @type {import('../daemon/wire.js').SessionMeta} */
      const meta = { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv_sym', harness: 'omp' };
      await m1.setConversation('conv_sym', true);
      assert.equal(m1.trigger({ meta, prompt: 'check symlink' }), true);
      while (m1.activeCount() > 0) await Bun.sleep(15);
      assert.equal(await Bun.file(logFile).exists(), false);
      assert.equal(await Bun.file(targetFile).exists(), true);
      await m1.stop();

      // 2. Real sessionsRoot containing a symlink entry must not delete the symlink's target.
      const realRoot = join(dir, 'real-sessions');
      await Bun.write(join(realRoot, 'old.jsonl'), 'old');
      await utimes(join(realRoot, 'old.jsonl'), twoDaysAgo, twoDaysAgo);
      await symlink(targetFile, join(realRoot, 'link.jsonl'));
      const m2 = await loadMirror({
        configFile: join(dir, 'mirror.json'),
        stateFile: join(dir, 'mirror-conversations.json'),
        ompPath: FAKE_MIRROR,
        sessionsRoot: realRoot,
      });
      assert.equal(m2.trigger({ meta, prompt: 'prune safely' }), true);
      await waitLines(logFile, 1);
      while (m2.activeCount() > 0) await Bun.sleep(15);
      assert.equal(await Bun.file(join(realRoot, 'old.jsonl')).exists(), false);
      assert.equal(await Bun.file(targetFile).exists(), true);
      await m2.stop();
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
