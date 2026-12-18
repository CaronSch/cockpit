/** Unsent messages, one per conversation. */
import { readPref, writePref } from '../ui/prefs.js';
/** @import { Kept, KeptCard } from './composer.js' */

const PREFIX = 'cockpit.draft:';

/** @param {any} c @returns {c is KeptCard} */
const isCard = (c) =>
  (c?.kind === 'comment' && typeof c.quote === 'string' && typeof c.comment === 'string' && (c.annotation === null || typeof c.annotation === 'string')) ||
  (c?.kind === 'file' && typeof c.name === 'string' && typeof c.size === 'number' && typeof c.path === 'string');

/** @param {any} c */
const upgraded = (c) => (c?.kind === 'comment' && c.annotation === undefined ? { ...c, annotation: null } : c);

/** @param {string} key @returns {Kept} */
export function readDraft(key) {
  const raw = readPref(PREFIX + key);
  if (raw === null) return { text: '', cards: [] };
  try {
    const kept = JSON.parse(raw);
    if (typeof kept?.text === 'string' && Array.isArray(kept.cards)) return { text: kept.text, cards: kept.cards.map(upgraded).filter(isCard) };
  } catch {
  }
  return { text: raw, cards: [] };
}

/** @param {string} key @param {Kept} kept */
export const writeDraft = (key, kept) => writePref(PREFIX + key, kept.text.trim() || kept.cards.length ? JSON.stringify(kept) : null);
