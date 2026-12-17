/**
 * A fork's own title: omp copies the source conversation's title, so the daemon has a small model name the fork from its first prompt and applies it with
 * `/rename <title>` (forks.js), falling back to the prompt's first words.
 */
import { defuseMentions } from '../src/omp/defuse-mentions.js';
/** @import { RunModelHelper } from './model-helper.js' */

const FORK_TITLE_TIMEOUT_MS = 60_000;
const MAX_TITLE_CHARS = 60;
const MAX_PROMPT_CHARS = 4000;

const FORK_TITLE_SYSTEM_PROMPT =
  'You title a fork of a coding-agent conversation: a copy of the conversation that goes on in a new direction, beside the original. ' +
  "You are given the original conversation's title and the first message sent in the fork. " +
  'Reply with the fork\'s title only: 2 to 6 words, sentence case, no quotes, no trailing punctuation, saying what the fork sets out to do. ' +
  "It must differ from the original's title: name what is new in the fork, not the shared topic.";

/**
 * `@` mentions are defused so omp attaches no files.
 * @param {string} prompt @param {string | null} sourceTitle
 */
const forkTitleInput = (prompt, sourceTitle) =>
  defuseMentions(`Original conversation's title: ${sourceTitle?.trim() || '(untitled)'}\n\nFirst message in the fork:\n${prompt.trim().slice(0, MAX_PROMPT_CHARS)}`);

/** @param {string} text */
function oneLine(text) {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > MAX_TITLE_CHARS ? `${line.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : line;
}

/**
 * First non-empty line, stripped of wrapping models add anyway (`Title:`, quotes, emphasis, full stop); null when none.
 * @param {string} answer
 */
function parseForkTitle(answer) {
  const line = answer
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  let title = line.replace(/^#+\s*/, '').replace(/^title\s*:\s*/i, '');
  for (let before = ''; before !== title; ) {
    before = title;
    title = title.replace(/^[*_`"'“‘\s]+|[*_`"'”’.!\s]+$/g, '');
  }
  return title ? oneLine(title) : null;
}

/** @param {string} prompt */
export const fallbackForkTitle = (prompt) => oneLine(prompt.trim().split('\n')[0] ?? '') || 'Fork';

/**
 * Never rejects.
 * @param {string} prompt @param {string | null} sourceTitle
 * @param {{ runHelper: RunModelHelper, timeoutMs?: number }} options
 * @returns {Promise<string>}
 */
export async function nameFork(prompt, sourceTitle, { runHelper, timeoutMs = FORK_TITLE_TIMEOUT_MS }) {
  try {
    const answer = await runHelper('fork-titles', forkTitleInput(prompt, sourceTitle), { systemPrompt: FORK_TITLE_SYSTEM_PROMPT, timeoutMs });
    const title = parseForkTitle(answer);
    if (title) return title;
  } catch {}
  return fallbackForkTitle(prompt);
}
