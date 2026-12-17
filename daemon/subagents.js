/**
 * What an agent's subagents are doing, for the Subagent window (src/widgets/subagent.js), read
 * from their journals. omp keeps a subagent's journal in the folder beside its parent's, named
 * by its id (`<parent journal minus .jsonl>/<id>.jsonl`; a subagent's own subagents go one
 * folder further down, their ids prefixed with its own), and writes it as the subagent works:
 * the assignment its parent gave it as the first prompt, each step as it is taken
 * (`tool_execution_start`, then the message), what other agents send it (`irc:incoming`), and
 * the answer its run ends in, after which omp parks it (a message revives it) and writes
 * `session_exit` only once it disposes of it, as its conversation ends. A subagent runs inside
 * its conversation's omp, so one is at work only while a session of this daemon holds that
 * conversation.
 *
 * Read only: nothing here starts an omp, and a subagent's journal is never a conversation of
 * its own to resume (history.js lists none).
 */
import { stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { conversationOfEntries, currentPath, journalEntries } from './conversation.js';
import { JournalRefused } from './history.js';
import { noticeUnpriced } from '../src/omp/spend.js';
/** @import { SubagentState, SubagentView } from './wire.js' */

/**
 * How often a watched journal is looked at for news, in ms: looked at, not watched, as Bun's
 * recursive watch drops paths that deep, and the journal may not exist yet when the window opens.
 */
export const POLL_MS = 300;
/** How many folders below its conversation's journal a subagent's may be: subagents of subagents, and so on. */
const MAX_DEPTH = 8;

/** @param {unknown} timestamp ISO time, as journals write it @returns {number | null} */
const epoch = (timestamp) => {
  const at = Date.parse(String(timestamp));
  return Number.isFinite(at) ? at : null;
};

/**
 * Tokens a request worked through as omp counts them for a subagent's progress: what was sent
 * and written to the cache, and what came back; the cache read again on every request is not
 * work done. A provider giving only a total gives that.
 * @param {any} usage
 */
function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const sum = [usage.input, usage.output, usage.cacheWrite].reduce((n, v) => n + (Number.isFinite(v) ? v : 0), 0);
  return sum > 0 ? sum : Number.isFinite(usage.totalTokens) ? usage.totalTokens : 0;
}

/**
 * The journal of the conversation a subagent's journal `file` is under: the nearest
 * `<folder>.jsonl` above it that `isConversation` accepts, else null.
 * @param {string} file resolved @param {(journal: string) => boolean} isConversation @returns {string | null}
 */
