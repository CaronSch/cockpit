/** What an agent window shows without a conversation. */
import { button, el } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { directoryForm } from '../ui/directory-form.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Harness } from '../../daemon/wire.js' */

export const REFUSED = 'The daemon refused this page.';

/** @param {string} status */
export function statusScreen(status) {
  const box = el('div', 'omp-center');
  if (status === 'unauthorized') box.append(el('p', 'omp-error', REFUSED), el('p', 'omp-muted', 'Open the URL printed by `bun start` to authorise this browser.'));
  else if (status === 'down') box.append(el('p', 'omp-error', 'Daemon not reachable.'), el('p', 'omp-muted', 'Start it with `bun start`; this pane reconnects by itself.'));
  else {
    const waiting = el('p', 'omp-muted omp-waiting');
    waiting.append(el('span', 'omp-spin'), 'Connecting…');
    box.append(waiting);
  }
  return box;
}

/**
 * @param {{ daemon: DaemonClient, ctx: WidgetContext, cwd: string | null, harness: Harness | null, waiting: boolean, started: () => void, onRefresh?: (fn: () => void) => void }} o
 *   `waiting`: a message waits for the conversation (a fork that failed); `started` follows a start
 */
export function setupScreen({ daemon, ctx, cwd, harness, waiting, started, onRefresh }) {
  const choice = el('div', 'omp-harness');
  choice.setAttribute('role', 'radiogroup');
  choice.setAttribute('aria-label', 'Agent');
  choice.hidden = true;
  const radioName = `harness-${Math.random().toString(36).slice(2)}`;
  const fill = () => {
    const checked = /** @type {HTMLInputElement | null} */ (choice.querySelector('input:checked'))?.value ?? harness ?? 'omp';
    const installed = daemon.harnesses().filter((h) => h.installed);
    choice.hidden = installed.length <= 1;
    if (installed.length <= 1) {
      choice.replaceChildren();
      return;
    }
    const picked = installed.some((h) => h.id === checked) ? checked : 'omp';
    choice.replaceChildren(
      ...installed.map((h) => {
        const label = el('label', 'omp-harness-option');
        const input = el('input');
        input.type = 'radio';
        input.name = radioName;
        input.value = h.id;
        input.checked = h.id === picked;
        label.append(input, h.name);
        return label;
      }),
    );
  };
  fill();
  onRefresh?.(fill);
  return directoryForm({
    daemon,
    title: 'Where should the agent work?',
    recentLabel: (dir) => `Start an agent in ${dir}`,
    cwd,
    note: waiting ? 'A message waits for this conversation: it goes in the message box once the agent starts, for you to read and send.' : null,
    choice,
    start: async (dir) => {
      const picked = /** @type {HTMLInputElement | null} */ (choice.querySelector('input:checked'))?.value ?? 'omp';
      const meta = await daemon.createSession({ cwd: dir, workspace: ctx.workspace, harness: picked });
      ctx.setParams({ session: meta.id, cwd: meta.cwd, sessionFile: null, harness: meta.harness === 'omp' ? null : meta.harness });
      started();
    },
  });
}

/**
 * @param {{ daemon: DaemonClient, ctx: WidgetContext, fork: string, cwd: string | null, prompt: () => string | null, done: () => void }} o
 */
export function forkScreen({ daemon, ctx, fork, cwd, prompt, done }) {
  const box = el('div', 'omp-center');
  const status = el('p', 'omp-muted');
  const actions = el('div', 'omp-row');
  const attempt = () => {
    status.className = 'omp-muted';
    status.textContent = 'Forking session…';
    actions.hidden = true;
    const p = prompt();
    daemon
      .createSession({ cwd: cwd ?? '~', fork, ...(p ? { prompt: p } : {}), workspace: ctx.workspace })
      .then((meta) => {
        ctx.setParams({ session: meta.id, cwd: meta.cwd, sessionFile: meta.sessionFile, fork: null, prompt: null });
        done();
      })
      .catch((err) => {
        status.className = 'omp-error';
        status.textContent = `Could not fork: ${errorMessage(err)}`;
        actions.hidden = false;
      });
  };
  actions.append(
    button('btn btn-accent', 'Try again', attempt),
    button('btn', 'New session', () => {
      ctx.setParams({ fork: null });
      done();
    }),
  );
  box.append(status, actions);
  attempt();
  return box;
}
