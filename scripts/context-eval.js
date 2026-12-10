#!/usr/bin/env bun
/**
 * Measures what a change to CLAUDE.md does to the agents that read it (`bun run context-eval`): an
 * omp agent in a checkout of each of two versions answers the same questions about this code, and
 * for each question and version it prints whether the answers named what they must, and what they
 * cost in money, tool calls and the tokens the agent started with. The answers follow, for a
 * reader to judge, since the check only looks for a file name and a key fact.
 *
 *   bun run context-eval <base> [<head>] [--runs N] [--model M]
 *   bun run context-eval origin/main                 where HEAD forked from origin/main, against HEAD
 *
 * `head` defaults to HEAD, so commit a change before measuring it; `base` is taken where `head`
 * forked from it, so others' changes since are not counted as the change's. Both are checked out
 * as temporary worktrees side by side, so nothing around them differs, without this script, which
 * holds the answers. Each agent is `omp -p` with only `read`, `grep` and `glob`, without skills,
 * extensions, rules, MCP or memory, so what it knows before searching is the context files omp
 * loads: the version's CLAUDE.md and the user's global ones, the same for both. Both versions'
 * agents start together, so neither finds omp's shared prompt cached by the other's. Each row gives
 * the spread across runs as well as the mean; one run's cost varies by about a sixth. Every run is
 * a model call paid for at omp's rates.
 *
 * The questions only test what they depend on: the module map and a few sections. A change to a
 * section none depends on needs a question that does, added to QUESTIONS. A question whose file or
 * fact is gone from either version stops the script before any model call, naming it.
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
 * The questions, each with the file its answer lives in and what a right answer must name: that
 * file and its key facts. Each pattern must also match the file's path or text in both versions,
 * so a renamed file or name stops the script instead of failing every answer.
 * @type {Array<{ id: string, question: string, file: string, expect: RegExp[] }>}
 */
