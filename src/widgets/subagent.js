/**
 * A subagent at work, followed live from its journal (daemon/subagents.js), read only: the
 * assignment its parent gave it and what agents wrote to it since, each as a prompt from that
 * agent (`Main → Reviewer`); each step it takes, folded as an agent window folds work; and each
 * answer it handed back (`Reviewer → Main`). Its head says how it stands: running, done, or
 * stopped (its conversation's omp went first), which kind of agent it is, its model, how long it
 * has run, its tool calls, tokens and cost. While it runs, a Running line lists the shells and
 * subagents it runs itself; a subagent's chip opens that one as a tab here, as the agent window's
 * chips open its own (omp/subagents.js).
 *
 * Opened from a subagent's chip in an agent window's Running line (a click shows it as a tab of
 * that window, a drag places it). It reads the journal again each time the daemon says it
 * changed, only the messages it has not read yet (omp's journal holds a message once it is
 * whole, so a reply shows as it ends, not as it streams).
 *
 * Params (persisted with the layout): `file`, the subagent's journal.
 */
import { button, el, setText } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { orbit } from '../ui/orbit.js';
import { DaemonError, getDaemon } from '../daemon/client.js';
import { appendMessages, createTranscript, startTool } from '../omp/transcript.js';
import { renderItem, renderWork } from '../omp/items-view.js';
import { compactWork, isResponse } from '../omp/visibility.js';
import { elapsed, runningWork } from '../omp/running-work.js';
import { asSent, childId, linkSubagent, parentOf, subagentId, subagentJournal } from '../omp/subagents.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SubagentState, SubagentView } from '../../daemon/wire.js' */
/** @import { Item, Transcript } from '../omp/transcript.js' */
/** @import { WorkItem } from '../omp/visibility.js' */

/** How near its foot the transcript must be scrolled for new work to keep it there, in px. */
const BOTTOM_SLACK_PX = 48;

/** What each status shows as: stopped, it never ended, but nothing runs it any more (its conversation's omp went first). @type {Readonly<Record<SubagentState['status'], string>>} */
const STATUS = { running: 'Running', done: 'Done', stopped: 'Stopped · its session ended' };

export default {
  type: 'subagent',
  title: 'Subagent',
  glyph: '↳',
  description: 'A subagent at work, live: what it was asked, each step it takes and what it answers. Opened from its chip in an agent window',
  newParams: () => ({ file: null }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createSubagentWindow(body, ctx, getDaemon());
  },
};

