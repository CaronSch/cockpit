import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readScheduled } from '../src/omp/scheduled-runs.js';
import { loadSchedule } from '../daemon/schedule.js';

/** @param {() => boolean} done */
async function until(done) {
  for (const start = Date.now(); !done(); await Bun.sleep(5)) {
    if (Date.now() - start > 5000) assert.fail('timed out');
  }
}


test('a schedule file from before quiet runs loads with its prompts as they ran then; a repeat keeps its time of day', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-schedule-'));
  try {
    const file = join(dir, 'schedule.json');
    const HOUR = 3_600_000;
    const target = { sessionFile: '/j/a.jsonl', session: 's1', cwd: '/w' };
    const old = { id: 'aaaaaaaa', target, prompt: 'Daily summary', dueAt: 10 * HOUR, createdAt: 0, missedAt: null, error: null };
    await writeFile(file, JSON.stringify({ version: 1, tasks: [old] }));
    /** @type {string[]} */
    const sent = [];
    let at = 10 * HOUR + 1000;
    const schedule = await loadSchedule({ file, deliver: async (_t, message) => void sent.push(message), archivedFrom: async () => false, now: () => at, tickMs: 5 });
    try {
      await until(() => schedule.view().tasks.length === 0);
      assert.equal(sent.length, 1);
      assert.equal(readScheduled(sent[0])?.quiet, false);
      assert.equal(readScheduled(sent[0])?.title, 'Daily summary', 'a task kept before titles is named by its prompt');
      assert.equal(schedule.runs(null)[0].notify, true);

      const meta = /** @type {any} */ ({ id: 's1', sessionFile: '/j/a.jsonl', cwd: '/w' });
      const untitled = await schedule.call(meta, { op: 'add', prompt: 'Check the import', in: '1h' });
      assert.ok(untitled.isError, 'a prompt needs a title');

      const daily = await schedule.call(meta, { op: 'add', title: 'Check the nightly import', prompt: 'Check the import', in: '1h', every: '1d' });
      assert.ok(!daily.isError, daily.text);
      const task = schedule.view().tasks[0];
      assert.equal(task.notify, false, 'an agent’s own check runs quiet unless it says otherwise');
      assert.equal((await schedule.edit(task.id, { prompt: 'Check the import', notify: false })).title, 'Check the nightly import');
      assert.equal((await schedule.edit(task.id, { prompt: 'Rerun the import\nthen check it' })).title, 'Rerun the import');
      at = task.dueAt + 40 * 60_000;
      await until(() => schedule.view().tasks[0].missedAt !== null);
      const missed = schedule.view().tasks[0];
      assert.equal(missed.missedAt, task.dueAt);
      at = missed.dueAt + 1000;
      await until(() => schedule.view().tasks[0].dueAt !== missed.dueAt);
      assert.equal(sent.length, 2);
      assert.equal(readScheduled(sent[1])?.quiet, true);
      assert.equal(schedule.view().tasks[0].dueAt, task.dueAt + 86_400_000);
    } finally {
      schedule.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
