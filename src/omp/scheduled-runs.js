/**
 * Scheduled runs as a conversation holds them: the opening the daemon gives every scheduled
 * prompt it sends (daemon/schedule.js), read back from the prompt's text, and the agent window's
 * fold of quiet runs. The text alone says which prompts were scheduled, what each is for and which
 * ran quiet, so the daemon, the window and Stats tell them apart the same way, live or from a journal.
 *
 * A quiet run is a check an agent scheduled for itself: its turn hands nothing back to its user
 * (daemon/hub.js marks no unread), and the agent window folds it into one line, unless it failed
 * or its agent asked its user something. A notify run is one its user asked for, its answer shown
 * as any is. Either way the window shows the prompt as its title, the prompt itself a click away.
 * Older journals hold prompts opened `Scheduled prompt, set …`, from before runs were either: they
 * read as notify runs, without an id; prompts from before titles are named by their first line.
 */
import { isResponse } from './visibility.js';
/** @import { AssistantItem, Item, UserItem } from './transcript.js' */

const OPENING = 'Scheduled prompt';
const QUIET_MARK = ' (quiet run)';
/** What a quiet run tells its agent, after the opening and its goal, before the prompt. */
const QUIET_NOTE = 'A quiet run: your user reads its answer only if you ask them something or report a problem; otherwise it is folded away in their chat, unread.';
const HEADER = /^Scheduled prompt(?: ([0-9a-f]{8}))?( \(quiet run\))?, set [^\n]*:\n\n(?:Goal: ([^\n]+)\n\n)?/;
/** The longest title: a line, not a paragraph. */
const TITLE_CHARS = 100;

/**
 * What a scheduled prompt is called: the title its agent gave it, or for one scheduled before
 * titles, its prompt's first line; one line either way, cut to `TITLE_CHARS`.
 * @param {string | null | undefined} title @param {string} prompt
 */
export function scheduledTitle(title, prompt) {
  const line = (title || prompt.trim().split('\n')[0]).replace(/\s+/g, ' ').trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
}

/**
 * The message a scheduled prompt is sent as: its opening (`when` says when it was set and sent,
 * and why late), its goal, then for a quiet run what that means, then the prompt.
 * @param {{ id: string, quiet: boolean, when: string, title: string, prompt: string }} run
 */
export const scheduledText = ({ id, quiet, when, title, prompt }) =>
  `${OPENING} ${id}${quiet ? QUIET_MARK : ''}, ${when}:\n\nGoal: ${scheduledTitle(title, prompt)}\n\n${quiet ? `${QUIET_NOTE}\n\n` : ''}${prompt}`;

/**
 * The scheduled prompt `text` is, or null for any other: its task's id (null in older journals),
 * whether it ran quiet, its title, and the prompt itself.
 * @param {string} text @returns {{ id: string | null, quiet: boolean, title: string, prompt: string } | null}
 */
export function readScheduled(text) {
  const header = HEADER.exec(text);
  if (!header) return null;
  const quiet = header[2] !== undefined;
  const rest = text.slice(header[0].length);
  const prompt = quiet && rest.startsWith(`${QUIET_NOTE}\n\n`) ? rest.slice(QUIET_NOTE.length + 2) : rest;
  return { id: header[1] ?? null, quiet, title: scheduledTitle(header[3], prompt), prompt };
}

/** Whether `item` is a prompt its user typed or a scheduled one: what starts a run. @param {Item} item @returns {item is UserItem} */
const startsRun = (item) => item.kind === 'user' && !item.byAgent;

/**
 * Notes omp raises inside its agent's own turn: a retry, a background job's result, a reminder
 * (read back from a journal, omp's reminders are its `developer` messages).
 */
const RUN_NOTES = new Set(['retry', 'async-result', 'todo', 'rules', 'developer']);

/**
 * Whether `item` is its agent's own work on a run: what it says, the tools it runs, and the notes
 * omp raises along the way or keeps from view. Anything else (the user's `!` command, a `/btw`,
 * a message from another agent, a compaction) is not the run's, and ends it.
 * @param {Item} item
 */
const runWork = (item) => item.kind === 'assistant' || item.kind === 'tool' || (item.kind === 'note' && (item.hidden || RUN_NOTES.has(item.source)));

/** Where the run whose prompt is `items[start]` ends: after its agent's own work. @param {readonly Item[]} items @param {number} start */
function runEnd(items, start) {
  let end = start + 1;
  while (end < items.length && runWork(items[end])) end++;
  return end;
}

