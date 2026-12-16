/**
 * Scheduled prompts: an agent sends its own conversation a prompt later, at a set time or after a
 * while, through the `schedule` tool the daemon gives every omp it launches (omp's RPC host tools:
 * omp-session.js `HostTools`). Agents use it when the user asks for something later, and instead
 * of asking the user to ping them once CI, a deploy or a review is done. When a prompt comes due
 * the daemon sends it to the conversation (deliver.js): woken from its journal if it sleeps, after
 * the turn if its agent works. One that repeats (`every`) is then due again, its cadence kept
 * however late this run was; any other is done.
 *
 * Every prompt has a title its agent gives it, the goal in a few words, which the agent window
 * shows in place of the prompt (src/omp/scheduled-runs.js). A prompt runs quiet unless its agent
 * says its user asked for it (`notify`: a report, a reminder): the prompt it is sent as says so,
 * its turn marks nothing unread (hub.js) and the agent window folds it away, so the checks agents
 * schedule for themselves stay out of their user's way. A conversation switched to its main chat
 * (`mainChat`, by its journal) gets every prompt as a notify one.
 *
 * Each prompt sent is a run, kept with its answer once its turn ends (`turnEnded`), for the
 * Scheduled runs window, which reads them (`runs`); a quiet one is unseen (the agent window's ◷
 * count) until its user looks at the runs (`seen`). The newest `MAX_RUNS` are kept. Pages hear of
 * the prompts and, per conversation, how many runs it has (`view`), never the runs' text.
 *
 * A prompt runs only if it comes due while the daemon is up: one due while the daemon was off or
 * the Mac slept (found more than `MISSED_AFTER_MS` late) is missed, and moved to
 * `MISSED_DELAY_MS` after the daemon finds it, keeping when it was first due (`missedAt`), so its
 * user has time to see it in the timeline and decide whether it is still wanted. One whose
 * delivery fails is tried again as late, with the reason kept (`error`). One whose conversation
 * is archived waits, and is missed once it is restored; one whose conversation is gone (no
 * journal, archived or not) is dropped, as nothing can take it.
 *
 * The prompts are kept in one small file in the state directory (state-file.js), so they outlive
 * a daemon restart, and every page shows them (the timeline window).
 *
 * `<file>`: `{ version: 1, tasks: [ScheduledTask, …], runs: [ScheduledRun, …], mainChat: [journal, …] }`,
 * tasks in the order they were scheduled, runs in the order they were sent. Tasks kept before
 * runs were quiet or notify read as notify, as they ran then; tasks and runs kept before titles are
 * named by their prompt's first line; `runs` and `mainChat` may be absent.
 */
import { randomBytes } from 'node:crypto';
import { loadStateFile } from './state-file.js';
import { DeliveryRefused } from './deliver.js';
import { duration } from '../src/timeline/time.js';
import { runAnswer, runFailed, scheduledRuns, scheduledText, scheduledTitle } from '../src/omp/scheduled-runs.js';
/** @import { ConversationTarget, ScheduledRun, ScheduledTask, ScheduleView, SessionMeta } from './wire.js' */
/** @import { HostToolResult, HostTools } from './omp-session.js' */
/** @import { Item } from '../src/omp/transcript.js' */

const VERSION = 1;
/** How late a prompt may run: later than this, the daemon was off or the Mac slept when it came due. */
const MISSED_AFTER_MS = 60_000;
/** How long after the daemon finds a missed prompt (or a failed delivery) it runs. */
const MISSED_DELAY_MS = 10 * 60_000;
/** How often the daemon looks at the clock while prompts are scheduled, at most: after a sleep, it finds missed ones within this. */
const SCHEDULE_TICK_MS = 30_000;
/** The longest prompt kept: a message, not a document. */
const MAX_PROMPT_CHARS = 20_000;
/** The shortest a prompt may repeat: a check more often than this belongs in the agent's own turn. */
const MIN_EVERY_MS = 5 * 60_000;
/** How many runs are kept, the newest; and how much of each one's prompt and answer. */
const MAX_RUNS = 200;
const MAX_RUN_PROMPT_CHARS = 2000;
const MAX_ANSWER_CHARS = 4000;
/** How many prompts may wait, per conversation and in all: far more than anyone schedules, so a runaway agent stops there. */
const MAX_WAITING_HERE = 20;
const MAX_WAITING = 200;

