/**
 * Recaps: what a conversation is for, in three sentences (goal, approach, where it stands), so a user running many agents finds their way back into one.
 * A one-shot omp `smol` call reading only the user's messages, todo list and latest replies, so asleep sessions are not woken.
 */
/** @import { RunModelHelper } from './model-helper.js' */
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { conversationName, createTranscript, seedConversation } from '../src/omp/transcript.js';
import { defuseMentions } from '../src/omp/defuse-mentions.js';
/** @import { Item, Transcript } from '../src/omp/transcript.js' */
/** @import { TodoPhase } from '../src/omp/todos.js' */
/** @import { Conversation } from './wire.js' */

const VERSION = 1;
const RECAP_TIMEOUT_MS = 60_000;
const MAX_LINE_CHARS = 300;
const PROMPT_CHARS = 2_000;
const PROMPTS_CHARS = 16_000;
const REPLIES = 2;
const REPLY_CHARS = 3_000;

/** @typedef {{ goal: string, approach: string, now: string, at: number }} Recap */
/** @typedef {{ recap: Recap | null, error: string | null, pending: boolean }} RecapState */
/** @typedef {Readonly<Record<string, RecapState>>} Recaps */
/** @typedef {{ recap: Recap | null, error: string | null }} Kept */

export const RECAP_SYSTEM_PROMPT = [
  "You remind a developer what one of their coding-agent conversations is about: they run many at once and have lost track of this one.",
  "You are given the user's messages in order (later ones steer, narrow or change the request), the agent's todo list and its latest replies.",
  'Answer with exactly three lines:',
  'Goal: what the user wants now, after every change of direction they gave.',
  'Approach: how the agent is going about it.',
  'Now: where it stands: what is done, what is left, or what the agent waits on from the user.',
  'Each line one plain sentence of at most 25 words. No Markdown, no preamble.',
].join('\n');

/** @param {string} text @param {number} max */
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)} […]` : text);

/** @param {Item} item @returns {item is Extract<Item, { kind: 'user' }>} */
const isOwnMessage = (item) => item.kind === 'user' && !item.byAgent && !item.continues && item.text.trim() !== '';

/** @param {Extract<Item, { kind: 'assistant' }>} item */
const said = (item) =>
  item.blocks
    .flatMap((b) => (b.kind === 'text' && b.text.trim() ? [b.text.trim()] : []))
    .join('\n\n');

/**
 * Model input for a recap, or null when the user has asked nothing yet.
 * @param {{ title: string | null, items: readonly Item[], todo: readonly TodoPhase[] | null, working: boolean }} conversation
 * @returns {string | null}
 */
export function recapInput({ title, items, todo, working }) {
  const prompts = items.filter(isOwnMessage).map((i) => clip(i.text.trim(), PROMPT_CHARS));
  if (!prompts.length) return null;
  /** @type {string[]} */
  const later = [];
  let used = prompts[0].length;
  for (let i = prompts.length - 1; i > 0 && used + prompts[i].length <= PROMPTS_CHARS; i--) {
    later.unshift(prompts[i]);
    used += prompts[i].length;
  }
  const skipped = prompts.length - 1 - later.length;
  const parts = [`Conversation title: ${title?.trim() || '(untitled)'}`, `[user, first message]\n${prompts[0]}`];
  if (skipped) parts.push(`[… ${skipped} earlier message${skipped === 1 ? '' : 's'} of the user's left out …]`);
  for (const text of later) parts.push(`[user, later]\n${text}`);
  const tasks = (todo ?? []).flatMap((phase) => phase.tasks.map((t) => `- [${t.status}] ${phase.name}: ${t.content}`));
  if (tasks.length) parts.push(`[agent's todo list]\n${tasks.join('\n')}`);
  const replies = items
    .flatMap((i) => (i.kind === 'assistant' && said(i) ? [clip(said(i), REPLY_CHARS)] : []))
    .slice(-REPLIES);
  for (const text of replies) parts.push(`[agent]\n${text}`);
  parts.push(working ? 'The agent is still working on its latest turn.' : 'The agent has handed its turn back.');
  // omp reads a file for every `@path` in a prompt: defuse them.
  return defuseMentions(parts.join('\n\n'));
}

/**
 * Parses Goal/Approach/Now lines, stripping list/Markdown wrapping; null unless all three.
 * @param {string} answer @returns {Omit<Recap, 'at'> | null}
 */
