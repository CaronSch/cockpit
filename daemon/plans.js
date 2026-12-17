/**
 * Plans: for a large task, an agent keeps a plan (goal, approach, steps from its omp todo list, and a log of decisions) that its user watches live
 * beside the conversation, written via the `plan` host tool the daemon gives every omp it launches.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { todoPhases, todoProgress } from '../src/omp/todos.js';
/** @import { SessionMeta } from './wire.js' */
/** @import { HostToolResult, HostTools } from './omp-session.js' */
/** @import { TodoPhase } from '../src/omp/todos.js' */

const VERSION = 1;
const MAX_TITLE_CHARS = 120;
const MAX_PLAN_CHARS = 20_000;
const MAX_ENTRY_CHARS = 2_000;
const MAX_LOG_ENTRIES = 100;

/**
 * For a revision, `text` is the plan before.
 * @typedef {{ at: number, kind: 'decision' | 'revision', text: string, why: string }} PlanEntry
 */
/**
 * @typedef {{ title: string, body: string, cwd: string, todo: TodoPhase[], log: PlanEntry[], createdAt: number, updatedAt: number }} Plan
 */
/**
 * @typedef {{ ompId: string, title: string, cwd: string, updatedAt: number, done: number, total: number }} PlanSummary
 */

/** The description is all the agent knows of the tool. Essential, so it isn't behind tool discovery. */
const PLAN_TOOL = Object.freeze({
  name: 'plan',
  label: 'Plan',
  description:
    "Keeps this conversation's plan, which the user watches live in a window beside the conversation while you work: the goal and approach, and a log of the decisions you take along the way and why. " +
    'The steps are your todo list (the todo tool): the window shows them under the plan, ticked off as you mark them, so never repeat them here. ' +
    'Use it for every large task (several steps or files, or work the user will not follow step by step): start one with `new` before the work, alongside your todo list. Skip it for a question or a small change. ' +
    'Whenever you choose between real options without asking the user (an approach, a library, a trade-off, cutting scope, how to handle something unexpected), record it with `decide`: what you chose, and why in a sentence or two. ' +
    'When the approach itself changes, `revise` the plan and say why. `view` shows the plan as it stands, with its decisions (after a compaction, say). `new` replaces any earlier plan of this conversation.',
  parameters: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['new', 'revise', 'decide', 'view'], description: 'new (title, plan), revise (plan, why), decide (decision, why) or view' },
      title: { type: 'string', description: 'new: the task in a few words' },
      plan: { type: 'string', description: 'new, revise: the goal, the approach and what is still open, in Markdown; short (the steps go in the todo list)' },
      decision: { type: 'string', description: 'decide: what you chose' },
      why: { type: 'string', description: 'decide, revise: why, in a sentence or two' },
    },
    required: ['op'],
    additionalProperties: false,
  },
  loadMode: 'essential',
});

/** @param {any} e @returns {e is PlanEntry} */
const isEntry = (e) => Number.isFinite(e?.at) && (e.kind === 'decision' || e.kind === 'revision') && typeof e.text === 'string' && typeof e.why === 'string';

/** @param {any} plan parsed untrusted JSON @returns {plan is Plan} */
const isPlan = (plan) =>
  typeof plan?.title === 'string' &&
  typeof plan.body === 'string' &&
  typeof plan.cwd === 'string' &&
  todoPhases(plan.todo) !== null &&
  Array.isArray(plan.log) &&
  plan.log.every(isEntry) &&
  Number.isFinite(plan.createdAt) &&
  Number.isFinite(plan.updatedAt);

/** @param {any} data parsed untrusted JSON */
export const isPlanFile = (data) => data?.version === VERSION && (data.plan === null || isPlan(data.plan));

/** @param {string} message @returns {HostToolResult} */
const refused = (message) => ({ text: message, isError: true });

/** @param {unknown} value @param {string} name @param {number} max */
function textOf(value, name, max) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`\`${name}\` is missing`);
  if (value.length > max) throw new Error(`\`${name}\` is longer than ${max} characters`);
  return value.trim();
}

