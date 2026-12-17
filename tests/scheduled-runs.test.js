import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { foldQuietRuns, quietTurn, readScheduled, scheduledText } from '../src/omp/scheduled-runs.js';
import { loadSchedule } from '../daemon/schedule.js';
/** @import { Item } from '../src/omp/transcript.js' */

/** A prompt as the transcript keeps one. @param {string} text @param {number} n @param {Partial<import('../src/omp/transcript.js').TurnOutcome>} [outcome] @returns {Item} */
const prompt = (text, n, outcome = {}) => ({ kind: 'user', key: `u${n}`, rev: 0, text, images: 0, byAgent: false, continues: false, at: n, outcome: { failed: false, stopped: false, asked: false, ...outcome } });
/** The agent's answer. @param {string} text @param {number} n @param {Partial<Extract<Item, { kind: 'assistant' }>>} [rest] @returns {Item} */
const answer = (text, n, rest = {}) => ({ kind: 'assistant', key: `a${n}`, rev: 0, blocks: [{ kind: 'text', text }], stopReason: 'stop', errorMessage: null, model: null, ended: true, at: n, ...rest });
/** @param {string} id @param {string} text */
const quiet = (id, text) => scheduledText({ id, quiet: true, when: 'set Mon 2026-12-07 09:00 CET, sent Mon 2026-12-07 10:00 CET', title: 'Watch CI', prompt: text });
/** @param {string} id @param {string} text */
const notify = (id, text) => scheduledText({ id, quiet: false, when: 'set Mon 2026-12-07 09:00 CET, sent Mon 2026-12-07 10:00 CET', title: 'Report', prompt: text });

/** Waits until `done` holds, failing after a few seconds. @param {() => boolean} done */
async function until(done) {
  for (const start = Date.now(); !done(); await Bun.sleep(5)) {
    if (Date.now() - start > 5000) assert.fail('timed out');
  }
}

test('a scheduled prompt reads back with its id, whether it ran quiet, its title, and the prompt alone', () => {
  assert.deepEqual(readScheduled(quiet('0a1b2c3d', 'Check CI on #12\n\nthen report')), { id: '0a1b2c3d', quiet: true, title: 'Watch CI', prompt: 'Check CI on #12\n\nthen report' });
  assert.deepEqual(readScheduled(notify('0a1b2c3d', 'Daily summary')), { id: '0a1b2c3d', quiet: false, title: 'Report', prompt: 'Daily summary' });
  // Journals from before titles: named by the prompt's first line, the prompt kept whole.
  const untitled = 'Scheduled prompt 0a1b2c3d (quiet run), set Mon 2026-12-07 09:00 CET, sent Mon 2026-12-07 10:00 CET:\n\nA quiet run: your user reads its answer only if you ask them something or report a problem; otherwise it is folded away in their chat, unread.\n\nCheck CI on #12\nthen report';
  assert.deepEqual(readScheduled(untitled), { id: '0a1b2c3d', quiet: true, title: 'Check CI on #12', prompt: 'Check CI on #12\nthen report' });
  // Journals from before quiet runs: their prompts ran in full, and still read so.
  assert.deepEqual(readScheduled('Scheduled prompt, set Wed 2026-11-11 09:00 CET, sent Wed 2026-11-11 10:12 CET (late: due Wed 2026-11-11 10:00 CET, when the daemon was off):\n\nCheck CI'), { id: null, quiet: false, title: 'Check CI', prompt: 'Check CI' });
  assert.equal(readScheduled('Scheduled prompt for tomorrow: can you set one up?'), null);
});

test('a turn of quiet runs alone hands nothing back; the user’s own prompt in it, or a failure, does', () => {
  assert.equal(quietTurn([prompt(quiet('00000001', 'Check CI'), 1), answer('Still running', 2)]), true);
  // A prompt the user sent while the check ran joins the same turn (omp's follow-up).
  assert.equal(quietTurn([prompt('Why is it slow?', 1), answer('Looking', 2), prompt(quiet('00000001', 'Check CI'), 3), answer('Still running', 4)]), false);
  assert.equal(quietTurn([prompt(notify('00000001', 'Daily summary'), 1), answer('Summary', 2)]), false);
  assert.equal(quietTurn([prompt(quiet('00000001', 'Check CI'), 1, { failed: true }), answer('', 2, { stopReason: 'error', errorMessage: 'overloaded' })]), false);
  assert.equal(quietTurn([prompt(quiet('00000001', 'Check CI'), 1, { stopped: true })]), false);
  // An error omp retried clears `failed` on the prompt's outcome once the retried answer succeeds.
  assert.equal(quietTurn([prompt(quiet('00000001', 'Check CI'), 1), answer('', 2, { stopReason: 'error', errorMessage: 'overloaded' }), answer('Still running', 3)]), true);
  assert.equal(quietTurn([]), false, 'a turn the hub did not see start marks unread, as before');
});