const QUESTIONS = [
  {
    id: 'late-schedule',
    question:
      'The daemon was off when a scheduled prompt came due. What happens to that prompt once the daemon starts again, and how does the agent it reaches know it is late?',
    file: 'daemon/schedule.js',
    expect: [/(?<![\w-])schedule\.js\b/, /MISSED_DELAY_MS|\b(10|ten)[- ]?min/i, /missedAt|scheduledMessage|\(late: due/],
  },
  {
    id: 'follow-reply',
    question: 'While an agent streams a long reply, how does its Agent window decide where to scroll to, and what makes it stop following?',
    file: 'src/widgets/omp.js',
    expect: [/widgets\/omp\.js\b/, /\b(pin|holdAt|locate)\b/],
  },
  {
    id: 'btw-answers',
    question: 'Where are the answers to `/btw` side questions kept, so that they still show after the session has stopped?',
    file: 'daemon/asides.js',
    expect: [/(?<![\w-])asides\.js\b|createAsides/, /asides\/|ompId/],
  },
  {
    id: 'request-guard',
    question: 'Which checks does the daemon make before it answers an HTTP request from a browser, and where are they made?',
    file: 'daemon/guard.js',
    expect: [/(?<![\w-])guard\.js\b/, /\bhost\b|isAllowedHost/i, /origin|sec-fetch-site/i, /token|cookie/i],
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

/** `git <args>` in the repository, its output trimmed; a failure stops the script with git's message. @param {string[]} args */
function git(...args) {
  const done = Bun.spawnSync(['git', ...args], { cwd: ROOT, stderr: 'pipe' });
  if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr.toString().trim()}`);
  return done.stdout.toString().trim();
}

const { values, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: { runs: { type: 'string', default: '3' }, model: { type: 'string' } },
  allowPositionals: true,
});
const [base, head = 'HEAD'] = positionals;
const runs = Number(values.runs);
if (!base || positionals.length > 2 || !(Number.isInteger(runs) && runs > 0)) {
  console.error('usage: bun run context-eval <base> [<head>] [--runs N] [--model M]');
  process.exit(2);
}

const headSha = git('rev-parse', '--verify', `${head}^{commit}`);
const versions = [
  { name: 'base', sha: git('merge-base', base, headSha), about: `where ${head} forked from ${base}` },
  { name: 'head', sha: headSha, about: head },
];
const dir = await mkdtemp(join(tmpdir(), 'context-eval-'));
/** @type {Run[][][]} each version's runs of each question */
const results = versions.map(() => QUESTIONS.map(() => []));
try {
  const checkouts = versions.map((_, i) => join(dir, String(i)));
  for (const [i, version] of versions.entries()) {
    git('worktree', 'add', '--detach', '--quiet', checkouts[i], version.sha);
    await rm(join(checkouts[i], 'scripts', 'context-eval.js'), { force: true });
    for (const q of QUESTIONS) {
      const text = await Bun.file(join(checkouts[i], q.file)).text().catch(() => null);
      const gone = text === null ? 'is gone' : q.expect.filter((pattern) => !pattern.test(`${q.file}\n${text}`)).map((p) => `has nothing ${p} matches`)[0];
      if (gone) throw new Error(`question ${q.id}: ${q.file} ${gone} at ${version.sha.slice(0, 7)}; update QUESTIONS in scripts/context-eval.js`);
    }
    const size = Bun.file(join(checkouts[i], 'CLAUDE.md')).size;
    console.error(`${version.name}: ${version.sha.slice(0, 7)} (${version.about}), CLAUDE.md ${(size / 1000).toFixed(1)} KB`);
  }
  for (let r = 0; r < runs; r++) {
    console.error(`run ${r + 1} of ${runs}: ${QUESTIONS.length} questions on each version…`);
    await Promise.all(versions.flatMap((_, i) => QUESTIONS.map(async (q, j) => results[i][j].push(await ask(checkouts[i], q, values.model)))));
  }
} finally {
  for (const i of versions.keys()) Bun.spawnSync(['git', 'worktree', 'remove', '--force', join(dir, String(i))], { cwd: ROOT });
  await rm(dir, { recursive: true, force: true });
}

/**
 * The mean of `pick` over the runs that answered, with the spread when there are several.
 * @param {Run[]} done @param {(run: Run) => number} pick @param {(n: number) => string} show
 */
function stat(done, pick, show) {
  const xs = done.filter((run) => !run.error).map(pick);
  if (xs.length === 0) return '-';
  const mean = show(xs.reduce((sum, x) => sum + x, 0) / xs.length);
  return xs.length > 1 ? `${mean} (${show(Math.min(...xs))}-${show(Math.max(...xs))})` : mean;
}
/** @param {Run[]} done */
const row = (done) => [
  `${done.filter((run) => run.passed).length}/${done.length}`,
  stat(done, (run) => run.cost, (n) => `$${n.toFixed(2)}`),
  stat(done, (run) => run.calls, (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1))),
  stat(done, (run) => run.startTokens, (n) => Math.round(n).toLocaleString('en')),
];
const rows = [['question', 'version', 'right', 'cost', 'tool calls', 'start tokens']];
for (const [j, q] of QUESTIONS.entries()) for (const [i, version] of versions.entries()) rows.push([q.id, version.name, ...row(results[i][j])]);
for (const [i, version] of versions.entries()) rows.push(['all', version.name, ...row(results[i].flat())]);
const widths = rows[0].map((_, c) => Math.max(...rows.map((cells) => cells[c].length)));
for (const cells of rows) console.log(cells.map((cell, c) => cell.padEnd(widths[c])).join('  ').trimEnd());

for (const [j, q] of QUESTIONS.entries()) {
  console.log(`\n## ${q.id}: ${q.question}`);
  for (const [i, version] of versions.entries()) {
    for (const run of results[i][j]) console.log(`\n### ${version.name}${run.passed ? '' : ' (missed what it must name)'}\n\n${run.error ?? run.answer.trim()}`);
  }
}
