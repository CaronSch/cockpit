/** A conversation read from its journal, for a window to show while no omp process holds it. */
import { closeSync, openSync, readSync } from 'node:fs';
import { slimMessage } from '../src/omp/event-log.js';
import { appendMessages, createTranscript } from '../src/omp/transcript.js';
/** @import { AcpEntry, Conversation, StepPart, WholeStep } from './wire.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

/** Enough of a journal for its title and session lines. */
const HEAD_BYTES = 16 * 1024;

/** The conversation id and title from a journal's first lines. @param {string} text */
export function journalHead(text) {
  /** @type {{ id: string | null, title: string | null }} */
  const head = { id: null, title: null };
  for (const line of text.split('\n', 8)) {
    try {
      const entry = JSON.parse(line);
      if (entry?.type === 'title' && typeof entry.title === 'string') head.title = entry.title.replace(/\p{Co}/gu, '').trim() || null;
      if (entry?.type === 'session' && typeof entry.id === 'string') head.id = entry.id;
    } catch {}
  }
  return head;
}

/** A journal's id never changes, so it is read once. @type {Map<string, string | null>} */
const ids = new Map();

/** A journal's conversation id, read synchronously for a launch; null if unreadable. @param {string} file */
export function journalId(file) {
  if (ids.has(file)) return /** @type {string | null} */ (ids.get(file));
  let id = null;
  try {
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(HEAD_BYTES);
      id = journalHead(buffer.toString('utf8', 0, readSync(fd, buffer, 0, HEAD_BYTES, 0))).id;
    } finally {
      closeSync(fd);
    }
  } catch {}
  if (id !== null) ids.set(file, id);
  return id;
}

/** @param {unknown} timestamp @returns {number} */
const epoch = (timestamp) => {
  const at = Date.parse(String(timestamp));
  return Number.isFinite(at) ? at : 0;
};

/** @template {Record<string, any>} E @param {E[]} entries @returns {E[]} */
export function currentPath(entries) {
  const linked = entries.filter((e) => typeof e.id === 'string');
  if (!linked.length) return entries;
  const byId = new Map(linked.map((e) => [e.id, e]));
  const path = [];
  for (let e = linked.at(-1); e; e = byId.get(e.parentId)) path.push(e);
  return path.reverse();
}

/** @param {Record<string, any>} entry @returns {Record<string, any> | null} */
function messageOf(entry) {
  switch (entry.type) {
    case 'message':
      return entry.message && typeof entry.message === 'object' ? slimMessage(entry.message) : null;
    case 'custom_message':
      return slimMessage({ ...entry, role: 'custom', timestamp: epoch(entry.timestamp) });
    case 'branch_summary':
      // omp writes an empty branch summary for a discarded turn.
      return entry.summary ? slimMessage({ ...entry, role: 'branchSummary', timestamp: epoch(entry.timestamp) }) : null;
    case 'compaction':
      return slimMessage({ ...entry, role: 'compactionSummary', timestamp: epoch(entry.timestamp) });
    default:
      return null;
  }
}

/** @param {Transcript} transcript @param {StepPart} part @returns {WholeStep | null} */
export function wholeStep({ items, tools }, part) {
  if ('call' in part) {
    const run = tools.get(part.call);
    return run ? { args: run.args, text: run.result ?? run.output } : null;
  }
  const [at, place] = part.thought.split(':').map(Number);
  const said = items.find((item) => item.kind === 'assistant' && item.at === at);
  const block = said?.kind === 'assistant' ? said.blocks[place] : undefined;
  return block?.kind === 'thinking' ? { args: null, text: block.text } : null;
}

/** As `wholeStep`, from a journal, parsing only the lines that name the step. @param {string} text @param {StepPart} part */
export function journalStep(text, part) {
  const name = 'call' in part ? JSON.stringify(part.call) : part.thought.split(':')[0];
  const entries = journalEntries(text.split('\n').filter((line) => line.includes(name)).join('\n'));
  const transcript = createTranscript();
  appendMessages(transcript, entries.flatMap((e) => messageOf(e) ?? []), 0);
  return wholeStep(transcript, part);
}

/** @param {string} text @returns {Record<string, any>[]} */
export function journalEntries(text) {
  /** @type {Record<string, any>[]} */
  const entries = [];
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') entries.push(entry);
    } catch {}
  }
  return entries;
}

/** @param {string} file @param {string} text @returns {Conversation | null} */
export const conversationOf = (file, text) => conversationOfEntries(file, journalEntries(text));

/** @param {string} file @param {Record<string, any>[]} entries @returns {Conversation | null} */
export function conversationOfEntries(file, entries) {
  const header = entries.find((e) => e.type === 'session');
  if (typeof header?.id !== 'string') return null;
  if (header.harness === 'agy') {
    const acp = /** @type {AcpEntry[]} */ (entries.filter((e) => e.type === 'acp'));
    return { file, id: header.id, cwd: typeof header.cwd === 'string' ? header.cwd : null, title: null, model: null, thinkingLevel: null, messages: [], harness: 'agy', entries: acp };
  }
  const title = entries.find((e) => e.type === 'title' && typeof e.title === 'string')?.title;
  const path = currentPath(entries.filter((e) => e.type !== 'title' && e.type !== 'session'));
  const last = (/** @type {string} */ type, /** @type {string} */ key) => path.findLast((e) => e.type === type && typeof e[key] === 'string')?.[key] ?? null;
  return {
    file,
    id: header.id,
    cwd: typeof header.cwd === 'string' ? header.cwd : null,
    // omp's auto-titles start with a nerd-font private-use icon; browsers show a box.
    title: title?.replace(/\p{Co}/gu, '').trim() || null,
    model: last('model_change', 'model'),
    thinkingLevel: last('thinking_level_change', 'thinkingLevel'),
    messages: path.flatMap((e) => messageOf(e) ?? []),
  };
}
