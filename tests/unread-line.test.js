import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadUnread } from '../daemon/unread.js';

test('an unread file written before news had a start reads each start as its last news', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'unread-'));
  try {
    const file = join(dir, 'unread.json');
    await Bun.write(file, JSON.stringify({ version: 1, unread: { c: 32 } }));
    const store = await loadUnread({ file });
    assert.deepEqual(store.starts(), { c: 32 });
    await store.awaited('c', 40);
    assert.deepEqual(await Bun.file(file).json(), { version: 1, unread: { c: 40 }, from: { c: 32 } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
