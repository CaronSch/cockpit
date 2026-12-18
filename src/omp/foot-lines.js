/** The line at the foot of an agent window: a chip per kind of work (shells, subagents, scheduled prompts) listing its items on hover or tap, and the plan. */
import { button, el } from '../ui/dom.js';
import { bellIcon, clockIcon, crossIcon } from '../ui/icons.js';
import { errorMessage } from '../ui/format.js';
import { linkWindow } from '../ui/window-link.js';
import { openOnHover } from '../ui/hover-menu.js';
import { duration, whenLabel } from '../timeline/time.js';
import { linkRuns, linkScheduled, scheduledLabel } from '../timeline/scheduled-window.js';
import { runningWork } from './running-work.js';
import { GLYPHS, runningChips, tickChips } from './running-chips.js';
import { subagentJournal } from './subagents.js';
import { todoProgress } from './todos.js';
import { isRunning, showConversation } from '../sessions/running.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Transcript } from './transcript.js' */

/** @type {Readonly<Record<string, [string, string]>>} */
const NOUNS = { shell: ['shell', 'shells'], subagent: ['subagent', 'subagents'] };
/** @param {number} n @param {string} kind */
const counted = (n, kind) => `${n} ${(NOUNS[kind] ?? [kind, kind])[n === 1 ? 0 : 1]}`;

/**
 * A chip summing up a kind of work, its list (`rows` under `head`) shown on hover or by a click;
 * a click acts as `direct` instead when that is the one thing the list holds.
 * @param {{ className: string, face: Node[], label: string, head: string, rows: HTMLElement[], direct?: HTMLElement | null }} o
 */
function summary({ className, face, label, head, rows, direct = null }) {
  const chip = button(`chip ${className}`);
  chip.append(...face);
  chip.setAttribute('aria-label', label);
  const list = el('div', 'omp-foot-list');
  list.popover = 'auto';
  list.append(el('div', 'omp-foot-head', head), ...rows);
  openOnHover({ toggle: chip, menu: list });
  chip.addEventListener('click', (event) => {
    const shown = list.matches(':popover-open');
    if (direct) {
      if (shown) list.hidePopover();
      return direct.click();
    }
    // A click on a list the pointer opened keeps it open.
    if (event.defaultPrevented) return;
    if (shown) list.hidePopover();
    else list.showPopover({ source: chip });
  });
  return [chip, list];
}

/**
 * @param {{ ctx: WidgetContext, daemon: DaemonClient, file: () => string | null, session: () => string | null,
 *   ompId: () => string | null, name: () => string | null, onError: (text: string) => void }} o
 */
