/** The lines of chips at the foot of an agent window: the shells and subagents running now, the prompts scheduled for the conversation and the runs they sent, and its plan. */
import { button, el } from '../ui/dom.js';
import { bellIcon, clockIcon, crossIcon } from '../ui/icons.js';
import { errorMessage } from '../ui/format.js';
import { linkWindow } from '../ui/window-link.js';
import { duration, whenLabel } from '../timeline/time.js';
import { linkRuns, linkScheduled, scheduledLabel } from '../timeline/scheduled-window.js';
import { runningWork } from './running-work.js';
import { runningChips, tickChips } from './running-chips.js';
import { subagentJournal } from './subagents.js';
import { todoProgress } from './todos.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Transcript } from './transcript.js' */

/**
 * @param {{ ctx: WidgetContext, daemon: DaemonClient, file: () => string | null, session: () => string | null,
 *   ompId: () => string | null, name: () => string | null, onError: (text: string) => void }} o
 */
export function createFootLines({ ctx, daemon, file, session, ompId, name, onError }) {
  const running = el('div', 'omp-line');
  const scheduled = el('div', 'omp-line');
  const plan = el('div', 'omp-line');
  running.hidden = scheduled.hidden = plan.hidden = true;
  const planChip = button('chip omp-plan-chip');
  plan.append(el('span', 'omp-label', 'Plan'), planChip);
  linkWindow(planChip, ctx, {
    type: 'plan',
    params: () => (ompId() === null ? null : { ompId: ompId(), name: daemon.plan(ompId())?.title ?? null }),
    same: (shown, wanted) => shown.ompId === wanted.ompId,
    label: (wanted) => (typeof wanted.name === 'string' ? wanted.name : 'Plan'),
  });
  let runningKey = '';
  let scheduledKey = '';
  let planKey = '';
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  const tick = () => ctx.shown && tickChips(running);

  /** The prompts scheduled for this conversation, soonest first, as the line shows them. */
  function scheduledNow() {
    const at = Date.now();
    const f = file();
    const s = session();
    const tasks = daemon
      .schedule()
      .filter((t) => (t.target.sessionFile ? t.target.sessionFile === f : t.target.session !== null && t.target.session === s))
      .sort((a, b) => a.dueAt - b.dueAt);
    const { runs, unseen } = daemon.runCounts(f);
    const mainChat = daemon.inMainChat(f);
    const shown = tasks.map((t) => ({
      when: t.paused ? 'paused' : whenLabel(t.dueAt, at),
      missed: t.missedAt !== null,
      failed: Boolean(t.error),
      every: t.every ? duration(t.every.ms) : null,
    }));
    return { tasks, shown, runs, unseen, mainChat, key: JSON.stringify([tasks.map((t) => [t.id, t.title, t.notify]), shown, runs, unseen, mainChat, f]) };
  }

  /** The plan as the line shows it; none while plans are switched off (Settings). */
  function planNow() {
    const kept = daemon.settings()?.plans === false ? null : daemon.plan(ompId());
    const progress = kept ? todoProgress(kept.todo) : null;
    const shown = kept ? { title: kept.title, done: progress?.done ?? 0, total: progress?.total ?? 0, current: progress?.current ?? null } : null;
    return { shown, key: JSON.stringify(shown) };
  }

  return {
    roots: [running, scheduled, plan],
    scheduledChanged: () => scheduledNow().key !== scheduledKey,
    planChanged: () => planNow().key !== planKey,

    /** A chip for each shell and subagent running now, with how long it has run. @param {Transcript} state */
    drawRunning(state) {
      const work = runningWork(state);
      const f = file();
      const key = JSON.stringify([work, f, session()]);
      if (key === runningKey) return;
      runningKey = key;
      running.replaceChildren(
        ...runningChips(work, ctx, {
          subagent: (agent) => (f ? subagentJournal(f, agent) : null),
          shell: (w) => ({ sessionFile: f, session: session(), subagent: null, call: w.call, name: w.label }),
        }),
      );
      running.hidden = work.length === 0;
      tick();
      clearInterval(timer);
      timer = work.length ? setInterval(tick, 1000) : undefined;
    },

    /**
     * Each scheduled prompt (a click opens it, × removes it), then the runs they sent (the quiet
     * ones unseen counted) and the Runs in chat switch.
     */
    drawScheduled() {
      const { tasks, shown, runs, unseen, mainChat, key } = scheduledNow();
      if (key === scheduledKey) return;
      scheduledKey = key;
      /** @type {HTMLElement[]} */
      const chips = tasks.map((t, i) => {
        const { when, missed, failed, every } = shown[i];
        const time = missed ? `missed · ${when}` : when;
        const chip = el('span', `chip omp-scheduled-chip${missed ? ' is-missed' : ''}${failed ? ' is-failed' : ''}`);
        const open = button('omp-chip-open');
        open.append(el('span', 'omp-chip-kind', every ? `${time} · every ${every}` : time), ...(t.notify ? [bellIcon()] : []), el('span', 'omp-chip-text', t.title));
        linkScheduled(open, ctx, t);
        open.setAttribute('aria-label', scheduledLabel(t, when));
        const remove = button('omp-chip-remove', '', () => {
          remove.disabled = true;
          daemon.unschedule(t.id).catch((err) => {
            remove.disabled = false;
            onError(`Could not remove the scheduled prompt: ${errorMessage(err)}`);
          });
        });
        remove.append(crossIcon());
        remove.setAttribute('aria-label', `Remove the prompt scheduled for ${when}`);
        chip.append(open, remove);
        return chip;
      });
      const f = file();
      if (runs) {
        const chip = button(`chip${unseen ? ' is-unseen' : ''}`);
        if (unseen) chip.append(clockIcon(), el('span', 'omp-chip-kind', String(unseen)));
        else chip.append('Runs');
        chip.setAttribute('aria-label', unseen ? `${unseen} quiet scheduled run${unseen === 1 ? '' : 's'} you have not seen. Opens them` : 'Scheduled runs. Opens them');
        linkRuns(chip, ctx, () => (f ? { sessionFile: f, name: name() } : null));
        chips.push(chip);
      }
      if (f) {
        const toggle = el('label', 'omp-runs-switch');
        const box = el('input', 'switch');
        box.type = 'checkbox';
        box.checked = mainChat;
        box.addEventListener('change', () => {
          box.disabled = true;
          daemon.setMainChat(f, box.checked).catch((err) => {
            box.disabled = false;
            box.checked = mainChat;
            onError(`Could not change where scheduled runs show: ${errorMessage(err)}`);
          });
        });
        toggle.append(box, 'Runs in chat');
        chips.push(toggle);
      }
      scheduled.replaceChildren(el('span', 'omp-label', 'Scheduled'), ...chips);
      scheduled.hidden = tasks.length === 0 && runs === 0;
    },

    /** The plan's title, how far its steps are, and the one under way. */
    drawPlan() {
      const { shown, key } = planNow();
      if (key === planKey) return;
      planKey = key;
      plan.hidden = !shown;
      if (!shown) return;
      const parts = [el('span', 'omp-chip-kind', shown.total ? `${shown.done}/${shown.total}` : 'plan'), el('span', 'omp-chip-text', shown.title)];
      if (shown.current) parts.push(el('span', 'omp-chip-step', shown.current));
      planChip.replaceChildren(...parts);
      planChip.classList.toggle('is-done', shown.total > 0 && shown.done === shown.total);
      planChip.setAttribute('aria-label', `Plan: ${shown.title}, ${shown.done} of ${shown.total} steps done${shown.current ? `, now ${shown.current}` : ''}. Opens the plan`);
    },

    destroy: () => clearInterval(timer),
  };
}
