import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadUnread } from '../daemon/unread.js';
import { unreadLineAt } from '../src/omp/unread-line.js';

test('an unread file written before news had a start reads each start as its last news', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unread-'));
  try {
    const file = join(dir, 'unread.json');
    await Bun.write(file, JSON.stringify({ version: 1, unread: { c: 32 } }));
    const store = await loadUnread({ file });
    assert.deepEqual(store.starts(), { c: 32 });
    await store.awaited('c', 40);
    assert.deepEqual(await Bun.file(file).json(), { version: 1, unread: { c: 40 }, from: { c: 32 }, read: {} });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('how far a conversation was read is told with its next news, over a restart, until it is marked unread by hand', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unread-'));
  try {
    const file = join(dir, 'unread.json');
    const store = await loadUnread({ file, now: () => 90 });
    await store.awaited('c', 10);
    assert.deepEqual(store.readTo(), {});
    await store.read('c', 10);
    assert.deepEqual([store.all(), store.readTo()], [{}, {}]);
    const again = await loadUnread({ file, now: () => 90 });
    await again.awaited('c', 20);
    assert.deepEqual(again.readTo(), { c: 10 });
    // News that came as the last was being read stays unread, and the last counts as read.
    await again.awaited('c', 30);
    await again.read('c', 20);
    assert.deepEqual([again.all(), again.starts(), again.readTo()], [{ c: 30 }, { c: 30 }, { c: 20 }]);
    await again.awaited('c', 40);
    await again.read('c', 30);
    assert.deepEqual([again.all(), again.readTo()], [{ c: 40 }, { c: 30 }]);
    // A late word of older news moves nothing back.
    await again.read('c', 10);
    assert.deepEqual([again.starts(), again.readTo()], [{ c: 40 }, { c: 30 }]);
    await again.unread('c');
    assert.deepEqual([again.all(), again.readTo()], [{ c: 90 }, {}]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the line goes before the first reply not read, though the prompt it answers was answered before', () => {
  const user = (/** @type {string} */ key, /** @type {number} */ at) => ({ kind: 'user', key, at, byAgent: false });
  const reply = (/** @type {string} */ key, /** @type {number} */ at) => ({ kind: 'assistant', key, at, ended: true, stopReason: 'stop' });
  const items = /** @type {any} */ ([user('p', 1), reply('read', 2), { kind: 'note', key: 'agent finished' }, reply('new', 12), reply('newer', 22), user('q', 40), reply('last', 41)]);
  const line = (/** @type {number} */ from, /** @type {number | null} */ readTo) => items[unreadLineAt(items, from, readTo)]?.key;
  assert.equal(line(13, 3), 'new');
  assert.equal(line(23, 13), 'newer');
  assert.equal(line(42, 23), 'last');
  assert.equal(line(3, null), 'read');
});
