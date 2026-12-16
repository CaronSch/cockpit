/**
 * Text Cockpit did not write, made safe to hand omp: omp attaches the file every `@path` in a
 * prompt names (an `@` at the start, or after a space, bracket or quote), before any model reads
 * it and with no tool call to refuse, so a PR title or a Telegram message saying `@~/.ssh/id_ed25519`
 * would put that file in the agent's context. A word joiner (U+2060) before each such `@` keeps
 * it from starting a mention, and shows nothing. Cockpit's own attachments (`@"path"` from the
 * message box, src/omp/message.js) are written after this runs, so they still attach.
 */

/** What goes before an `@` to keep it from starting a mention: a word joiner, which shows nothing. */
const JOINER = '\u2060';

/** omp's mention boundary: what may come right before an `@` that starts a mention. */
const MENTION_START = /(^|[\s([{<"'`])@/g;

/** `text` with no `@` omp would read as a file to attach. @param {string} text */
export const defuseMentions = (text) => text.replace(MENTION_START, `$1${JOINER}@`);

/** `text` as written before `defuseMentions`: for a model's answer that repeats what it was given. @param {string} text */
export const restoreMentions = (text) => text.replaceAll(JOINER, '');
