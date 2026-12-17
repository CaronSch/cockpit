/** Conversations as the Sessions window lists them, kept free of the DOM so they can be tested: every journal with the session holding it while one is awake, how each is doing, and what an agent window is given to show one. */
import { applyEvent, conversationName, createTranscript } from '../omp/transcript.js';
import { displayTitle } from './order.js';
/** @import { ConversationTarget, PastSession, SessionActivity, SessionEvent, SessionMeta } from '../../daemon/wire.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Transcript } from '../omp/transcript.js' */

/** @typedef {'starting' | 'asking' | 'working' | 'done' | 'idle'} RunningState */
/** @typedef {{ transcript: Transcript }} Followed */

/** @typedef {PastSession & { key: string, meta: SessionMeta | null }} Listed */

/** @param {SessionMeta} meta */
export const isRunning = (meta) => meta.status === 'starting' || meta.status === 'ready';

/** @param {{ sessionFile: string | null, session: string | null }} of */
export const conversationKey = ({ sessionFile, session }) => sessionFile ?? session;

/**
 * @param {readonly PastSession[]} past @param {readonly SessionMeta[]} metas
 * @param {{ directory: string | null }} options @returns {Listed[]}
 */
export function listConversations(past, metas, { directory }) {
  const awake = metas.filter(isRunning);
  const holding = new Map(awake.flatMap((m) => (m.sessionFile ? [[m.sessionFile, m]] : [])));
  const files = new Set(past.map((s) => s.file));
  const unlisted = awake.filter((m) => !m.sessionFile || !files.has(m.sessionFile));
  return [
    ...past.map((s) => ({ ...s, key: s.file, meta: holding.get(s.file) ?? null })),
    ...unlisted.map((m) => ({
      file: m.sessionFile ?? '',
      id: m.ompId ?? m.id,
      title: null,
      cwd: m.cwd,
      createdAt: m.startedAt,
      modifiedAt: m.startedAt,
      prompts: 0,
      firstPrompt: null,
      key: /** @type {string} */ (conversationKey({ sessionFile: m.sessionFile, session: m.id })),
      meta: m,
    })),
  ].filter((c) => !directory || c.cwd === directory);
}

/** @param {ConversationTarget} target @param {readonly Listed[]} conversations */
export const conversationOf = (target, conversations) =>
  conversations.find((c) => (target.sessionFile ? c.file === target.sessionFile : c.meta?.id === target.session)) ?? null;

/** @param {Listed} c @param {SessionActivity | null} activity */
export const listedName = (c, activity) => activity?.name ?? (c.title || c.firstPrompt ? displayTitle(c) : 'New session');

/** @returns {Followed} */
export const follow = () => ({ transcript: createTranscript() });

/** @param {Followed} followed @param {SessionEvent} event */
export function noteEvent(followed, event) {
  applyEvent(followed.transcript, event);
}

/**
 * @param {SessionActivity | null} activity @param {SessionMeta} meta @param {boolean} unread
 * @returns {RunningState}
 */
export function runningState(activity, meta, unread) {
  if (meta.status === 'starting' || !activity) return 'starting';
  if (activity.asking) return 'asking';
  if (activity.working) return 'working';
  return unread ? 'done' : 'idle';
}

/** @type {Readonly<Record<RunningState, string>>} */
export const STATE_LABELS = Object.freeze({ starting: 'Starting', asking: 'Needs you', working: 'Working', done: 'Done', idle: 'Idle' });

/** @param {Followed} followed */
export const followedName = (followed) => conversationName(followed.transcript);

/**
 * @param {{ file: string | null, meta: SessionMeta | null, cwd: string | null, name: string | null }} conversation
 * @returns {LeafParams}
 */
export const showConversation = ({ file, meta, cwd, name }) => ({
  session: meta?.id ?? null,
  sessionFile: file || meta?.sessionFile || null,
  cwd: cwd ?? meta?.cwd ?? null,
  name,
  fork: null,
  prompt: null,
});

/**
 * @param {LeafParams} shown what `showConversation` gave
 * @returns {{ same: (params: LeafParams) => boolean, blank: (params: LeafParams) => boolean }}
 */
export const conversationMatch = (shown) => ({
  same: (p) => Boolean((shown.sessionFile && p.sessionFile === shown.sessionFile) || (shown.session && p.session === shown.session)),
  blank: (p) => !p.session && !p.sessionFile && !p.fork,
});
