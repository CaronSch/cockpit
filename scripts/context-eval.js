#!/usr/bin/env bun
/**
 * Measures what a change to CLAUDE.md does to the agents that read it (`bun run context-eval`): an
 * omp agent in a checkout of each of two versions answers the same questions about this code, and
 * for each question and version it prints whether the answers named what they must, and what they
 * cost in money, tool calls and the tokens the agent started with. The answers follow, for a
 * reader to judge, since the check only looks for a file name and a key fact.
 *
 *   bun run context-eval <base> [<head>] [--runs N] [--model M]
 *   bun run context-eval origin/main                 origin/main against HEAD, one run each
 *
 * Both are git refs (`head` defaults to HEAD), checked out as temporary worktrees side by side, so
 * nothing around them differs; commit a change before measuring it. Each agent is `omp -p` with
 * only `read`, `grep` and `glob`, without skills, extensions, rules, MCP or memory, so what it
 * knows before searching is the context files omp loads: the version's CLAUDE.md and the user's
 * global ones, the same for both. One run's cost varies by about a sixth, so pass `--runs 3`
 * before deciding on a smaller difference. Every run is a model call paid for at omp's rates.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = resolve(import.meta.dir, '..');
const ompPath = process.env.COCKPIT_OMP ?? (Bun.which('omp') ? 'omp' : join(homedir(), '.local', 'bin', 'omp'));
/** Long enough for an agent that searches widely; one that takes longer counts as failed. */
const RUN_TIMEOUT_MS = 10 * 60_000;

/**
 * The questions, each with what a right answer must name: the file the thing lives in and its key
 * fact. They cover what CLAUDE.md helps with: finding where a capability lives (the module map),
 * and why the code is as it is (the hand-written sections).
 * @type {Array<{ id: string, question: string, expect: RegExp[] }>}
 */
const QUESTIONS = [
  {
    id: 'late-schedule',
    question:
      'The daemon was off when a scheduled prompt came due. What happens to that prompt once the daemon starts again, and how does the agent it reaches know it is late?',
    expect: [/schedule\.js/, /MISSED_DELAY_MS|10 min/i, /late/i],
  },
  {
    id: 'follow-reply',
    question: "While an agent streams a long reply, how does its Agent window decide where to scroll to, and what makes it stop following?",
    expect: [/widgets\/omp\.js/, /\bpin\b|holdAt|locate/],
  },
  {
    id: 'btw-answers',
    question: 'Where are the answers to `/btw` side questions kept, so that they still show after the session has stopped?',
    expect: [/asides\.js/, /ompId|\.json/],
  },
  {
    id: 'request-guard',
    question: 'Which checks does the daemon make before it answers an HTTP request from a browser, and where are they made?',
    expect: [/guard\.js/, /\bHost\b/, /Origin|Sec-Fetch-Site/, /token|cookie/i],
  },
];

/**
 * @typedef {{ answer: string, cost: number, calls: number, startTokens: number, passed: boolean, error: string | null }} Run
 */

/**
 * One agent's answer to `question` in the checkout at `cwd`, read from omp's JSON event stream:
 * the last assistant message's text, the cost of every model call, the tool calls, and the
 * context the first call was sent (the system prompt, tools and context files).
 * @param {string} cwd @param {(typeof QUESTIONS)[number]} question @param {string | undefined} model
 * @returns {Promise<Run>}
 */