/** @param {Plan} plan */
function planText(plan) {
  const progress = todoProgress(plan.todo);
  const lines = [`# ${plan.title}`, '', plan.body, ''];
  lines.push(progress ? `Steps (your todo list): ${progress.done} of ${progress.total} done${progress.current ? `; on: ${progress.current}` : ''}.` : 'Steps: your todo list is empty.');
  const decisions = plan.log.filter((e) => e.kind === 'decision');
  if (decisions.length) lines.push('', 'Decisions so far:', ...decisions.map((e) => `- ${e.text} (${e.why})`));
  return lines.join('\n');
}

/** @param {readonly PlanEntry[]} log @param {PlanEntry} entry */
const withEntry = (log, entry) => [...log, entry].slice(-MAX_LOG_ENTRIES);

/** @param {readonly PlanEntry[]} before @param {readonly PlanEntry[]} after */
const trimmed = (before, after) => (after.length > before.length ? '' : ` The plan keeps its newest ${MAX_LOG_ENTRIES} decisions and revisions: the oldest was dropped.`);

/**
 * @param {{ dir: string, now?: () => number }} options
 */
export function createPlans({ dir, now = Date.now }) {
  /** @type {Map<string, ReturnType<typeof loadPlan>>} */
  const stores = new Map();
  /** Last todo list per awake conversation, for a plan started later. @type {Map<string, TodoPhase[]>} */
  const todos = new Map();
  /** @type {Set<(ompId: string, plan: Plan | null) => void>} */
  const listeners = new Set();

  /** @param {string} file */
  async function loadPlan(file) {
    // Wrapped as `{ plan }`: a `read` returning null means unreadable, so a stored null plan must not be the top value.
    const stored = await loadStateFile({
      file,
      what: 'a plan file',
      initial: { plan: /** @type {Plan | null} */ (null) },
      read: (data) => (isPlanFile(data) ? { plan: /** @type {Plan | null} */ (data.plan) } : null),
      write: ({ plan }) => ({ version: VERSION, plan }),
    });
    return {
      get: () => stored.get().plan,
      /** @param {Plan | null} plan */
      set: (plan) => (plan === stored.get().plan ? Promise.resolve() : stored.set({ plan })),
      /** @param {(plan: Plan | null) => void} fn */
      subscribe: (fn) => stored.subscribe(({ plan }) => fn(plan)),
    };
  }

  /** @param {string} ompId */
  function storeOf(ompId) {
    let store = stores.get(ompId);
    if (!store) {
      store = loadPlan(join(dir, `${ompId}.json`));
      stores.set(ompId, store);
      // Failed loads aren't cached; every branch handles rejection since an unhandled one kills the daemon.
      store.then(
        (s) => s.subscribe((plan) => listeners.forEach((fn) => fn(ompId, plan))),
        () => stores.delete(ompId),
      );
    }
    return store;
  }

  /** @param {string} ompId @returns {Promise<Plan | null>} */
  const planOf = async (ompId) => (await storeOf(ompId)).get();

  /**
   * `args` are untrusted (model-written).
   * @param {SessionMeta} meta @param {Record<string, unknown>} args @returns {Promise<HostToolResult>}
   */
  async function call(meta, args) {
    const ompId = meta.ompId;
    if (!ompId || !OMP_ID.test(ompId)) return refused('This conversation has no id yet, so it cannot keep a plan: try again in a moment.');
    const store = await storeOf(ompId);
    const plan = store.get();
    const at = now();
    try {
      switch (args.op) {
        case 'new': {
          const title = textOf(args.title, 'title', MAX_TITLE_CHARS).split('\n')[0];
          const body = textOf(args.plan, 'plan', MAX_PLAN_CHARS);
          await store.set({ title, body, cwd: meta.cwd, todo: todos.get(ompId) ?? [], log: [], createdAt: at, updatedAt: at });
          return { text: 'Plan started: the user sees it beside the conversation, with your todo list as its steps. Record each decision you take with `decide`.', details: { op: 'new' } };
        }
        case 'revise': {
          if (!plan) return refused('This conversation has no plan to revise: start one with `new`.');
          const body = textOf(args.plan, 'plan', MAX_PLAN_CHARS);
          const why = textOf(args.why, 'why', MAX_ENTRY_CHARS);
          const log = withEntry(plan.log, { at, kind: 'revision', text: plan.body, why });
          await store.set({ ...plan, body, log, updatedAt: at });
          return { text: `Plan revised.${trimmed(plan.log, log)}`, details: { op: 'revise' } };
        }
        case 'decide': {
          if (!plan) return refused('This conversation has no plan to record a decision in: start one with `new`.');
          const decision = textOf(args.decision, 'decision', MAX_ENTRY_CHARS);
          const why = textOf(args.why, 'why', MAX_ENTRY_CHARS);
          const log = withEntry(plan.log, { at, kind: 'decision', text: decision, why });
          await store.set({ ...plan, log, updatedAt: at });
          return { text: `Decision recorded.${trimmed(plan.log, log)}`, details: { op: 'decide' } };
        }
        case 'view':
          return plan ? { text: planText(plan), details: { op: 'view' } } : { text: 'This conversation has no plan.', details: { op: 'view' } };
        default:
          return refused('`op` must be new, revise, decide or view.');
      }
    } catch (err) {
      return refused(`Plan unchanged: ${/** @type {Error} */ (err).message}.`);
    }
  }

  return {
    call,
    plan: planOf,
    /**
     * Most recently changed first.
     * @returns {Promise<PlanSummary[]>}
     */
    async list() {
      const names = await readdir(dir).catch((err) => {
        if (err?.code === 'ENOENT') return /** @type {string[]} */ ([]);
        throw err;
      });
      const ids = names.flatMap((name) => (name.endsWith('.json') && OMP_ID.test(name.slice(0, -5)) ? [name.slice(0, -5)] : []));
      const plans = await Promise.all(ids.map(async (ompId) => ({ ompId, plan: await planOf(ompId).catch(() => null) })));
      return plans
        .flatMap(({ ompId, plan }) => {
          if (!plan) return [];
          const progress = todoProgress(plan.todo);
          return [{ ompId, title: plan.title, cwd: plan.cwd, updatedAt: plan.updatedAt, done: progress?.done ?? 0, total: progress?.total ?? 0 }];
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    /**
     * @param {string} ompId @param {TodoPhase[]} phases
     */
    async todo(ompId, phases) {
      todos.set(ompId, phases);
      const store = await storeOf(ompId);
      const plan = store.get();
      if (plan && JSON.stringify(plan.todo) !== JSON.stringify(phases)) await store.set({ ...plan, todo: phases, updatedAt: now() });
    },
    /** A rewound conversation continues under id `to`. @param {string} from @param {string} to */
    async moved(from, to) {
      const todo = todos.get(from);
      if (todo) todos.set(to, todo);
      todos.delete(from);
      const source = await storeOf(from);
      const plan = source.get();
      if (!plan) return;
      await (await storeOf(to)).set(plan);
      await source.set(null);
    },
    /** @param {(ompId: string, plan: Plan | null) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const PLANS_PROMPT =
  'For a large task (several steps or files), keep a running plan the user can watch live beside the conversation: before starting, lay out the steps with the todo tool and the goal and approach with the plan tool (`new`). As you work, mark each step as it starts and ends, record every decision you take without the user with plan `decide` (what and why), and `revise` the plan when the approach changes. Then carry on as you otherwise would; the plan is for the user to follow along, not a checkpoint to wait at.';

/** @param {string} prompt @param {boolean} on */
export const withPlans = (prompt, on) => (on ? `${prompt}\n\n${PLANS_PROMPT}` : prompt);

/** @typedef {ReturnType<typeof createPlans>} Plans */

/**
 * @param {() => Plans} get @returns {HostTools}
 */
export const planTools = (get) => ({
  tools: [PLAN_TOOL],
  call: (meta, name, args) => (name === PLAN_TOOL.name ? get().call(meta, args) : Promise.resolve(refused(`No such tool: ${name}.`))),
});
