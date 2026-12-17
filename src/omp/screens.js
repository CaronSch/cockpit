/** What an agent window shows without a conversation: the daemon's connection status, the start form, and a fork on its way. */
import { button, el } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { directoryForm } from '../ui/directory-form.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */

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
 * The start form, with a choice of omp or Antigravity where Antigravity is installed.
 * @param {{ daemon: DaemonClient, ctx: WidgetContext, cwd: string | null, harness: 'agy' | null, waiting: boolean, started: () => void }} o
 *   `waiting`: a message waits for the conversation (a fork that failed); `started` follows a start
 */
export function setupScreen({ daemon, ctx, cwd, harness, waiting, started }) {
  const choice = el('div', 'omp-harness');
  choice.setAttribute('role', 'radiogroup');
  choice.setAttribute('aria-label', 'Agent');
  choice.hidden = true;
  for (const [value, text] of [['omp', 'omp'], ['agy', 'Antigravity']]) {
    const label = el('label', 'omp-harness-option');
    const input = el('input');
    input.type = 'radio';
    input.name = 'harness';
    input.value = value;
    input.checked = value === (harness ?? 'omp');
    label.append(input, text);
    choice.append(label);
  }
  daemon
    .config()
    .then((c) => (choice.hidden = !c.agy))
    .catch(() => {});
  return directoryForm({
    daemon,
    title: 'Where should the agent work?',
    recentLabel: (dir) => `Start an agent in ${dir}`,
    cwd,
    note: waiting ? 'A message waits for this conversation: it goes in the message box once the agent starts, for you to read and send.' : null,
    choice,
    start: async (dir) => {
      const agy = /** @type {HTMLInputElement | null} */ (choice.querySelector('input:checked'))?.value === 'agy';
      const meta = await daemon.createSession({ cwd: dir, workspace: ctx.workspace, harness: agy ? 'agy' : 'omp' });
      ctx.setParams({ session: meta.id, cwd: meta.cwd, sessionFile: null, harness: agy ? 'agy' : null });
      started();
    },
  });
}

/**
 * Forks `fork` at once, the daemon sending `prompt` once it is up (daemon/forks.js); on failure
 * offers to retry or start fresh.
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
