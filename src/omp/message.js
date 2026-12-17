/**
 * Builds what the agent pane sends from what the user wrote: the prompt (comments on quoted
 * parts of earlier replies, the draft, then files), `!` shell commands, `/fork <prompt>` (a
 * prompt for a new fork of the conversation), `/new` and `/archive` (a new conversation in its
 * place), `/research <question>` (the prompt that starts deep research), `/improve <id>` (the
 * brief that has the agent set up an improvement), and side questions: about a quote, or on
 * their own (`/btw <question>`).
 *
 * A comment goes first as a Markdown quote of the text it is about, followed by the comment,
 * the way a reply quotes an email; the model and the transcript both read it naturally.
 * A file goes after the draft as an `@"<path>"` mention: omp reads it when the prompt
 * starts a turn (images to the model, text inline); a steer keeps the path, which the model
 * can open itself. A side question quotes its text the same way, for omp's `btw`, and asks
 * for a short answer.
 *
 * A message of just `.` continues the conversation silently, as in omp's own editor: the pane
 * sends omp's continue directive in its place, which tells the agent to carry on with what it
 * was doing, and no view shows it as a prompt (transcript.js flags it). The module is free of
 * the DOM, so the daemon reads the directive from here too.
 */
import { defuseMentions } from './defuse-mentions.js';

/** A comment on a quoted part of the transcript. @typedef {{ quote: string, comment: string }} QuoteComment */

/**
 * omp's continue directive, verbatim (`prompts/system/manual-continue.md`), which its editor
 * sends as a hidden message for a bare `.`. omp's RPC mode cannot send it hidden, so it lands
 * in the conversation as a user message, recognised by its text (`isContinueDirective`).
 */
export const CONTINUE_DIRECTIVE = `<system-notice>
Continue.

MUST resume most recent intent; complete unfinished work.
If interrupted mid-step: resume where stopped.
NEVER pause to summarize progress, re-confirm plan, or ask whether to proceed; continue.
</system-notice>
`;

/** Whether a user message is the continue directive, however omp trimmed it. @param {string} text */
export const isContinueDirective = (text) => text.trim() === CONTINUE_DIRECTIVE.trim();

/**
 * What goes to omp for a composed message: the continue directive for a bare `.` (no comments
 * or files, which would have added to the text), else the message as composed.
 * @param {string} message what `composeMessage` returned
 */
export const outgoingPrompt = (message) => (message === '.' ? CONTINUE_DIRECTIVE : message);

/**
 * Every line of `text` as a Markdown quote. What is quoted is someone else's (an agent's reply,
 * a pull request), so its `@` mentions are defused: omp would attach the files they name.
 * @param {string} text
 */
export const asQuote = (text) =>
  defuseMentions(text)
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');

/** omp's file mention for `path`, quoted so spaces survive. @param {string} path */
export const mention = (path) => (path.includes('"') ? `@'${path}'` : `@"${path}"`);

/**
 * The text to send, or '' when there is nothing to send.
 * @param {string} draft @param {readonly QuoteComment[]} comments @param {readonly string[]} [files] where omp can read each file
 */
export function composeMessage(draft, comments, files = []) {
  const parts = comments.map(({ quote, comment }) => `${asQuote(quote)}\n\n${comment.trim()}`);
  if (draft.trim()) parts.push(draft.trim());
  parts.push(...files.map(mention));
  return parts.join('\n\n');
}

/** A paragraph that is one file mention as `mention` writes it: `@"<path>"` or `@'<path>'`. */
const MENTION_PARAGRAPH = /^@(?:"([^"\n]+)"|'([^'\n]+)')$/;

/**
 * A sent prompt split as composeMessage built it: its text, and the files it ends with (each
 * mention a paragraph of its own), which the transcript shows as attachments, not as paths.
 * Mentions inside the text stay in it.
 * @param {string} message @returns {{ text: string, files: string[] }}
 */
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

/** Commands (`/model`, `!ls`) go to omp as typed; comments and files wait for the next prompt. @param {string} draft */
export const isCommand = (draft) => /^[/!]/.test(draft.trim());

/**
 * The improvement a `/improve <id>` draft names ('' for a bare `/improve`), or null when the
 * draft is not one. The workbench's own command: it sends the agent the entry's brief
 * (`improvePrompt`), from the user's catalog (daemon/improvements.js). Anything after the id
 * makes it no id of the catalog's.
 * @param {string} draft
 */
