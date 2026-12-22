/** Scheduled runs as a conversation holds them. */
import { isResponse } from './visibility.js';
/** @import { AssistantItem, Item, UserItem } from './transcript.js' */

const OPENING = 'Scheduled prompt';
const QUIET_MARK = ' (quiet run)';
const QUIET_NOTE = 'A quiet run: your user reads its answer only if you ask them something or report a problem; otherwise it is folded away in their chat, unread.';
const HEADER = /^Scheduled prompt(?: ([0-9a-f]{8}))?( \(quiet run\))?, set [^\n]*:\n\n(?:Goal: ([^\n]+)\n\n)?/;
const TITLE_CHARS = 100;

/** @param {string | null | undefined} title @param {string} prompt */
export function scheduledTitle(title, prompt) {
  const line = (title || prompt.trim().split('\n')[0]).replace(/\s+/g, ' ').trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line;
}

/** @param {{ id: string, quiet: boolean, when: string, title: string, prompt: string }} run */
export const scheduledText = ({ id, quiet, when, title, prompt }) => `${OPENING} ${id}${quiet ? QUIET_MARK : ''}, ${when}:\n\nGoal: ${title}\n\n${quiet ? `${QUIET_NOTE}\n\n` : ''}${prompt}`;

/**
 * @param {string} text
 * @returns {{ id: string | null, quiet: boolean, title: string, prompt: string } | null}
 */
export function readScheduled(text) {
  const header = HEADER.exec(text);
  if (!header) return null;
  const quiet = header[2] !== undefined;
  const rest = text.slice(header[0].length);
  const prompt = quiet && rest.startsWith(`${QUIET_NOTE}\n\n`) ? rest.slice(QUIET_NOTE.length + 2) : rest;
  return { id: header[1] ?? null, quiet, title: scheduledTitle(header[3], prompt), prompt };
}

/** @param {Item} item @returns {item is UserItem} */
const startsRun = (item) => item.kind === 'user' && !item.byAgent;

const RUN_NOTES = new Set(['retry', 'async-result', 'async-notify', 'todo', 'rules', 'developer']);

/** @param {Item} item */
const runWork = (item) => item.kind === 'assistant' || item.kind === 'tool' || (item.kind === 'note' && (item.hidden || RUN_NOTES.has(item.source)));

/** @param {readonly Item[]} items @param {number} start */
function runEnd(items, start) {
  let end = start + 1;
  while (end < items.length && runWork(items[end])) end++;
  return end;
}

/** @param {readonly Item[]} items @returns {string | null} */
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

/** @param {readonly Item[]} items */
export function runFailed(items) {
  const last = items.findLast((i) => i.kind === 'assistant' && i.ended);
  return last?.kind === 'assistant' && (last.errorMessage !== null || last.stopReason === 'aborted' || last.stopReason === 'error');
}

/** @param {readonly Item[]} items */
const runAsked = (items) => items.some((i) => i.kind === 'assistant' && i.blocks.some((b) => b.kind === 'toolCall' && b.name === 'ask'));

/** @param {readonly Item[]} items @returns {Array<{ id: string | null, items: Item[] }>} */
export function scheduledRuns(items) {
  return items.flatMap((item, i) => {
    const scheduled = startsRun(item) ? readScheduled(item.text) : null;
    return scheduled ? [{ id: scheduled.id, items: items.slice(i, runEnd(items, i)) }] : [];
  });
}

/** @param {readonly Item[]} turn */
export function quietTurn(turn) {
  const prompts = turn.filter(startsRun);
  return prompts.length > 0 && prompts.every((p) => readScheduled(p.text)?.quiet === true) && !runFailed(turn);
}

/** @typedef {{ key: string, at: number | null, answer: string | null, going: boolean }} QuietRun */
/** @typedef {{ kind: 'runs', key: string, open: boolean, runs: QuietRun[] }} RunsItem */

/**
 * @param {readonly Item[]} items
 * @param {{ open: ReadonlySet<string>, streaming: boolean }} options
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
