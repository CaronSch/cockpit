/** A timeline of the agents, split by a line at now. */
import { button, el, iconButton } from '../ui/dom.js';
import { crossIcon } from '../ui/icons.js';
import { swallowReleaseClick } from '../interaction/drag-controller.js';
import { errorMessage } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { withMentions } from '../omp/file-suggest.js';
import { resolveDir } from '../omp/file-mention.js';
import { sortSessions } from '../sessions/order.js';
import { conversationMatch, conversationOf, listConversations, listedName, runningState, showConversation } from '../sessions/running.js';
import { sessionLinks } from '../sessions/links.js';
import { ago, dayLabel, dueLabel, duration, toLocalInput } from '../timeline/time.js';
import { elapsed } from '../omp/running-work.js';
import { bellIcon, timelineIcon } from '../ui/icons.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { PastSession, ProblemReport, ScheduledTask } from '../../daemon/wire.js' */
/** @import { Listed } from '../sessions/running.js' */

const CLOCK_MS = 30_000;
const DRAG_PX = 4;
const EDGE_PX = 8;
const MINUTE_MS = 60_000;
const UNREAD_SHOWN_MS = 7 * 24 * 60 * MINUTE_MS;

export default {
  type: 'timeline',
  title: 'Timeline',
  icon: timelineIcon,
  description: 'News, agents at work, problems',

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
  const editor = createEditor();
  root.append(track, status, editor.el);
  body.append(root);
  const scope = button('btn btn-quiet', 'This workspace', () => ctx.setParams({ workspaceOnly: ctx.params.workspaceOnly !== true }));
  ctx.headActions.append(scope);
  /** Off where there is no workspace: the phone, or a browser not signed in. */
  const workspaceOnly = () => ctx.workspace !== null && ctx.params.workspaceOnly === true;

  /** @type {PastSession[]} */
  let sessions = [];
  /** @type {string | null} */
  let error = null;
  /** @type {string | null} */
  let actionError = null;
  let requestSeq = 0;
  /** @type {Map<string, HTMLElement>} */
  const conversationNodes = new Map();
  /** @type {Map<string, HTMLElement>} */
  const futureNodes = new Map();
  /** @type {Map<string, HTMLElement>} */
  const reportNodes = new Map();
  /** @type {Map<string, HTMLElement>} */
  const dayNodes = new Map();
  /** @typedef {{ conversation: Listed, task: ScheduledTask | null, report: ProblemReport | null }} Shown */
  /** @type {Map<HTMLElement, Shown>} */
  let shown = new Map();
  let followNow = true;
  /** @type {{ cancel: () => void } | null} */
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

  function listed() {
    const all = listConversations(sessions, daemon.sessions(), { directory: null });
    if (!workspaceOnly()) return sortSessions(all, 'active', 'asc');
    const origins = daemon.origins();
    // Open in a window here counts too: resuming a conversation never moves it to this workspace.
    const here = all.filter((c) => {
      const id = ompIdOf(c);
      return (id !== null && origins[id] === ctx.workspace) || links.windows.has(c.key);
    });
    return sortSessions(here, 'active', 'asc');
  }

  /** @param {Listed} c */
  const nameOf = (c) => listedName(c, c.meta && daemon.activity(c.meta.id));
  /** @param {Listed} c */
  const ompIdOf = (c) => c.meta?.ompId ?? (c.id || null);
  /** @param {Listed} c */
  const unreadSince = (c) => daemon.unreadSince(ompIdOf(c));
  /** @param {Listed} c */
  const isUnread = (c) => unreadSince(c) !== null;
  /** @param {Listed} c */
  const stateOf = (c) => (c.meta ? runningState(daemon.activity(c.meta.id), c.meta, isUnread(c)) : null);
  /** @param {Listed} c */
  const isEmpty = (c) => c.meta !== null && !sessions.some((s) => s.file === c.file);
  /** @param {Listed} c */
  const workOf = (c) => (c.meta ? (daemon.activity(c.meta.id)?.work ?? 0) : 0);
  /** @param {Listed} c */
  const subagentsOf = (c) => (c.meta && daemon.activity(c.meta.id)?.subagents) || [];
  /** @param {Listed} c */
  const isAsking = (c) => stateOf(c) === 'asking';
  /** @param {Listed} c */
  const isBusy = (c) => {
    const state = stateOf(c);
    return state === 'starting' || state === 'working' || state === 'asking' || workOf(c) > 0;
  };

  /** @param {'conversation' | 'scheduled' | 'report'} kind */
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
      const dismiss = iconButton(crossIcon(), what);
      dismiss.classList.add('timeline-dismiss');
      dismiss.tabIndex = -1;
      chip.append(dismiss);
    }
    return chip;
  }

  function newEntry() {
    const entry = el('li', 'timeline-entry');
    const subagents = el('ul', 'timeline-list timeline-subagents');
    subagents.setAttribute('aria-label', 'Subagents running');
    entry.append(newLabel('conversation'), subagents);
    return entry;
  }

  /** @template {object} T @param {T} node @param {keyof T} prop @param {unknown} value */
  const put = (node, prop, value) => {
    if (node[prop] !== value) node[prop] = /** @type {any} */ (value);
  };

  /**
   * @param {HTMLElement} chip
   * @param {Listed} c
   * @param {string} classes
   * @param {string} note
   * @param {string} [said]
   */
  function paint(chip, c, classes, note, said = '') {
    const state = stateOf(c);
    const name = nameOf(c);
    const dragged = chip.classList.contains('is-drag-source') ? ' is-drag-source' : '';
    put(chip, 'className', `timeline-chip ${classes}${state ? ` is-${state}` : ''}${isUnread(c) ? ' is-unread' : ''}${dragged}`);
    if (chip.getAttribute('aria-label') !== name + said) chip.setAttribute('aria-label', name + said);
    put(/** @type {HTMLElement} */ (chip.querySelector('.timeline-name')), 'textContent', name);
    put(/** @type {HTMLElement} */ (chip.querySelector('.timeline-note')), 'textContent', note);
  }

  /** @param {Listed[]} conversations @param {number} at */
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
    /** @param {HTMLElement} list @param {Listed[]} cs */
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

  /** @param {HTMLElement} list @param {ReturnType<typeof subagentsOf>} subagents @param {number} at */
  function drawSubagents(list, subagents, at) {
    const key = subagents.map((s) => `${s.key}\n${s.label}`).join('\n');
    if (list.dataset.key !== key) {
      list.dataset.key = key;
      list.replaceChildren(
        ...subagents.map((s) => {
          const item = el('li', 'timeline-subagent');
          item.append(el('span', 'timeline-dot'), el('span', 'timeline-subagent-name', s.label), el('span', 'timeline-subagent-time'));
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

  /** @param {Listed[]} conversations @param {number} at */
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

  /** @param {HTMLElement} marks @param {ScheduledTask} task */
  function drawMarks(marks, task) {
    const key = `${task.notify}${task.every !== null}`;
    if (marks.dataset.key === key) return;
    marks.dataset.key = key;
    marks.replaceChildren(...(task.notify ? [bellIcon()] : []), ...(task.every ? ['↻'] : []));
  }

  /** @param {Listed[]} conversations @param {number} at */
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

  /** @param {number} tallest */
  function layout(tallest) {
    const style = getComputedStyle(root);
    const row = parseFloat(style.getPropertyValue('--timeline-chip-h')) || 22;
    const gap = parseFloat(style.getPropertyValue('--timeline-row-gap')) || 0;
    const height = track.clientHeight;
    const fit = Math.max(1, Math.floor((height - 2 * EDGE_PX + gap) / (row + gap)));
    const bottom = track.getBoundingClientRect().bottom - EDGE_PX;
    const entries = [...workingList.children];
    for (let stacked = 1; ; stacked += 1) {
      const rows = Math.min(fit, Math.max(1, tallest, stacked));
      root.style.setProperty('--timeline-rows', String(rows));
      root.style.setProperty('--timeline-working-rows', String(stacked));
      entries.forEach((entry, i) => {
        const list = /** @type {HTMLElement} */ (entry.lastElementChild);
        const items = /** @type {HTMLElement[]} */ ([...list.children]);
        const more = items.pop();
        if (!more) return;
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
    drawOutline();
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
    scope.hidden = ctx.workspace === null;
    scope.setAttribute('aria-pressed', String(workspaceOnly()));
    if (editor.editing && !futureNodes.has(editor.editing)) editor.close();
  }

  /** @param {EventTarget | null} target */
  const chipAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target)?.closest?.('.timeline-chip'));
  /** @param {EventTarget | null} target */
  const isDismiss = (target) => Boolean(/** @type {Element} */ (target)?.closest?.('.timeline-dismiss'));

  let links = sessionLinks(ctx.screen.get());
  const windowsKey = () => [ctx.workspace, ...links.windows.keys()].join('\n');
  let drawnWindows = windowsKey();
  /** @type {{ hovered: HTMLElement | null, focused: HTMLElement | null }} */
  const pointing = { hovered: null, focused: null };
  function drawOutline() {
    const chip = pointing.hovered ?? pointing.focused;
    const key = chip && shown.get(chip)?.conversation.key;
    ctx.outline(key ? (links.windows.get(key) ?? []) : []);
  }
  const offScreen = ctx.screen.subscribe((screen) => {
    links = sessionLinks(screen);
    drawOutline();
    if (windowsKey() === drawnWindows) return;
    drawnWindows = windowsKey();
    if (workspaceOnly()) scheduleDraw();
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
  root.addEventListener('focusin', (event) => {
    const target = /** @type {Element} */ (event.target);
    pointing.focused = target.matches(':focus-visible') ? chipAt(target) : null;
    drawOutline();
  });
  root.addEventListener('focusout', (event) => {
    if (root.contains(/** @type {Node | null} */ (event.relatedTarget))) return;
    pointing.focused = null;
    drawOutline();
  });

  active.addEventListener('scroll', () => {
    followNow = active.scrollLeft + active.clientWidth >= active.scrollWidth - 4;
  });
  active.addEventListener('focusout', () => {
    active.scrollTop = 0;
  });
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

  /** @param {Listed} c */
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

  /** @param {Listed} c */
  async function archive(c) {
    actionError = null;
    try {
      if (isEmpty(c)) {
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

  /** @param {HTMLElement} chip @param {Shown} what @param {PointerEvent} event */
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

  function createEditor() {
    const form = el('div', 'timeline-editor');
    form.popover = 'manual';
    form.setAttribute('role', 'dialog');
    form.setAttribute('aria-label', 'Edit scheduled prompt');
    const prompt = el('textarea', 'field');
    prompt.rows = 5;
    prompt.setAttribute('aria-label', 'Prompt');
    const when = el('input', 'field timeline-editor-when');
    when.type = 'datetime-local';
    when.setAttribute('aria-label', 'Runs at');
    const notify = el('input', 'switch');
    notify.type = 'checkbox';
    const notifyLabel = el('label', 'timeline-editor-notify');
    notifyLabel.append(notify, 'Notify me');
    const paused = el('p', 'omp-muted', 'Paused after restore. Choose a new time and save to resume.');
    const problem = el('p', 'timeline-editor-error');
    const cancel = button('btn', 'Cancel');
    const save = button('btn btn-accent', 'Save');
    const actions = el('div', 'timeline-editor-actions');
    actions.append(when, notifyLabel, cancel, save);
    /** @type {string | null} */
    let cwd = null;
    form.append(paused, withMentions(prompt, (dir) => daemon.listFiles(resolveDir(cwd, dir))), actions, problem);

    let opened = '';
    /** @type {HTMLElement | null} */
    let from = null;
    const state = {
      el: form,
      /** @type {string | null} */
      editing: /** @type {string | null} */ (null),
      /** @param {ScheduledTask} task @param {HTMLElement} chip */
      open(task, chip) {
        state.editing = task.id;
        from = chip;
        prompt.value = task.prompt;
        cwd = task.target.cwd;
        paused.hidden = !task.paused;
        when.value = opened = toLocalInput(task.dueAt);
        notify.checked = task.notify;
        problem.textContent = '';
        save.disabled = false;
        const box = chip.getBoundingClientRect();
        form.style.left = `${Math.max(8, Math.min(box.left, innerWidth - 368))}px`;
        form.style.top = `${box.bottom + 6}px`;
        if (!form.matches(':popover-open')) form.showPopover();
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
  const offOrigins = daemon.onOrigins(scheduleDraw);
  const offHistory = daemon.onHistory(() => void load());
  const offStatus = daemon.onStatus((s) => {
    if (s === 'open') void load();
  });
  const clock = setInterval(scheduleDraw, CLOCK_MS);
  const resized = new ResizeObserver(scheduleDraw);
  resized.observe(track);

  draw();
  void load();

  return {
    paramsChanged: scheduleDraw,
    destroy() {
      requestSeq++;
      offSchedule();
      offProblems();
      offSessions();
      offActivity();
      offUnread();
      offOrigins();
      offHistory();
      offStatus();
      offScreen();
      clearInterval(clock);
      resized.disconnect();
      cancelAnimationFrame(frame);
      drag?.cancel();
      editor.close();
      root.remove();
      ctx.headActions.replaceChildren();
    },
  };
}