export function createFootLines({ ctx, daemon, file, session, ompId, name, onError }) {
  const line = el('div', 'omp-line');
  const running = el('span', 'omp-foot-group');
  const scheduled = el('span', 'omp-foot-group');
  const planChip = button('chip omp-plan-chip');
  line.hidden = planChip.hidden = true;
  line.append(running, scheduled, planChip);
  const sync = () => (line.hidden = !running.childElementCount && !scheduled.childElementCount && planChip.hidden);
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

  function planNow() {
    const kept = daemon.settings()?.plans === false ? null : daemon.plan(ompId());
    const progress = kept ? todoProgress(kept.todo) : null;
    const shown = kept ? { title: kept.title, done: progress?.done ?? 0, total: progress?.total ?? 0, current: progress?.current ?? null } : null;
    return { shown, key: JSON.stringify(shown) };
  }

  function liveChildren() {
    const id = ompId();
    if (!id) return [];
    const { links, aliases } = daemon.agents();
    const resolved = aliases[id] ?? id;
    const awake = daemon.sessions().filter(isRunning);
    return Object.values(links)
      .filter((l) => l.parent === resolved && (l.role === 'worker' || l.role === 'peer'))
      .flatMap((l) => {
        const m = awake.find((s) => s.ompId && (aliases[s.ompId] ?? s.ompId) === l.child);
        if (!m) return [];
        const act = daemon.activity(m.id);
        return [{
          id: l.child,
          label: act?.name || l.title || l.child,
          harness: l.harness,
          startedAt: m.startedAt,
          session: m.id,
          sessionFile: m.sessionFile ?? l.sessionFile,
          cwd: m.cwd,
          asking: act?.asking === true,
        }];
      });
  }

  return {
    roots: [line],
    scheduledChanged: () => scheduledNow().key !== scheduledKey,
    planChanged: () => planNow().key !== planKey,

    /** @param {Transcript} state */
    drawRunning(state) {
      const work = runningWork(state);
      const children = liveChildren();
      const f = file();
      const key = JSON.stringify([work, children, f, session()]);
      if (key === runningKey) return;
      runningKey = key;
      const chips = runningChips(work, ctx, {
        subagent: (agent) => (f ? subagentJournal(f, agent) : null),
        shell: (w) => ({ sessionFile: f, session: session(), subagent: null, call: w.call, name: w.label }),
      });
      const childChips = children.map((c) => {
        const chip = button(`chip is-running is-link${c.asking ? ' is-asking' : ''}`);
        const target = showConversation({ file: c.sessionFile, meta: daemon.meta(c.session), cwd: c.cwd, name: c.label });
        linkWindow(chip, ctx, {
          type: 'omp',
          params: () => target,
          same: (shown) => (c.sessionFile !== null && shown.sessionFile === c.sessionFile) || shown.session === c.session,
          label: () => c.label,
        });
        chip.setAttribute('aria-label', `${c.harness} worker ${c.label}: open conversation`);
        const time = el('span', 'omp-chip-time');
        time.dataset.since = String(c.startedAt);
        chip.append(el('span', 'omp-chip-kind', c.harness), el('span', 'omp-chip-text', c.label), time);
        return chip;
      });
      running.replaceChildren(
        ...[...new Set(work.map((w) => w.kind))].flatMap((kind) => {
          const rows = chips.filter((_, i) => work[i].kind === kind);
          const oldest = /** @type {import('./running-work.js').Work} */ (work.find((w) => w.kind === kind));
          const time = el('span', 'omp-chip-time');
          if (oldest.startedAt !== null) time.dataset.since = String(oldest.startedAt);
          const glyph = GLYPHS[kind];
          const face = [...(glyph ? [el('span', 'omp-chip-glyph', glyph)] : []), el('span', 'omp-chip-text', counted(rows.length, kind)), time];
          const only = rows.length === 1 && rows[0] instanceof HTMLButtonElement ? rows[0] : null;
          return summary({ className: 'is-running', face, label: `${counted(rows.length, kind)} running. ${only ? 'Opens it' : 'Lists them'}`, head: `Running ${counted(rows.length, kind)}`, rows, direct: only });
        }),
        ...childChips,
      );
      const hasAny = work.length > 0 || children.length > 0;
      sync();
      running.hidden = !hasAny;
      tick();
      clearInterval(timer);
      timer = hasAny ? setInterval(tick, 1000) : undefined;
    },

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
      if (!tasks.length && !runs) {
        scheduled.replaceChildren();
        return sync();
      }
      if (runs) {
        const open = button('context-menu-item', unseen ? `Open scheduled runs · ${unseen} new` : 'Open scheduled runs');
        linkRuns(open, ctx, () => (f ? { sessionFile: f, name: name() } : null));
        chips.push(open);
      }
      if (f) {
        const inChat = button('context-menu-item', 'Show scheduled runs in this chat', () =>
          void daemon.setMainChat(f, !mainChat).catch((err) => onError(`Could not change where scheduled runs show: ${errorMessage(err)}`)),
        );
        inChat.setAttribute('role', 'menuitemcheckbox');
        inChat.setAttribute('aria-checked', String(mainChat));
        chips.push(inChat);
      }
      const next = shown.find((s) => !s.missed)?.when;
      const tone = shown.some((s) => s.failed) ? ' is-failed' : shown.some((s) => s.missed) || unseen ? ' is-missed' : '';
      const text = tasks.length ? `${tasks.length} scheduled` : unseen ? `${unseen} new run${unseen === 1 ? '' : 's'}` : 'Runs';
      const face = [clockIcon(), el('span', 'omp-chip-text', text), ...(tasks.length && next ? [el('span', 'omp-chip-kind', `next ${next}`)] : [])];
      scheduled.replaceChildren(...summary({ className: `omp-scheduled-sum${tone}`, face, label: `${text}. Lists them`, head: 'Scheduled', rows: chips }));
      sync();
    },

    drawPlan() {
      const { shown, key } = planNow();
      if (key === planKey) return;
      planKey = key;
      planChip.hidden = !shown;
      sync();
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