export function parseRecap(answer) {
  /** @type {Record<string, string>} */
  const found = {};
  for (const raw of answer.split('\n')) {
    const match = raw.replace(/^[\s>*_#•-]+/, '').match(/^(goal|approach|now)\s*[*_]*\s*:\s*(.+)$/i);
    const text = match?.[2].replace(/^[\s*_]+|[\s*_]+$/g, '');
    if (match && text) found[match[1].toLowerCase()] ??= clip(text, MAX_LINE_CHARS);
  }
  return found.goal && found.approach && found.now ? { goal: found.goal, approach: found.approach, now: found.now } : null;
}

/**
 * @param {string} input @param {{ runHelper: RunModelHelper, timeoutMs?: number }} options @returns {Promise<Omit<Recap, 'at'>>}
 */
export async function askRecap(input, { runHelper, timeoutMs = RECAP_TIMEOUT_MS }) {
  const answer = await runHelper('recaps', input, { systemPrompt: RECAP_SYSTEM_PROMPT, timeoutMs, subject: 'recap' });
  const recap = parseRecap(answer);
  if (!recap) throw new Error('the model answered without a recap');
  return recap;
}

/** @param {any} r parsed untrusted JSON @returns {r is Recap} */
const isRecap = (r) => typeof r?.goal === 'string' && typeof r.approach === 'string' && typeof r.now === 'string' && Number.isFinite(r.at);

/** @param {any} data parsed untrusted JSON @returns {data is { version: 1, recaps: Record<string, Kept> }} */
const isRecapsFile = (data) =>
  data?.version === VERSION &&
  data.recaps !== null &&
  typeof data.recaps === 'object' &&
  !Array.isArray(data.recaps) &&
  Object.entries(data.recaps).every(([id, k]) => OMP_ID.test(id) && (k?.recap === null || isRecap(k?.recap)) && (k.error === null || typeof k.error === 'string'));

/**
 * @param {{ file: string, ask: (input: string) => Promise<Omit<Recap, 'at'>>, now?: () => number }} options
 */
export async function loadRecaps({ file, ask, now = Date.now }) {
  const store = await loadStateFile({
    file,
    what: 'a recaps file',
    initial: /** @type {Readonly<Record<string, Kept>>} */ ({}),
    read: (data) => (isRecapsFile(data) ? data.recaps : null),
    write: (recaps) => ({ version: VERSION, recaps }),
  });
  /** @type {Set<string>} */
  const running = new Set();
  /** Latest input asked for while one ran. @type {Map<string, string>} */
  const queued = new Map();
  /** @type {Set<(ompId: string, state: RecapState) => void>} */
  const listeners = new Set();

  /** @param {string} ompId @returns {RecapState} */
  const stateOf = (ompId) => ({ recap: store.get()[ompId]?.recap ?? null, error: store.get()[ompId]?.error ?? null, pending: running.has(ompId) });

  /** @param {string} ompId */
  const changed = (ompId) => {
    const state = stateOf(ompId);
    for (const fn of listeners) fn(ompId, state);
  };

  /** @param {string} ompId @param {string} input */
  async function recap(ompId, input) {
    if (running.has(ompId)) {
      queued.set(ompId, input);
      return;
    }
    running.add(ompId);
    changed(ompId);
    for (let next = /** @type {string | undefined} */ (input); next !== undefined; next = queued.get(ompId)) {
      queued.delete(ompId);
      /** @type {Kept} */
      let kept;
      try {
        kept = { recap: { ...(await ask(next)), at: now() }, error: null };
      } catch (err) {
        kept = { recap: store.get()[ompId]?.recap ?? null, error: err instanceof Error ? err.message : String(err) };
      }
      await store.set({ ...store.get(), [ompId]: kept });
      if (queued.has(ompId)) changed(ompId);
    }
    running.delete(ompId);
    changed(ompId);
  }

  /** @param {string} ompId @param {string | null} input @returns {boolean} whether there was anything to recap */
  function start(ompId, input) {
    if (input === null) return false;
    void recap(ompId, input).catch((err) => console.error(`[daemon] could not recap conversation ${ompId}:`, err));
    return true;
  }

  return {
    /** @returns {Recaps} */
    all: () => Object.fromEntries([...new Set([...Object.keys(store.get()), ...running])].map((id) => [id, stateOf(id)])),
    /**
     * @param {Transcript} transcript
     */
    turnEnded(transcript) {
      const ompId = transcript.meta?.ompId;
      if (!ompId || !OMP_ID.test(ompId)) return;
      start(ompId, recapInput({ title: conversationName(transcript), items: transcript.items, todo: transcript.todo?.phases ?? null, working: false }));
    },
    /**
     * @param {Conversation} conversation @param {boolean} working
     */
    request(conversation, working) {
      if (!OMP_ID.test(conversation.id)) return false;
      const transcript = createTranscript();
      seedConversation(transcript, conversation);
      return start(conversation.id, recapInput({ title: conversationName(transcript), items: transcript.items, todo: transcript.todo?.phases ?? null, working }));
    },
    /** A rewound conversation continues under `to`. @param {string} from @param {string} to */
    async moved(from, to) {
      const recaps = store.get();
      if (!OMP_ID.test(from) || !OMP_ID.test(to) || !Object.hasOwn(recaps, from) || Object.hasOwn(recaps, to)) return;
      const { [from]: kept, ...rest } = recaps;
      await store.set({ ...rest, [to]: kept });
      changed(from);
      changed(to);
    },
    /** @param {(ompId: string, state: RecapState) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadRecaps>>} RecapsStore */
