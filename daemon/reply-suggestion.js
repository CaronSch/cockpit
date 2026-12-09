/**
 * A suggested reply: once an agent hands its turn back, its window offers the message the user
 * is likely to send next, greyed in the empty message box, and Tab takes it (src/widgets/omp.js),
 * as omp's own composer predictions do in its terminal UI. omp's RPC has no such command, so,
 * like the fork's title (fork-title.js), it is a one-shot omp (`omp -p`) on omp's `smol` role
 * with thinking off, no tools and no session, reading the user's latest few prompts (their
 * voice; the window sends three) and the agent's turn only.
 */
import { tmpdir } from 'node:os';

/** A suggestion that has not come by then is no longer worth showing. */
const SUGGEST_TIMEOUT_MS = 30_000;
/** What the model answers when it has no confident guess. */
const NO_SUGGESTION = 'NONE';
/** Longer answers ramble: no message the user would type. */
const MAX_SUGGESTION_CHARS = 300;
/** How much of each of the user's prompts it reads. */
const PROMPT_CHARS = 1000;
/** How much of the turn it reads: its end, where the agent says what it did and asks. */
const REPLY_CHARS = 8000;

const SUGGEST_SYSTEM_PROMPT =
  "You predict the next message a user sends their coding agent. You are given the user's latest messages, oldest first, and the agent's reply to the last one. " +
  'Reply with that next message only, exactly as the user would type it: their voice, language and tone, about as long as their own messages, usually under 15 words. ' +
  'Follow up on the reply: approve it, pick an option it offers, answer its question, redirect it, or ask for the next step. ' +
  `One line, no quotes, preamble or Markdown. If you have no confident guess, reply exactly: ${NO_SUGGESTION}`;

/** One pair of quotes or backticks around the whole answer. */
const WRAPPING_QUOTES = /^(?:"([^"]*)"|“([^“”]*)”|`([^`]*)`)$/;

/**
 * What the model reads: the user's latest prompts, then the end of the agent's turn. omp reads
 * a file for every `@path` in a prompt: theirs are only quoted here.
 * @param {readonly string[]} prompts @param {string} reply
 */
function suggestionInput(prompts, reply) {
  const latest = prompts.map((p) => `[user] ${p.trim().slice(0, PROMPT_CHARS)}`);
  const turn = reply.length > REPLY_CHARS ? `[…] ${reply.slice(-REPLY_CHARS)}` : reply;
  return `The user's latest messages, oldest first:\n\n${latest.join('\n\n')}\n\nThe agent's reply:\n\n${turn.trim()}`.replaceAll('@', '＠');
}

/** The suggestion in the model's answer, on one line; null when it gave none or rambled. @param {string} answer */
function parseSuggestion(answer) {
  let text = answer.replace(/\s+/g, ' ').trim();
  const quoted = WRAPPING_QUOTES.exec(text);
  if (quoted) text = (quoted[1] ?? quoted[2] ?? quoted[3] ?? '').trim();
  if (!text || text.includes(NO_SUGGESTION) || text.length > MAX_SUGGESTION_CHARS) return null;
  return text.replaceAll('＠', '@');
}

/**
 * The message the user may send next, after `prompts` (theirs, oldest first) and the agent's
 * turn `reply`; null when the small model has no guess, fails or is too slow. Never rejects.
 * @param {readonly string[]} prompts @param {string} reply
 * @param {{ ompPath: string, timeoutMs?: number }} options
 * @returns {Promise<string | null>}
 */
export async function suggestReply(prompts, reply, { ompPath, timeoutMs = SUGGEST_TIMEOUT_MS }) {
  try {
    // Run outside any project, so no project's context files or rules are read with it.
    const proc = Bun.spawn(
      [ompPath, '-p', '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-extensions', '--no-lsp', '--no-title', '--model', '@smol', '--thinking', 'off', '--system-prompt', SUGGEST_SYSTEM_PROMPT, suggestionInput(prompts, reply)],
      { cwd: tmpdir(), stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: timeoutMs },
    );
    const [answer, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code === 0 && !proc.signalCode) return parseSuggestion(answer);
  } catch {}
  return null;
}
