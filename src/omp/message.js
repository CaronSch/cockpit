/** Builds what the agent pane sends from what the user wrote. */
import { defuseMentions } from './defuse-mentions.js';

/** @typedef {{ quote: string, comment: string }} QuoteComment */

export const CONTINUE_DIRECTIVE = `<system-notice>
Continue.

MUST resume most recent intent; complete unfinished work.
If interrupted mid-step: resume where stopped.
NEVER pause to summarize progress, re-confirm plan, or ask whether to proceed; continue.
</system-notice>
`;

/** @param {string} text */
export const isContinueDirective = (text) => text.trim() === CONTINUE_DIRECTIVE.trim();

/** @param {string} message */
export const outgoingPrompt = (message) => (message === '.' ? CONTINUE_DIRECTIVE : message);

/** @param {string} text */
export const asQuote = (text) =>
  defuseMentions(text)
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');

/** @param {string} path */
export const mention = (path) => (path.includes('"') ? `@'${path}'` : `@"${path}"`);

/** @param {string} draft @param {readonly QuoteComment[]} comments @param {readonly string[]} [files] */
export function composeMessage(draft, comments, files = []) {
  const parts = comments.map(({ quote, comment }) => `${asQuote(quote)}\n\n${comment.trim()}`);
  if (draft.trim()) parts.push(draft.trim());
  parts.push(...files.map(mention));
  return parts.join('\n\n');
}

const MENTION_PARAGRAPH = /^@(?:"([^"\n]+)"|'([^'\n]+)')$/;

/** @param {string} message @returns {{ text: string, files: string[] }} */
export function splitAttachments(message) {
  const parts = message.split(/\n{2,}/);
  /** @type {string[]} */
  const files = [];
  while (parts.length) {
    const found = MENTION_PARAGRAPH.exec(/** @type {string} */ (parts.at(-1)).trim());
    if (!found) break;
    files.unshift(found[1] ?? found[2]);
    parts.pop();
  }
  return { text: parts.join('\n\n'), files };
}

/** Two messages as one, every attachment kept last so it still shows as one. @param {string} first @param {string} second */
export function joinMessages(first, second) {
  const a = splitAttachments(first);
  const b = splitAttachments(second);
  return composeMessage([a.text, b.text].filter((t) => t.trim()).join('\n\n'), [], [...a.files, ...b.files]);
}

/** @param {string} draft */
export const isCommand = (draft) => /^[/!]/.test(draft.trim());

/** @param {string} draft */
export function improveId(draft) {
  const match = /^\/improve(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}

/** @param {{ id: string, title: string, goal: string, setup: string }} entry @param {string | null} why */
export const improvePrompt = (entry, why) =>
  [
    `Set up this improvement from my Cockpit improvement catalog: ${defuseMentions(entry.title)} (\`${entry.id}\`).`,
    `Goal: ${defuseMentions(entry.goal)}`,
    ...(why ? [`Why it was suggested: ${defuseMentions(why)}`] : []),
    `Brief:\n${defuseMentions(entry.setup)}`,
    'Fit it to me rather than paste it: first read my current setup (global agent instructions such as ~/.omp/agent/AGENTS.md and ~/.claude/CLAUDE.md, hooks, skills, Cockpit settings) and how I work, and skip what I already have. Then show the exact changes and ask me before writing anything. Once set up, check that it works and tell me how to undo it.',
  ].join('\n\n');

/** @param {string} draft */
export function forkPrompt(draft) {
  const match = /^\/fork(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}

/** @param {string} draft */
export function climbPrompt(draft) {
  const match = /^\/climb(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}

/** @param {string} draft @returns {{ archive: boolean, rest: string } | null} */
export function afreshCommand(draft) {
  const match = /^\/(new|archive)(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? { archive: match[1] === 'archive', rest: (match[2] ?? '').trim() } : null;
}

const RESEARCH_SKILL = 'Follow the cockpit-research skill: read skill://cockpit-research before anything else.';

/** @param {string} draft */
export function researchPrompt(draft) {
  const match = /^\/research(?:\s+([\s\S]*))?$/.exec(draft.trim());
  if (!match) return null;
  const question = (match[1] ?? '').trim();
  return question ? `Deep research: ${question}\n\n${RESEARCH_SKILL}` : '';
}

/** @param {string} text */
export const isResearchPrompt = (text) => text.startsWith('Deep research: ') && text.endsWith(`\n\n${RESEARCH_SKILL}`);

// omp refuses a form answer carrying a field its form lacks, so a note typed with the answers follows them as a message.
const ANSWER_NOTE = 'A note with my answers above: ';

/** @param {string} note */
export const answerNote = (note) => `${ANSWER_NOTE}${note}`;

/** The note in a message `answerNote` made, else null. @param {string} text */
export const readAnswerNote = (text) => (text.startsWith(ANSWER_NOTE) ? text.slice(ANSWER_NOTE.length) : null);

/** @param {string} draft */
export function shellCommand(draft) {
  const text = draft.trim();
  return text.startsWith('!') ? text.slice(1).trim() : null;
}

const ANSWER_BRIEFLY = 'Answer in at most three sentences, or a short list; no preamble.';
const ASK_OPENING = 'About this part of our conversation:';

/** @param {string} quote @param {string} question @param {string | null} [from] */
export const composeAsk = (quote, question, from = null) => `${ASK_OPENING}\n\n${asQuote(quote)}\n\n${from ? `${from}\n\n` : ''}${question.trim()}\n\n${ANSWER_BRIEFLY}`;

/** @param {string} quote @param {string} question @param {string} from */
export const composeProbe = (quote, question, from) => `${ASK_OPENING}\n\n${asQuote(quote)}\n\n${from}\n\n${question.trim()}`;

/** @param {string} question */
export const composeSideQuestion = (question) => `${question.trim()}\n\n${ANSWER_BRIEFLY}`;

/** @param {string} asked */
export function btwAsked(asked) {
  if (asked.startsWith(ASK_OPENING)) return null;
  return asked.endsWith(`\n\n${ANSWER_BRIEFLY}`) ? asked.slice(0, -(ANSWER_BRIEFLY.length + 2)) : asked;
}

/** @param {string} draft */
export function btwQuestion(draft) {
  const match = /^\/btw(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}
