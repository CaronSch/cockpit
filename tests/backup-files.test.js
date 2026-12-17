import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { checkBlobs, destination, inventory } from '../daemon/backup-files.js';

/** @param {string} home */
function configured(home) {
  return { home, state: join(home, 'cockpit'), agent: join(home, 'omp', 'agent'), sessions: join(home, 'journals'), claude: join(home, 'claude') };
}

/** @param {string} file @param {string | Uint8Array} [contents] */
async function put(file, contents = 'example') {
  await Bun.write(file, contents);
}

test('a portable inventory finds all memory trees and both archives without walking unrelated project or account data', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cockpit-catalog-'));
  try {
    const roots = configured(home);
    const hash = 'a'.repeat(64);
    const entries = [
      ['claude/projects/-Users-test-A/memory/MEMORY.md', 'memories'],
      ['claude/projects/-Users-test-A/memory/auth.md', 'memories'],
      ['claude/projects/-Users-test-B/memory/topics/diagram.png', 'memories'],
      ['agent/memories/--Users-test-A--/learned.md', 'memories'],
      ['state/memory/-Users-test-A/MEMORY.md', 'memories'],
      ['state/memory/-Users-test-A/topics/diagram.png', 'memories'],
      ['agent/managed-skills/generated/SKILL.md', 'memories'],
      ['sessions/-A/one.jsonl', 'sessions'],
      ['sessions/-A/one/worker.jsonl', 'sessions'],
      ['sessions/-A/one/worker/local/3.log', 'sessions'],
      ['sessions/-A/one/7.bash.log', 'sessions'],
      ['sessions/-A/one/worker.md', 'sessions'],
      ['sessions/-A/one/btw-history/entry-ab12.json', 'sessions'],
      ['state/agy/sessions/-A/four.jsonl', 'sessions'],
      ['state/acp/sessions/-A/five.jsonl', 'sessions'],
      ['state/archive/sessions/-A/two.jsonl', 'archive'],
      ['state/archive/agy/-A/six.jsonl', 'archive'],
      ['state/archive/acp/-A/seven.jsonl', 'archive'],
      ['agent/archive/sessions/-B/three.jsonl.gz', 'archive'],
      ['agent/archive/sessions/-B/three/local/result.csv', 'archive'],
      [`agent/blobs/${hash}`, 'blobs'],
      [`agent/blobs/${hash}.png`, 'blobs'],
      ['state/scratchpads/note.md', 'notes'],
      ['state/scratchpads/note.assets/photo.jpg', 'notes'],
      ['state/attachments/2026-01-01/report.pdf', 'attachments'],
      ['state/workspaces.json', 'workspaces'],
      ['state/connectors.json', 'settings'],
      ['state/annotations/one.json', 'metadata'],
      ['state/schedule.json', 'automation'],
      ['state/harnesses.json', 'agent'],
      ['claude/CLAUDE.md', 'agent'],
      ['agent/config.yml', 'agent'],
      ['agent/extensions/tool/index.ts', 'agent'],
      ['agent/skills/review/scripts/run.sh', 'agent'],
    ];
    for (const [path] of entries) {
      const [prefix, ...parts] = path.split('/');
      const root = roots[/** @type {keyof typeof roots} */ (prefix)];
      await put(join(root, ...parts));
    }
    // Cockpit's memory: only a project's own folder, never a cleanup's copy or the folder it replaced.
    for (const path of ['token', 'phone-passkeys.json', 'push.json', 'phone-tls.json', 'restart.json', 'scratchpads/note.md.1.tmp', 'memory/stray.md', 'memory/-Users-test-A.cleanup/MEMORY.md', 'memory/-Users-test-A.before-cleanup-2026-12-16T160000/MEMORY.md']) await put(join(roots.state, path));
    for (const path of ['agent.db', 'secrets.yml', 'sessions/-wrong/other.jsonl', 'extensions/tool/.env', 'extensions/tool/node_modules/lib/index.js']) await put(join(roots.agent, path));
    await put(join(roots.claude, 'projects/-Users-test-A/unrelated.jsonl'));
    await put(join(roots.sessions, '-A/.one.jsonl.lock.os'));
    // Only what omp writes beside a journal: nothing an agent started there would read as configuration.
    for (const path of ['mcp.json', '.mcp.json', '.omp/mcp.json', 'worker/settings.json', 'local/.claude/x.md']) await put(join(roots.sessions, '-A/one', path));
    await symlink(roots.state, join(roots.agent, 'skills', 'linked'));
    await symlink(join(roots.state, 'token'), join(roots.claude, 'projects/-Users-test-A/memory/linked.md'));
    const { files, warnings } = await inventory(roots);
    assert.deepEqual(files.map(({ path, group }) => [path, group]).sort(), entries.sort());
    assert.ok(warnings.some((warning) => warning.includes('agent/skills/linked')));
    assert.ok(warnings.some((warning) => warning.includes('linked.md')));
    const other = configured(join(home, 'restored'));
    for (const { file, path, group } of files) {
      assert.deepEqual(destination(other, path), { file: file.replace(home, other.home), group });
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('an archive cannot select a new root, escape a tree, alias a filename or overwrite local credentials', () => {
  const roots = configured('/synthetic');
  for (const path of [
    'home/.profile', 'constructor/skills/a', '/agent/AGENTS.md', 'agent/skills/../secrets.yml',
    'agent/skills/a\\..\\b', 'agent/skills/a//b', 'agent/skills/./b', 'agent/skills/file:stream',
    'agent/skills/a\0b', 'agent/skills/\ud800.md',
    'agent/skills', 'agent/sessions/proj/chat.jsonl', 'agent/blobs/not-a-hash', 'sessions/p/not-a-journal',
    'sessions/p/x/mcp.json', 'sessions/p/x/.mcp.json', 'sessions/p/x/.omp/mcp.json', 'sessions/p/x/sub/.mcp.json',
    'agent/archive/sessions/p/x/mcp.json', 'state/archive/sessions/p/x/local/.omp/mcp.json',
    'agent/auth.json', 'agent/agent.db', 'agent/skills/tool/.env.local', 'agent/extensions/x/credentials.json',
    'agent/skills/tool/.git/config', 'agent/skills/tool/key.pem', 'agent/skills/tool/node_modules/x/main.js',
    'claude/projects/project/history.jsonl', 'claude/projects/project/other/memory/MEMORY.md',
    'state/token', 'state/phone-tls.json', 'state/restart.json', 'state/archive/token', 'state/archive/sessions',
  ]) assert.throws(() => destination(roots, path), /backup path/, path);
});

test('a linked agent root cannot be followed indirectly through the configured sessions directory', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cockpit-root-link-'));
  try {
    const roots = configured(home);
    roots.sessions = join(roots.agent, 'sessions');
    await put(join(home, 'outside/agent/sessions/-p/a.jsonl'));
    await symlink(join(home, 'outside'), join(home, 'omp'));
    const { files, warnings } = await inventory(roots);
    assert.deepEqual(files, []);
    assert.ok(warnings.some((warning) => warning.includes('sessions') && warning.includes('symbolic link')));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('blob checks span chunks and compressed archives, including torn records and missing bare hashes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cockpit-blob-'));
  try {
    const roots = configured(home);
    const present = 'a'.repeat(64);
    const absent = 'b'.repeat(64);
    const archived = 'c'.repeat(64);
    await put(join(roots.agent, 'blobs', present));
    await put(join(roots.agent, 'blobs', `${absent}.jpg`));
    await put(join(roots.sessions, '-p/one.jsonl'), `"blob:sha256:${present}"\n"blob:sha256:${absent}d"`);
    await put(join(roots.sessions, '-p/one/child.jsonl'), `${' '.repeat(65530)}blob:sha256:${absent}`);
    await put(join(roots.agent, 'archive/sessions/-p/two.jsonl.gz'), gzipSync(`"blob:sha256:${archived}"`));
    const warnings = await checkBlobs((await inventory(roots)).files);
    assert.equal(warnings.length, 2);
    assert.ok(warnings.some((warning) => warning.includes('child.jsonl') && warning.includes(absent)));
    assert.ok(warnings.some((warning) => warning.includes('two.jsonl.gz') && warning.includes(archived)));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
