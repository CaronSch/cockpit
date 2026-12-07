/**
 * A shell command an agent runs, read only: the command (or the code, for `eval`), where it
 * runs, and its output as it comes, live while it runs and whole once it has ended. Its head says
 * how it stands: running, in the background (a job omp handed it off to), done, failed, or
 * stopped (cut short with its turn, or its omp went first), and how long it has run.
 *
 * Opened from a shell's chip in the Running line of an agent window or of a subagent window (a
 * click shows it as a tab there, a drag places it). It reads the call from the conversation as
 * an agent window does (its session's events while awake, else its journal:
 * omp/conversation-follow.js), or, for a subagent's call, from the subagent's journal
 * (omp/subagent-follow.js), where a call's output is written only once it has ended. A call
 * handed off to the background answers at once: its output is what its job prints after
 * (omp reports a job's progress), then what omp delivered to the agent once it ended.
 *
 * Selected text offers Ask, as an agent window's does (omp/selection-popup.js): a side question
 * about what is running, or why, answered by the conversation's agent (omp's `btw`, told which
 * command the quote is from; woken if it sleeps) in a box at the window's foot, and joining no
 * conversation.
 *
 * Params (persisted with the layout): `call`, the tool call; `sessionFile` and `session`, its
 * conversation (its journal, and the session last holding it), or `subagent`, the journal of the
 * subagent that runs it; `name`, what the window is called until the call is read.
 */
import { el, setText } from '../ui/dom.js';
import { json } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { elapsed } from '../omp/running-work.js';
import { subagentId } from '../omp/subagents.js';
import { followSubagent } from '../omp/subagent-follow.js';
import { followConversation } from '../omp/conversation-follow.js';
import { attachSelectionPopup } from '../omp/selection-popup.js';
import { btwQuestions } from '../omp/side-questions.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { ToolRun, Transcript } from '../omp/transcript.js' */

/** How near its foot the window must be scrolled for new output to keep it there, in px. */
const BOTTOM_SLACK_PX = 48;
const NAME_CHARS = 60;
/** How much of the command a question about it carries. */
const ASKED_CHARS = 400;

export default {
  type: 'shell',
  title: 'Shell command',
  glyph: '$',
  description: 'A shell command an agent runs, live and read only: the command and its output. Opened from its chip in an agent window',
  newParams: () => ({ sessionFile: null, session: null, subagent: null, call: null, name: null }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createShellWindow(body, ctx, getDaemon());
  },
};

/** @param {unknown} value */
const text = (value) => (typeof value === 'string' && value ? value : null);
/** @param {string} line */
const clip = (line) => (line.length > NAME_CHARS ? `${line.slice(0, NAME_CHARS - 1)}…` : line);

/**
 * What call `run` runs: its command or code, and where and in which language when its arguments
 * say. Arguments still on their way (the call is being written) give no command yet.
 * @param {ToolRun} run
 */
function commandOf(run) {
  const args = /** @type {Record<string, unknown> | null} */ (run.args && typeof run.args === 'object' ? run.args : null);
  const command = text(args?.command) ?? text(args?.code);
  return { command: command ?? (args ? json(args) : ''), cwd: text(args?.cwd), language: text(args?.language) };
}

/**
 * How call `run` stands in `state`, its conversation's or subagent's transcript as far as it is
 * known: `since`, when it started, while it runs.
 * @param {ToolRun} run @param {Transcript} state
 * @returns {{ kind: 'running' | 'done' | 'failed' | 'stopped', says: string, since: number | null }}
 */
