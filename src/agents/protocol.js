/**
 * Agent-to-agent labels, disposition parsing, and worker instructions.
 *
 * Shared by daemon and browser (folding `lead=folded` answers, hiding recorded `cockpit:` lines).
 * Routed text is untrusted data: `@` mentions are defused before delivery.
 */
import { defuseMentions } from '../omp/defuse-mentions.js';

/** Exact disposition line a worker may end its final answer with. */
const DISPOSITION_RE = /^cockpit: you=(notify|quiet) lead=(shown|folded)$/;
/** Exact unfold line a lead may end a folded turn's final reply with. */
const SHOW_RE = /^cockpit: show$/;
/** Header opening for a folded worker answer delivered to its coordinator (never counted as a scheduled run). */
const FOLDED_HEADER = /^\[Cockpit · quiet answer from ([^\n]+) \(([^,\n]+), ([^\n)]+)\)\]\n\n/;

/** Note placed on a folded worker answer so the lead knows how to unfold its reply. */
export const FOLDED_ANSWER_NOTE =
  'A folded worker answer: your user reads your reply only if you ask them something, report a problem, fail, or end your reply with the exact line `cockpit: show`.';

/** Instructions appended to workers (omp workers, and ACP workers with their harness switch on). */
export const WORKER_INSTRUCTIONS =
  'You are working as a delegated Cockpit worker agent. Your final answer returns automatically to whoever asked.\n' +
  'End your final answer with one exact last line outside any code block:\n' +
  'cockpit: you=<notify|quiet> lead=<shown|folded>\n' +
  '- you=notify marks your conversation unread for the user; you=quiet keeps it quiet (routine work).\n' +
  '- lead=shown shows the lead\'s follow-up turn; lead=folded folds it unless the lead asks the user, fails, or writes `cockpit: show`.\n' +
  'If omitted or malformed, Cockpit defaults to you=notify lead=shown.';

/** @typedef {{ you: 'notify' | 'quiet', lead: 'shown' | 'folded', line: string, stripped: string }} Disposition */

/**
 * Inspects the last line of `text` (ignoring trailing newlines) and reports whether it sits inside
 * an open Markdown fenced code block (backticks or tildes).
 * @param {string} text
 * @returns {{ line: string, before: string, inFence: boolean } | null}
 */
function inspectLastLine(text) {
  const trimmed = text.replace(/(?:\r?\n)+$/, '');
  if (!trimmed) return null;
  const lines = trimmed.split(/\r?\n/);
  /** @type {{ char: string, len: number } | null} */
  let fence = null;
  for (let i = 0; i < lines.length - 1; i++) {
    const m = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (!m) continue;
    const ch = m[1][0];
    const len = m[1].length;
    if (!fence) {
      if (ch === '`' && m[2].includes('`')) continue;
      fence = { char: ch, len };
    } else if (ch === fence.char && len >= fence.len && m[2].trim() === '') {
      fence = null;
    }
  }
  const last = lines[lines.length - 1];
  const before = lines.slice(0, -1).join('\n');
  return { line: last, before, inFence: fence !== null };
}

/**
 * Parses a worker's trailing `cockpit: you=... lead=...` line if it is the exact last line outside
 * any fenced code block; returns null otherwise.
 * @param {string} text @returns {Disposition | null}
 */
export function parseDisposition(text) {
  const last = inspectLastLine(text);
  if (!last || last.inFence) return null;
  const m = DISPOSITION_RE.exec(last.line);
  if (!m) return null;
  return {
    you: /** @type {'notify' | 'quiet'} */ (m[1]),
    lead: /** @type {'shown' | 'folded'} */ (m[2]),
    line: last.line,
    stripped: last.before.trimEnd(),
  };
}

/** Whether `text` ends with the exact line `cockpit: show` outside any fenced code block. @param {string} text */
export function hasCockpitShow(text) {
  const last = inspectLastLine(text);
  return Boolean(last && !last.inFence && SHOW_RE.test(last.line));
}

/**
 * Strips `expectedLine` from the end of `text` if it is the last line outside a code fence.
 * Used by windows to hide recorded disposition lines and `cockpit: show`.
 * @param {string} text @param {string} expectedLine
 */
export function stripTrailingLine(text, expectedLine) {
  const last = inspectLastLine(text);
  if (!last || last.inFence || last.line !== expectedLine) return text;
  return last.before.trimEnd();
}

