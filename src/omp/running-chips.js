/** The Running line at the foot of an agent window and of a subagent window. */
import { button, el } from '../ui/dom.js';
import { promptIcon, subagentIcon } from '../ui/icons.js';
import { linkWindow } from '../ui/window-link.js';
import { elapsed } from './running-work.js';
import { linkSubagent } from './subagents.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Work } from './running-work.js' */

/** Each kind as the icon of the window it opens in (widgets/shell.js, widgets/subagent.js). @type {Readonly<Record<string, () => SVGElement>>} */
export const KIND_ICONS = { shell: promptIcon, subagent: subagentIcon };

/** @param {string} kind @returns {HTMLElement | null} */
export function kindMark(kind) {
  const icon = KIND_ICONS[kind];
  if (!icon) return null;
  const mark = el('span', 'omp-chip-glyph');
  mark.setAttribute('aria-hidden', 'true');
  mark.append(icon());
  return mark;
}

/**
 * @typedef {{ sessionFile: string | null, session: string | null, subagent: string | null, call: string, name: string | null }} ShellParams
 */

/** @param {LeafParams} shown @param {ShellParams} params */
const sameShell = (shown, params) =>
  shown.call === params.call &&
  (shown.subagent ?? null) === params.subagent &&
  (params.subagent !== null || (params.sessionFile !== null && shown.sessionFile === params.sessionFile) || (params.session !== null && shown.session === params.session));

/** @param {HTMLElement} chip @param {WidgetContext} ctx @param {ShellParams} params */
function linkShell(chip, ctx, params) {
  linkWindow(chip, ctx, { type: 'shell', params: () => params, same: (shown) => sameShell(shown, params), label: () => params.name ?? 'Shell command' });
  chip.setAttribute('aria-label', `Shell ${params.name ?? ''}: show its command and output`);
}

/**
 * @param {readonly Work[]} work
 * @param {WidgetContext} ctx
 * @param {{ subagent: (agent: string) => string | null, shell: (work: Work) => ShellParams | null }} windows
 */
export function runningChips(work, ctx, windows) {
  return work.map((w) => {
    const journal = w.agent ? windows.subagent(w.agent) : null;
    const shell = !w.agent && w.kind === 'shell' ? windows.shell(w) : null;
    const chip = journal || shell ? button('chip is-running is-link') : el('span', 'chip is-running');
    if (journal) linkSubagent(chip, ctx, journal);
    else if (shell) linkShell(chip, ctx, shell);
    const time = el('span', 'omp-chip-time');
    if (w.startedAt !== null) time.dataset.since = String(w.startedAt);
    chip.append(kindMark(w.kind) ?? el('span', 'omp-chip-kind', w.kind), el('span', 'omp-chip-text', w.label), time);
    return chip;
  });
}

/** @param {HTMLElement} line */
export function tickChips(line) {
  for (const time of line.querySelectorAll('.omp-chip-time')) {
    const since = Number(/** @type {HTMLElement} */ (time).dataset.since);
    time.textContent = since ? elapsed(Date.now() - since) : '';
  }
}
