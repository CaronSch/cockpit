import { afterAll, expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHistory } from '../daemon/history.js';

const dir = mkdtempSync(join(tmpdir(), 'cockpit-history-'));
const places = [{ root: join(dir, 'sessions'), archive: join(dir, 'archive') }];
const file = join(places[0].root, 'proj', '2026-01-01T00-00-00-000Z_s1.jsonl');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** @param {string} title */
const titleLine = (title) => `${JSON.stringify({ type: 'title', title, pad: ' '.repeat(40 - title.length) })}\n`;
/** @param {string} role @param {string} text */
const message = (role, text) => `${JSON.stringify({ type: 'message', id: text, timestamp: '2026-01-01T00:00:01.000Z', message: { role, content: [{ type: 'text', text }] } })}\n`;
let touched = 1_800_000_000;
/** Every change gets its own mtime, as a coarse clock could hide one. */
const touch = () => utimesSync(file, touched, ++touched);

/** The listing the long-lived reader gives must match a fresh full read, for both directories. */
async function expectFresh(/** @type {ReturnType<typeof createHistory>} */ history) {
  const fresh = createHistory({ places });
  for (const options of [{}, { archived: true }]) expect(await history.list('', options)).toEqual(await fresh.list('', options));
  expect(await history.list('kangaroo')).toEqual(await fresh.list('kangaroo'));
}

test('reading journals on as they grow matches reading them whole', async () => {
  mkdirSync(join(places[0].root, 'proj'), { recursive: true });
  writeFileSync(file, titleLine('first') + JSON.stringify({ type: 'session', id: 's1', timestamp: '2026-01-01T00:00:00.000Z', cwd: '/tmp/p' }) + '\n' + message('user', 'hello there'));
  touch();
  const history = createHistory({ places });
  await expectFresh(history);

  appendFileSync(file, message('assistant', 'a kangaroo reply') + JSON.stringify({ type: 'message', message: { role: 'toolResult', content: 'x'.repeat(2000) } }) + '\n');
  touch();
  await expectFresh(history);

  // A last line still being written is left for later, then read once complete.
  const next = message('user', 'second kangaroo prompt');
  appendFileSync(file, next.slice(0, 30));
  touch();
  await expectFresh(history);
  appendFileSync(file, next.slice(30));
  touch();
  const [listed] = await history.list();
  expect(listed.prompts).toBe(2);
  await expectFresh(history);

  // omp rewrites the title in place, at the same length.
  const text = readFileSync(file, 'utf8');
  writeFileSync(file, titleLine('renamed') + text.slice(titleLine('first').length));
  touch();
  expect((await history.list())[0].title).toBe('renamed');
  await expectFresh(history);

  const archived = await history.archive(file);
  await expectFresh(history);
  expect((await history.list('', { archived: true }))[0].file).toBe(archived);
  await history.restore(archived);
  await expectFresh(history);
  expect((await history.list())[0]).toMatchObject({ file, title: 'renamed', prompts: 2 });
});
