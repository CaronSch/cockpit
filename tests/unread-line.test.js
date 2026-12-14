import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadUnread, markRead, markUnread } from '../daemon/unread.js';
import { unreadLineAt } from '../src/omp/unread-line.js';
/** @import { Item } from '../src/omp/transcript.js' */

/** A prompt of the user's sent at `at`. @param {number} at @returns {Item} */
const prompt = (at) => ({ kind: 'user', key: `u${at}`, rev: 0, text: 'go', images: 0, byAgent: false, continues: false, at });
/** An assistant message requested at `at`: a response, or one asking for tools. @param {number} at @param {boolean} [response] @returns {Item} */
const reply = (at, response = true) => ({ kind: 'assistant', key: `a${at}`, rev: 0, blocks: [], stopReason: response ? 'stop' : 'toolUse', errorMessage: null, model: null, ended: true, at });

// Turns: prompt at 10, work at 11, response at 12, ended (read) at 13; a scheduled prompt at 20,
// work at 21, response at 22, ended unread at 23; another at 30, response at 31, ended at 32.
const turns = [prompt(10), reply(11, false), reply(12), prompt(20), reply(21, false), reply(22), prompt(30), reply(31)];

test('the unread line goes before the response of the turn whose end began the news, not its work', () => {
  assert.equal(unreadLineAt(turns, 23), 5);
});

test('a mark the user made after everything puts the line before the last response', () => {
  assert.equal(unreadLineAt(turns, 99), 7);
});

test('a turn that answers twice has the line before its first response', () => {
  assert.equal(unreadLineAt([prompt(10), reply(12), prompt(20), reply(21), reply(22, false), reply(23)], 24), 3);
});

test('a question puts the line at the latest of its turn made before it, not what its answer led to', () => {
  assert.equal(unreadLineAt([prompt(10), reply(12), prompt(20), reply(21, false), reply(24, false), reply(25)], 22), 3);
});

test('news from before anything drawn has no line', () => {
  assert.equal(unreadLineAt(turns, 5), -1);
});

test('reading clears the mark; a read of older news leaves it as it was', () => {
  let marks = markUnread({ since: {}, from: {} }, 'c', 23);
  marks = markUnread(marks, 'c', 32);
  assert.deepEqual(marks, { since: { c: 32 }, from: { c: 23 } }, 'the news began with the first turn not read');
  assert.deepEqual(markRead(marks, 'c', 32), { since: {}, from: {} });
  assert.equal(markRead(marks, 'c', 23), marks);
});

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
