/** Decisions an agent took without its user. */
import { defuseMentions } from './defuse-mentions.js';
/** @import { Item, ToolRun } from './transcript.js' */

const MAX_DECISIONS = 5;

/**
 * @typedef {{ status: 'pending' } | { status: 'done', decisions: string[] } | { status: 'failed', error: string }} Review
 */
/** @typedef {Readonly<Record<string, Review>>} Reviews */

export const REVIEW_SYSTEM_PROMPT = [
  "You review one turn of a coding agent's work for its user, who did not watch it.",
  "The user's prompt left questions open; the agent settled some of them itself instead of asking.",
  `List those decisions, the most consequential first, at most ${MAX_DECISIONS}.`,
  'Only choices the prompt left open and the user did not make: not what the prompt asked for, not routine steps, not facts the agent looked up.',
  'Write each on a line of its own, as one dense sentence of at most 30 words: the choice and, when it matters, what it rules out',
  '(e.g. "Stored the reviews per conversation in ~/.cockpit/decisions, not in the layout, so they outlive the window.").',
  'No bullets, numbers, headings or preamble.',
  'If the agent decided nothing the user should review, answer exactly: NONE',
].join(' ');

const MAX_TURN_CHARS = 120_000;
const HEAD_CHARS = 24_000;
const PROMPT_CHARS = 16_000;
const TEXT_CHARS = 6_000;
const THINKING_CHARS = 4_000;
const TOOL_CHARS = 400;

/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)} […]` : text);

/** @param {Item | { kind: string }} item @returns {item is Extract<Item, { kind: 'user' }>} */
const isPrompt = (item) => item.kind === 'user' && !(/** @type {Extract<Item, { kind: 'user' }>} */ (item)).byAgent;

/**
 * @param {readonly Item[]} items
 * @param {ReadonlyMap<string, ToolRun>} tools
 * @param {string | null} since
 * @returns {{ promptAt: number, text: string } | null}
 */
export function turnToReview(items, tools, since) {
  const after = since === null ? -1 : items.findIndex((i) => i.key === since);
  const start = after >= 0 ? items.findIndex((item, n) => n > after && isPrompt(item)) : items.findLastIndex(isPrompt);
  if (start < 0) return null;
  const turn = items.slice(start);
  const last = turn.findLast(isPrompt);
  if (last?.kind !== 'user' || last.at === null) return null;
  /** @type {string[]} */
  const lines = [];
  for (const item of turn) {
    if (isPrompt(item)) lines.push(`[user prompt]\n${clip(item.text, PROMPT_CHARS)}`);
    else if (item.kind === 'bash') lines.push(`[user ran] ${clip(item.command, TOOL_CHARS)}`);
    else if (item.kind === 'assistant') {
      for (const block of item.blocks) {
        if (block.kind === 'text' && block.text.trim()) lines.push(`[agent] ${clip(block.text, TEXT_CHARS)}`);
        else if (block.kind === 'thinking' && block.text.trim()) lines.push(`[agent thinking] ${clip(block.text, THINKING_CHARS)}`);
        else if (block.kind === 'toolCall') {
          const args = block.argsText || JSON.stringify((block.id && tools.get(block.id)?.args) ?? block.args ?? null);
          lines.push(`[agent tool ${block.name}] ${clip(args, TOOL_CHARS)}`);
        }
      }
    }
  }
  let text = lines.join('\n\n');
  if (text.length > MAX_TURN_CHARS) text = `${text.slice(0, HEAD_CHARS)}\n\n[… part of the work left out …]\n\n${text.slice(-(MAX_TURN_CHARS - HEAD_CHARS))}`;
  return { promptAt: last.at, text: `The turn to review:\n\n${defuseMentions(text)}` };
}

/** @param {string} answer @returns {string[]} */
export function parseDecisions(answer) {
  return answer
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter((line) => line && !/^NONE\.?$/i.test(line))
    .slice(0, MAX_DECISIONS);
}

/**
 * @param {ReadonlyArray<Item | { kind: string }>} items
 * @param {Reviews} reviews
 * @returns {Array<{ index: number, at: number, review: Review }>}
 */
export function placeReviews(items, reviews) {
  /** @type {Array<{ index: number, at: number, review: Review }>} */
  const placed = [];
  items.forEach((item, i) => {
    if (!isPrompt(item) || item.at === null || !Object.hasOwn(reviews, String(item.at))) return;
    const next = items.findIndex((later, n) => n > i && (isPrompt(later) || later.kind === 'runs'));
    placed.push({ index: next < 0 ? items.length : next, at: item.at, review: reviews[String(item.at)] });
  });
  return placed.sort((a, b) => a.index - b.index);
}
