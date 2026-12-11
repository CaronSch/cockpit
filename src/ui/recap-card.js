/**
 * A conversation's recap (daemon/recaps.js) drawn into a card: its whole name, then Goal,
 * Approach and Now, a sentence each, and how long ago it was written. The Sessions window shows
 * one under a row whose recap icon is pointed at or pressed; the agent window, under its Recap button, with a button
 * that recaps it again.
 */
import { button, el } from './dom.js';
import { relativeTime } from '../sessions/order.js';
/** @import { RecapState } from '../../daemon/recaps.js' */

/**
 * Fills `card` with conversation `name`'s recap. `onRecap` asks for a new one (no button
 * without it); `hint` says where to ask instead. `failed` says why the last request was
 * refused, where the daemon could not start one.
 * @param {HTMLElement} card
 * @param {{ name: string | null, state: RecapState | null, now: number, failed: string | null, onRecap: (() => void) | null, hint?: string | null }} options
 */
export function drawRecap(card, { name, state, now, failed, onRecap, hint = null }) {
  /** @type {HTMLElement[]} */
  const parts = [];
  if (name) parts.push(el('p', 'recap-name', name));
  const recap = state?.recap ?? null;
  if (recap) {
    const lines = el('dl', 'recap-lines');
    for (const [label, text] of [
      ['Goal', recap.goal],
      ['Approach', recap.approach],
      ['Now', recap.now],
    ])
      lines.append(el('dt', '', label), el('dd', '', text));
    parts.push(lines);
  }
  const foot = el('div', 'recap-foot');
  const said = state?.pending ? 'Recapping…' : recap ? `Recapped ${relativeTime(recap.at, now)}` : 'No recap yet.';
  foot.append(el('span', 'recap-when', hint ? `${said} ${hint}` : said));
  if (onRecap) {
    const again = button('omp-tool-btn recap-again', recap ? 'Recap again' : 'Recap', onRecap);
    again.disabled = state?.pending === true;
    foot.append(again);
  }
  parts.push(foot);
  const error = failed ?? (state?.pending ? null : (state?.error ?? null));
  if (error) parts.push(el('p', 'recap-error', `Could not recap it: ${error}`));
  card.replaceChildren(...parts);
}
