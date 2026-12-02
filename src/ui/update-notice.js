/**
 * The top bar's update notice: Update while Cockpit's checkout is behind the newest `main` on
 * GitHub (daemon/updates.js), else Reload while the daemon serves other UI files than this page
 * loaded (see daemon/ui-files.js), so a tab left open never runs stale code unknowingly.
 *
 * Update has the daemon fast-forward to `main` and restart, then reloads the page once the new
 * daemon answers. The restart cuts short every agent at work, so while one is, the button reads
 * "Schedule update" instead: pressed, the daemon takes the update the first time no agent is at
 * work, and the button reads "Update scheduled" until then; pressed again, it cancels. A
 * scheduled update does not reload the page when it is taken: that comes later, maybe mid-draft,
 * so the page offers Reload instead. When the checkout cannot take the update by itself (another
 * branch, local changes or commits, new dependencies), the notice is a static "Manual update
 * required" whose tooltip says why, with Reload beside it while this page is outdated. Reload
 * never happens by itself: a reload would drop an unsent draft; Update is the user asking for one.
 */
import { button, el } from './dom.js';
/** @import { DaemonClient } from '../daemon/client.js' */

/** @param {number} n */
const commits = (n) => `${n} new commit${n === 1 ? '' : 's'} on main`;

/** @param {{ daemon: DaemonClient, reload?: () => void }} options */
export function createUpdateNotice({ daemon, reload = () => location.reload() }) {
  // `display: contents`: its buttons sit in the top bar as its own do.
  const root = el('span', 'update-notice');
  const reloadBtn = button('btn btn-accent', 'Reload', () => reload());
  const updateBtn = button('btn btn-accent', 'Update', () => void press());
  const infoBtn = button('btn update-info', 'Manual update required');
  infoBtn.setAttribute('aria-disabled', 'true');
  root.append(updateBtn, infoBtn, reloadBtn);

  let outdated = false;
  /** Asked to update, until the daemon restarts (then the page reloads) or refuses. */
  let updating = false;
  /** Why the last Update, schedule or cancel failed, as the daemon said. @type {string | null} */
  let failed = null;
  /** A schedule or cancel on its way to the daemon. */
  let asking = false;

  function render() {
    const state = daemon.update();
    const behind = state?.behind ?? 0;
    const blocked = behind > 0 ? (state?.blocked ?? null) : null;
    updateBtn.hidden = behind === 0 || blocked !== null;
    infoBtn.hidden = blocked === null;
    // Update reloads the page too: Reload stays only beside the static notice.
    reloadBtn.hidden = !outdated || !updateBtn.hidden;
    const taking = updating || Boolean(state?.updating);
    const scheduled = Boolean(state?.scheduled);
    updateBtn.disabled = taking || asking;
    updateBtn.textContent = taking ? 'Updating…' : scheduled ? 'Update scheduled' : state?.busy ? 'Schedule update' : 'Update';
    updateBtn.classList.toggle('is-scheduled', scheduled && !taking);
    updateBtn.setAttribute('aria-pressed', String(scheduled));
    const error = failed ?? state?.error ?? null;
    const what = scheduled
      ? 'Cockpit updates and restarts its daemon once no agent is at work; click to cancel'
      : state?.busy
        ? 'agents are at work: update Cockpit and restart its daemon once none is'
        : 'update Cockpit and restart its daemon';
    updateBtn.title = `${commits(behind)}: ${what}${error ? `\nThe last try failed: ${error}` : ''}`;
    infoBtn.title = blocked ? `${commits(behind)}, not taken from here: ${blocked}` : '';
  }

  /** What the button says it does: cancel the scheduled update, schedule one, or update now. */
  function press() {
    const state = daemon.update();
    if (state?.scheduled || state?.busy) void schedule(!state.scheduled);
    else void update();
  }

  async function update() {
    updating = true;
    failed = null;
    render();
    try {
      await daemon.applyUpdate();
    } catch (err) {
      updating = false;
      failed = err instanceof Error ? err.message : String(err);
      render();
    }
  }

  /** @param {boolean} on */
  async function schedule(on) {
    asking = true;
    failed = null;
    render();
    try {
      await daemon.scheduleUpdate(on);
    } catch (err) {
      failed = err instanceof Error ? err.message : String(err);
    }
    asking = false;
    render();
  }

  const offChange = daemon.onUiChange((next) => {
    outdated = next;
    render();
  });
  const offUpdate = daemon.onUpdate(render);
  // The daemon that took the update is gone, and its successor runs the new code: so must the page.
  const offReset = daemon.onReset(() => {
    if (updating) reload();
  });
  // A daemon restart reports its files on reconnect; a `git pull` under a running daemon
  // changes them silently, and may take the update by hand, so ask again whenever the user
  // comes back to the tab (while connected: a page without the token, or with the daemon down,
  // has no one to ask).
  const check = () => {
    if (document.visibilityState !== 'visible' || daemon.status() !== 'open') return;
    void daemon.checkUi();
    void daemon.checkUpdate();
  };
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', check);
  render();

  return {
    root,
    destroy() {
      offChange();
      offUpdate();
      offReset();
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
      root.remove();
    },
  };
}
