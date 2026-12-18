/** What an agent has running now, for the agent window's Running line and the Sessions list. */
/** @import { Transcript } from './transcript.js' */
import { taskNames } from './transcript.js';

/**
 * @typedef {{ key: string, kind: string, label: string, agent: string | null, call: string, startedAt: number | null, background: boolean }} Work
 */

/** @type {Readonly<Record<string, string>>} */
export const KINDS = Object.freeze({ bash: 'shell', eval: 'shell', task: 'subagent' });

/** @param {Transcript} state @returns {Work[]} */
export function runningWork(state) {
  /** @type {Work[]} */
  const work = [];
  if (state.streaming) {
    for (const run of state.tools.values()) {
      const kind = KINDS[run.name];
      if (run.status !== 'running' || !kind) continue;
      const command = /** @type {any} */ (run.args)?.command;
      const label = run.intent ?? (typeof command === 'string' ? command : run.name);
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

/** @param {number} ms */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
