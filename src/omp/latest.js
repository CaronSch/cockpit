/** The latest turns of a conversation, all a window opens with, and the pages before them, each read from its journal as the reader scrolls up. */
import { isContinueDirective, readAnswerNote } from './message.js';
import { applyEvent, carryOf, contentText, createTranscript, seedConversation } from './transcript.js';
/** @import { Conversation, SessionEvent } from '../../daemon/wire.js' */
/** @import { Transcript } from './transcript.js' */

/** A page is whole turns: this many, or fewer once they hold this many messages. */
const PAGE_TURNS = 8;
const PAGE_MESSAGES = 200;

/** Whether a message starts a turn, so nothing before it draws differently for being left out. @param {any} message */
function startsTurn(message) {
  if (message?.role !== 'user' || typeof message.timestamp !== 'number' || message.steering === true) return false;
  if (message.attribution === 'agent' || message.synthetic === true) return false;
  const text = contentText(message.content);
  return !isContinueDirective(text) && readAnswerNote(text) === null;
}

/** Counts messages from the end back; true at the one a page starts with. */
function pageCounter() {
  let turns = 0;
  let messages = 0;
  return (/** @type {any} */ message) => {
    messages++;
    return startsTurn(message) && (++turns >= PAGE_TURNS || messages >= PAGE_MESSAGES);
  };
}

/** Where the page ending before `end` starts. @param {readonly any[]} messages @param {number} end @param {(message: any) => boolean} [starts] */
function pageStart(messages, end, starts = pageCounter()) {
  for (let i = end - 1; i > 0; i--) if (starts(messages[i])) return i;
  return 0;
}

/** Where in a journal the message sent at `time` is, or would be. @param {readonly any[]} messages @param {number} time */
export function placeOf(messages, time) {
  for (const is of [(/** @type {any} */ m) => m.timestamp === time && m.role === 'user', (/** @type {any} */ m) => m.timestamp === time, (/** @type {any} */ m) => m.timestamp > time]) {
    const at = messages.findIndex(is);
    if (at !== -1) return at;
  }
  return messages.length;
}

/**
 * The page of a journal's conversation before the message sent at `before`, or its latest one, which carries what a window needs of the rest.
 * @param {Conversation} conversation @param {number | null} before @returns {Conversation}
 */
export function pageOf(conversation, before) {
  const { messages } = conversation;
  if (conversation.entries) return conversation;
  const end = before === null ? messages.length : placeOf(messages, before);
  const from = pageStart(messages, end);
  const page = { ...conversation, messages: messages.slice(from, end) };
  if (from === 0) return { ...page, earlier: null };
  const earlier = { before: /** @type {number} */ (messages[from].timestamp), from };
  if (before !== null) return { ...page, earlier };
  const state = createTranscript();
  seedConversation(state, { ...conversation, messages: messages.slice(0, from) });
  return { ...page, earlier: { ...earlier, carry: carryOf(state) } };
}

/** What only fills the items of the turns left out. */
const ITEM_FRAME = /^(?:message_(?:start|update|end)|tool_execution_(?:start|update|end)|tool_stream_update)$/;

/** @param {SessionEvent} event */
const historyOf = (event) =>
  event.kind === 'frame' && event.frame.type === 'response' && event.frame.command === 'get_messages' && event.frame.success && Array.isArray(event.frame.data?.messages) ? /** @type {any[]} */ (event.frame.data.messages) : null;

/** The event, with only some of the messages omp listed in it. @param {SessionEvent} event @param {number} from @param {number} [to] @returns {SessionEvent} */
export function historyFrom(event, from, to) {
  const messages = historyOf(event);
  if (!messages || event.kind !== 'frame') return event;
  return { ...event, frame: { ...event.frame, data: { ...event.frame.data, messages: messages.slice(from, to) } } };
}

