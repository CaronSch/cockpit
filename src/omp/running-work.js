/**
 * What an agent has running now, for the agent window's Running line and the Sessions list:
 * the shells and subagents its turn is waiting on, and its background jobs (omp/transcript.js
 * `jobs`), which go on after their tool call has returned, even once the turn has ended.
 */
/** @import { Transcript } from './transcript.js' */

/**
 * `agent`: for a subagent, what its job or task call named it (omp/subagents.js `childId`), else
 * null. `call`: the tool call that runs it, or handed it off to the job that does.
 * @typedef {{ key: string, kind: string, label: string, agent: string | null, call: string, startedAt: number | null, background: boolean }} Work
 */

/** What each tool runs, by its name or its job's type: tools not listed are not shown. @type {Readonly<Record<string, string>>} */
const KINDS = Object.freeze({ bash: 'shell', eval: 'shell', task: 'subagent' });

/**
 * The work running now, oldest first.
 * @param {Transcript} state @returns {Work[]}
 */
export function runningWork(state) {
  /** @type {Work[]} */
  const work = [];
  // A call still running once the turn is over was cut short with it.
  if (state.streaming) {
    for (const run of state.tools.values()) {
      const kind = KINDS[run.name];
      if (run.status !== 'running' || !kind) continue;
      const command = /** @type {any} */ (run.args)?.command;
      const label = run.intent ?? (typeof command === 'string' ? command : run.name);
      // A task call waited on runs each of its subagents: one chip each, as their jobs would have.
      const names = kind === 'subagent' ? taskNames(run.args) : [];
      if (names.length > 1) for (const name of names) work.push({ key: `${run.id}:${name}`, kind, label: name, agent: name, call: run.id, startedAt: run.startedAt, background: false });
      else work.push({ key: run.id, kind, label, agent: names[0] ?? null, call: run.id, startedAt: run.startedAt, background: false });
    }
  }
  for (const job of state.jobs.values()) {
    const kind = KINDS[job.type] ?? job.type;
    work.push({ key: job.id, kind, label: job.label, agent: kind === 'subagent' ? job.id : null, call: job.toolCallId, startedAt: job.startedAt, background: true });
  }
  return work.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));
}

/** The names a task call gave its subagents (`tasks[].name`). @param {unknown} args @returns {string[]} */
function taskNames(args) {
  const tasks = /** @type {any} */ (args)?.tasks;
  return Array.isArray(tasks) ? tasks.map((/** @type {any} */ t) => t?.name).filter((/** @type {unknown} */ name) => typeof name === 'string' && name !== '') : [];
}

/** How long something has run, short: `45s`, `3m`, `1h 5m`. @param {number} ms */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
