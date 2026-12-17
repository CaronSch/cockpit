/**
 * A suggested reply: once an agent hands its turn back, its window offers the message the user is likely to send next, which Tab takes.
 * omp's RPC has no such command, so it is a one-shot `omp -p` on the `smol` role with no tools and no session.
 */
import { defuseMentions, restoreMentions } from '../src/omp/defuse-mentions.js';
/** @import { RunModelHelper } from './model-helper.js' */

const SUGGEST_TIMEOUT_MS = 30_000;
const NO_SUGGESTION = 'NONE';
const MAX_SUGGESTION_CHARS = 300;
const PROMPT_CHARS = 1000;
/** Reads the turn's end, where the agent says what it did and asks. */
const REPLY_CHARS = 8000;

const SUGGEST_SYSTEM_PROMPT =
  "You predict the next message a user sends their coding agent. You are given the user's latest messages, oldest first, and the agent's reply to the last one. " +
  'Reply with that next message only, exactly as the user would type it: their voice, language and tone, about as long as their own messages, usually under 15 words. ' +
  'Follow up on the reply: approve it, pick an option it offers, answer its question, redirect it, or ask for the next step. ' +
  `One line, no quotes, preamble or Markdown. If you have no confident guess, reply exactly: ${NO_SUGGESTION}`;

const WRAPPING_QUOTES = /^(?:"([^"]*)"|“([^“”]*)”|`([^`]*)`)$/;

/**
 * omp reads a file for every `@path` in a prompt, so mentions are defused.
 * @param {readonly string[]} prompts @param {string} reply
 */
function suggestionInput(prompts, reply) {
  const latest = prompts.map((p) => `[user] ${p.trim().slice(0, PROMPT_CHARS)}`);
  const turn = reply.length > REPLY_CHARS ? `[…] ${reply.slice(-REPLY_CHARS)}` : reply;
  return defuseMentions(`The user's latest messages, oldest first:\n\n${latest.join('\n\n')}\n\nThe agent's reply:\n\n${turn.trim()}`);
}

/**
 * Null when the model gave none or rambled.
 * @param {string} answer
 */
function parseSuggestion(answer) {
  let text = restoreMentions(answer).replace(/\s+/g, ' ').trim();
  const quoted = WRAPPING_QUOTES.exec(text);
  if (quoted) text = (quoted[1] ?? quoted[2] ?? quoted[3] ?? '').trim();
  if (!text || text.includes(NO_SUGGESTION) || text.length > MAX_SUGGESTION_CHARS) return null;
  return text;
}

/**
 * Never rejects.
 * @param {readonly string[]} prompts @param {string} reply
 * @param {{ runHelper: RunModelHelper, timeoutMs?: number }} options
 * @returns {Promise<string | null>}
 */
export async function suggestReply(prompts, reply, { runHelper, timeoutMs = SUGGEST_TIMEOUT_MS }) {
  try {
    const answer = await runHelper('reply-suggestions', suggestionInput(prompts, reply), { systemPrompt: SUGGEST_SYSTEM_PROMPT, timeoutMs });
    return parseSuggestion(answer);
  } catch {}
  return null;
}