export function improveId(draft) {
  const match = /^\/improve(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}

/**
 * The prompt that has the agent set up catalog entry `entry` for its user: the entry, why it was
 * suggested (when it was), then how to fit it to them. The entry and why may be a model's (the
 * catalog grows from usage), so their `@` mentions are defused, and nothing is written without
 * asking: an improvement is the user's, wherever the conversation happens to run.
 * @param {{ id: string, title: string, goal: string, setup: string }} entry @param {string | null} why
 */
export const improvePrompt = (entry, why) =>
  [
    `Set up this improvement from my Cockpit improvement catalog: ${defuseMentions(entry.title)} (\`${entry.id}\`).`,
    `Goal: ${defuseMentions(entry.goal)}`,
    ...(why ? [`Why it was suggested: ${defuseMentions(why)}`] : []),
    `Brief:\n${defuseMentions(entry.setup)}`,
    'Fit it to me rather than paste it: first read my current setup (global agent instructions such as ~/.omp/agent/AGENTS.md and ~/.claude/CLAUDE.md, hooks, skills, Cockpit settings) and how I work, and skip what I already have. Then show the exact changes and ask me before writing anything. Once set up, check that it works and tell me how to undo it.',
  ].join('\n\n');

/**
 * The prompt a `/fork <prompt>` draft gives a new fork of the conversation ('' for a bare
 * `/fork`), or null when the draft is not one. The workbench's own command, never sent to omp
 * (whose `/fork` is its terminal UI's).
 * @param {string} draft
 */
export function forkPrompt(draft) {
  const match = /^\/fork(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}

/**
 * What a `/new` or `/archive` draft asks for, or null when the draft is neither: a new
 * conversation in the window, in the same directory, the one it showed kept (`new`) or archived
 * first (`archive`). `rest` is anything typed after the command, which neither takes. The
 * workbench's own commands, never sent to omp (whose `/new` is its terminal UI's).
 * @param {string} draft @returns {{ archive: boolean, rest: string } | null}
 */
export function afreshCommand(draft) {
  const match = /^\/(new|archive)(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? { archive: match[1] === 'archive', rest: (match[2] ?? '').trim() } : null;
}

/** Where the agent reads how deep research is done: the skill the daemon gives every omp (daemon/research/). */
const RESEARCH_SKILL = 'Follow the cockpit-research skill: read skill://cockpit-research before anything else.';

/**
 * The prompt a `/research <question>` draft sends ('' for a bare `/research`), or null when the
 * draft is not one: the question, then where the agent reads how deep research is done. The
 * workbench's own command, sent to omp as a prompt like any other, so the conversation is
 * named, searched and rewound by it.
 * @param {string} draft
 */
export function researchPrompt(draft) {
  const match = /^\/research(?:\s+([\s\S]*))?$/.exec(draft.trim());
  if (!match) return null;
  const question = (match[1] ?? '').trim();
  return question ? `Deep research: ${question}\n\n${RESEARCH_SKILL}` : '';
}

/** The journal text sent for `/research`, not a draft or an ordinary mention of the skill. @param {string} text */
export const isResearchPrompt = (text) => text.startsWith('Deep research: ') && text.endsWith(`\n\n${RESEARCH_SKILL}`);

/**
 * The shell command a `!cmd` draft runs ('' for a bare `!`), or null when the draft is not one.
 * @param {string} draft
 */
export function shellCommand(draft) {
  const text = draft.trim();
  return text.startsWith('!') ? text.slice(1).trim() : null;
}

/**
 * Ends every side question, follow-ups included: omp's side-question prompt only asks for a
 * "brief" answer; this one bounds it.
 */
const ANSWER_BRIEFLY = 'Answer in at most three sentences, or a short list; no preamble.';
/** How a side question about a quote opens (`composeAsk`), which a `/btw` question does not. */
const ASK_OPENING = 'About this part of our conversation:';

/**
 * A side question about `quote`, for omp's `btw`: answered from the session's context, kept
 * out of it. `from` says where the quote is from when it is not the conversation itself (a
 * subagent's work, a shell's output: another window asking), after the quote, so the question
 * still opens as every question about a quote does (`btwAsked`).
 * @param {string} quote @param {string} question @param {string | null} [from]
 */
export const composeAsk = (quote, question, from = null) => `${ASK_OPENING}\n\n${asQuote(quote)}\n\n${from ? `${from}\n\n` : ''}${question.trim()}\n\n${ANSWER_BRIEFLY}`;

/**
 * A side question about `quote` whose answer the workbench reads, not its user (a running shell
 * command's progress: shell-progress.js): opened as `composeAsk`'s, so no transcript shows it,
 * but with no line asking for brevity after `question`, which sets the answer's form itself.
 * @param {string} quote @param {string} question @param {string} from
 */
export const composeProbe = (quote, question, from) => `${ASK_OPENING}\n\n${asQuote(quote)}\n\n${from}\n\n${question.trim()}`;

/**
 * A side question on its own (`/btw <question>`), or a follow-up in a side topic (omp replays the
 * topic's earlier turns, quote included), for omp's `btw`. @param {string} question
 */
export const composeSideQuestion = (question) => `${question.trim()}\n\n${ANSWER_BRIEFLY}`;

/**
 * The question a `/btw` asked, from omp's record of it (its `question`), or null for a side
 * question about a quote (Ask, which shows in its own box, not in the transcript).
 * @param {string} asked
 */
export function btwAsked(asked) {
  if (asked.startsWith(ASK_OPENING)) return null;
  return asked.endsWith(`\n\n${ANSWER_BRIEFLY}`) ? asked.slice(0, -(ANSWER_BRIEFLY.length + 2)) : asked;
}

/**
 * The question a `/btw <question>` draft asks ('' for a bare `/btw`), or null when the draft is
 * not one. The workbench's own command, never sent to omp as typed (whose `/btw` is its terminal
 * UI's): it goes as omp's `btw` request.
 * @param {string} draft
 */
export function btwQuestion(draft) {
  const match = /^\/btw(?:\s+([\s\S]*))?$/.exec(draft.trim());
  return match ? (match[1] ?? '').trim() : null;
}
