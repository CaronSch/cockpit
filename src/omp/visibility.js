/**
 * Which transcript items an agent pane shows: each stretch of work folded into one line
 * (`compactWork`), and each finished turn's work and narration folded into one more (`foldTurns`),
 * so a turn reads as its prompt, "Worked for 36s", and its response.
 */
/** @import { AssistantItem, Item, NoteItem, ToolItem } from './transcript.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/**
 * Whether an assistant message is a response (see the module comment): the pane's
 * previous/next response buttons step through the same ones (omp/response-nav.js).
 * @param {AssistantItem} item
 */
export const isResponse = (item) => item.ended && item.stopReason !== 'toolUse';

/**
 * Narration: what the agent said on its way, in a message that went on to call tools (or the piece of
 * one before its work, compactWork).
 * @param {AssistantItem} item
 */
export const isNarration = (item) => item.ended && item.stopReason === 'toolUse';

/**
 * The responses the transcript marks where they start: those with text that come after tool calls or
 * narration since the user's last prompt, where the eye cannot tell otherwise where the answer begins.
 * @param {ReadonlyArray<Item | WorkItem | RunsItem | TurnItem>} items as shown
 * @param {boolean} streaming whether the agent is still running its turn (transcript `streaming`)
 * @returns {Map<string, 'here' | 'coming'>} by their keys
 */
export function responseStarts(items, streaming) {
  /** @type {Map<string, 'here' | 'coming'>} */
  const starts = new Map();
  let worked = false;
  for (const item of items) {
    if (item.kind === 'runs' || (item.kind === 'user' && !item.byAgent)) worked = false;
    else if (item.kind === 'work') {
      // omp's own notes folded in are not the agent working.
      if (item.parts.some((p) => p.kind === 'tool' || (p.kind === 'assistant' && p.blocks.some((b) => b.kind === 'toolCall')))) worked = true;
    } else if (item.kind === 'assistant') {
      if (isNarration(item)) worked = true;
      else if ((isResponse(item) || (streaming && !item.ended)) && item.blocks.some((b) => b.kind === 'text' && b.text.trim() !== '')) {
        if (worked) starts.set(item.key, item.ended ? 'here' : 'coming');
        worked = false;
      }
    }
  }
  return starts;
}

/**
 * A stretch of the agent's work between two things it said: its thinking and tool calls, shown as one
 * line that opens to show them (items-view.js `renderWork`).
 * @typedef {{ kind: 'work', key: string, rev: string, parts: Array<AssistantItem | ToolItem | NoteItem> }} WorkItem
 */

/** Thinking and tool calls: the work, as against what the agent says. @param {AssistantItem['blocks'][number]} block */
const isWork = (block) => block.kind === 'thinking' || block.kind === 'toolCall';

/**
 * The items with the agent's work folded: every run of thinking and tool calls between two things it
 * said (or the user did) becomes one WorkItem; what it says stays as it is.
 * @overload
 * @param {readonly Item[]} items @returns {Array<Item | WorkItem>}
 */
/**
 * @overload
 * @param {ReadonlyArray<Item | RunsItem>} items @returns {Array<Item | WorkItem | RunsItem>}
 */
/** @param {ReadonlyArray<Item | RunsItem>} items @returns {Array<Item | WorkItem | RunsItem>} */
export function compactWork(items) {
  /** @type {Array<Item | WorkItem | RunsItem>} */
  const out = [];
  /** @type {WorkItem | null} */
  let work = null;
  const flush = () => {
    if (!work) return;
    work.rev = work.parts.map((p) => `${p.key}@${p.rev}`).join(',');
    out.push(work);
    work = null;
  };
  /** @param {AssistantItem | ToolItem | NoteItem} part */
  const fold = (part) => {
    work ??= { kind: 'work', key: `work:${part.key}`, rev: '', parts: [] };
    work.parts.push(part);
  };
  for (const item of items) {
    if (item.kind === 'tool' || (item.kind === 'note' && item.hidden)) fold(item);
    else if (item.kind !== 'assistant') {
      flush();
      out.push(item);
    } else {
      // Its blocks in runs of work and of text; empty text is nothing to show.
      /** @type {Array<{ work: boolean, blocks: AssistantItem['blocks'] }>} */
      const runs = [];
      for (const block of item.blocks) {
        if (block.kind === 'text' && !block.text.trim()) continue;
        const last = runs.at(-1);
        if (last && last.work === isWork(block)) last.blocks.push(block);
        else runs.push({ work: isWork(block), blocks: [block] });
      }
      // Only the last piece says how the message ended; the others are done, quietly.
      const quiet = { ended: true, stopReason: 'toolUse', errorMessage: null };
      runs.forEach((run, i) => {
        const last = i === runs.length - 1;
        const piece = { ...item, ...(last && !run.work ? {} : quiet), key: `${item.key}:${i}`, blocks: run.blocks };
        if (run.work) fold(piece);
        else {
          flush();
          out.push(piece);
        }
      });
      // Still to say anything, or ended badly after its work: shown as itself, its blocks folded.
      const ending = !item.ended || item.errorMessage || item.stopReason === 'aborted' || item.stopReason === 'length';
      if ((runs.length === 0 || runs.at(-1)?.work) && ending) {
        flush();
        out.push({ ...item, key: `${item.key}:end`, blocks: [] });
      }
    }
  }
  flush();
  return out;
}

