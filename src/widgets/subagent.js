/**
 * A subagent at work, followed live from its journal (omp/subagent-follow.js), read only: the
 * assignment its parent gave it and what agents wrote to it since, each as a prompt from that
 * agent (`Main → Reviewer`); each step it takes, folded as an agent window folds work; and each
 * answer it handed back (`Reviewer → Main`). Its head says how it stands: running, done, or
 * stopped (its conversation's omp went first), which kind of agent it is, its model, how long it
 * has run, its tool calls, tokens and cost. While it runs, a Running line lists the shells and
 * subagents it runs itself; a chip opens that one as a tab here, as the agent window's chips
 * open its own (omp/running-chips.js).
 *
 * Opened from a subagent's chip in an agent window's Running line (a click shows it as a tab of
 * that window, a drag places it). A reply shows as it ends, not as it streams: omp's journal
 * holds a message once it is whole.
 *
 * Selected text offers Ask, as an agent window's does (omp/selection-popup.js): a side question
 * about what the subagent is doing, or why. No one can prompt a subagent, so its conversation's
 * agent answers (omp's `btw`, told which subagent the quote is from; woken if it sleeps), from
 * what it knows: the work it handed out and what came back. The answer shows in a box at the
 * window's foot and joins no conversation.
 *
 * Params (persisted with the layout): `file`, the subagent's journal.
 */
