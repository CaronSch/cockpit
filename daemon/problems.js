/**
 * Problems agents report: through the `report_problem` tool the daemon gives every omp it launches
 * (omp's RPC host tools: omp-session.js `HostTools`), an agent tells its user about a problem with
 * its task or its environment it cannot fix itself (a missing file, a login that fails, a tool
 * that returns nothing). Run unattended, from a scheduled prompt say, such a problem would
 * otherwise go unseen. Each report stays on every page's Timeline until its user dismisses it.
 *
 * The reports are kept in one small file in the state directory (state-file.js), so they outlive
 * a daemon restart.
 *
 * `<file>`: `{ version: 1, reports: [ProblemReport, …] }`, in the order they were made.
 */
import { randomBytes } from 'node:crypto';
import { loadStateFile } from './state-file.js';
/** @import { ConversationTarget, ProblemReport } from './wire.js' */
/** @import { HostToolResult, HostTools } from './omp-session.js' */

const VERSION = 1;
/** The longest report kept: a few sentences. */
const MAX_PROBLEM_CHARS = 2000;

/** A request about a report that cannot be met: `status` is the HTTP status saying why. */
export class ProblemRefused extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * The tool every omp the daemon launches is given: its description is all the agent knows of it.
 * Essential, so it sits in the agent's own tools rather than behind tool discovery.
 */
const PROBLEM_TOOL = Object.freeze({
  name: 'report_problem',
  label: 'Report problem',
  description:
    'Tells the user about a problem with this task or its environment that you cannot fix yourself and that they should know about, even if they are not watching. ' +
    'This matters most when you run unattended, for example from a scheduled prompt, where nobody would see the problem otherwise. ' +
    'Examples: a file or service that is missing, a credential or login that does not work, a tool that fails or returns nothing without an error, the workbench itself misbehaving. ' +
    'Say what the problem is, what you tried, and what it blocks. ' +
    'It is not for questions (use the ask tool) and not for your final answer. ' +
    'After reporting, carry on with whatever the problem does not block.',
  parameters: {
    type: 'object',
    properties: {
      problem: { type: 'string', description: `The problem, what you tried, and what it blocks, in a few plain sentences (at most ${MAX_PROBLEM_CHARS} characters)` },
    },
    required: ['problem'],
    additionalProperties: false,
  },
  loadMode: 'essential',
});

/** @param {any} t @returns {t is ConversationTarget} */
const isTarget = (t) => (t?.sessionFile === null || typeof t?.sessionFile === 'string') && (t.session === null || typeof t.session === 'string') && typeof t.cwd === 'string';

/** @param {any} r @returns {r is ProblemReport} */
const isReport = (r) => typeof r?.id === 'string' && isTarget(r.target) && typeof r.text === 'string' && Number.isFinite(r.createdAt);

/**
 * Loads the reports kept in `file`.
 * @param {{ file: string, now?: () => number }} options
 */
export async function loadProblems({ file, now = Date.now }) {
  const store = await loadStateFile({
    file,
    what: 'a problem reports file',
    initial: /** @type {readonly ProblemReport[]} */ ([]),
    read: (data) => (data?.version === VERSION && Array.isArray(data.reports) && data.reports.every(isReport) ? /** @type {readonly ProblemReport[]} */ (data.reports) : null),
    write: (reports) => ({ version: VERSION, reports }),
  });

  return {
    all: store.get,
    /** Hears every change, with every report. */
    subscribe: store.subscribe,
    /**
     * The agent of session `meta` called the tool with `args` (untrusted: the model wrote them).
     * @param {import('./wire.js').SessionMeta} meta @param {Record<string, unknown>} args @returns {Promise<HostToolResult>}
     */
    async call(meta, args) {
      const text = typeof args.problem === 'string' ? args.problem.trim() : '';
      if (!text) return { text: 'Nothing reported: `problem` is empty.', isError: true };
      if (text.length > MAX_PROBLEM_CHARS) return { text: `Nothing reported: \`problem\` is longer than ${MAX_PROBLEM_CHARS} characters; say it in a few sentences.`, isError: true };
      /** @type {ProblemReport} */
      const report = { id: randomBytes(4).toString('hex'), target: { sessionFile: meta.sessionFile, session: meta.id, cwd: meta.cwd }, text, createdAt: now() };
      await store.set([...store.get(), report]);
      return { text: "Reported: it is on the user's Timeline until they dismiss it. Carry on with whatever it does not block.", details: { report } };
    },
    /** The user dismissed report `id`. @param {string} id */
    async dismiss(id) {
      if (!store.get().some((r) => r.id === id)) throw new ProblemRefused(404, 'no such report');
      await store.set(store.get().filter((r) => r.id !== id));
    },
    /**
     * A rewind moved a conversation from journal `from` onto `to`: its reports go with it.
     * @param {string} from @param {string} to
     */
    moved(from, to) {
      if (!store.get().some((r) => r.target.sessionFile === from)) return Promise.resolve();
      return store.set(store.get().map((r) => (r.target.sessionFile === from ? { ...r, target: { ...r.target, sessionFile: to } } : r)));
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadProblems>>} Problems */

/**
 * The daemon's tools for the omps it launches: the report_problem tool, run by `problems`.
 * @param {Problems} problems @returns {HostTools}
 */
export const problemTools = (problems) => ({
  tools: [PROBLEM_TOOL],
  call: (meta, name, args) => (name === PROBLEM_TOOL.name ? problems.call(meta, args) : Promise.resolve({ text: `No such tool: ${name}.`, isError: true })),
});