/** The event a window's page starts with, and the message of it if it lists the conversation. @param {readonly SessionEvent[]} events */
function latestStart(events) {
  const starts = pageCounter();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.kind !== 'frame') continue;
    const messages = historyOf(event);
    if (messages) {
      const from = pageStart(messages, messages.length, starts);
      if (from > 0) return { at: i, from, before: messages[from].timestamp };
      // After a compaction omp lists its summary, then what it kept of the messages before it: the journal has the rest.
      if (messages[0]?.role !== 'compactionSummary') return null;
      const kept = messages.slice(1).flatMap((m) => (typeof m?.timestamp === 'number' ? [m.timestamp] : []));
      const before = kept.length ? Math.min(messages[0].timestamp, ...kept) : messages[0].timestamp;
      return { at: i, from: 0, before };
    }
    const { type, message, messageId } = event.frame;
    if (type !== 'message_end' || !starts(message)) continue;
    let at = i;
    for (let j = i - 1; j >= 0; j--) {
      const earlier = events[j];
      if (earlier.kind !== 'frame' || earlier.frame.type === 'message_end') break;
      if (messageId && earlier.frame.messageId === messageId) at = j;
    }
    return { at, from: 0, before: message.timestamp };
  }
  return null;
}

/**
 * A session's events for a window that has none yet: of the turns before its latest, only what still counts, and on the event the latest start with, what a window needs of the rest.
 * @param {readonly SessionEvent[]} events one session's, all of them @returns {readonly SessionEvent[]}
 */
export function latestEvents(events) {
  const start = latestStart(events);
  if (!start) return events;
  const { at, from, before } = start;
  const state = createTranscript();
  for (const event of events.slice(0, at)) applyEvent(state, event);
  if (from > 0) applyEvent(state, historyFrom(events[at], 0, from));
  const kept = events.slice(0, at).flatMap((event) => (event.kind === 'stderr' || (event.kind === 'frame' && ITEM_FRAME.test(event.frame.type)) ? [] : [historyFrom(event, 0, 0)]));
  return [...kept, { ...historyFrom(events[at], from), earlier: { before, from, carry: carryOf(state) } }, ...events.slice(at + 1)];
}

/** The event as a window is sent it that takes a session's events as they come: when omp lists the conversation, only the latest turns of it. @param {SessionEvent} event @param {() => readonly SessionEvent[]} log the session's events up to it */
export const latestOfHistory = (event, log) => (historyOf(event) ? (latestEvents(log()).at(-1) ?? event) : event);

/** `latestEvents` of every session in a log, in the log's order. @param {readonly SessionEvent[]} log @param {(session: string) => boolean} whole sessions to leave as they are */
export function latestOfLog(log, whole) {
  /** @type {Map<string, SessionEvent[]>} */
  const sessions = new Map();
  for (const event of log) {
    const events = sessions.get(event.session);
    if (events) events.push(event);
    else sessions.set(event.session, [event]);
  }
  return [...sessions].flatMap(([id, events]) => (whole(id) ? events : latestEvents(events))).sort((a, b) => a.seq - b.seq);
}

/** Puts a page of the journal before what `state` holds. @param {Transcript} state @param {Conversation} page */
export function addPage(state, page) {
  const older = createTranscript();
  // So a key numbered in one is never one numbered in the other.
  older.nextKey = state.nextKey;
  seedConversation(older, page);
  prepend(state, older, older.items);
  state.nextKey = older.nextKey;
  state.earlier = page.earlier?.before ?? null;
}

/** Keeps in `next`, a conversation read again, what `had` holds from before it starts. @param {Transcript} next @param {Transcript} had */
export function keepEarlier(next, had) {
  // A message has another key once it is read back than as it came, but the same time.
  const when = (/** @type {import('./transcript.js').Item} */ item) => ('at' in item && item.at !== null ? `${item.kind}:${item.at}` : item.key);
  const start = next.items.find((item) => item.kind === 'user') ?? next.items[0];
  const at = start ? had.items.findIndex((item) => when(item) === when(start)) : -1;
  if (at <= 0) return;
  const read = new Set(next.items.map(when));
  // Items without a name of their own are numbered per transcript.
  prepend(next, had, had.items.slice(0, at).filter((item) => !item.key.startsWith('n:') && !read.has(when(item))));
  next.earlier = had.earlier;
}

/** @param {Transcript} state @param {Transcript} older @param {readonly import('./transcript.js').Item[]} items */
function prepend(state, older, items) {
  const added = items.filter((item) => !state.index.has(item.key));
  state.items = [...added, ...state.items];
  for (const item of added) state.index.set(item.key, item);
  const tools = [...state.tools];
  // In place, as what is drawn reads it, and in the order the calls were made.
  state.tools.clear();
  for (const [id, run] of [...older.tools, ...tools]) state.tools.set(id, run);
  for (const [id, owner] of older.toolOwner) if (!state.index.has(state.toolOwner.get(id) ?? '')) state.toolOwner.set(id, owner);
}
