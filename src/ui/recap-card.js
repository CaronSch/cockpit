/** A conversation's recap (daemon/recaps.js) drawn into a card. */
import { button, el } from './dom.js';
import { relativeTime } from '../sessions/order.js';
/** @import { RecapState } from '../../daemon/recaps.js' */

/** A conversation related by a fork, opened with a click. @typedef {{ relation: string, label: string, open: () => void }} RecapRelative */

/**
 * @param {HTMLElement} card
 * @param {{ name: string | null, path?: string | null, state: RecapState | null, now: number, failed: string | null, onRecap: (() => void) | null, hint?: string | null, relatives?: RecapRelative[] }} options
 */
export function drawRecap(card, { name, path = null, state, now, failed, onRecap, hint = null, relatives = [] }) {
  /** @type {HTMLElement[]} */
  const parts = [];
  if (name) parts.push(el('p', 'recap-name', name));
  if (path) parts.push(el('p', 'recap-path', path));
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
  if (relatives.length) {
    const list = el('div', 'recap-relatives');
    for (const { relation, label, open } of relatives) {
      const link = button('recap-relative', '', open);
      link.append(el('span', 'recap-relation', relation), el('span', 'recap-relative-name', label));
      list.append(link);
    }
    parts.push(list);
  }
  const foot = el('div', 'recap-foot');
  const said = state?.pending ? 'Recapping…' : recap ? `Recapped ${relativeTime(recap.at, now)}` : 'No recap yet.';
  foot.append(el('span', 'recap-when', hint ? `${said} ${hint}` : said));
  if (onRecap) {
    const again = button('btn btn-quiet recap-again', recap ? 'Recap again' : 'Recap', onRecap);
    again.disabled = state?.pending === true;
    foot.append(again);
  }
  parts.push(foot);
  const error = failed ?? (state?.pending ? null : (state?.error ?? null));
  if (error) parts.push(el('p', 'recap-error', `Could not recap it: ${error}`));
  card.replaceChildren(...parts);
}