/** Sanitises a label title to one line without brackets or control characters. @param {string} value */
const safeLabel = (value) => value.replace(/[\r\n\t]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').trim() || 'agent';

/**
 * Formats a prompt delivered from one agent to another, defusing `@` mentions.
 * @param {{ fromTitle: string, harness: string, fromId: string, message: string }} opts
 */
export function agentPromptText({ fromTitle, harness, fromId, message }) {
  return `[Cockpit · message from ${safeLabel(fromTitle)} (${safeLabel(harness)}, ${safeLabel(fromId)})]\n\n${defuseMentions(message)}`;
}

/**
 * Formats a worker's answer routed to its coordinator or peer, defusing `@` mentions.
 * @param {{ fromTitle: string, harness: string, fromId: string, answer: string, folded?: boolean }} opts
 */
export function agentAnswerText({ fromTitle, harness, fromId, answer, folded = false }) {
  const who = `${safeLabel(fromTitle)} (${safeLabel(harness)}, ${safeLabel(fromId)})`;
  const body = defuseMentions(answer);
  if (folded) return `[Cockpit · quiet answer from ${who}]\n\n${FOLDED_ANSWER_NOTE}\n\n${body}`;
  return `[Cockpit · answer from ${who}]\n\n${body}`;
}

/**
 * Formats a raw child permission request delivered to its parent agent, defusing `@` mentions.
 * @param {{ requestId: string, fromTitle: string, harness: string, fromId: string, kind: string | null, rawInput: unknown, locations: unknown }} opts
 */
export function agentPermissionText({ requestId, fromTitle, harness, fromId, kind, rawInput, locations }) {
  const who = `${safeLabel(fromTitle)} (${safeLabel(harness)}, ${safeLabel(fromId)})`;
  const payload = defuseMentions(JSON.stringify({ kind: kind ?? null, rawInput: rawInput ?? null, locations: locations ?? null }, null, 2));
  return (
    `[Cockpit · permission request ${safeLabel(requestId)} from ${who}]\n\n` +
    `Worker requested permission. Answer with the \`agents\` tool using action \`answer\`, request \`${safeLabel(requestId)}\`, and option \`allow\` or \`deny\`.\n\n` +
    `\`\`\`json\n${payload}\n\`\`\``
  );
}

/**
 * Reads a folded worker answer header from `text`, or null for any other message.
 * Read for folding only (never counted as a scheduled run).
 * @param {string} text @returns {{ fromTitle: string, harness: string, fromId: string, body: string } | null}
 */
export function readFoldedAnswer(text) {
  const m = FOLDED_HEADER.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const body = rest.startsWith(`${FOLDED_ANSWER_NOTE}\n\n`) ? rest.slice(FOLDED_ANSWER_NOTE.length + 2) : rest;
  return { fromTitle: m[1], harness: m[2], fromId: m[3], body };
}

/** Matches any message routed between agents by Cockpit (not user-authored). */
const AGENT_ROUTED_HEADER = /^\[Cockpit · (?:message from |answer from |quiet answer from |permission request )/;

/** Whether `text` was delivered between agents by Cockpit (excluded from user prompt stats, attributed to `agents`). @param {string} text */
export const isAgentRoutedText = (text) => AGENT_ROUTED_HEADER.test(text);

/**
 * Formats the labelled handoff context sent when continuing a conversation in another harness.
 * Defuses `@` mentions so source text cannot trigger unintended file reads.
 * @param {{ fromTitle: string, harness: string, recap: string | null, journalFile: string | null, exchanges: ReadonlyArray<{ role: 'user' | 'assistant', text: string }> }} opts
 */
export function handoffContextText({ fromTitle, harness, recap, journalFile, exchanges }) {
  /** @type {string[]} */
  const parts = [`[Cockpit · handoff from ${safeLabel(fromTitle)} (${safeLabel(harness)})]`];
  parts.push('Continuing this conversation from another harness. Review the context below and pick up where it left off.');
  if (journalFile) parts.push(`Source journal: ${journalFile}`);
  if (recap?.trim()) parts.push(`Recap:\n${defuseMentions(recap.trim())}`);
  if (exchanges.length) {
    const recent = exchanges.map((e) => `${e.role === 'user' ? 'User' : 'Assistant'}:\n${defuseMentions(e.text.trim())}`).join('\n\n---\n\n');
    parts.push(`Recent exchanges:\n${recent}`);
  }
  return parts.join('\n\n');
}

/**
 * Formats a deferred context block attached to the user's next message when switching harnesses
 * via the model menu. Kept out of Sessions' `firstPrompt` preview by `stripDeferredContext`.
 * @param {{ fromTitle: string, harness: string, recap: string | null, journalFile: string | null, exchanges: ReadonlyArray<{ role: 'user' | 'assistant', text: string }>, message: string }} opts
 */
export function deferredHandoffMessage({ fromTitle, harness, recap, journalFile, exchanges, message }) {
  const block = handoffContextText({ fromTitle, harness, recap, journalFile, exchanges });
  return `${block}\n\n[Cockpit · user message]\n${message}`;
}

const DEFERRED_MARKER = '\n\n[Cockpit · user message]\n';

/** Strips a prepended deferred handoff block so Sessions' `firstPrompt` shows what the user actually wrote. @param {string} text */
export function stripDeferredContext(text) {
  if (!text.startsWith('[Cockpit · handoff from ')) return text;
  const idx = text.indexOf(DEFERRED_MARKER);
  return idx === -1 ? text : text.slice(idx + DEFERRED_MARKER.length);
}
