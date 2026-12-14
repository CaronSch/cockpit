/**
 * A timeline of the agents, split by a line at now. Left of it, the conversations that want
 * looking at: those with news their user has not read from the last week (older news is left to
 * the Sessions window), the least recently active first, each saying how long ago its news came;
 * then, beside now, those whose agents are busy (starting, working, or running work in the
 * background after their turn), the one woken first first, with the light going round them and
 * their running subagents listed under them, as in their agent window; then the problems agents
 * reported (daemon/problems.js), the oldest first, each with its conversation's name, the start of
 * the report and how long ago it was made; nearest now, those asking their user something. A conversation read and idle is not shown: the Sessions window lists it.
 * Right of now, the prompts agents scheduled for their conversations (daemon/schedule.js), the
 * soonest first, under the day each runs, a bell on those whose run notifies their user and ↻ on
 * those that repeat.
 *
 * The window fits its height. Unread conversations, reports, those asking, and each day's prompts stack
 * down as many rows as it holds (as many as the longest of them needs, at most), then go on in
 * another column; the rows of labels are centred in the window, whatever runs under them.
 * Those at work go side by side while the left side keeps within its share of the window's
 * width; past it they stack too, down the fewest rows that bring it back within, and rows the
 * window is too short for are cut off. Subagents hang under their conversation in the room left
 * below (none under one with another at work below it), as many as fit, the last saying how
 * many more there are; in a window one row tall, none is listed.
 *
 * A label is the start of its conversation's name; pointing at it shows the whole. Pointing at a
 * label (the pointer on it, or keyboard focus) also outlines the agent windows on this screen
 * that show its conversation, as pointing at a Sessions row does. An unread one is ringed in blue
 * until it is read, here or anywhere; its × marks it read without showing it. A report stays
 * until its × dismisses it or its agent withdraws it.
 * Any label dragged out of the window says what dropping it there does, and dropping does it:
 * the scheduled prompt is deleted, the report dismissed, the conversation archived; one dropped back
 * inside stays as it was. A click on a conversation or a report shows it in the agent window this
 * screen used last; on a scheduled prompt it edits the prompt, its time and whether it notifies, in place.
 *
 * Archived conversations are not shown, nor the reports and prompts scheduled for them, which wait until the
 * conversation is restored. A prompt missed while the daemon was off or the Mac slept is marked
 * missed where it runs now, ten minutes after the daemon found it, so its user can decide whether
 * it is still wanted; one whose last delivery failed is marked so, with the reason.
 */
import { button, el } from '../ui/dom.js';
import { swallowReleaseClick } from '../interaction/drag-controller.js';
import { errorMessage } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { sortSessions } from '../sessions/order.js';
import { conversationMatch, conversationOf, listConversations, listedName, runningState, showConversation } from '../sessions/running.js';
import { sessionLinks } from '../sessions/links.js';
import { ago, dayLabel, dueLabel, duration, toLocalInput } from '../timeline/time.js';
import { elapsed } from '../omp/running-work.js';
import { orbit } from '../ui/orbit.js';
import { bellIcon } from '../ui/icons.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { PastSession, ProblemReport, ScheduledTask } from '../../daemon/wire.js' */
/** @import { Listed } from '../sessions/running.js' */

/** How often the window is redrawn as now moves on: how long ago, how long until. */
const CLOCK_MS = 30_000;
/** How far a press on a label moves before it is a drag. */
const DRAG_PX = 4;
/** How much room is kept above and below the labels, at the least. */
const EDGE_PX = 4;
const MINUTE_MS = 60_000;
/** How old unread news may be and still be shown: older, the Sessions window still marks it. */
const UNREAD_SHOWN_MS = 7 * 24 * 60 * MINUTE_MS;