/** A count, short: `950`, `12.3k`, `1.2M`. @param {number} n */
const short = (n) => (n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createSubagentWindow(body, ctx, daemon) {
  const fileOf = () => (typeof ctx.params.file === 'string' && ctx.params.file ? ctx.params.file : null);

  const root = el('div', 'omp subagent');
  const session = el('div', 'omp-session');
  const head = el('div', 'omp-toolbar subagent-head');
  const statusEl = el('span', 'subagent-status');
  const agentEl = el('span', 'subagent-agent');
  const modelEl = el('span', 'omp-meter');
  const timeEl = el('span', 'omp-meter subagent-time');
  const toolsEl = el('span', 'omp-meter');
  const tokensEl = el('span', 'omp-meter');
  const costEl = el('span', 'omp-meter');
  head.append(statusEl, agentEl, modelEl, timeEl, toolsEl, tokensEl, costEl);
  const transcript = el('div', 'omp-transcript');
  transcript.setAttribute('role', 'log');
  transcript.setAttribute('aria-live', 'polite');
  const working = el('div', 'omp-working', 'Working…');
  const running = el('div', 'omp-running');
  running.hidden = true;
  session.append(head, transcript, running);
  root.append(session);
  body.append(root);

  /** The journal shown, and what was read of it. */
  let shown = /** @type {string | null} */ (null);
  /** @type {Transcript} */
  let state = createTranscript();
  /** How many of its messages were read. */
  let have = 0;
  /** Who sent each prompt another agent sent it, by its item's key (`asSent`). @type {Map<string, string>} */
  let senders = new Map();
  /** @type {SubagentState | null} */
  let info = null;
  /** @type {string | null} */
  let model = null;
  /** Its journal is not there (yet): omp writes it as the subagent starts. */
  let missing = false;
  let error = '';
  /** A read under way, and whether news came meanwhile (read again after it). */
  let reading = false;
  let again = false;
  let destroyed = false;
  let stopWatching = () => {};

  /** @type {Map<string, { rev: string, node: HTMLElement }>} */
  const drawn = new Map();
  /** The parts of items opened by the reader, kept open as they are drawn again. @type {Set<string>} */
  const openDetails = new Set();
  let runningKey = '';
  // Follow new work only while the reader is at the foot; scrolling up stops it.
  let stickToBottom = true;
  transcript.addEventListener('scroll', () => {
    stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < BOTTOM_SLACK_PX;
  });

  let frame = 0;
  const schedule = () => {
    if (destroyed || !ctx.shown) return; // drawn as it is shown again
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };
  // How long it has run, and its subagents and shells, tick on while it runs.
  const tick = setInterval(() => {
    if (info?.status === 'running' && ctx.shown) {
      drawHead();
      tickRunning();
    }
  }, 1000);

  /** Starts over on journal `file` (none: nothing to show). @param {string | null} file */
  function show(file) {
    stopWatching();
    shown = file;
    state = createTranscript();
    have = 0;
    senders = new Map();
    info = null;
    model = null;
    missing = false;
    error = '';
    again = false;
    runningKey = '';
    stickToBottom = true;
    for (const entry of drawn.values()) entry.node.remove();
    drawn.clear();
    openDetails.clear();
    ctx.setLabel(file ? subagentId(file) : null);
    // Read now, so a journal that cannot be read says why; then each time the daemon says it
    // changed (and once as watching starts, which finds nothing new to read).
    stopWatching = file ? daemon.watchSubagent(file, read) : () => {};
    read();
    schedule();
  }

  /** Reads what is new in the journal, one read at a time. */
  function read() {
    const file = shown;
    if (!file || destroyed) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    daemon
      .subagent(file, have)
      .then((view) => {
        if (file !== shown) return;
        // Fewer messages than were read: the journal is not the one read (rewritten): start over.
        if (view.count < have) {
          show(file);
          return;
        }
        take(view);
      })
      .catch((err) => {
        if (file !== shown) return;
        if (err instanceof DaemonError && err.status === 404) missing = true;
        else error = errorMessage(err);
      })
      .finally(() => {
        reading = false;
        if (again && file === shown) {
          again = false;
          read();
        }
        schedule();
      });
  }

  /** @param {SubagentView} view */
  function take(view) {
    missing = false;
    error = '';
    const parent = parentOf(view.subagent.id);
    const messages = view.conversation.messages.map((m, i) => {
      const { message, from } = asSent(m, parent);
      if (from) senders.set(`seed:${view.from + i}`, from);
      return message;
    });
    appendMessages(state, messages, view.from);
    have = view.count;
    info = view.subagent;
    model = view.conversation.model;
    // What it runs is followed while it runs; once it is not, nothing of it is.
    state.streaming = info.status === 'running';
    if (!state.streaming) state.jobs.clear();
    for (const start of info.running) startTool(state, start);
  }

  function draw() {
    drawHead();
    drawTranscript();
    drawRunning();
  }

  function drawHead() {
    head.hidden = !info;
    if (!info) return;
    statusEl.className = `subagent-status is-${info.status}`;
    setText(statusEl, STATUS[info.status]);
    setText(agentEl, info.agent ?? '');
    setText(modelEl, model ? model.slice(model.indexOf('/') + 1) : '');
    setText(timeEl, info.startedAt === null ? '' : elapsed((info.endedAt ?? Date.now()) - info.startedAt));
    setText(toolsEl, `${info.tools} tool call${info.tools === 1 ? '' : 's'}`);
    setText(tokensEl, info.tokens ? `${short(info.tokens)} tokens` : '');
    setText(costEl, info.cost > 0 ? `$${info.cost < 1 ? info.cost.toFixed(3) : info.cost.toFixed(2)}` : '');
  }

  /** What the window says while there is no conversation to show. */
  function emptyText() {
    if (!shown) return 'Shows a subagent at work: click a subagent’s chip under an agent’s conversation.';
    if (error) return `Could not read ${subagentId(shown)}: ${error}`;
    if (missing) return `Waiting for ${subagentId(shown)} to start…`;
    return info ? '' : 'Reading…';
  }

  function drawTranscript() {
    const empty = emptyText();
    if (empty || !shown) {
      for (const entry of drawn.values()) entry.node.remove();
      drawn.clear();
      working.remove();
      const note = el('p', 'omp-muted subagent-empty', empty);
      transcript.replaceChildren(note);
      return;
    }
    transcript.querySelector(':scope > .subagent-empty')?.remove();
    const self = subagentId(shown);
    const parent = parentOf(self);
    const folded = compactWork(state.items);
    const last = folded.at(-1);
    const liveWork = state.streaming && last?.kind === 'work' ? last.key : null;
    const itemCtx = {
      tools: state.tools,
      open: openDetails,
      sender: (/** @type {Item} */ item) => `${senders.get(item.key) ?? parent} → ${self}`,
    };
    /** @type {Array<{ key: string, rev: string, render: () => HTMLElement }>} */
    const entries = folded.map((/** @type {Item | WorkItem} */ item) => {
      if (item.kind === 'work') return { key: item.key, rev: item.key === liveWork ? `${item.rev}:live` : item.rev, render: () => renderWork(item, itemCtx, item.key === liveWork) };
      // Each answer it ends a run with is what its parent gets back.
      if (item.kind === 'assistant' && isResponse(item)) {
        return {
          key: item.key,
          rev: String(item.rev),
          render: () => {
            const node = renderItem(item, itemCtx);
            node.prepend(el('div', 'omp-role', `${self} → ${parent}`));
            return node;
          },
        };
      }
      return { key: item.key, rev: String(item.rev), render: () => renderItem(item, itemCtx) };
    });
    // Each before the next, from the newest: only what changed is built again.
    const live = new Set();
    /** @type {Element | null} */
    let next = null;
    for (let i = entries.length - 1; i >= 0; i--) {
      const { key, rev, render } = entries[i];
      let entry = drawn.get(key);
      if (!entry || entry.rev !== rev) {
        const fresh = render();
        entry?.node.replaceWith(fresh);
        entry = { rev, node: fresh };
        drawn.set(key, entry);
      }
      live.add(key);
      if (entry.node.parentNode !== transcript || entry.node.nextSibling !== next) transcript.insertBefore(entry.node, next);
      next = entry.node;
    }
    for (const [key, entry] of drawn) {
      if (live.has(key)) continue;
      entry.node.remove();
      drawn.delete(key);
    }
    // Given its work and not yet at it, or between steps: it is working.
    if (state.streaming && (!last || last.kind === 'user')) transcript.append(working);
    else working.remove();
    transcript.classList.toggle('is-streaming', state.streaming);
    if (stickToBottom) transcript.scrollTop = transcript.scrollHeight;
  }

  /** The shells and subagents it runs now; a subagent's chip shows that one (omp/subagents.js). */
  function drawRunning() {
    const work = shown ? runningWork(state) : [];
    const key = JSON.stringify([work, shown]);
    if (key === runningKey) return;
    runningKey = key;
    const self = shown ? subagentId(shown) : null;
    running.replaceChildren(
      ...work.map((w) => {
        const cls = `omp-chip is-running${w.background ? ' is-background' : ''}`;
        const c = w.agent && shown ? button(`${cls} is-link`) : el('span', cls);
        if (w.agent && shown) linkSubagent(c, ctx, subagentJournal(shown, childId(self, w.agent)));
        const time = el('span', 'omp-chip-time');
        if (w.startedAt !== null) time.dataset.since = String(w.startedAt);
        c.append(el('span', 'omp-chip-kind', w.kind), el('span', 'omp-chip-text', w.label), time, orbit());
        return c;
      }),
    );
    running.hidden = work.length === 0;
    tickRunning();
  }

  function tickRunning() {
    for (const time of running.querySelectorAll('.omp-chip-time')) {
      const since = Number(/** @type {HTMLElement} */ (time).dataset.since);
      time.textContent = since ? elapsed(Date.now() - since) : '';
    }
  }

  show(fileOf());

  return {
    paramsChanged() {
      if (fileOf() !== shown) show(fileOf());
    },
    shownChanged: schedule,
    destroy() {
      destroyed = true;
      cancelAnimationFrame(frame);
      clearInterval(tick);
      stopWatching();
    },
  };
}
