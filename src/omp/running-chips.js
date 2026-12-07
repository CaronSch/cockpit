/**
 * The Running line at the foot of an agent window and of a subagent window: a chip for each
 * shell and subagent running now (running-work.js), with how long it has run and a light going
 * round its outline. A subagent's chip follows its work in a Subagent window, a shell's shows its
 * command and output in a Shell command window (widgets/shell.js): a click shows one as a tab, a
 * drag places it (ui/window-link.js).
 */
import { button, el } from '../ui/dom.js';
import { orbit } from '../ui/orbit.js';
import { linkWindow } from '../ui/window-link.js';
import { elapsed } from './running-work.js';
import { linkSubagent } from './subagents.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Work } from './running-work.js' */

/**
 * The settings of a Shell command window: tool call `call`, of the conversation its journal and
 * session name, or of the subagent whose journal is `subagent`; `name` is what the window is
 * called until the call is read.
 * @typedef {{ sessionFile: string | null, session: string | null, subagent: string | null, call: string, name: string | null }} ShellParams
 */

/**
 * Whether a Shell command window with settings `shown` shows the call `params` names.
 * @param {LeafParams} shown @param {ShellParams} params
 */
const sameShell = (shown, params) =>
  shown.call === params.call &&
  (shown.subagent ?? null) === params.subagent &&
  (params.subagent !== null || (params.sessionFile !== null && shown.sessionFile === params.sessionFile) || (params.session !== null && shown.session === params.session));

/**
 * Has `chip` show the shell `params` names in a Shell command window.
 * @param {HTMLElement} chip @param {WidgetContext} ctx @param {ShellParams} params
 */
function linkShell(chip, ctx, params) {
  linkWindow(chip, ctx, { type: 'shell', params: () => params, same: (shown) => sameShell(shown, params), label: () => params.name ?? 'Shell command' });
  chip.setAttribute('aria-label', `Shell ${params.name ?? ''}: show its command and output`);
}

/**
 * The chips of `work`, oldest first.
 * @param {readonly Work[]} work @param {WidgetContext} ctx
 * @param {{ subagent: (agent: string) => string | null, shell: (work: Work) => ShellParams | null }} windows
 *   what a chip opens: the journal of the subagent named `agent`, and the settings of a window
 *   showing a shell; null: nothing, and the chip is no control.
 */
export function runningChips(work, ctx, windows) {
  return work.map((w) => {
    const journal = w.agent ? windows.subagent(w.agent) : null;
    const shell = !w.agent && w.kind === 'shell' ? windows.shell(w) : null;
    const cls = `omp-chip is-running${w.background ? ' is-background' : ''}`;
    const chip = journal || shell ? button(`${cls} is-link`) : el('span', cls);
    if (journal) linkSubagent(chip, ctx, journal);
    else if (shell) linkShell(chip, ctx, shell);
    const time = el('span', 'omp-chip-time');
    if (w.startedAt !== null) time.dataset.since = String(w.startedAt);
    chip.append(el('span', 'omp-chip-kind', w.kind), el('span', 'omp-chip-text', w.label), time, orbit());
    return chip;
  });
}

/** Says again how long each chip of Running line `line` has run. @param {HTMLElement} line */
export function tickChips(line) {
  for (const time of line.querySelectorAll('.omp-chip-time')) {
    const since = Number(/** @type {HTMLElement} */ (time).dataset.since);
    time.textContent = since ? elapsed(Date.now() - since) : '';
  }
}