export default {
  type: 'timeline',
  title: 'Timeline',
  glyph: '⇥',
  description: 'Conversations with news to read, agents at work and their subagents, the problems they reported, and the prompts they scheduled: drag a label out to archive, dismiss or delete it',

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createTimeline(body, ctx, getDaemon());
  },
};

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createTimeline(body, ctx, daemon) {
  const root = el('div', 'timeline');
  const track = el('div', 'timeline-track');
  const active = el('div', 'timeline-active');
  const activeList = el('div', 'timeline-side timeline-active-list');
  // Unread conversations stacked; those at work side by side, each with its subagents under it,
  // until `layout` stacks them; those asking their user something stacked, beside now.
  const unreadStack = el('ol', 'timeline-list timeline-stack');
  unreadStack.setAttribute('aria-label', 'Conversations with news to read, the least recently active first');
  const workingList = el('ol', 'timeline-list timeline-stack timeline-working');
  workingList.setAttribute('aria-label', 'Conversations whose agents are at work');
  const askingStack = el('ol', 'timeline-list timeline-stack');
  askingStack.setAttribute('aria-label', 'Conversations whose agents ask you something');
  const reportStack = el('ol', 'timeline-list timeline-stack');
  reportStack.setAttribute('aria-label', 'Problems agents reported, the oldest first');
  activeList.append(unreadStack, workingList, reportStack, askingStack);
  active.append(activeList);
  const now = el('div', 'timeline-now');
  now.setAttribute('aria-hidden', 'true');
  const future = el('div', 'timeline-future');
  const futureList = el('div', 'timeline-side timeline-future-list');
  const nothing = el('p', 'timeline-empty', 'Nothing scheduled');
  future.append(futureList, nothing);
  track.append(active, now, future);
  const status = el('p', 'timeline-status');
  status.setAttribute('aria-live', 'polite');
  // The editor of a scheduled prompt: in the top layer (a popover), so it is not cut off by the
  // timeline's edges.
  const editor = createEditor();
  root.append(track, status, editor.el);
  body.append(root);

  /** @type {PastSession[]} */
  let sessions = [];
  /** @type {string | null} */
  let error = null;
  /** Why the last archive or delete failed, until the next one. @type {string | null} */
  let actionError = null;
  let requestSeq = 0;
  /**
   * Conversations' entries (a label and its running subagents) by key, scheduled prompts' labels
   * by id, days (a heading and a stack of prompts) by day: each made once, then kept up to date.
   * @type {Map<string, HTMLElement>}
   */
  const conversationNodes = new Map();
  /** @type {Map<string, HTMLElement>} */
  const futureNodes = new Map();
  /** Reports' labels by id. @type {Map<string, HTMLElement>} */
  const reportNodes = new Map();
  /** @type {Map<string, HTMLElement>} */
  const dayNodes = new Map();
  /** What each label shows, as last drawn: its conversation, and for a scheduled one its prompt, for a report the report. @typedef {{ conversation: Listed, task: ScheduledTask | null, report: ProblemReport | null }} Shown */
  /** @type {Map<HTMLElement, Shown>} */
  let shown = new Map();
  /** Whether the strip keeps its latest entries beside now: until the user scrolls back to older ones. */
  let followNow = true;
  /** The drag a press on a label began, until it is released. @type {{ cancel: () => void } | null} */
  let drag = null;
  let frame = 0;
  const scheduleDraw = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };

  async function load() {
    const seq = ++requestSeq;
    try {
      const next = await daemon.history('');
      if (seq !== requestSeq) return;
      sessions = next;
      error = null;
    } catch (err) {
      if (seq !== requestSeq) return;
      error = `Could not list sessions: ${errorMessage(err)}`;
    }
    draw();
  }

  /** Every conversation not archived, the least recently active first. */
  const listed = () => sortSessions(listConversations(sessions, daemon.sessions(), { directory: null }), 'active', 'asc');

  /** @param {Listed} c */
  const nameOf = (c) => listedName(c, c.meta && daemon.activity(c.meta.id));
  /** @param {Listed} c */
  const ompIdOf = (c) => c.meta?.ompId ?? (c.id || null);
  /** When its news came, if its user has not read it. @param {Listed} c */
  const unreadSince = (c) => daemon.unreadSince(ompIdOf(c));
  /** @param {Listed} c */
  const isUnread = (c) => unreadSince(c) !== null;
  /** @param {Listed} c */
  const stateOf = (c) => (c.meta ? runningState(daemon.activity(c.meta.id), c.meta, isUnread(c)) : null);
  /** An awake session with no listed journal: a new one nothing was sent to. @param {Listed} c */
  const isEmpty = (c) => c.meta !== null && !sessions.some((s) => s.file === c.file);
  /** Work an awake conversation's agent runs in the background (shells, subagents). @param {Listed} c */
  const workOf = (c) => (c.meta ? (daemon.activity(c.meta.id)?.work ?? 0) : 0);
  /** The subagents an awake conversation's agent runs now, oldest first. @param {Listed} c */
  const subagentsOf = (c) => (c.meta && daemon.activity(c.meta.id)?.subagents) || [];
  /** @param {Listed} c */
  const isAsking = (c) => stateOf(c) === 'asking';
  /**
   * Whether its agent is busy, so it is beside now: starting, working, asking its user something,
   * or with work running in the background after its turn.
   * @param {Listed} c
   */
  const isBusy = (c) => {
    const state = stateOf(c);
    return state === 'starting' || state === 'working' || state === 'asking' || workOf(c) > 0;
  };

  /**
   * A new label: a state dot, a name, and a note after it (how long ago its news came or its
   * report was made, or when its prompt runs); a report's has the start of its text after the
   * name, a scheduled prompt's its marks (a bell, ↻); a conversation's has an × that marks it
   * read, a report's one that dismisses it.
   * @param {'conversation' | 'scheduled' | 'report'} kind
   */
  function newLabel(kind) {
    const chip = el(kind === 'conversation' ? 'div' : 'li', 'timeline-chip');
    chip.tabIndex = 0;
    const dot = el('span', 'timeline-dot');
    dot.setAttribute('aria-hidden', 'true');
    chip.append(dot, el('span', 'timeline-name'));
    if (kind === 'report') chip.append(el('span', 'timeline-report-text'));
    if (kind === 'scheduled') {
      const marks = el('span', 'timeline-marks');
      marks.setAttribute('aria-hidden', 'true');
      chip.append(marks);
    }
    chip.append(el('span', 'timeline-note'));
    if (kind !== 'scheduled') {
      const what = kind === 'report' ? 'Dismiss' : 'Mark read';
      const dismiss = button('timeline-dismiss', '×');
      dismiss.tabIndex = -1;
      dismiss.setAttribute('aria-label', what);
      dismiss.title = what;
      chip.append(dismiss);
    }
    return chip;
  }

  /** A new conversation entry: its label, and under it the subagents its agent runs. */
  function newEntry() {
    const entry = el('li', 'timeline-entry');
    const subagents = el('ul', 'timeline-list timeline-subagents');
    subagents.setAttribute('aria-label', 'Subagents running');
    entry.append(newLabel('conversation'), subagents);
    return entry;
  }

  /** Sets `prop` of `node` to `value`, unless it is that already. @template {object} T @param {T} node @param {keyof T} prop @param {unknown} value */
  const put = (node, prop, value) => {
    if (node[prop] !== value) node[prop] = /** @type {any} */ (value);
  };

  /**
   * Shows conversation `c` in label `chip`: its name, how it is doing, its note, and `classes`
   * besides; `said` follows the name in what the label is called (what its marks show).
   * @param {HTMLElement} chip @param {Listed} c @param {string} classes @param {string} note @param {string} [said]
   */
  function paint(chip, c, classes, note, said = '') {
    const state = stateOf(c);
    const name = nameOf(c);
    // Dragged, it stays dimmed as it is redrawn.
    const dragged = chip.classList.contains('is-drag-source') ? ' is-drag-source' : '';
    put(chip, 'className', `timeline-chip ${classes}${state ? ` is-${state}` : ''}${isUnread(c) ? ' is-unread' : ''}${dragged}`);
    if (chip.getAttribute('aria-label') !== name + said) chip.setAttribute('aria-label', name + said);
    put(/** @type {HTMLElement} */ (chip.querySelector('.timeline-name')), 'textContent', name);
    put(/** @type {HTMLElement} */ (chip.querySelector('.timeline-note')), 'textContent', note);
  }

  /**
   * The conversations that want looking at: unread idle ones, the least recently active first;
   * then those at work, the one woken first first (so none moves as its agent writes); then
   * those asking their user something, beside now. Returns how many of each there are.
   * @param {Listed[]} conversations @param {number} at
   */
  function drawConversations(conversations, at) {
    /** @param {Listed} a @param {Listed} b */
    const byWaking = (a, b) => (a.meta?.startedAt ?? 0) - (b.meta?.startedAt ?? 0);
    const busy = conversations.filter(isBusy);
    const busyOnes = new Set(busy);
    const working = busy.filter((c) => !isAsking(c)).sort(byWaking);
    const asking = busy.filter(isAsking).sort(byWaking);
    const unread = conversations.filter((c) => {
      const since = busyOnes.has(c) ? null : unreadSince(c);
      return since !== null && at - since < UNREAD_SHOWN_MS;
    });
    const live = new Set();
    /**
     * Puts `cs` in `list`, in order. An entry in another list is moved: one moving either way
     * is where it belongs once all three are drawn.
     * @param {HTMLElement} list @param {Listed[]} cs
     */
    const place = (list, cs) =>
      cs.forEach((c, i) => {
        live.add(c.key);
        let entry = conversationNodes.get(c.key);
        if (!entry) conversationNodes.set(c.key, (entry = newEntry()));
        const chip = /** @type {HTMLElement} */ (entry.firstElementChild);
        const isBusyNow = busyOnes.has(c);
        const since = unreadSince(c);
        const note = isAsking(c) ? 'needs you' : isBusyNow || since === null ? '' : ago(Math.max(0, at - since));
        paint(chip, c, `is-conversation${isBusyNow ? ' is-busy' : ''}`, note);
        const running = list === workingList;
        const ring = chip.querySelector(':scope > .orbit');
        if (running && !ring) chip.append(orbit());
        else if (!running) ring?.remove();
        drawSubagents(/** @type {HTMLElement} */ (entry.lastElementChild), running ? subagentsOf(c) : [], at);
        shown.set(chip, { conversation: c, task: null, report: null });
        if (list.children[i] !== entry) list.insertBefore(entry, list.children[i] ?? null);
      });
    place(unreadStack, unread);
    place(workingList, working);
    place(askingStack, asking);
    for (const [key, entry] of conversationNodes) {
      if (live.has(key)) continue;
      entry.remove();
      conversationNodes.delete(key);
    }
    return { working: working.length, asking: asking.length, unread: unread.length };
  }

  /**
   * Every subagent a conversation's agent runs now, oldest first, each with the light going
   * round it and how long it has run, and after them a row for how many more there are, shown
   * once `layout` finds there is no room for all.
   * @param {HTMLElement} list @param {ReturnType<typeof subagentsOf>} subagents @param {number} at
   */
  function drawSubagents(list, subagents, at) {
    const key = subagents.map((s) => `${s.key}\n${s.label}`).join('\n');
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.replaceChildren(
        ...subagents.map((s) => {
          const item = el('li', 'timeline-subagent');
          item.title = s.label;
          item.append(el('span', 'timeline-subagent-name', s.label), el('span', 'timeline-subagent-time'), orbit());
          return item;
        }),
        ...(subagents.length ? [el('li', 'timeline-subagent is-more')] : []),
      );
    }
    subagents.forEach((s, i) => {
      const time = /** @type {HTMLElement} */ (list.children[i].querySelector('.timeline-subagent-time'));
      put(time, 'textContent', s.startedAt === null ? '' : at - s.startedAt < MINUTE_MS ? '<1m' : elapsed(at - s.startedAt));
    });
  }

  /**
   * The scheduled prompts, the soonest first, each day's stacked under its heading. Returns how
   * many there are, and how many the busiest day has.
   * @param {Listed[]} conversations @param {number} at
   */
  function drawFuture(conversations, at) {
    /** @type {Map<string, Array<{ task: ScheduledTask, conversation: Listed }>>} */
    const days = new Map();
    const tasks = daemon
      .schedule()
      .flatMap((task) => {
        const conversation = conversationOf(task.target, conversations);
        return conversation ? [{ task, conversation }] : [];
      })
      .sort((a, b) => a.task.dueAt - b.task.dueAt);
    for (const t of tasks) {
      const day = t.task.paused ? 'Paused' : dayLabel(t.task.dueAt, at);
      days.set(day, [...(days.get(day) ?? []), t]);
    }

    const liveTasks = new Set();
    [...days].forEach(([day, dayTasks], d) => {
      let group = dayNodes.get(day);
      if (!group) {
        group = el('div', 'timeline-day-group');
        const stack = el('ol', 'timeline-list timeline-stack');
        stack.setAttribute('aria-label', `Scheduled ${day}`);
        group.append(el('span', 'timeline-day', day), stack);
        dayNodes.set(day, group);
      }
      const stack = /** @type {HTMLElement} */ (group.lastElementChild);
      dayTasks.forEach(({ task, conversation }, i) => {
        liveTasks.add(task.id);
        let chip = futureNodes.get(task.id);
        if (!chip) futureNodes.set(task.id, (chip = newLabel('scheduled')));
        const due = task.paused ? 'paused' : dueLabel(task.dueAt, at);
        const said = `${task.notify ? ', notifies you' : ''}${task.every ? `, repeats every ${duration(task.every.ms)}` : ''}`;
        paint(chip, conversation, `is-future${task.missedAt === null ? '' : ' is-missed'}${task.error ? ' is-failed' : ''}`, task.missedAt === null ? due : `missed · ${due}`, said);
        drawMarks(/** @type {HTMLElement} */ (chip.querySelector('.timeline-marks')), task);
        chip.title = task.error ? `Last delivery failed: ${task.error}` : task.prompt;
        shown.set(chip, { conversation, task, report: null });
        if (stack.children[i] !== chip) stack.insertBefore(chip, stack.children[i] ?? null);
      });
      if (futureList.children[d] !== group) futureList.insertBefore(group, futureList.children[d] ?? null);
    });
    for (const [id, chip] of futureNodes) {
      if (liveTasks.has(id)) continue;
      chip.remove();
      futureNodes.delete(id);
    }
    for (const [day, group] of dayNodes) {
      if (days.has(day)) continue;
      group.remove();
      dayNodes.delete(day);
    }
    nothing.hidden = tasks.length > 0;
    return { scheduled: tasks.length, busiestDay: Math.max(0, ...[...days.values()].map((d) => d.length)) };
  }

  /** A scheduled prompt's marks: a bell if its run notifies, ↻ if it repeats. @param {HTMLElement} marks @param {ScheduledTask} task */
  function drawMarks(marks, task) {
    const key = `${task.notify}${task.every !== null}`;
    if (marks.dataset.key === key) return;
    marks.dataset.key = key;
    marks.replaceChildren(...(task.notify ? [bellIcon()] : []), ...(task.every ? ['↻'] : []));
  }

  /**
   * The problems agents reported, the oldest first, beside those asking their user something.
   * Returns how many there are.
   * @param {Listed[]} conversations @param {number} at
   */
  function drawReports(conversations, at) {
    const reports = daemon.problems().flatMap((report) => {
      const conversation = conversations.find((c) => ompIdOf(c) === report.ompId);
      return conversation ? [{ report, conversation }] : [];
    });
    const live = new Set();
    reports.forEach(({ report, conversation }, i) => {
      live.add(report.id);
      let chip = reportNodes.get(report.id);
      if (!chip) reportNodes.set(report.id, (chip = newLabel('report')));
      paint(chip, conversation, 'is-report', ago(Math.max(0, at - report.createdAt)));
      put(/** @type {HTMLElement} */ (chip.querySelector('.timeline-report-text')), 'textContent', report.text);
      put(chip, 'title', report.text);
      shown.set(chip, { conversation, task: null, report });
      if (reportStack.children[i] !== chip) reportStack.insertBefore(chip, reportStack.children[i] ?? null);
    });
    for (const [id, chip] of reportNodes) {
      if (live.has(id)) continue;
      chip.remove();
      reportNodes.delete(id);
    }
    return reports.length;
  }

  /**
   * Fits the labels to the window: as many rows as it is tall enough for, up to the `tallest`
   * stack, their middle at the window's. Those at work go side by side while the left side keeps
   * within its share of the width; past it they stack down the fewest rows that bring it back
   * within, more than the window holds if it takes that (the lowest are then cut off). Under
   * each conversation at work with none below it, as many of its subagents as there is room for,
   * the last row saying how many more there are when not all fit.
   * @param {number} tallest
   */
  function layout(tallest) {
    const style = getComputedStyle(root);
    const row = parseFloat(style.getPropertyValue('--timeline-chip-h')) || 22;
    const gap = parseFloat(style.getPropertyValue('--timeline-row-gap')) || 0;
    const height = track.clientHeight;
    const fit = Math.max(1, Math.floor((height - 2 * EDGE_PX + gap) / (row + gap)));
    const bottom = track.getBoundingClientRect().bottom - EDGE_PX;
    const entries = [...workingList.children];
    // Every draw starts side by side again, so they unstack as soon as there is room. Each row
    // more is laid out and measured: which subagents are listed changes how wide a column is.
    for (let stacked = 1; ; stacked += 1) {
      const rows = Math.min(fit, Math.max(1, tallest, stacked));
      const block = rows * (row + gap) - gap;
      root.style.setProperty('--timeline-rows', String(rows));
      root.style.setProperty('--timeline-working-rows', String(stacked));
      root.style.setProperty('--timeline-top', `${Math.max(EDGE_PX, Math.floor((height - block) / 2))}px`);
      entries.forEach((entry, i) => {
        const list = /** @type {HTMLElement} */ (entry.lastElementChild);
        const items = /** @type {HTMLElement[]} */ ([...list.children]);
        const more = items.pop();
        if (!more) return;
        // Only the lowest of a column has room under it: the others have the next label there.
        const lowest = (i + 1) % stacked === 0 || i === entries.length - 1;
        const top = /** @type {HTMLElement} */ (entry.firstElementChild).getBoundingClientRect().bottom + gap;
        const room = lowest ? Math.max(0, Math.floor((bottom - top + gap) / (row + gap))) : 0;
        const listed = items.length <= room ? items.length : Math.max(0, room - 1);
        items.forEach((item, n) => put(item, 'hidden', n >= listed));
        put(more, 'hidden', listed === items.length || room === 0);
        put(more, 'textContent', `+${items.length - listed} more`);
      });
      if (stacked >= entries.length || active.scrollWidth <= active.clientWidth) break;
    }
  }

  function draw() {
    const at = Date.now();
    const conversations = listed();
    shown = new Map();
    const { working, asking, unread } = drawConversations(conversations, at);
    const reported = drawReports(conversations, at);
    activeList.classList.toggle('is-empty', working + asking + unread + reported === 0);
    const { scheduled, busiestDay } = drawFuture(conversations, at);
    drawOutline(); // the label pointed at may be gone
    layout(Math.max(unread, asking, reported, busiestDay));
    if (followNow) active.scrollLeft = active.scrollWidth;
    status.textContent = actionError ?? error ?? '';
    const counts = [
      [working, 'working'],
      [asking, 'need you'],
      [reported, 'reported'],
      [unread, 'unread'],
      [scheduled, 'scheduled'],
    ].filter(([n]) => n);
    ctx.setLabel(counts.length ? counts.map(([n, what]) => `${n} ${what}`).join(' · ') : null);
    if (editor.editing && !daemon.schedule().some((t) => t.id === editor.editing)) editor.close();
  }

  // ── labels: pointing, dragging, clicking ──
  /** @param {EventTarget | null} target */
  const chipAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target)?.closest?.('.timeline-chip'));
  /** @param {EventTarget | null} target */
  const isDismiss = (target) => Boolean(/** @type {Element} */ (target)?.closest?.('.timeline-dismiss'));

  // Pointing at a label outlines the agent windows on this screen that show its conversation.
  /** Where conversations are shown on this screen. */
  let links = sessionLinks(ctx.screen.get());
  /** The labels pointed at: under the pointer, and holding keyboard focus. @type {{ hovered: HTMLElement | null, focused: HTMLElement | null }} */
  const pointing = { hovered: null, focused: null };
  /** Outlines the windows showing the pointed label's conversation: none once the label is gone. */
  function drawOutline() {
    const chip = pointing.hovered ?? pointing.focused;
    const key = chip && shown.get(chip)?.conversation.key;
    ctx.outline(key ? (links.windows.get(key) ?? []) : []);
  }
  const offScreen = ctx.screen.subscribe((screen) => {
    links = sessionLinks(screen);
    drawOutline();
  });
  root.addEventListener('pointerover', (event) => {
    const chip = chipAt(event.target);
    if (chip === pointing.hovered) return;
    pointing.hovered = chip;
    drawOutline();
  });
  root.addEventListener('pointerleave', () => {
    pointing.hovered = null;
    drawOutline();
  });
  // Only keyboard focus points: a click focuses its label too, and that focus would otherwise
  // keep its windows outlined after the pointer has moved on.
  root.addEventListener('focusin', (event) => {
    const target = /** @type {Element} */ (event.target);
    pointing.focused = target.matches(':focus-visible') ? chipAt(target) : null;
    drawOutline();
  });
  root.addEventListener('focusout', (event) => {
    if (root.contains(/** @type {Node | null} */ (event.relatedTarget))) return; // focusin follows
    pointing.focused = null;
    drawOutline();
  });

  active.addEventListener('scroll', () => {
    followNow = active.scrollLeft + active.clientWidth >= active.scrollWidth - 4;
  });
  // Focus on a label cut off below the window's edge scrolls it into view: back once it leaves,
  // as nothing else scrolls this way.
  active.addEventListener('focusout', () => {
    active.scrollTop = 0;
  });
  // A mouse wheel scrolls along either side.
  for (const side of [active, future]) {
    side.addEventListener(
      'wheel',
      (event) => {
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        side.scrollLeft += event.deltaY;
        event.preventDefault();
      },
      { passive: false },
    );
  }

  /** Shows the conversation as a Sessions row does (a new tab, or the window showing it). @param {Listed} c */
  function show(c) {
    const params = showConversation({ file: c.file, meta: c.meta, cwd: c.cwd, name: nameOf(c) });
    ctx.showInTab('omp', params, conversationMatch(params));
  }

  /** @param {Listed} c */
  function read(c) {
    const id = ompIdOf(c);
    const since = daemon.unreadSince(id);
    if (id !== null && since !== null) daemon.markRead(id, since).catch(() => {});
  }

  /** Archives the conversation, as the Sessions window's Archive does. @param {Listed} c */
  async function archive(c) {
    actionError = null;
    try {
      if (isEmpty(c)) {
        // A new session nothing was sent to has no journal: archiving it ends it, once it is idle.
        if (stateOf(c) !== 'idle') throw new Error('it is still starting or working; archive it once it is done');
        await daemon.end(/** @type {NonNullable<Listed['meta']>} */ (c.meta).id);
      } else {
        await daemon.archivePastSession(c.file);
      }
    } catch (err) {
      actionError = `Could not archive “${nameOf(c)}”: ${errorMessage(err)}`;
    }
    await load();
  }

  /** @param {ScheduledTask} task */
  async function unschedule(task) {
    actionError = null;
    try {
      await daemon.unschedule(task.id);
    } catch (err) {
      actionError = `Could not delete the scheduled prompt: ${errorMessage(err)}`;
    }
    draw();
  }

  /** @param {ProblemReport} report */
  async function dismissReport(report) {
    actionError = null;
    try {
      await daemon.dismissProblem(report.id);
    } catch (err) {
      actionError = `Could not dismiss the report: ${errorMessage(err)}`;
    }
    draw();
  }

  /**
   * A press on a label, until it is released: past `DRAG_PX`, a drag, its ghost following the
   * pointer. Out of the window the ghost says what dropping does: "Delete Task" for a prompt,
   * "Dismiss Report" for a report, "Archive Session" for a conversation. Dropped inside, nothing changes; Esc ends any drag with
   * nothing done.
   * @param {HTMLElement} chip @param {Shown} what @param {PointerEvent} event
   */
  function startDrag(chip, { conversation, task, report }, event) {
    const pane = body.parentElement ?? body;
    const { pointerId, clientX: originX, clientY: originY } = event;
    /** @type {HTMLElement | null} */
    let ghost = null;
    let outside = false;

    /** @param {number} x @param {number} y */
    function follow(x, y) {
      if (!ghost) return;
      const box = pane.getBoundingClientRect();
      outside = x < box.left || x > box.right || y < box.top || y > box.bottom;
      ghost.classList.toggle('is-removing', outside);
      ghost.textContent = outside ? (task ? 'Delete Task' : report ? 'Dismiss Report' : 'Archive Session') : nameOf(conversation);
      ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }

    /** @param {PointerEvent} e */
    function onMove(e) {
      if (e.pointerId !== pointerId) return;
      if (!ghost) {
        if (Math.hypot(e.clientX - originX, e.clientY - originY) < DRAG_PX) return;
        ghost = el('div', 'drag-ghost timeline-ghost');
        document.body.append(ghost);
        document.body.classList.add('is-dragging');
        chip.classList.add('is-drag-source');
      }
      e.preventDefault();
      follow(e.clientX, e.clientY);
    }
    /** @param {PointerEvent} e */
    function onUp(e) {
      if (e.pointerId !== pointerId) return;
      // The release that ends a drag is no click: it would show the conversation or edit the prompt.
      if (ghost) swallowReleaseClick();
      follow(e.clientX, e.clientY);
      end(true);
    }
    /** @param {PointerEvent} e */
    function onCancel(e) {
      if (e.pointerId === pointerId) end(false);
    }
    /** @param {KeyboardEvent} e */
    function onKey(e) {
      if (e.key !== 'Escape' || !ghost) return;
      e.stopPropagation();
      e.preventDefault();
      end(false);
      // The pointer is still down: its release ends the gesture Esc cancelled.
      window.addEventListener('pointerup', swallowReleaseClick, { once: true });
    }

    /** @param {boolean} commit */
    function end(commit) {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      drag = null;
      if (!ghost) return;
      ghost.remove();
      document.body.classList.remove('is-dragging');
      chip.classList.remove('is-drag-source');
      if (commit && outside) void (task ? unschedule(task) : report ? dismissReport(report) : archive(conversation));
    }

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    return { cancel: () => end(false) };
  }

  root.addEventListener('pointerdown', (event) => {
    const chip = chipAt(event.target);
    const what = chip && shown.get(chip);
    if (event.button !== 0 || !what || drag || isDismiss(event.target)) return;
    drag = startDrag(chip, what, event);
  });
  /** @param {HTMLElement} chip */
  function activate(chip) {
    const what = shown.get(chip);
    if (!what) return;
    if (what.task) editor.open(what.task, chip);
    else show(what.conversation);
  }
  root.addEventListener('click', (event) => {
    const chip = chipAt(event.target);
    if (!chip) return;
    if (!isDismiss(event.target)) return activate(chip);
    const what = shown.get(chip);
    if (what?.report) void dismissReport(what.report);
    else if (what) read(what.conversation);
  });
  root.addEventListener('keydown', (event) => {
    const chip = /** @type {HTMLElement} */ (event.target);
    if (!chip.classList?.contains('timeline-chip')) return;
    const what = shown.get(chip);
    if ((event.key === 'Delete' || event.key === 'Backspace') && what?.report) {
      event.preventDefault();
      void dismissReport(what.report);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && what && !what.task && isUnread(what.conversation)) {
      event.preventDefault();
      read(what.conversation);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate(chip);
    }
  });

  /**
   * The editor of a scheduled prompt, opened in place under its label: its prompt, when it runs
   * and whether its run notifies its user. Saved, it is no longer marked missed or failed: its
   * user has looked at it.
   */
  function createEditor() {
    const form = el('div', 'timeline-editor');
    form.popover = 'manual';
    form.setAttribute('role', 'dialog');
    form.setAttribute('aria-label', 'Edit scheduled prompt');
    const prompt = el('textarea', 'timeline-editor-prompt');
    prompt.rows = 5;
    prompt.setAttribute('aria-label', 'Prompt');
    const when = el('input', 'timeline-editor-when');
    when.type = 'datetime-local';
    when.setAttribute('aria-label', 'Runs at');
    const notify = el('input');
    notify.type = 'checkbox';
    const notifyLabel = el('label', 'timeline-editor-notify');
    notifyLabel.append(notify, 'Notify me');
    const paused = el('p', 'omp-muted', 'Paused after restore. Choose a new time and save to resume.');
    const problem = el('p', 'timeline-editor-error');
    const cancel = button('timeline-editor-cancel', 'Cancel');
    const save = button('timeline-editor-save', 'Save');
    const actions = el('div', 'timeline-editor-actions');
    actions.append(when, notifyLabel, cancel, save);
    form.append(paused, prompt, actions, problem);

    /** The time the field showed when it opened: unchanged, the prompt keeps its exact time. */
    let opened = '';
    /** @type {HTMLElement | null} */
    let from = null;
    const state = {
      el: form,
      /** The scheduled prompt being edited. @type {string | null} */
      editing: /** @type {string | null} */ (null),
      /** @param {ScheduledTask} task @param {HTMLElement} chip */
      open(task, chip) {
        state.editing = task.id;
        from = chip;
        prompt.value = task.prompt;
        paused.hidden = !task.paused;
        when.value = opened = toLocalInput(task.dueAt);
        notify.checked = task.notify;
        problem.textContent = '';
        save.disabled = false;
        const box = chip.getBoundingClientRect();
        form.style.left = `${Math.max(8, Math.min(box.left, innerWidth - 368))}px`;
        form.style.top = `${box.bottom + 6}px`;
        if (!form.matches(':popover-open')) form.showPopover();
        // Room below the label, else above it.
        const height = form.offsetHeight;
        if (box.bottom + 6 + height > innerHeight) form.style.top = `${Math.max(8, box.top - 6 - height)}px`;
        prompt.focus();
      },
      close() {
        state.editing = null;
        if (form.matches(':popover-open')) form.hidePopover();
        if (from?.isConnected) from.focus();
        from = null;
      },
    };

    async function commit() {
      const id = state.editing;
      if (!id) return;
      /** @type {{ prompt: string, notify: boolean, dueAt?: number }} */
      const patch = { prompt: prompt.value, notify: notify.checked };
      if (when.value !== opened) {
        const at = new Date(when.value).getTime();
        if (!Number.isFinite(at)) {
          problem.textContent = 'Pick a date and time.';
          return;
        }
        patch.dueAt = at;
      }
      save.disabled = true;
      try {
        await daemon.editScheduled(id, patch);
        state.close();
      } catch (err) {
        problem.textContent = `Not saved: ${errorMessage(err)}`;
        save.disabled = false;
      }
    }
    save.addEventListener('click', () => void commit());
    cancel.addEventListener('click', () => state.close());
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        state.close();
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void commit();
      }
    });
    return state;
  }

  const offSchedule = daemon.onSchedule(scheduleDraw);
  const offProblems = daemon.onProblems(scheduleDraw);
  const offSessions = daemon.onSessions(scheduleDraw);
  const offActivity = daemon.onActivity(scheduleDraw);
  const offUnread = daemon.onUnread(scheduleDraw);
  const offHistory = daemon.onHistory(() => void load());
  const offStatus = daemon.onStatus((s) => {
    if (s === 'open') void load();
  });
  const clock = setInterval(scheduleDraw, CLOCK_MS);
  // Taller or shorter, the window holds more rows of labels, or fewer, and room for subagents.
  const resized = new ResizeObserver(scheduleDraw);
  resized.observe(track);

  draw();
  void load();

  return {
    destroy() {
      requestSeq++; // drop any answer still on its way
      offSchedule();
      offProblems();
      offSessions();
      offActivity();
      offUnread();
      offHistory();
      offStatus();
      offScreen();
      clearInterval(clock);
      resized.disconnect();
      cancelAnimationFrame(frame);
      drag?.cancel();
      editor.close();
      root.remove();
    },
  };
}
