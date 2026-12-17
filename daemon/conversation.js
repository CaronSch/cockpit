/**
 * A conversation read from its journal, for a window to show while no omp process holds it:
 * the messages omp's `get_messages` would answer with once resumed, so the transcript seeds
 * from either the same way, and what the journal records about the session around them.
 *
 * Unlike omp's context, it is the whole conversation: a compaction is a summary where it
 * happened, and what it summarised stays before it.
 *
 * A journal is a tree: each entry names its parent (`parentId`), a rewind (`branch`) starts a
 * new path from an earlier entry, and the newest entry ends the path the conversation is on.
 * That path's entries become messages as omp's own session context makes them
 * (`buildSessionContext`): a `message` entry is its message (tool results omp marked `useless`
 * too: its `get_messages` keeps them); a `custom_message` is a `custom` message; `branch_summary` and `compaction` are
 * their summaries (an empty branch summary, which omp writes for a turn it discards, is none).
 * Model and thinking level are the path's last changes. A journal whose
 * entries carry no ids (one written by hand, or the test fake) is a single path, in order.
 *
 * An ACP conversation's journal (acp-session.js: a `session` header with `harness` other than
 * `'omp'`, then `acp` and `cockpit` entries) is no tree: it is its entries as they came, which
 * a reader folds as the agent window does (src/acp/transcript.js). A journal in a format newer
 * than this Cockpit reads (`unreadableAcpJournal`) is flagged (`unsupportedVersion`), never misread.
 */
import { ACP_BASE_CAPABILITIES, acpHint } from '../src/acp/profile.js';
import { slimMessage } from '../src/omp/event-log.js';
/** @import { AcpJournalEntry, Conversation } from './wire.js' */

/** The ACP journal format Cockpit writes (acp-session.js). A journal without a version is Phase 1's, the same format. */
export const ACP_JOURNAL_VERSION = 1;

/**
 * Whether a journal header is an ACP journal's in a format this Cockpit does not read: every
 * reader (listing, showing, waking) flags it alike, and none misreads it. omp's own journals are omp's.
 * @param {Record<string, any>} header
 */
export const unreadableAcpJournal = (header) => typeof header.harness === 'string' && header.harness !== 'omp' && header.version !== undefined && header.version !== ACP_JOURNAL_VERSION;

/** @param {unknown} timestamp ISO time, as journals write it @returns {number} */
const epoch = (timestamp) => {
  const at = Date.parse(String(timestamp));
  return Number.isFinite(at) ? at : 0;
};

/** The entries of the path the conversation is on, oldest first. @template {Record<string, any>} E @param {E[]} entries @returns {E[]} */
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
    case 'message': {
      const m = entry.message;
      if (!m || typeof m !== 'object') return null;
      // Without what omp keeps of a message for itself, as the event log keeps it (event-log.js).
      return slimMessage(m);
    }
    case 'custom_message':
      return { role: 'custom', customType: entry.customType, content: entry.content, display: entry.display, details: entry.details, attribution: entry.attribution, timestamp: epoch(entry.timestamp) };
    case 'branch_summary':
      return entry.summary ? { role: 'branchSummary', summary: entry.summary, fromId: entry.fromId, timestamp: epoch(entry.timestamp) } : null;
    case 'compaction':
      return { role: 'compactionSummary', summary: entry.summary, shortSummary: entry.shortSummary, tokensBefore: entry.tokensBefore, tokensAfter: entry.tokensAfter, timestamp: epoch(entry.timestamp) };
    default:
      return null;
  }
}

/** A journal's entries, in order. A torn last write is skipped, as the Sessions list skips it. @param {string} text the journal @returns {Record<string, any>[]} */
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

/**
 * The conversation in a journal's lines, or null without a session header.
 * @param {string} file @param {string} text the journal @returns {Conversation | null}
 */
export const conversationOf = (file, text) => conversationOfEntries(file, journalEntries(text));

/**
 * The conversation in a journal's entries (`journalEntries`), or null without a session header.
 * @param {string} file @param {Record<string, any>[]} entries @returns {Conversation | null}
 */
export function conversationOfEntries(file, entries) {
  const header = entries.find((e) => e.type === 'session');
  if (typeof header?.id !== 'string') return null;
  if (typeof header.harness === 'string' && header.harness !== 'omp') {
    const unsupported = unreadableAcpJournal(header);
    return {
      file,
      id: header.id,
      cwd: typeof header.cwd === 'string' ? header.cwd : null,
      title: null,
      model: null,
      thinkingLevel: null,
      messages: [],
      harness: header.harness,
      capabilities: ACP_BASE_CAPABILITIES,
      acp: acpHint(header.harness, header.base),
      entries: unsupported ? [] : /** @type {AcpJournalEntry[]} */ (entries.filter((e) => e.type !== 'session')),
      ...(unsupported ? { unsupportedVersion: Number(header.version) } : {}),
    };
  }
  const title = entries.find((e) => e.type === 'title' && typeof e.title === 'string')?.title;
  const path = currentPath(entries.filter((e) => e.type !== 'title' && e.type !== 'session'));
  const last = (/** @type {string} */ type, /** @type {string} */ key) => path.findLast((e) => e.type === type && typeof e[key] === 'string')?.[key] ?? null;
  return {
    file,
    id: header.id,
    cwd: typeof header.cwd === 'string' ? header.cwd : null,
    // omp's auto-titles start with a nerd-font icon (a private-use character); browsers show a box.
    title: title?.replace(/\p{Co}/gu, '').trim() || null,
    model: last('model_change', 'model'),
    thinkingLevel: last('thinking_level_change', 'thinkingLevel'),
    messages: path.flatMap((e) => messageOf(e) ?? []),
  };
}