/**
 * A stretch of work and narration before the response it led to, as one line that opens to them
 * (items-view.js `renderTurn`). `ms` runs from the prompt or previous response to that response;
 * null without times.
 * @typedef {{ kind: 'turn', key: string, rev: string, parts: Array<AssistantItem | WorkItem>, ms: number | null, steps: number }} TurnItem
 */

/** @param {Item | WorkItem | RunsItem} item */
const foldable = (item) => item.kind === 'work' || (item.kind === 'assistant' && isNarration(item));

/** Tool calls in `parts`. @param {Array<AssistantItem | WorkItem>} parts */
const stepsOf = (parts) =>
  parts
    .flatMap((p) => (p.kind === 'work' ? p.parts : []))
    .reduce((n, q) => n + (q.kind === 'tool' ? 1 : q.kind === 'assistant' ? q.blocks.filter((b) => b.kind === 'toolCall').length : 0), 0);

/**
 * `items` (compactWork's) with each stretch of work folded into a TurnItem where it began, ending at
 * the response it led to (a turn with an interim response folds twice); only the last stretch stays
 * open while `streaming`.
 * @param {ReadonlyArray<Item | WorkItem | RunsItem>} items @param {boolean} streaming
 * @returns {Array<Item | WorkItem | RunsItem | TurnItem>}
 */
export function foldTurns(items, streaming) {
  /** @type {Array<Item | WorkItem | RunsItem | TurnItem>} */
  const out = [];
  /** Items since the last prompt or response. @type {Array<Item | WorkItem | RunsItem>} */
  let stretch = [];
  /** When that prompt or response was. @type {number | null} */
  let since = null;
  /** @param {number | null} end when the stretch ended */
  const flush = (end) => {
    const parts = /** @type {Array<AssistantItem | WorkItem>} */ (stretch.filter(foldable));
    // omp's own notes alone are no work: they keep their own line.
    if (!parts.some((p) => p.kind === 'assistant' || p.parts.some((q) => q.kind !== 'note'))) out.push(...stretch);
    else {
      /** @type {TurnItem} */
      const fold = {
        kind: 'turn',
        key: `turn:${parts[0].key}`,
        rev: parts.map((p) => `${p.key}@${p.rev}`).join(','),
        parts,
        ms: since !== null && end !== null ? end - since : null,
        steps: stepsOf(parts),
      };
      for (const item of stretch) {
        if (item === parts[0]) out.push(fold);
        else if (!foldable(item)) out.push(item);
      }
    }
    stretch = [];
  };
  /** The stretch's last message time, for one no response ended. */
  const lastAt = () => stretch.reduce((/** @type {number | null} */ t, i) => (i.kind === 'assistant' && i.at !== null && (t === null || i.at > t) ? i.at : t), null);
  for (const item of items) {
    const prompt = (item.kind === 'user' && !item.byAgent) || item.kind === 'runs';
    // A message still coming in may yet call tools: it ends nothing until it has ended.
    const response = item.kind === 'assistant' && item.ended && !isNarration(item);
    if (!prompt && !response) {
      stretch.push(item);
      continue;
    }
    const at = item.kind === 'runs' ? null : item.at;
    flush(response ? at : lastAt());
    out.push(item);
    since = at;
  }
  if (streaming) out.push(...stretch);
  else flush(lastAt());
  return out;
}