/** A request about a scheduled prompt that cannot be met: `status` is the HTTP status saying why. */
export class ScheduleRefused extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * The tool every omp the daemon launches is given (omp's `set_host_tools`): its description is
 * all the agent knows of it, so it says when to use it, and to ask before guessing a time.
 * Essential, so it sits in the agent's own tools rather than behind tool discovery.
 */
const SCHEDULE_TOOL = Object.freeze({
  name: 'schedule',
  label: 'Schedule',
  description:
    'Sends a prompt to this conversation later: at a set time (`at`) or after a while (`in`), the workbench delivers `prompt` here as a new user message, waking the conversation if it sleeps, or after the current turn if you are working. ' +
    'Use it whenever something has to happen later: when the user asks for it ("in two hours, check CI", "tomorrow at 9, rerun the import"), and whenever you would otherwise ask the user to ping you or come back (CI still running, a deploy rolling out, a review pending, a long job): schedule the check yourself, then tell them when it will run. ' +
    'A time you choose yourself needs no question. A time the user gave that leaves the moment unclear (no time of day, am or pm, "next week", another time zone, a time already past) does: ask them with the ask tool before scheduling; never guess. ' +
    '`title` is its goal in a few words, which the user sees in place of the prompt (such as "Check CI on #123 and fix what fails"). ' +
    'Set `notify` only when the user asked to hear what the run produces (a report, a reminder, "tell me when it is deployed"): its answer then shows in their chat and marks it unread. Leave it off for the checks you schedule for yourself, even when the user cares how they turn out (CI, a merge, a deploy, a review): the run is quiet, its answer folded away, and it reaches the user only if you ask them something or report a problem. ' +
    '`every` repeats it (1d for a daily report, at least 5m) until cancelled. ' +
    'Write `prompt` to stand alone: what to do and why, with the paths, links, ids and commands you will need, as the conversation may have been compacted by then. ' +
    "The answer says when it will run, in this machine's time zone. `list` shows the time now and what is scheduled in this conversation; `cancel` removes one by its id (to move one, cancel it and add it again).",
  parameters: {
    type: 'object',
    properties: {
      op: { type: 'string', enum: ['add', 'list', 'cancel'], description: 'add (with title, prompt, and at or in), list, or cancel (with id)' },
      title: { type: 'string', description: 'Its goal in a few words, shown to the user in place of the prompt' },
      prompt: { type: 'string', description: 'What to send then: a message to yourself that stands alone' },
      at: { type: 'string', description: "When: a date and time, YYYY-MM-DDTHH:MM, in this machine's time zone unless it ends in Z or an offset such as +01:00" },
      in: { type: 'string', description: 'Or after how long from now: numbers with units, such as 45s, 10m, 1h 30m, 2d or 1w' },
      notify: { type: 'boolean', description: 'True only when the user asked to hear the result: it shows in their chat. Default: a quiet run, also for checks whose outcome the user cares about' },
      every: { type: 'string', description: 'Repeat this often after the first run, such as 1d or 12h (at least 5m)' },
      id: { type: 'string', description: 'The scheduled prompt to cancel, as add or list named it' },
    },
    required: ['op'],
    additionalProperties: false,
  },
  loadMode: 'essential',
});

/** @type {Readonly<Record<string, number>>} */
const UNIT_MS = { w: 7 * 86_400_000, d: 86_400_000, h: 3_600_000, min: 60_000, m: 60_000, s: 1000 };
const DELAY_PART = /(\d+(?:\.\d+)?)\s*(min|w|d|h|m|s)/g;

/**
 * How long `text` says, in milliseconds (`1h 30m`, `45s`, `2d`), or null if it is not numbers
 * with units, and nothing else.
 * @param {string} text
 */
function parseDelay(text) {
  const parts = [...text.matchAll(DELAY_PART)];
  if (parts.length === 0 || text.replace(DELAY_PART, '').trim() !== '') return null;
  return parts.reduce((sum, [, n, unit]) => sum + Number(n) * UNIT_MS[unit], 0);
}

const AT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?$/;

/**
 * The moment `text` names (`2026-11-11T09:00`, in this machine's time zone unless it ends in `Z`
 * or an offset), epoch milliseconds, or null if it names none.
 * @param {string} text
 */
function parseAt(text) {
  const trimmed = text.trim();
  if (!AT.test(trimmed)) return null;
  const at = Date.parse(trimmed.replace(' ', 'T'));
  return Number.isFinite(at) ? at : null;
}

const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** `ms` as this machine's clock reads it: `Wed 2026-11-11 09:00 CET`. @param {number} ms */
function localTime(ms) {
  const d = new Date(ms);
  const weekday = d.toLocaleDateString('en-GB', { weekday: 'short' });
  const zone = new Intl.DateTimeFormat('en-GB', { timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value;
  return `${weekday} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}${zone ? ` ${zone}` : ''}`;
}

/** @param {any} t @returns {t is ConversationTarget} */
const isTarget = (t) => (t?.sessionFile === null || typeof t?.sessionFile === 'string') && (t.session === null || typeof t.session === 'string') && typeof t.cwd === 'string';

/** @param {any} e @returns {boolean} */
const isEvery = (e) => e === null || e === undefined || (Number.isFinite(e?.ms) && e.ms > 0 && Number.isFinite(e.from));

/** @param {any} t @returns {boolean} */
const isTask = (t) =>
  typeof t?.id === 'string' &&
  isTarget(t.target) &&
  typeof t.prompt === 'string' &&
  (t.title === undefined || typeof t.title === 'string') &&
  Number.isFinite(t.dueAt) &&
  Number.isFinite(t.createdAt) &&
  (t.missedAt === null || Number.isFinite(t.missedAt)) &&
  (t.error === null || typeof t.error === 'string') &&
  (t.notify === undefined || typeof t.notify === 'boolean') &&
  (t.paused === undefined || typeof t.paused === 'boolean') &&
  isEvery(t.every);

/** @param {any} r @returns {r is ScheduledRun} */
const isRun = (r) =>
  typeof r?.id === 'string' &&
  typeof r.taskId === 'string' &&
  isTarget(r.target) &&
  typeof r.prompt === 'string' &&
  (r.title === undefined || typeof r.title === 'string') &&
  typeof r.notify === 'boolean' &&
  Number.isFinite(r.sentAt) &&
  (r.endedAt === null || Number.isFinite(r.endedAt)) &&
  (r.answer === null || typeof r.answer === 'string') &&
  typeof r.failed === 'boolean' &&
  typeof r.seen === 'boolean';

/**
 * What the schedule file holds: the prompts waiting, the runs sent (oldest first), and the
 * journals of the conversations whose scheduled runs all show in their main chat.
 * @typedef {{ tasks: ScheduledTask[], runs: ScheduledRun[], mainChat: string[] }} ScheduleState
 */

/** The schedule file's value, or null if it is not one; older tasks and runs get the fields they lack. @param {any} data @returns {ScheduleState | null} */
function readState(data) {
  if (data?.version !== VERSION || !Array.isArray(data.tasks) || !data.tasks.every(isTask)) return null;
  const runs = data.runs ?? [];
  const mainChat = data.mainChat ?? [];
  if (!Array.isArray(runs) || !runs.every(isRun) || !Array.isArray(mainChat) || !mainChat.every((f) => typeof f === 'string')) return null;
  return {
    tasks: data.tasks.map((/** @type {any} */ t) => ({ ...t, title: scheduledTitle(t.title, t.prompt), notify: t.notify ?? true, every: t.every ?? null })),
    runs: runs.map((/** @type {any} */ r) => ({ ...r, title: scheduledTitle(r.title, r.prompt) })),
    mainChat,
  };
}

/** `text` cut to `max` characters. @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * When a prompt repeating `every` is next due after `at` (once it came due): a whole number of
 * repeats after it was first due, so a late run does not move the ones after it.
 * @param {{ ms: number, from: number }} every @param {number} at
 */
const nextDue = (every, at) => every.from + (Math.floor((at - every.from) / every.ms) + 1) * every.ms;

/**
 * What the agent is sent when `task` comes due, at `at`: when it was set and when it is sent and,
 * for one sent late, why (and when it was due, if it was missed), so the agent can tell how stale
 * its check is: its prompt reminders carry the date alone.
 * @param {ScheduledTask} task @param {number} at @param {boolean} quiet
 */
function scheduledMessage(task, at, quiet) {
  const late =
    task.missedAt !== null
      ? ` (late: due ${localTime(task.missedAt)}, when the daemon was off, the Mac asleep or the conversation archived)`
      : task.error
        ? ` (late: an earlier try failed, ${task.error.replace(/\s+/g, ' ')})`
        : '';
  return scheduledText({ id: task.id, quiet, when: `set ${localTime(task.createdAt)}, sent ${localTime(at)}${late}`, title: task.title, prompt: task.prompt });
}

/** @param {string} message @returns {HostToolResult} */
const refused = (message) => ({ text: message, isError: true });

/**
 * Loads the prompts kept in `file` and sends each when it comes due. `deliver` sends a message
 * to a conversation (deliver.js); `archivedFrom` says whether the journal omp kept at a path has
 * been archived (history.js).
 * @param {{
 *   file: string,
 *   deliver: (target: ConversationTarget, message: string) => Promise<unknown>,
 *   archivedFrom: (file: string) => Promise<boolean>,
 *   now?: () => number,
 *   tickMs?: number,
 * }} options
 */
export async function loadSchedule({ file, deliver, archivedFrom, now = Date.now, tickMs = SCHEDULE_TICK_MS }) {
  const store = await loadStateFile({
    file,
    what: 'a schedule file',
    initial: /** @type {ScheduleState} */ ({ tasks: [], runs: [], mainChat: [] }),
    read: readState,
    write: (state) => ({ version: VERSION, ...state }),
  });
  const tasks = () => store.get().tasks;
  /** @param {readonly ScheduledTask[]} next */
  const setTasks = (next) => store.set({ ...store.get(), tasks: [...next] });
  /** @param {readonly ScheduledRun[]} next */
  const setRuns = (next) => store.set({ ...store.get(), runs: next.slice(-MAX_RUNS) });
  // A run whose turn the daemon did not see end (it stopped first) has no answer to wait for.
  if (store.get().runs.some((r) => r.endedAt === null)) await setRuns(store.get().runs.map((r) => (r.endedAt === null ? { ...r, endedAt: now() } : r)));

  /** What pages are told: the prompts, the main-chat switches, and each conversation's runs, counted. @returns {ScheduleView} */
  function view() {
    const { tasks: waiting, runs, mainChat } = store.get();
    /** @type {ScheduleView['runCounts']} */
    const runCounts = {};
    for (const r of runs) {
      if (r.target.sessionFile === null) continue;
      const count = (runCounts[r.target.sessionFile] ??= { runs: 0, unseen: 0 });
      count.runs++;
      if (!r.seen && r.endedAt !== null) count.unseen++;
    }
    return { tasks: waiting, mainChat, runCounts };
  }

  /** @param {string} id @param {Partial<ScheduledTask>} patch */
  const change = (id, patch) => setTasks(tasks().map((t) => (t.id === id ? { ...t, ...patch } : t)));
  /** @param {string} id */
  const drop = (id) => setTasks(tasks().filter((t) => t.id !== id));

  /** Prompts being sent now, so none is sent twice. @type {Set<string>} */
  const running = new Set();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let stopped = false;
  let sweeping = false;

  /** Looks at the clock again when the next prompt comes due, or a tick from now, whichever is sooner. */
  function arm() {
    clearTimeout(timer);
    timer = undefined;
    if (stopped || !tasks().some(t => !t.paused)) return;
    const at = now();
    // Overdue ones (waiting on an archived conversation, or being sent) are looked at each tick.
    const next = Math.min(...tasks().flatMap((t) => (t.dueAt > at ? [t.dueAt - at] : [])), tickMs);
    timer = setTimeout(() => void sweep(), next);
    timer.unref();
  }

  /** @param {ScheduledTask} task */
  async function run(task) {
    running.add(task.id);
    const at = now();
    const notify = task.notify || (task.target.sessionFile !== null && store.get().mainChat.includes(task.target.sessionFile));
    // Kept before it is sent, so a turn that ends before the delivery returns still finds it.
    const runId = randomBytes(4).toString('hex');
    await setRuns([
      ...store.get().runs,
      { id: runId, taskId: task.id, target: task.target, title: task.title, prompt: clip(task.prompt, MAX_RUN_PROMPT_CHARS), notify, sentAt: at, endedAt: null, answer: null, failed: false, seen: notify },
    ]);
    try {
      await deliver(task.target, scheduledMessage(task, at, !notify));
      await (task.every ? change(task.id, { dueAt: nextDue(task.every, now()), missedAt: null, error: null }) : drop(task.id));
    } catch (err) {
      await setRuns(store.get().runs.filter((r) => r.id !== runId));
      const reason = err instanceof Error ? err.message : String(err);
      if (err instanceof DeliveryRefused && err.status === 404) {
        console.error(`[daemon] dropped scheduled prompt ${task.id}: ${reason}`);
        await drop(task.id);
      } else {
        await change(task.id, { dueAt: now() + MISSED_DELAY_MS, error: reason });
      }
    } finally {
      running.delete(task.id);
      arm();
    }
  }

  /** Sends the prompts due now; moves those missed. */
  async function sweep() {
    if (sweeping || stopped) return;
    sweeping = true;
    try {
      const at = now();
      for (const task of tasks()) {
        if (task.paused || task.dueAt > at || running.has(task.id)) continue;
        // An archived conversation takes nothing: it waits, and is missed once restored.
        if (task.target.sessionFile && (await archivedFrom(task.target.sessionFile))) continue;
        if (at - task.dueAt > MISSED_AFTER_MS) void change(task.id, { dueAt: at + MISSED_DELAY_MS, missedAt: task.missedAt ?? task.dueAt });
        else void run(task);
      }
    } finally {
      sweeping = false;
      arm();
    }
  }

  store.subscribe(arm);
  void sweep();

  /** @param {string} id */
  function owned(id) {
    const task = tasks().find((t) => t.id === id);
    if (!task) throw new ScheduleRefused(404, 'no such scheduled prompt');
    if (running.has(id)) throw new ScheduleRefused(409, 'it is being sent now');
    return task;
  }

  /** @param {unknown} prompt */
  function promptOf(prompt) {
    if (typeof prompt !== 'string' || !prompt.trim()) throw new ScheduleRefused(400, 'the prompt is empty');
    if (prompt.length > MAX_PROMPT_CHARS) throw new ScheduleRefused(400, `the prompt is longer than ${MAX_PROMPT_CHARS} characters`);
    return prompt.trim();
  }

  /** A line about `task` for the agent. @param {ScheduledTask} task @param {number} at */
  const describe = (task, at) =>
    `- ${task.id}: ${localTime(task.dueAt)} (in ${duration(task.dueAt - at)})${task.every ? `, then every ${duration(task.every.ms)}` : ''}, ${task.notify ? 'notify' : 'quiet'}${task.missedAt === null ? '' : `, missed at ${localTime(task.missedAt)}`}${task.error ? `, last try failed: ${task.error}` : ''}: ${task.title}`;

  /**
   * The agent of session `meta` called the schedule tool with `args` (untrusted: the model wrote them).
   * @param {SessionMeta} meta @param {Record<string, unknown>} args @returns {Promise<HostToolResult>}
   */
  async function call(meta, args) {
    const at = now();
    /** Whether `task` is for this session's conversation. @param {ScheduledTask} task */
    const here = (task) => (meta.sessionFile ? task.target.sessionFile === meta.sessionFile : task.target.session === meta.id);
    switch (args.op) {
      case 'add': {
        const waiting = tasks();
        if (waiting.filter(here).length >= MAX_WAITING_HERE) return refused(`Nothing scheduled: this conversation already has ${MAX_WAITING_HERE} prompts waiting. Cancel those no longer needed first (\`list\` shows them).`);
        if (waiting.length >= MAX_WAITING) return refused(`Nothing scheduled: ${MAX_WAITING} prompts are waiting across all conversations, as many as the workbench keeps. Tell your user.`);
        let prompt;
        try {
          prompt = promptOf(args.prompt);
        } catch (err) {
          return refused(`Nothing scheduled: ${/** @type {Error} */ (err).message}.`);
        }
        if (typeof args.title !== 'string' || !args.title.trim()) return refused('Nothing scheduled: give `title`, its goal in a few words.');
        const hasAt = typeof args.at === 'string' && args.at.trim() !== '';
        const hasIn = typeof args.in === 'string' && args.in.trim() !== '';
        if (hasAt === hasIn) return refused('Nothing scheduled: give either `at` (a date and time) or `in` (a while from now), not both or neither.');
        const dueAt = (hasAt ? parseAt(/** @type {string} */ (args.at)) : at + (parseDelay(/** @type {string} */ (args.in)) ?? NaN)) ?? NaN;
        if (!Number.isFinite(dueAt)) {
          return refused(hasAt ? 'Nothing scheduled: `at` must read YYYY-MM-DDTHH:MM (local time), optionally with Z or an offset such as +01:00.' : 'Nothing scheduled: `in` must be numbers with units (s, m, h, d, w), such as 10m or 1h 30m.');
        }
        if (dueAt <= at) return refused(`Nothing scheduled: that time has passed. It is now ${localTime(at)}.`);
        const everyMs = typeof args.every === 'string' && args.every.trim() !== '' ? (parseDelay(args.every) ?? NaN) : null;
        if (everyMs !== null && !(everyMs >= MIN_EVERY_MS)) return refused('Nothing scheduled: `every` must be numbers with units (m, h, d, w) of at least 5m, such as 1d or 12h.');
        const notify = args.notify === true;
        /** @type {ScheduledTask} */
        const task = {
          id: randomBytes(4).toString('hex'),
          target: { sessionFile: meta.sessionFile, session: meta.id, cwd: meta.cwd },
          title: scheduledTitle(args.title, prompt),
          prompt,
          dueAt,
          createdAt: at,
          missedAt: null,
          error: null,
          notify,
          every: everyMs === null ? null : { ms: everyMs, from: dueAt },
        };
        await setTasks([...tasks(), task]);
        const repeats = task.every ? `, then every ${duration(task.every.ms)}` : '';
        const how = notify ? 'Its answer shows in your user’s chat.' : 'A quiet run: its answer is folded away unless you ask your user something or report a problem.';
        return { text: `Scheduled ${task.id}: it runs ${localTime(dueAt)}, in ${duration(dueAt - at)}${repeats}. ${how} Tell the user when.`, details: { op: 'add', task } };
      }
      case 'list': {
        const listed = tasks().filter(here).sort((a, b) => a.dueAt - b.dueAt);
        const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const lines = listed.length ? ['Scheduled in this conversation:', ...listed.map((t) => describe(t, at))] : ['Nothing is scheduled in this conversation.'];
        return { text: [`It is now ${localTime(at)} (${zone}).`, ...lines].join('\n'), details: { op: 'list', tasks: listed } };
      }
      case 'cancel': {
        const id = typeof args.id === 'string' ? args.id.trim() : '';
        const task = tasks().find((t) => t.id === id && here(t));
        if (!task) return refused(`No scheduled prompt ${String(args.id ?? '')} in this conversation: \`list\` shows them.`);
        if (running.has(task.id)) return refused(`${task.id} is being sent now: too late to cancel it.`);
        await drop(task.id);
        return { text: `Cancelled ${task.id}.`, details: { op: 'cancel', task } };
      }
      default:
        return refused('`op` must be add, list or cancel.');
    }
  }

  return {
    view,
    /** Hears every change, with what pages are told of it. @param {(view: ScheduleView) => void} fn */
    subscribe: (fn) => store.subscribe(() => fn(view())),
    /**
     * The runs of the conversation kept in journal `sessionFile` (null: of every conversation),
     * oldest first.
     * @param {string | null} sessionFile
     */
    runs: (sessionFile) => store.get().runs.filter((r) => sessionFile === null || r.target.sessionFile === sessionFile),
    call,
    /**
     * The user changed scheduled prompt `id`: its prompt, its time, or whether it notifies. A new
     * prompt is named by its first line, as its agent's title was for the prompt it replaces.
     * Looked at, it is no longer missed, and its last failure is history. A repeating one moved
     * repeats from its new time.
     * @param {string} id @param {{ prompt?: unknown, dueAt?: unknown, notify?: unknown }} patch untrusted
     * @returns {Promise<ScheduledTask>}
     */
    async edit(id, patch) {
      const task = owned(id);
      /** @type {Partial<ScheduledTask>} */
      const next = { missedAt: null, error: null };
      if (patch.prompt !== undefined) {
        next.prompt = promptOf(patch.prompt);
        if (next.prompt !== task.prompt) next.title = scheduledTitle(null, next.prompt);
      }
      if (patch.notify !== undefined) {
        if (typeof patch.notify !== 'boolean') throw new ScheduleRefused(400, 'expected notify true or false');
        next.notify = patch.notify;
      }
      if (patch.dueAt !== undefined) {
        if (typeof patch.dueAt !== 'number' || !Number.isFinite(patch.dueAt)) throw new ScheduleRefused(400, 'expected dueAt in epoch milliseconds');
        if (patch.dueAt <= now()) throw new ScheduleRefused(400, 'that time has passed');
        next.dueAt = patch.dueAt;
        if (task.paused) next.paused = false;
        if (task.every) next.every = { ms: task.every.ms, from: patch.dueAt };
      }
      await change(id, next);
      return /** @type {ScheduledTask} */ (tasks().find((t) => t.id === id));
    },
    /** The user deleted scheduled prompt `id`. @param {string} id */
    async remove(id) {
      owned(id);
      await drop(id);
    },
    /**
     * A turn of the conversation ended (hub.js), with `turn` its items: each scheduled run in it
     * keeps its answer, and whether it failed. A task's prompts in the turn are its newest runs,
     * in order: two of a repeating one may wait for one turn, and a turn that waited on a
     * background job ends again, its prompt with it, with the answer the job let it give.
     * @param {readonly Item[]} turn
     */
    turnEnded(turn) {
      const at = now();
      const ran = scheduledRuns(turn);
      const runs = [...store.get().runs];
      let changed = false;
      for (const id of new Set(ran.map((r) => r.id))) {
        const prompts = ran.filter((r) => r.id === id);
        const kept = runs.flatMap((r, i) => (r.taskId === id ? [i] : [])).slice(-prompts.length);
        kept.forEach((index, n) => {
          const { items } = prompts[prompts.length - kept.length + n];
          const answer = runAnswer(items);
          runs[index] = { ...runs[index], endedAt: at, answer: answer === null ? null : clip(answer, MAX_ANSWER_CHARS), failed: runFailed(items), seen: runs[index].notify };
          changed = true;
        });
      }
      return changed ? setRuns(runs) : Promise.resolve();
    },
    /**
     * Its user looked at the runs of the conversation kept in journal `sessionFile` (null: of
     * every conversation): those that ended are seen.
     * @param {string | null} sessionFile
     */
    seen(sessionFile) {
      /** @param {ScheduledRun} r */
      const hit = (r) => !r.seen && r.endedAt !== null && (sessionFile === null || r.target.sessionFile === sessionFile);
      const runs = store.get().runs;
      return runs.some(hit) ? setRuns(runs.map((r) => (hit(r) ? { ...r, seen: true } : r))) : Promise.resolve();
    },
    /**
     * Its user switched the conversation kept in journal `sessionFile` to show its scheduled
     * runs in its main chat (`on`), or back to quiet ones staying out of it.
     * @param {string} sessionFile @param {boolean} on
     */
    setMainChat(sessionFile, on) {
      const { mainChat } = store.get();
      if (mainChat.includes(sessionFile) === on) return Promise.resolve();
      return store.set({ ...store.get(), mainChat: on ? [...mainChat, sessionFile] : mainChat.filter((f) => f !== sessionFile) });
    },
    /**
     * A rewind moved a conversation from journal `from` onto `to`: its scheduled prompts, runs
     * and main-chat switch go with it.
     * @param {string} from @param {string} to
     */
    moved(from, to) {
      const { tasks: all, runs, mainChat } = store.get();
      if (!all.some((t) => t.target.sessionFile === from) && !runs.some((r) => r.target.sessionFile === from) && !mainChat.includes(from)) return Promise.resolve();
      /** @template {{ target: ConversationTarget }} T @param {T} x @returns {T} */
      const move = (x) => (x.target.sessionFile === from ? { ...x, target: { ...x.target, sessionFile: to } } : x);
      return store.set({ tasks: all.map(move), runs: runs.map(move), mainChat: mainChat.map((f) => (f === from ? to : f)) });
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadSchedule>>} Schedule */

/**
 * The daemon's tools for the omps it launches (hub.js `hostTools`): the schedule tool, run by the
 * schedule `get` gives (loaded after the hub, as it sends prompts through the hub's sessions).
 * @param {() => Schedule} get @returns {HostTools}
 */
export const scheduleTools = (get) => ({
  tools: [SCHEDULE_TOOL],
  call: (meta, name, args) => (name === SCHEDULE_TOOL.name ? get().call(meta, args) : Promise.resolve(refused(`No such tool: ${name}.`))),
});