test('quiet runs in a row fold into one line; what else comes between them, or a run that asked its user, stays in the chat', () => {
  const asked = /** @type {Item} */ ({ ...answer('', 6, { stopReason: 'toolUse' }), blocks: [{ kind: 'toolCall', id: 't1', name: 'ask', args: {}, argsText: '', intent: null }] });
  /** The user's own `!git status`, run while the checks went on. @type {Item} */
  const shell = { kind: 'bash', key: 'b1', rev: 0, language: 'bash', command: 'git status', requestId: null, status: 'ok', output: '', exitCode: 0, truncated: false, error: null, fromMessage: false };
  const items = [
    prompt('Deploy it', 0),
    answer('Deploying', 1),
    prompt(quiet('00000001', 'Check deploy'), 2),
    answer('Still rolling out', 3),
    prompt(quiet('00000002', 'Check deploy'), 4),
    answer('Done: all green', 5),
    shell,
    prompt(quiet('00000003', 'Check deploy'), 6, { asked: true }),
    asked,
  ];
  const folded = foldQuietRuns(items, { open: new Set(), streaming: false });
  assert.deepEqual(
    folded.map((i) => i.key),
    ['u0', 'a1', 'runs:u2', 'b1', 'u6', 'a6'],
  );
  const runs = folded[2];
  assert.equal(runs.kind, 'runs');
  assert.deepEqual(runs.kind === 'runs' && runs.runs.map((r) => r.answer), ['Still rolling out', 'Done: all green']);
  // Opened, the line stays and the runs follow it.
  assert.deepEqual(
    foldQuietRuns(items, { open: new Set(['runs:u2']), streaming: false }).map((i) => i.key),
    ['u0', 'a1', 'runs:u2', 'u2', 'a3', 'u4', 'a5', 'b1', 'u6', 'a6'],
  );
  // An error omp retried, its retry note between, folds as the run it became, with its answer.
  /** @type {Item} */
  const retrying = { kind: 'note', key: 'n1', rev: 0, level: 'warning', source: 'retry', text: 'Retrying (1/3)', detail: null, hidden: false };
  const retried = foldQuietRuns([prompt(quiet('00000004', 'Check CI'), 7), answer('', 8, { stopReason: 'error', errorMessage: 'overloaded' }), retrying, answer('Green', 9)], { open: new Set(), streaming: false });
  assert.deepEqual(
    retried.map((i) => (i.kind === 'runs' ? i.runs.map((r) => r.answer) : i.key)),
    [['Green']],
  );
});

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
      // Due as it loads: sent once, as the notify run it was before quiet runs.
      await until(() => schedule.view().tasks.length === 0);
      assert.equal(sent.length, 1);
      assert.equal(readScheduled(sent[0])?.quiet, false);
      assert.equal(readScheduled(sent[0])?.title, 'Daily summary', 'a task kept before titles is named by its prompt');
      assert.equal(schedule.runs(null)[0].notify, true);

      const meta = /** @type {any} */ ({ id: 's1', sessionFile: '/j/a.jsonl', cwd: '/w' });
      const untitled = await schedule.call(meta, { op: 'add', prompt: 'Check the import', in: '1h' });
      assert.ok(untitled.isError, 'a prompt needs a title');

      // A daily prompt missed while the Mac slept runs once found, then is due at its own time the next day.
      const daily = await schedule.call(meta, { op: 'add', title: 'Check the nightly import', prompt: 'Check the import', in: '1h', every: '1d' });
      assert.ok(!daily.isError, daily.text);
      const task = schedule.view().tasks[0];
      assert.equal(task.notify, false, 'an agent’s own check runs quiet unless it says otherwise');
      // Its user's edits: a save that leaves the prompt as it was keeps the agent's title; a new prompt is named by its first line.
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