/**
 * The answer of a run (its prompt and its agent's work): the text of its last response.
 * @param {readonly Item[]} items @returns {string | null}
 */
export function runAnswer(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== 'assistant' || !isResponse(item)) continue;
    const text = textOf(item);
    if (text) return text;
  }
  return null;
}

/** @param {AssistantItem} item */
const textOf = (item) =>
  item.blocks
    .flatMap((b) => (b.kind === 'text' ? [b.text] : []))
    .join('\n\n')
    .trim();

/**
 * Whether a run failed: its last message ended in an error or was aborted. An error omp retried
 * stays in the transcript before the message that followed it, and is not how the run ended.
 * @param {readonly Item[]} items
 */
export function runFailed(items) {
  const last = items.findLast((i) => i.kind === 'assistant' && i.ended);
  return last?.kind === 'assistant' && (last.errorMessage !== null || last.stopReason === 'aborted' || last.stopReason === 'error');
}

/** Whether a run's agent asked its user something (omp's `ask` tool). @param {readonly Item[]} items */
const runAsked = (items) => items.some((i) => i.kind === 'assistant' && i.blocks.some((b) => b.kind === 'toolCall' && b.name === 'ask'));

/**
 * The scheduled runs among `items` (a turn's), in order: each scheduled prompt's task id (null in
 * older journals), and its items, its prompt and its agent's work.
 * @param {readonly Item[]} items @returns {Array<{ id: string | null, items: Item[] }>}
 */
export function scheduledRuns(items) {
  return items.flatMap((item, i) => {
    const scheduled = startsRun(item) ? readScheduled(item.text) : null;
    return scheduled ? [{ id: scheduled.id, items: items.slice(i, runEnd(items, i)) }] : [];
  });
}

/**
 * Whether a turn (the items since its agent started, daemon/hub.js) was quiet runs alone: every
 * prompt in it a quiet scheduled one, and it did not fail. Such a turn hands nothing back to its user.
 * @param {readonly Item[]} turn
 */
export function quietTurn(turn) {
  const prompts = turn.filter(startsRun);
  return prompts.length > 0 && prompts.every((p) => readScheduled(p.text)?.quiet === true) && !runFailed(turn);
}

/**
 * One quiet run as its fold shows it: its prompt's key, when it was sent (omp's timestamp), the
 * answer (null: none yet) and whether its agent is still at it.
 * @typedef {{ key: string, at: number | null, answer: string | null, going: boolean }} QuietRun
 */
/**
 * Quiet runs in a row, folded into one line of the transcript; `open` while its user expanded it,
 * the runs' own items then following it.
 * @typedef {{ kind: 'runs', key: string, open: boolean, runs: QuietRun[] }} RunsItem
 */

/**
 * The items with each stretch of quiet runs in a row folded into one RunsItem: a run is its
 * prompt and its agent's work on it; one that failed, or whose agent asked its user something,
 * is shown as any prompt is, and so is whatever else comes between runs, which ends the
 * stretch. A stretch whose key is in `open` keeps its items after its line.
 * @param {readonly Item[]} items @param {{ open: ReadonlySet<string>, streaming: boolean }} options
 * @returns {Array<Item | RunsItem>}
 */
export function foldQuietRuns(items, { open, streaming }) {
  /** @type {Array<Item | RunsItem>} */
  const out = [];
  /** @type {{ runs: QuietRun[], items: Item[] } | null} */
  let stretch = null;
  const flush = () => {
    if (!stretch) return;
    const key = `runs:${stretch.runs[0].key}`;
    const isOpen = open.has(key);
    out.push({ kind: 'runs', key, open: isOpen, runs: stretch.runs });
    if (isOpen) out.push(...stretch.items);
    stretch = null;
  };
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const prompt = startsRun(item) ? item : null;
    if (prompt && readScheduled(prompt.text)?.quiet) {
      const end = runEnd(items, i);
      const run = items.slice(i, end);
      if (!runFailed(run) && !runAsked(run)) {
        stretch ??= { runs: [], items: [] };
        stretch.runs.push({ key: prompt.key, at: prompt.at, answer: runAnswer(run), going: streaming && end === items.length });
        stretch.items.push(...run);
        i = end - 1;
        continue;
      }
    }
    flush();
    out.push(item);
  }
  flush();
  return out;
}