function standing(run, state) {
  if (run.handoff) {
    const job = state.jobs.get(run.handoff.job);
    // omp numbers jobs from one again: the job of that name now may be a later call's.
    if (job?.toolCallId === run.id) return { kind: 'running', says: `Running in the background · ${job.id}`, since: job.startedAt };
    const { ended } = run.handoff;
    if (ended === 'completed') return { kind: 'done', says: 'Done', since: null };
    if (ended !== null) return { kind: ended === 'failed' ? 'failed' : 'stopped', says: `${ended[0].toUpperCase()}${ended.slice(1)}`, since: null };
    return { kind: 'stopped', says: 'Stopped · its session ended', since: null };
  }
  if (run.status === 'ok') return { kind: 'done', says: 'Done', since: null };
  if (run.status === 'error') return { kind: 'failed', says: 'Failed', since: null };
  // A call still running once the turn is over was cut short with it.
  return state.streaming ? { kind: 'running', says: 'Running', since: run.startedAt } : { kind: 'stopped', says: 'Stopped · cut short', since: null };
}

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createShellWindow(body, ctx, daemon) {
  const params = () => ({
    sessionFile: text(ctx.params.sessionFile),
    session: text(ctx.params.session),
    subagent: text(ctx.params.subagent),
    call: text(ctx.params.call),
    name: text(ctx.params.name),
  });

  const root = el('div', 'omp shell');
  const session = el('div', 'omp-session');
  const head = el('div', 'omp-toolbar shell-head');
  const statusEl = el('span', 'shell-status');
  const toolEl = el('span', 'shell-tool');
  const whoEl = el('span', 'omp-meter');
  const timeEl = el('span', 'omp-meter');
  head.append(statusEl, toolEl, whoEl, timeEl);
  const view = el('div', 'shell-body');
  const emptyEl = el('p', 'omp-muted shell-empty');
  const intentEl = el('p', 'shell-intent');
  const commandEl = el('pre', 'shell-pre shell-command');
  const whereEl = el('p', 'omp-muted shell-where');
  const command = el('section', 'shell-part');
  command.append(el('div', 'omp-label', 'Command'), intentEl, commandEl, whereEl);
  const outputEl = el('pre', 'shell-pre shell-output');
  outputEl.setAttribute('role', 'log');
  const noteEl = el('p', 'omp-muted shell-note');
  const output = el('section', 'shell-part');
  output.append(el('div', 'omp-label', 'Output'), outputEl, noteEl);
  view.append(emptyEl, command, output);
  // Where a question about it is asked and answered: out of the output, which grows.
  const dock = el('div', 'omp-quote-dock');
  session.append(head, view, dock);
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

  /** What is shown, as the window's settings last named it. */
  let shown = params();
  // A subagent's call is read from the subagent's journal; any other from its conversation,
  // which is also whose agent answers what is asked (a subagent's: the one it works in).
  const sub = followSubagent(daemon, schedule);
  const conversation = followConversation(
    daemon,
    () => (shown.subagent ? { sessionFile: sub.root(), session: null } : { sessionFile: shown.sessionFile, session: shown.session }),
    () => {
      popup.refresh();
      schedule();
    },
  );
  const state = () => (shown.subagent ? sub.transcript() : conversation.transcript());
  /** The call shown, once the transcript has it. */
  const run = () => (shown.call ? state().tools.get(shown.call) : undefined);

  const popup = attachSelectionPopup({
    host: session,
    transcript: view,
    dock,
    ask: btwQuestions({
      daemon,
      wake: conversation.wake,
      session: conversation.session,
      answers: (id) => conversation.transcript().sideAnswers.get(id),
      from: () => {
        const found = run();
        const line = found ? commandOf(found).command.replace(/\s+/g, ' ').trim() : '';
        const which = line ? `: \`${line.length > ASKED_CHARS ? `${line.slice(0, ASKED_CHARS - 1)}…` : line}\`` : '';
        const who = shown.subagent ? `subagent ${subagentId(shown.subagent)} of this conversation ran` : 'you ran in this conversation';
        return `(The quote is from a shell command ${who}, or from its output${which}.)`;
      },
    }),
  });

  // Follow new output only while the reader is at the foot; scrolling up stops it.
  let stickToBottom = true;
  view.addEventListener('scroll', () => {
    stickToBottom = view.scrollHeight - view.scrollTop - view.clientHeight < BOTTOM_SLACK_PX;
  });
  /** When the call shown started, while it runs: its time ticks on. @type {number | null} */
  let since = null;
  const tick = setInterval(() => {
    if (since !== null && ctx.shown) setText(timeEl, elapsed(Date.now() - since));
  }, 1000);

  /** Starts over on what the window's settings name. */
  function show() {
    shown = params();
    popup.close();
    conversation.reset();
    stickToBottom = true;
    since = null;
    ctx.setLabel(shown.name ? clip(shown.name) : null);
    sub.show(shown.subagent);
    // Its conversation is read at once for its own call; a subagent's only once something is asked.
    if (shown.call && !shown.subagent) conversation.start();
    schedule();
  }

  /** What the window says while there is no call to show. */
  function emptyText() {
    if (!shown.call) return 'Shows a shell command an agent runs, and its output: click a shell’s chip under an agent’s conversation.';
    if (shown.subagent) {
      if (sub.error()) return `Could not read ${subagentId(shown.subagent)}: ${sub.error()}`;
      if (sub.missing()) return `Waiting for ${subagentId(shown.subagent)} to start…`;
      if (!sub.info()) return 'Reading…';
    } else {
      if (conversation.error()) return `Could not read its conversation: ${conversation.error()}`;
      if (conversation.reading()) return 'Reading…';
    }
    return run() ? '' : 'This command is no longer in its conversation: it was compacted or rewound away, or its conversation ended before omp kept it.';
  }

  /**
   * What is said under the output: that more is to come, or why there is none.
   * @param {boolean} printed @param {boolean} live @param {boolean} background @param {boolean} stopped
   */
  function outputNote(printed, live, background, stopped) {
    if (live) {
      // omp writes a call's output to a subagent's journal only with its result.
      if (shown.subagent) return 'Its output shows once it has ended.';
      if (background) return printed ? 'So far: it runs on in the background.' : 'Nothing printed yet: it runs on in the background.';
      return printed ? '' : 'Nothing printed yet.';
    }
    if (printed) return '';
    return stopped ? 'No output was kept.' : '(no output)';
  }

  /** Sets the output shown; text added to its end is added, so a selection in what came before stays. @param {string} now */
  function setOutput(now) {
    const had = outputEl.textContent ?? '';
    if (now === had) return;
    if (had && now.startsWith(had)) outputEl.append(now.slice(had.length));
    else outputEl.textContent = now;
  }

  function draw() {
    // The journal omp gave a new conversation since, or moved it to (a rewind), names it from now on.
    const file = conversation.file();
    if (!shown.subagent && file && file !== shown.sessionFile) {
      shown = { ...shown, sessionFile: file };
      ctx.setParams({ sessionFile: file });
    }
    const empty = emptyText();
    const found = run();
    setText(emptyEl, empty);
    emptyEl.hidden = !empty;
    head.hidden = command.hidden = output.hidden = !found;
    if (!found) {
      since = null;
      return;
    }
    const stands = standing(found, state());
    since = stands.since;
    statusEl.className = `shell-status is-${stands.kind}`;
    setText(statusEl, stands.says);
    setText(toolEl, found.name);
    setText(whoEl, shown.subagent ? subagentId(shown.subagent) : '');
    setText(timeEl, since === null ? '' : elapsed(Date.now() - since));

    const { command: line, cwd, language } = commandOf(found);
    ctx.setLabel(clip(found.intent ?? (line.split('\n')[0] || found.name)));
    setText(intentEl, found.intent ?? '');
    intentEl.hidden = !found.intent;
    setText(commandEl, line || '…');
    const where = [language, cwd ? `in ${cwd}` : null].filter(Boolean).join(' · ');
    setText(whereEl, where);
    whereEl.hidden = !where;

    // Handed off, its call's own result only says so: what its job printed is its output.
    const printed = found.handoff ? (found.handoff.result ?? found.output) : (found.result ?? found.output);
    setOutput(printed);
    outputEl.hidden = !printed;
    const live = stands.kind === 'running';
    const note = outputNote(printed !== '', live, found.handoff !== null, stands.kind === 'stopped');
    setText(noteEl, note);
    noteEl.hidden = !note;
    if (live && stickToBottom) view.scrollTop = view.scrollHeight;
  }

  show();

  return {
    paramsChanged() {
      const now = params();
      // Its own note of the conversation's journal (`draw`) shows nothing else.
      const same = now.call === shown.call && now.subagent === shown.subagent && now.session === shown.session && (now.sessionFile === shown.sessionFile || now.sessionFile === conversation.file());
      if (same) shown = now;
      else show();
    },
    shownChanged: schedule,
    destroy() {
      destroyed = true;
      cancelAnimationFrame(frame);
      clearInterval(tick);
      popup.destroy();
      conversation.destroy();
      sub.destroy();
    },
  };
}