import { el, setText } from '../ui/dom.js';
import { shortCount } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { renderItem, renderWork } from '../omp/items-view.js';
import { compactWork, isResponse } from '../omp/visibility.js';
import { elapsed, runningWork } from '../omp/running-work.js';
import { runningChips, tickChips } from '../omp/running-chips.js';
import { childId, parentOf, subagentId, subagentJournal } from '../omp/subagents.js';
import { followSubagent } from '../omp/subagent-follow.js';
import { tallyCost } from '../omp/spend.js';
import { followConversation } from '../omp/conversation-follow.js';
import { attachSelectionPopup } from '../omp/selection-popup.js';
import { btwQuestions } from '../omp/side-questions.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SubagentState } from '../../daemon/wire.js' */
/** @import { Item } from '../omp/transcript.js' */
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
  // Where a question about its work is asked and answered: out of the transcript, which is drawn again as it works.
  const dock = el('div', 'omp-quote-dock');
  const running = el('div', 'omp-running');
  running.hidden = true;
  session.append(head, transcript, dock, running);
  root.append(session);
  body.append(root);

  let destroyed = false;
  let frame = 0;
  const schedule = () => {
    if (destroyed || !ctx.shown) return; // drawn as it is shown again
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };

  const sub = followSubagent(daemon, schedule);
  // Token prices looked up (daemon/model-rates.js): the cost of requests omp recorded at nothing.
  const offRates = daemon.onModelRates(schedule);
  // Its conversation, followed once something is asked: the answers come in its session's events.
  const conversation = followConversation(
    daemon,
    () => ({ sessionFile: sub.root(), session: null }),
    () => popup.refresh(),
  );
  const popup = attachSelectionPopup({
    host: session,
    transcript,
    dock,
    ask: btwQuestions({
      daemon,
      wake: conversation.wake,
      session: conversation.session,
      answers: (id) => conversation.transcript().sideAnswers.get(id),
      from: () => {
        const file = sub.file();
        return file ? `(The quote is from the work of subagent ${subagentId(file)}, which this conversation started; its journal is ${file}.)` : null;
      },
    }),
  });

  /** @type {Map<string, { rev: string, node: HTMLElement }>} */
  const drawn = new Map();
  /** The parts of items opened by the reader, kept open as they are drawn again. @type {Set<string>} */
  const openDetails = new Set();
  /** Which of the journal's transcripts was drawn (`restarts`): another one is drawn afresh. */
  let drawnRestarts = -1;
  let runningKey = '';
  // Follow new work only while the reader is at the foot; scrolling up stops it.
  let stickToBottom = true;
  transcript.addEventListener('scroll', () => {
    stickToBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < BOTTOM_SLACK_PX;
  });

  // How long it has run, and its subagents and shells, tick on while it runs.
  const tick = setInterval(() => {
    if (sub.info()?.status === 'running' && ctx.shown) {
      drawHead();
      tickChips(running);
    }
  }, 1000);

  /** Shows journal `file` (none: nothing to show), and nothing asked of the one shown before. @param {string | null} file */
  function show(file) {
    popup.close();
    conversation.reset();
    ctx.setLabel(file ? subagentId(file) : null);
    sub.show(file);
  }

  function draw() {
    if (sub.restarts() !== drawnRestarts) {
      drawnRestarts = sub.restarts();
      for (const entry of drawn.values()) entry.node.remove();
      drawn.clear();
      openDetails.clear();
      runningKey = '';
      stickToBottom = true;
    }
    drawHead();
    drawTranscript();
    drawRunning();
  }

  function drawHead() {
    const info = sub.info();
    const model = sub.model();
    head.hidden = !info;
    if (!info) return;
    statusEl.className = `subagent-status is-${info.status}`;
    setText(statusEl, STATUS[info.status]);
    setText(agentEl, info.agent ?? '');
    setText(modelEl, model ? model.slice(model.indexOf('/') + 1) : '');
    setText(timeEl, info.startedAt === null ? '' : elapsed((info.endedAt ?? Date.now()) - info.startedAt));
    setText(toolsEl, `${info.tools} tool call${info.tools === 1 ? '' : 's'}`);
    setText(tokensEl, info.tokens ? `${shortCount(info.tokens)} tokens` : '');
    const cost = tallyCost(sub.transcript().cost);
    setText(costEl, cost > 0 ? `$${cost < 1 ? cost.toFixed(3) : cost.toFixed(2)}` : '');
  }

  /** What the window says while there is no conversation to show. @param {string | null} file */
  function emptyText(file) {
    if (!file) return 'Shows a subagent at work: click a subagent’s chip under an agent’s conversation.';
    if (sub.error()) return `Could not read ${subagentId(file)}: ${sub.error()}`;
    if (sub.missing()) return `Waiting for ${subagentId(file)} to start…`;
    return sub.info() ? '' : 'Reading…';
  }

  function drawTranscript() {
    const file = sub.file();
    const empty = emptyText(file);
    if (empty || !file) {
      for (const entry of drawn.values()) entry.node.remove();
      drawn.clear();
      working.remove();
      const note = el('p', 'omp-muted subagent-empty', empty);
      transcript.replaceChildren(note);
      return;
    }
    transcript.querySelector(':scope > .subagent-empty')?.remove();
    const state = sub.transcript();
    const senders = sub.senders();
    const self = subagentId(file);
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

  /** The shells and subagents it runs now; a chip shows that one in a window of its own (omp/running-chips.js). */
  function drawRunning() {
    const file = sub.file();
    const work = file ? runningWork(sub.transcript()) : [];
    const key = JSON.stringify([work, file]);
    if (key === runningKey) return;
    runningKey = key;
    const self = file ? subagentId(file) : null;
    running.replaceChildren(
      ...runningChips(work, ctx, {
        subagent: (agent) => (file ? subagentJournal(file, childId(self, agent)) : null),
        shell: (w) => (file ? { sessionFile: null, session: null, subagent: file, call: w.call, name: w.label } : null),
      }),
    );
    running.hidden = work.length === 0;
    tickChips(running);
  }

  show(fileOf());

  return {
    paramsChanged() {
      if (fileOf() !== sub.file()) show(fileOf());
    },
    shownChanged: schedule,
    destroy() {
      destroyed = true;
      cancelAnimationFrame(frame);
      clearInterval(tick);
      popup.destroy();
      conversation.destroy();
      sub.destroy();
      offRates();
    },
  };
}
