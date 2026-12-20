/** Unsent messages, one per conversation, with the comment or question left half-written on a reply. */
import { readPref, writePref } from '../ui/prefs.js';
/** @import { Kept, KeptCard } from './composer.js' */
/** @import { Pending } from './selection-popup.js' */
/** @typedef {Kept & { pending: Pending | null }} Draft */

const PREFIX = 'cockpit.draft:';

/** @param {any} c @returns {c is KeptCard} */
const isCard = (c) =>
  (c?.kind === 'comment' && typeof c.quote === 'string' && typeof c.comment === 'string' && (c.annotation === null || typeof c.annotation === 'string')) ||
  (c?.kind === 'file' && typeof c.name === 'string' && typeof c.size === 'number' && typeof c.path === 'string');

/** @param {any} c */
const upgraded = (c) => (c?.kind === 'comment' && c.annotation === undefined ? { ...c, annotation: null } : c);

/** @param {any} p @returns {p is Pending} */
const isPending = (p) => typeof p?.quote === 'string' && typeof p.text === 'string' && Number.isInteger(p.at) && Number.isInteger(p.occurrence);

/** @param {string} key @returns {Draft} */
export function readDraft(key) {
  const raw = readPref(PREFIX + key);
  if (raw === null) return { text: '', cards: [], pending: null };
  try {
    const kept = JSON.parse(raw);
    if (typeof kept?.text === 'string' && Array.isArray(kept.cards)) {
      return { text: kept.text, cards: kept.cards.map(upgraded).filter(isCard), pending: isPending(kept.pending) ? kept.pending : null };
    }
  } catch {
  }
  return { text: raw, cards: [], pending: null };
}

/** Whether a draft holds anything of the user's. @param {Draft} draft */
export const holds = (draft) => Boolean(draft.text.trim() || draft.cards.length || draft.pending);

/** @param {string} key */
export const hasDraft = (key) => readPref(PREFIX + key) !== null;

/** @type {Set<() => void>} */
const listeners = new Set();

/** @param {string} key @param {Draft} draft */
export function writeDraft(key, draft) {
  const had = hasDraft(key);
  writePref(PREFIX + key, holds(draft) ? JSON.stringify(draft) : null);
  if (had !== hasDraft(key)) for (const fn of listeners) fn();
}

/** Hears a conversation gain or lose its draft, in this page or another of this browser's. @param {() => void} fn */
export function onDrafts(fn) {
  /** @param {StorageEvent} e */
  const elsewhere = (e) => {
    if (e.key === null || (e.key.startsWith(PREFIX) && (e.oldValue === null) !== (e.newValue === null))) fn();
  };
  listeners.add(fn);
  addEventListener('storage', elsewhere);
  return () => {
    listeners.delete(fn);
    removeEventListener('storage', elsewhere);
  };
}
