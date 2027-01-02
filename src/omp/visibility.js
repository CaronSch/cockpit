/** Which transcript items an agent pane shows. */
/** @import { AssistantItem, Item, NoteItem, ToolItem } from './transcript.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/** @param {AssistantItem} item */
export const isResponse = (item) => item.ended && item.stopReason !== 'toolUse';

/** @param {AssistantItem} item */
export const isNarration = (item) => item.ended && item.stopReason === 'toolUse';

/**
 * @param {ReadonlyArray<Item | WorkItem | RunsItem | TurnItem>} items
 * @param {boolean} streaming
 * @returns {Map<string, 'here' | 'coming'>}
 */
export function responseStarts(items, streaming) {
  /** @type {Map<string, 'here' | 'coming'>} */
  const starts = new Map();
  let worked = false;
  for (const item of items) {
    if (item.kind === 'runs' || (item.kind === 'user' && !item.byAgent)) worked = false;
    else if (item.kind === 'work') {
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
 * @typedef {{ kind: 'work', key: string, rev: string, parts: Array<AssistantItem | ToolItem | NoteItem> }} WorkItem
 */

/** @param {AssistantItem['blocks'][number]} block */
const isWork = (block) => block.kind === 'thinking' || block.kind === 'toolCall';

/** @overload @param {readonly Item[]} items @returns {Array<Item | WorkItem>} */
/** @overload @param {ReadonlyArray<Item | RunsItem>} items @returns {Array<Item | WorkItem | RunsItem>} */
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
      /** @type {Array<{ work: boolean, blocks: AssistantItem['blocks'] }>} */
      const runs = [];
      for (const block of item.blocks) {
        if (block.kind === 'text' && !block.text.trim()) continue;
        const last = runs.at(-1);
        if (last && last.work === isWork(block)) last.blocks.push(block);
        else runs.push({ work: isWork(block), blocks: [block] });
      }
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
 * @typedef {{ kind: 'turn', key: string, rev: string, parts: Array<AssistantItem | WorkItem>, ms: number | null, steps: number }} TurnItem
 */

/** @param {Item | WorkItem | RunsItem} item */
const foldable = (item) => item.kind === 'work' || (item.kind === 'assistant' && isNarration(item));

/** @param {Array<AssistantItem | WorkItem>} parts */
const stepsOf = (parts) =>
  parts
    .flatMap((p) => (p.kind === 'work' ? p.parts : []))
    .reduce((n, q) => n + (q.kind === 'tool' ? 1 : q.kind === 'assistant' ? q.blocks.filter((b) => b.kind === 'toolCall').length : 0), 0);

/**
 * @param {ReadonlyArray<Item | WorkItem | RunsItem>} items
 * @param {boolean} streaming
 * @returns {Array<Item | WorkItem | RunsItem | TurnItem>}
 */
export function foldTurns(items, streaming) {
  /** @type {Array<Item | WorkItem | RunsItem | TurnItem>} */
  const out = [];
  /** @type {Array<Item | WorkItem | RunsItem>} */
  let stretch = [];
  /** @type {number | null} */
  let since = null;
  /** @param {Array<Item | WorkItem | RunsItem>} segment */
  const lastAt = (segment) => segment.reduce((/** @type {number | null} */ t, i) => (i.kind === 'assistant' && i.at !== null && (t === null || i.at > t) ? i.at : t), null);
  /** @param {Array<Item | WorkItem | RunsItem>} segment @param {number | null} start @param {number | null} end @param {boolean} steered */
  const fold = (segment, start, end, steered) => {
    // The first words after a message steered in are its answer, which the turn's response need not repeat.
    const answer = steered ? segment.find((item) => item.kind === 'assistant') : undefined;
    const parts = /** @type {Array<AssistantItem | WorkItem>} */ (segment.filter((item) => foldable(item) && item !== answer));
    if (!parts.some((p) => p.kind === 'assistant' || p.parts.some((q) => q.kind !== 'note'))) return void out.push(...segment);
    /** @type {TurnItem} */
    const turn = {
      kind: 'turn',
      key: `turn:${parts[0].key}`,
      rev: parts.map((p) => `${p.key}@${p.rev}`).join(','),
      parts,
      ms: start !== null && end !== null ? end - start : null,
      steps: stepsOf(parts),
    };
    for (const item of segment) {
      if (item === parts[0]) out.push(turn);
      else if (!foldable(item) || item === answer) out.push(item);
    }
  };
  // A message steered in mid-turn splits the turn's fold, but only once the turn is over: until then what led up to it stays readable.
  /** @param {number | null} answeredAt */
  const flush = (answeredAt) => {
    let start = since;
    let steered = false;
    /** @type {Array<Item | WorkItem | RunsItem>} */
    let segment = [];
    for (const item of stretch) {
      if (item.kind !== 'user' || !item.steered) {
        segment.push(item);
        continue;
      }
      fold(segment, start, lastAt(segment), steered);
      out.push(item);
      start = item.at;
      steered = true;
      segment = [];
    }
    fold(segment, start, answeredAt ?? lastAt(segment), steered);
    stretch = [];
  };
  for (const item of items) {
    const prompt = (item.kind === 'user' && !item.byAgent && !item.steered) || item.kind === 'runs';
    const response = item.kind === 'assistant' && item.ended && !isNarration(item);
    if (!prompt && !response) {
      stretch.push(item);
      continue;
    }
    const at = item.kind === 'runs' ? null : item.at;
    flush(response ? at : null);
    out.push(item);
    since = at;
  }
  if (streaming) out.push(...stretch);
  else flush(null);
  return out;
}
