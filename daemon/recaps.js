/**
 * Recaps: what a conversation is for, in three sentences (the goal as the user's latest
 * steering leaves it, the agent's approach, and where it stands now), so a user running many
 * agents finds their way back into one whose title no longer says it. One is written each
 * time an agent hands its turn back, and on request (a Sessions row's card, the agent window's
 * Recap) from the conversation's journal, for one recapped before this, or asleep since.
 *
 * Like the decision reviewer (decisions.js) it is a one-shot omp (`omp -p`) on omp's `smol`
 * role with thinking off, no tools and no session, reading what says the most for the least:
 * the user's own messages (the request and every change of direction since), the agent's todo
 * list and its latest replies, never the whole conversation. That is a few thousand tokens of a
 * cheap model, where the conversation's own `btw` would read all of it, waking an asleep
 * session first, and would keep the user's Ask waiting.
 *
 * `<file>` (state-file.js): `{ version: 1, recaps: { [ompId]: { recap, error } } }`: the latest
 * recap of each conversation, and why the last try failed, if it did (the recap before it kept).
 * One under way is kept in memory only; a turn ending while it runs is recapped after it.
 */
import { tmpdir } from 'node:os';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { conversationName, createTranscript, seedConversation } from '../src/omp/transcript.js';
/** @import { Item, Transcript } from '../src/omp/transcript.js' */
/** @import { TodoPhase } from '../src/omp/todos.js' */
/** @import { Conversation } from './wire.js' */

const VERSION = 1;
/** How long the model may take before it is stopped and the recap fails. */
const RECAP_TIMEOUT_MS = 60_000;
/** Each of the three is a sentence; one running on is cut. */
const MAX_LINE_CHARS = 300;
/** How much of one message of the user's the model reads. */
const PROMPT_CHARS = 2_000;
/** How much of the user's messages it reads in all: the first, then the latest that fit. */
const PROMPTS_CHARS = 16_000;
/** How many of the agent's latest replies it reads, and how much of each. */
const REPLIES = 2;
const REPLY_CHARS = 3_000;

/** A conversation's recap, each part one sentence, `at` when it was written (epoch ms). @typedef {{ goal: string, approach: string, now: string, at: number }} Recap */
/**
 * What a page knows of a conversation's recap: the latest (null: none yet), why the last try
 * failed (null: it did not), and whether one is being written.
 * @typedef {{ recap: Recap | null, error: string | null, pending: boolean }} RecapState
 */
/** Every conversation's recap state, by omp id. @typedef {Readonly<Record<string, RecapState>>} Recaps */
/** @typedef {{ recap: Recap | null, error: string | null }} Kept */

/** What the model is told it is: its whole system prompt. */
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

/** A message the user wrote (not one an agent sent, nor the bare "continue"). @param {Item} item @returns {item is Extract<Item, { kind: 'user' }>} */
const isOwnMessage = (item) => item.kind === 'user' && !item.byAgent && !item.continues && item.text.trim() !== '';

/** The text an assistant message says, its blocks joined. @param {Extract<Item, { kind: 'assistant' }>} item */
const said = (item) =>
  item.blocks
    .flatMap((b) => (b.kind === 'text' && b.text.trim() ? [b.text.trim()] : []))
    .join('\n\n');

/**
 * What the model reads to recap a conversation, or null when the user has asked nothing yet.
 * The first message always (it sets the task), then the latest that fit, as they steer it;
 * the todo list with each task's status; the agent's last replies.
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
  // omp reads a file for every `@path` in a prompt: the conversation's own are only quoted here.
  return parts.join('\n\n').replaceAll('@', '＠');
}

/**
 * The recap in the model's answer: its Goal, Approach and Now lines, without the wrapping
 * models add anyway (list marks, Markdown emphasis); null unless all three are there.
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
 * Asks omp's `smol` model to recap `input` (recapInput's text).
 * @param {string} input @param {{ ompPath: string, timeoutMs?: number }} options @returns {Promise<Omit<Recap, 'at'>>}
 */
export async function askRecap(input, { ompPath, timeoutMs = RECAP_TIMEOUT_MS }) {
  // Run outside any project, so no project's context files or rules are read with it.
  const proc = Bun.spawn(
    [ompPath, '-p', '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-extensions', '--no-lsp', '--no-title', '--model', '@smol', '--thinking', 'off', '--system-prompt', RECAP_SYSTEM_PROMPT, input],
    { cwd: tmpdir(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs },
  );
  const [answer, errors, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (proc.signalCode) throw new Error(`the recap took longer than ${Math.round(timeoutMs / 1000)} s`);
  if (code !== 0) throw new Error(errors.trim().split('\n').at(-1) || `the model exited with ${code}`);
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
 * Loads the recaps kept in `file` (none if it does not exist yet).
 * @param {{ file: string, ask: (input: string) => Promise<Omit<Recap, 'at'>>, now?: () => number }} options
 *   `ask`: the model (askRecap)
 */
export async function loadRecaps({ file, ask, now = Date.now }) {
  const store = await loadStateFile({
    file,
    what: 'a recaps file',
    initial: /** @type {Readonly<Record<string, Kept>>} */ ({}),
    read: (data) => (isRecapsFile(data) ? data.recaps : null),
    write: (recaps) => ({ version: VERSION, recaps }),
  });
  /** Conversations being recapped. @type {Set<string>} */
  const running = new Set();
  /** What to recap next, by conversation: the latest asked for while one ran. @type {Map<string, string>} */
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

  /** Recaps conversation `ompId` from `input`, then from the latest input asked for meanwhile. @param {string} ompId @param {string} input */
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
    /** Every conversation's recap state, by omp id. @returns {Recaps} */
    all: () => Object.fromEntries([...new Set([...Object.keys(store.get()), ...running])].map((id) => [id, stateOf(id)])),
    /**
     * The agent of `transcript`'s session handed its turn back: recaps the conversation, if the
     * user has asked it anything.
     * @param {Transcript} transcript
     */
    turnEnded(transcript) {
      const ompId = transcript.meta?.ompId;
      if (!ompId || !OMP_ID.test(ompId)) return;
      start(ompId, recapInput({ title: conversationName(transcript), items: transcript.items, todo: transcript.todo?.phases ?? null, working: false }));
    },
    /**
     * The user asked for a recap of `conversation`, read from its journal; `working` while its
     * agent is on a turn. False when the user has asked it nothing yet.
     * @param {Conversation} conversation @param {boolean} working
     */
    request(conversation, working) {
      if (!OMP_ID.test(conversation.id)) return false;
      const transcript = createTranscript();
      seedConversation(transcript, conversation);
      return start(conversation.id, recapInput({ title: conversationName(transcript), items: transcript.items, todo: transcript.todo?.phases ?? null, working }));
    },
    /** A rewound conversation goes on under id `to`: its recap goes with it. @param {string} from @param {string} to */
    async moved(from, to) {
      const recaps = store.get();
      if (!OMP_ID.test(from) || !OMP_ID.test(to) || !Object.hasOwn(recaps, from) || Object.hasOwn(recaps, to)) return;
      const { [from]: kept, ...rest } = recaps;
      await store.set({ ...rest, [to]: kept });
      changed(from);
      changed(to);
    },
    /** Hears every change to a conversation's recap. @param {(ompId: string, state: RecapState) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadRecaps>>} RecapsStore */