async function ask(cwd, question, model) {
  const prompt = `${question.question}\n\nAnswer from this repository's code in at most 120 words, naming the files and functions involved.`;
  const proc = Bun.spawn(
    [
      ompPath, '-p', '--mode', 'json', '--no-session', '--no-title', '--no-skills', '--no-extensions', '--no-rules', '--no-lsp',
      '--no-tools', '--tools', 'read,grep,glob', '--auto-approve', ...(model ? ['--model', model] : []), prompt,
    ],
    { cwd, stdout: 'pipe', stderr: 'pipe', timeout: RUN_TIMEOUT_MS },
  );
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const run = { answer: '', cost: 0, calls: 0, startTokens: 0, passed: false, error: /** @type {string | null} */ (null) };
  for (const line of out.split('\n')) {
    if (!line.startsWith('{')) continue;
    const event = JSON.parse(line);
    if (event.type === 'tool_execution_start') run.calls++;
    if (event.type !== 'message_end' || event.message?.role !== 'assistant') continue;
    const { usage, content } = event.message;
    if (run.startTokens === 0) run.startTokens = usage.input + usage.cacheRead + usage.cacheWrite;
    run.cost += usage.cost.total;
    const text = content.filter((/** @type {{ type: string }} */ c) => c.type === 'text').map((/** @type {{ text: string }} */ c) => c.text).join('');
    if (text) run.answer = text;
  }
  if (code !== 0 || !run.answer) run.error = `omp exited ${code}${proc.signalCode ? ` (${proc.signalCode})` : ''}: ${err.trim().split('\n').at(-1) ?? ''}`;
  run.passed = !run.error && question.expect.every((pattern) => pattern.test(run.answer));
  return run;
}

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: { runs: { type: 'string', default: '1' }, model: { type: 'string' } },
  allowPositionals: true,
});
const [base, head = 'HEAD'] = positionals;
const runs = Number(values.runs);
if (!base || positionals.length > 2 || !(Number.isInteger(runs) && runs > 0)) {
  console.error('usage: bun run context-eval <base> [<head>] [--runs N] [--model M]');
  process.exit(2);
}

const dir = await mkdtemp(join(tmpdir(), 'context-eval-'));
const refs = [base, head];
/** @type {Map<string, Run[]>} results by `${ref}\t${question id}` */
const results = new Map();
try {
  for (const [i, ref] of refs.entries()) {
    const checkout = join(dir, String(i));
    const added = Bun.spawnSync(['git', 'worktree', 'add', '--detach', '--quiet', checkout, ref], { cwd: ROOT, stderr: 'pipe' });
    if (added.exitCode !== 0) throw new Error(`git worktree add ${ref}: ${added.stderr.toString().trim()}`);
    const claudeMd = Bun.file(join(checkout, 'CLAUDE.md')).size;
    console.error(`${ref}: CLAUDE.md ${(claudeMd / 1000).toFixed(1)} KB, ${QUESTIONS.length} questions × ${runs}…`);
    for (let r = 0; r < runs; r++) {
      const answered = await Promise.all(QUESTIONS.map((q) => ask(checkout, q, values.model)));
      answered.forEach((run, q) => {
        const key = `${ref}\t${QUESTIONS[q].id}`;
        results.set(key, [...(results.get(key) ?? []), run]);
      });
    }
  }
} finally {
  Bun.spawnSync(['git', 'worktree', 'remove', '--force', join(dir, '0')], { cwd: ROOT });
  Bun.spawnSync(['git', 'worktree', 'remove', '--force', join(dir, '1')], { cwd: ROOT });
  await rm(dir, { recursive: true, force: true });
}

/** @param {number[]} xs */
const mean = (xs) => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const rows = [['question', 'version', 'right', 'cost', 'tool calls', 'start tokens']];
/** @type {Record<string, Run[]>} every run of each version */
const byRef = Object.fromEntries(refs.map((ref) => [ref, []]));
for (const q of QUESTIONS) {
  for (const ref of refs) {
    const done = results.get(`${ref}\t${q.id}`) ?? [];
    byRef[ref].push(...done);
    rows.push([
      q.id, ref, `${done.filter((run) => run.passed).length}/${done.length}`, `$${mean(done.map((run) => run.cost)).toFixed(2)}`,
      mean(done.map((run) => run.calls)).toFixed(1), Math.round(mean(done.map((run) => run.startTokens))).toLocaleString('en'),
    ]);
  }
}
for (const ref of refs) {
  const done = byRef[ref];
  rows.push([
    'all', ref, `${done.filter((run) => run.passed).length}/${done.length}`, `$${done.reduce((sum, run) => sum + run.cost, 0).toFixed(2)} total`,
    mean(done.map((run) => run.calls)).toFixed(1), '',
  ]);
}
const widths = rows[0].map((_, c) => Math.max(...rows.map((row) => row[c].length)));
for (const row of rows) console.log(row.map((cell, c) => cell.padEnd(widths[c])).join('  ').trimEnd());

for (const q of QUESTIONS) {
  console.log(`\n## ${q.id}: ${q.question}`);
  for (const ref of refs) {
    for (const run of results.get(`${ref}\t${q.id}`) ?? []) {
      console.log(`\n### ${ref}${run.passed ? '' : ' (missed what it must name)'}\n\n${run.error ?? run.answer.trim()}`);
    }
  }
}