export function conversationAbove(file, isConversation) {
  let dir = dirname(file);
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    if (isConversation(`${dir}.jsonl`)) return `${dir}.jsonl`;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

/**
 * A subagent's state and its conversation, as its journal's entries have them: the messages
 * from `from` on (as `get_messages` would answer, see conversation.js), how many there are in
 * all, and how it stands. `awake`: whether its conversation's omp is running, without which
 * nothing of it is.
 * @param {string} file @param {Record<string, any>[]} entries @param {number} from @param {boolean} awake
 * @returns {Omit<SubagentView, 'root'> | null} null without a session header
 */
export function subagentOf(file, entries, from, awake) {
  const conversation = conversationOfEntries(file, entries);
  if (!conversation) return null;
  const header = entries.find((e) => e.type === 'session');
  const path = currentPath(entries.filter((e) => e.type !== 'title' && e.type !== 'session'));
  // Done once its run ended in an answer (omp parks it then, and writes `session_exit` only once
  // it disposes of it, as its conversation ends), or once omp ended it after its last message: a
  // message after either set it going again.
  const lastMessage = path.findLastIndex((e) => e.type === 'message' || e.type === 'custom_message');
  const final = path[lastMessage]?.type === 'message' ? path[lastMessage].message : null;
  const answeredAt = final?.role === 'assistant' && final.stopReason !== 'toolUse' ? lastMessage : -1;
  const exitAt = path.findLastIndex((e) => e.type === 'custom' && e.customType === 'session_exit');
  const endAt = exitAt > lastMessage ? exitAt : answeredAt;
  const status = endAt >= 0 ? 'done' : awake ? 'running' : 'stopped';
  let tools = 0;
  let tokens = 0;
  /** @type {Set<string>} */
  const resulted = new Set();
  for (const m of conversation.messages) {
    if (m.role === 'toolResult' && typeof m.toolCallId === 'string') resulted.add(m.toolCallId);
    if (m.role !== 'assistant') continue;
    if (Array.isArray(m.content)) tools += m.content.filter((/** @type {any} */ b) => b?.type === 'toolCall').length;
    tokens += usageTokens(m.usage);
    noticeUnpriced(m); // its window prices it (src/omp/spend.js), once its model's rates are known
  }
  // The steps under way: started, no result yet. Nothing is, once it is not running.
  /** @type {SubagentState['running']} */
  const running = [];
  if (status === 'running') {
    for (const e of path) {
      const d = e.type === 'custom' && e.customType === 'tool_execution_start' ? e.data : null;
      if (typeof d?.toolCallId !== 'string' || resulted.has(d.toolCallId)) continue;
      running.push({ toolCallId: d.toolCallId, toolName: String(d.toolName ?? ''), intent: typeof d.intent === 'string' ? d.intent : null, startedAt: epoch(d.startedAt) ?? epoch(e.timestamp) });
    }
  }
  const last = path.at(-1);
  const init = path.findLast((e) => e.type === 'session_init');
  /** @type {SubagentState} */
  const state = {
    id: basename(file, '.jsonl'),
    agent: typeof init?.agent === 'string' && init.agent ? init.agent : null,
    status,
    startedAt: epoch(header?.timestamp),
    endedAt: status === 'running' ? null : endAt >= 0 ? (epoch(path[endAt].data?.recordedAt) ?? epoch(path[endAt].timestamp)) : epoch(last?.timestamp),
    tools,
    tokens,
    running,
  };
  const count = conversation.messages.length;
  return { subagent: state, from, count, conversation: { ...conversation, messages: conversation.messages.slice(from) } };
}

/**
 * The subagents' journals a page may read and watch.
 * @param {{ isConversation: (journal: string) => boolean, isAwake: (journal: string) => boolean, pollMs?: number }} options
 *   `isConversation`: whether a journal is a conversation's own (one the Sessions list lists, or
 *   a session of this daemon wrote); `isAwake`: whether a session of this daemon is running it.
 */
export function createSubagents({ isConversation, isAwake, pollMs = POLL_MS }) {
  /**
   * `file` as the journal of a subagent of a conversation, and that conversation's journal;
   * refused for anything else.
   * @param {unknown} file untrusted
   * @returns {{ file: string, conversation: string }}
   */
  function journal(file) {
    if (typeof file !== 'string' || !file) throw new JournalRefused(400, 'file is required');
    const path = resolve(file);
    const name = basename(path);
    const conversation = name.endsWith('.jsonl') && !name.startsWith('.') ? conversationAbove(path, isConversation) : null;
    if (!conversation) throw new JournalRefused(400, `not a subagent's journal: ${file}`);
    return { file: path, conversation };
  }

  /**
   * The journals watched, each looked at every `pollMs` while anyone watches it.
   * @type {Map<string, { listeners: Set<() => void>, timer: ReturnType<typeof setInterval> }>}
   */
  const watched = new Map();

  /** @param {string} file What the journal looks like now: changed when it grew or was written (or appeared). */
  const look = (file) => stat(file).then((s) => `${s.size}:${s.mtimeMs}`, () => 'missing');

  return {
    journal,
    /**
     * Subagent `file`'s state and its messages from `from` on (`subagentOf`); 404 before its
     * journal is there (it has not started yet), 400 for a path that is not a subagent's.
     * @param {unknown} file untrusted @param {number} from
     * @returns {Promise<SubagentView>}
     */
    async read(file, from) {
      const { file: path, conversation } = journal(file);
      const text = await Bun.file(path)
        .text()
        .catch(() => {
          throw new JournalRefused(404, `no journal yet: ${path}`);
        });
      const view = subagentOf(path, journalEntries(text), from, isAwake(conversation));
      if (!view) throw new JournalRefused(404, `not a session journal: ${path}`);
      return { ...view, root: conversation };
    },
    /**
     * Calls `fn` whenever subagent journal `file` (checked: `journal`) changes or appears, until
     * the returned function is called.
     * @param {string} file @param {() => void} fn @returns {() => void}
     */
    watch(file, fn) {
      let entry = watched.get(file);
      if (!entry) {
        /** @type {Set<() => void>} */
        const listeners = new Set();
        /** How the journal looked last (`look`), null until first looked at. @type {string | null} */
        let seen = null;
        void look(file).then((now) => {
          seen ??= now;
        });
        const timer = setInterval(async () => {
          const now = await look(file);
          const before = seen;
          seen = now;
          if (before !== null && now !== before) for (const listener of listeners) listener();
        }, pollMs);
        watched.set(file, (entry = { listeners, timer }));
      }
      const { listeners, timer } = entry;
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (listeners.size || watched.get(file)?.timer !== timer) return;
        clearInterval(timer);
        watched.delete(file);
      };
    },
  };
}
