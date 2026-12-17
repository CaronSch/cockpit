/**
 * Problems agents report through the `report_problem` host tool, so an unattended agent's problem with its task or environment reaches its user.
 * Each stays on the Timeline until dismissed, or withdrawn by its own conversation's agent once gone; kept in the state directory by omp id.
 */
import { Refused } from './refused.js';
import { randomBytes } from 'node:crypto';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
/** @import { ProblemReport } from './wire.js' */
/** @import { HostToolResult, HostTools } from './omp-session.js' */

const VERSION = 1;
const MAX_PROBLEM_CHARS = 2000;
/** Caps a runaway agent. */
const MAX_OPEN_HERE = 20;

/** @param {string} message @returns {HostToolResult} */
const refused = (message) => ({ text: message, isError: true });

/** Its description is all the agent knows of it; essential, so not behind tool discovery. */
const PROBLEM_TOOL = Object.freeze({
  name: 'report_problem',
  label: 'Report problem',
  description:
    'Tells the user about a problem with this task or its environment that you cannot fix yourself and that they should know about, even if they are not watching. ' +
    'This matters most when you run unattended, for example from a scheduled prompt, where nobody would see the problem otherwise. ' +
    'Examples: a file or service that is missing, a credential or login that does not work, a tool that fails or returns nothing without an error, the workbench itself misbehaving. ' +
    'Say what the problem is, what you tried, and what it blocks. ' +
    'It is not for questions (use the ask tool) and not for your final answer. ' +
    'After reporting, carry on with whatever the problem does not block. ' +
    "A report stays on the user's Timeline until they dismiss it. Once its problem is gone (fixed by the user or by you, or a passing fault that no longer happens), withdraw it by the id `report` gave it; not when you only worked around it, as the user still needs to know.",
  parameters: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['report', 'withdraw'], description: 'report (with problem), or withdraw (with id) once the problem is gone' },
      problem: { type: 'string', description: `The problem, what you tried, and what it blocks, in a few plain sentences (at most ${MAX_PROBLEM_CHARS} characters)` },
      id: { type: 'string', description: 'The report to withdraw, as report named it' },
    },
    required: ['op'],
    additionalProperties: false,
  },
  loadMode: 'essential',
});

/** @param {any} r @returns {r is ProblemReport} */
const isReport = (r) => typeof r?.id === 'string' && typeof r.ompId === 'string' && typeof r.text === 'string' && Number.isFinite(r.createdAt);

/** @param {{ file: string }} options */
export async function loadProblems({ file }) {
  const store = await loadStateFile({
    file,
    what: 'a problem reports file',
    initial: /** @type {readonly ProblemReport[]} */ ([]),
    read: (data) => (data?.version === VERSION && Array.isArray(data.reports) && data.reports.every(isReport) ? /** @type {readonly ProblemReport[]} */ (data.reports) : null),
    write: (reports) => ({ version: VERSION, reports }),
  });

  return {
    all: store.get,
    subscribe: store.subscribe,
    /**
     * `args` are untrusted: the model wrote them.
     * @param {import('./wire.js').SessionMeta} meta @param {Record<string, unknown>} args @returns {Promise<HostToolResult>}
     */
    async call(meta, args) {
      const ompId = meta.ompId;
      if (!ompId || !OMP_ID.test(ompId)) return refused('This conversation has no id yet: try again in a moment.');
      switch (args.op) {
        case 'report': {
          const text = typeof args.problem === 'string' ? args.problem.trim() : '';
          if (!text) return refused('Nothing reported: `problem` is empty.');
          if (text.length > MAX_PROBLEM_CHARS) return refused(`Nothing reported: \`problem\` is longer than ${MAX_PROBLEM_CHARS} characters; say it in a few sentences.`);
          if (store.get().filter((r) => r.ompId === ompId).length >= MAX_OPEN_HERE) {
            return refused(`Nothing reported: this conversation already has ${MAX_OPEN_HERE} reports on the Timeline. Withdraw those whose problem is gone first.`);
          }
          /** @type {ProblemReport} */
          const report = { id: randomBytes(4).toString('hex'), ompId, text, createdAt: Date.now() };
          await store.set([...store.get(), report]);
          return {
            text: `Reported ${report.id}: it is on the user's Timeline until they dismiss it or you withdraw it. Carry on with whatever it does not block.`,
            details: { op: 'report', report },
          };
        }
        case 'withdraw': {
          const id = typeof args.id === 'string' ? args.id.trim() : '';
          // Only this conversation's own reports can be withdrawn.
          const mine = store.get().filter((r) => r.ompId === ompId);
          const report = mine.find((r) => r.id === id);
          if (!report) {
            const listed = mine.length
              ? ["This conversation's reports on the Timeline:", ...mine.map((r) => `- ${r.id}: ${r.text.split('\n')[0]}`)]
              : ['This conversation has none on the Timeline.'];
            return refused([id ? `Nothing withdrawn: ${id} is not a report of this conversation on the Timeline.` : 'Nothing withdrawn: `id` is empty.', ...listed].join('\n'));
          }
          await store.set(store.get().filter((r) => r.id !== report.id));
          return { text: `Withdrew ${report.id}: it is off the user's Timeline.`, details: { op: 'withdraw', report } };
        }
        default:
          return refused('`op` must be report or withdraw.');
      }
    },
    /** @param {string} id */
    async dismiss(id) {
      if (!store.get().some((r) => r.id === id)) throw new Refused(404, 'no such report');
      await store.set(store.get().filter((r) => r.id !== id));
    },
    /**
     * A rewind moved a conversation's omp id: its reports go with it.
     * @param {string} from @param {string} to
     */
    moved(from, to) {
      if (!store.get().some((r) => r.ompId === from)) return Promise.resolve();
      return store.set(store.get().map((r) => (r.ompId === from ? { ...r, ompId: to } : r)));
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadProblems>>} Problems */

/** @param {Problems} problems @returns {HostTools} */
export const problemTools = (problems) => ({
  tools: [PROBLEM_TOOL],
  call: (meta, name, args) => (name === PROBLEM_TOOL.name ? problems.call(meta, args) : Promise.resolve(refused(`No such tool: ${name}.`))),
});
