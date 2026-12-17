/** A review written in the pull request window, for its agent: comments and questions on highlighted parts of the pull request, and a note of the reviewer's own, sent to the agent's conversation as one message. */
import { asQuote } from '../omp/message.js';
import { defuseMentions } from '../omp/defuse-mentions.js';
import { readPref, writePref } from '../ui/prefs.js';

/** @typedef {{ kind: 'comment' | 'question', quote: string, cite: string | null, text: string }} ReviewNote */
/** @typedef {{ notes: ReviewNote[], text: string }} Review */

const PREFIX = 'cockpit.pr-review:';

/** @param {any} n @returns {n is ReviewNote} */
const isNote = (n) =>
  (n?.kind === 'comment' || n?.kind === 'question') && typeof n.quote === 'string' && typeof n.text === 'string' && (n.cite === null || typeof n.cite === 'string');

/** @param {string} url @returns {Review} */
export function readReview(url) {
  try {
    const kept = JSON.parse(readPref(PREFIX + url) ?? 'null');
    if (Array.isArray(kept?.notes) && typeof kept.text === 'string') return { notes: kept.notes.filter(isNote), text: kept.text };
  } catch {
  }
  return { notes: [], text: '' };
}

/** @param {string} url @param {Review} review */
export const writeReview = (url, review) =>
  writePref(PREFIX + url, review.notes.length || review.text.trim() ? JSON.stringify(review) : null);

/** @param {{ number: number, title: string, url: string }} pull @param {Review} review */
export function reviewMessage(pull, review) {
  const text = review.text.trim();
  const notes = review.notes.filter((n) => n.text.trim());
  if (!notes.length && !text) return '';
  const parts = [`My review of PR #${pull.number} "${defuseMentions(pull.title)}" (${pull.url}):`];
  for (const note of notes) {
    const where = note.cite ? ` \`${defuseMentions(note.cite)}\`` : '';
    const head = note.kind === 'question' ? `Question about${where || ' this'}:` : `On${where || ' this'}:`;
    parts.push(`${head}\n${asQuote(note.quote)}\n\n${note.text.trim()}`);
  }
  if (text) parts.push(text);
  return parts.join('\n\n');
}
