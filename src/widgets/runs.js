/**
 * The scheduled runs of a conversation, or of every conversation: the prompts its agent
 * scheduled that are still to come, then each run already sent, the newest first, with what the
 * agent answered. Opened from the agent window's Scheduled line, or from the palette (every
 * conversation).
 *
 * A notify run (its user asked for what it produces: a daily report, a reminder) is highlighted,
 * as its chat shows it in full; a quiet run (a check the agent scheduled for itself) is folded
 * away in its chat and read here, and carries a dot until it is seen. The runs are read from the
 * daemon (`scheduledRuns`) as the window opens and whenever what is scheduled changes: their
 * text never rides the event stream. Whatever of its scope has ended unseen is marked seen
 * (`seeRuns`), which clears the agent window's ◷ count, while its user is looking: the window
 * shown, the page in front and focused. A run's Show in chat shows its
 * conversation in an agent window, as a Sessions row does.
 *
 * Params (persisted with the layout): `sessionFile`, the journal of the conversation whose runs
 * it shows (null: every conversation's), and `name`, that conversation's name, which names the
 * window.
 */
import { button, el } from '../ui/dom.js';
import { bellIcon } from '../ui/icons.js';
import { tildeHome } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { renderMarkdown } from '../omp/markdown-dom.js';
import { conversationMatch, conversationOf, listConversations, listedName, showConversation } from '../sessions/running.js';
import { ago, duration, whenLabel } from '../timeline/time.js';
import { linkScheduled, scheduledLabel } from '../timeline/scheduled-window.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { PastSession, ScheduledRun } from '../../daemon/wire.js' */
/** @import { Listed } from '../sessions/running.js' */

/** How often "3h ago" is said again while nothing changes. */
const TICK_MS = 30_000;
/** An answer longer than this, in lines or characters, is clipped until its user asks for more. */
const CLIP_LINES = 6;
const CLIP_CHARS = 480;

export default {
  type: 'runs',
  title: 'Scheduled runs',
  glyph: '◷',
  description: 'What scheduled prompts answered, the newest first, and the prompts still to come: of one conversation, or of all of them',
  newParams: () => ({ sessionFile: null, name: null }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createRunsWindow(body, ctx, getDaemon());
  },
};

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createRunsWindow(body, ctx, daemon) {
  const scopeOf = () => (typeof ctx.params.sessionFile === 'string' && ctx.params.sessionFile ? ctx.params.sessionFile : null);

  const root = el('div', 'runs');
  const coming = el('section', 'runs-coming');
  const comingList = el('ul', 'runs-tasks');
  coming.append(el('h2', 'omp-label runs-heading', 'Coming up'), comingList);
  const past = el('section', 'runs-past');
  const pastList = el('ol', 'runs-list');
  const empty = el('p', 'omp-muted runs-empty', 'Nothing has run yet. The checks agents schedule for themselves, and the prompts you asked them for, show here once they run.');
  past.append(el('h2', 'omp-label runs-heading', 'Runs'), empty, pastList);
  root.append(coming, past);
  body.append(root);

  const allBtn = button('omp-tool-btn', 'All conversations', () => ctx.setParams({ sessionFile: null, name: null }));
  ctx.headActions.append(allBtn);

  /** The conversations the daemon lists, to name a run's and show it. @type {PastSession[]} */
  let sessions = [];
  let historySeq = 0;
  /** The runs in scope, oldest first, as last read; and the scope they were read for. @type {ScheduledRun[]} */
  let runs = [];
  let runsScope = /** @type {string | null | undefined} */ (undefined);
  let runsSeq = 0;
  let home = '';
  let comingKey = '';
  /** Each run's card, and what it was drawn from, by run id. @type {Map<string, { node: HTMLElement, key: string }>} */
  const cards = new Map();
  /** The runs whose whole answer is shown, by id. @type {Set<string>} */
  const expanded = new Set();
  let destroyed = false;

  async function loadHistory() {
    const seq = ++historySeq;
    try {
      const next = await daemon.history('');
      if (seq !== historySeq || destroyed) return;
      sessions = next;
    } catch {
      // Unlisted, a run is named by its directory and still shown in chat by its journal.
      return;
    }
    draw();
  }

  /** Reads the runs in scope again, then draws them and marks what its user now sees. */
  async function loadRuns() {
    const seq = ++runsSeq;
    const scope = scopeOf();
    try {
      const next = await daemon.scheduledRuns(scope);
      if (seq !== runsSeq || destroyed) return;
      runs = next;
      runsScope = scope;
    } catch {
      // Signed out, or the daemon gone: the runs come back with the next change it tells of.
      return;
    }
    draw();
    see();
  }

  /** The conversation a run went to, if listed, and what it is called. @param {ScheduledRun} run @param {Listed[]} conversations */
  const named = (run, conversations) => {
    const c = conversationOf(run.target, conversations);
    return c ? { c, name: listedName(c, c.meta && daemon.activity(c.meta.id)) } : null;
  };

  /** Shows the run's conversation in an agent window, as a Sessions row does. @param {ScheduledRun} run */
  function show(run) {
    const found = named(run, listConversations(sessions, daemon.sessions(), { directory: null }));
    const params = found
      ? showConversation({ file: found.c.file, meta: found.c.meta, cwd: found.c.cwd, name: found.name })
      : showConversation({ file: run.target.sessionFile, meta: null, cwd: run.target.cwd, name: null });
    ctx.showInTab('omp', params, conversationMatch(params));
  }

  /** Marks what of the scope has ended unseen as seen, while its user is looking at the window. */
  function see() {
    if (!ctx.shown || document.visibilityState !== 'visible' || !document.hasFocus() || runsScope !== scopeOf()) return;
    if (runs.some((r) => !r.seen && r.endedAt !== null)) daemon.seeRuns(runsScope).catch(() => {});
  }

  function draw() {
    const scope = scopeOf();
    allBtn.hidden = scope === null;
    ctx.setLabel(scope !== null && typeof ctx.params.name === 'string' ? ctx.params.name : null);
    const now = Date.now();
    drawComing(scope, now);
    drawRuns(scope, now);
  }

  /** The prompts still to come in scope, the soonest first: a click opens one to read and edit. @param {string | null} scope @param {number} now */
  function drawComing(scope, now) {
    const tasks = daemon
      .schedule()
      .filter((t) => scope === null || t.target.sessionFile === scope)
      .toSorted((a, b) => a.dueAt - b.dueAt);
    const rows = tasks.map((t) => ({ id: t.id, title: t.title, when: t.paused ? 'paused' : whenLabel(t.dueAt, now), notify: t.notify, every: t.every ? duration(t.every.ms) : null }));
    const key = JSON.stringify(rows);
    if (key === comingKey) return;
    comingKey = key;
    coming.hidden = !rows.length;
    comingList.replaceChildren(
      ...tasks.map((t, i) => {
        const row = rows[i];
        const open = button('runs-task');
        open.append(el('span', 'runs-when', row.when));
        if (row.notify) open.append(bellIcon());
        if (row.every) open.append(el('span', 'runs-mark', `every ${row.every}`));
        open.append(el('span', 'runs-task-prompt', row.title));
        open.setAttribute('aria-label', scheduledLabel(t, row.when));
        linkScheduled(open, ctx, t);
        const item = el('li');
        item.append(open);
        return item;
      }),
    );
  }

  /** The runs sent in scope, the newest first: a card each, made again only when what it shows changed. @param {string | null} scope @param {number} now */
  function drawRuns(scope, now) {
    const shownRuns = runsScope === scope ? runs.toReversed() : [];
    const conversations = scope === null ? listConversations(sessions, daemon.sessions(), { directory: null }) : [];
    const ids = new Set(shownRuns.map((r) => r.id));
    for (const id of cards.keys()) if (!ids.has(id)) cards.delete(id);
    for (const id of expanded) if (!ids.has(id)) expanded.delete(id);
    const nodes = shownRuns.map((run) => {
      const where = scope === null ? (named(run, conversations)?.name ?? tildeHome(run.target.cwd, home)) : null;
      const shown = {
        sent: `${new Date(run.sentAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${ago(now - run.sentAt)} ago`,
        state: run.endedAt === null ? 'running…' : run.answer === null && !run.failed ? 'no answer recorded' : null,
        unseen: !run.seen && run.endedAt !== null,
        open: expanded.has(run.id),
        where,
        run,
      };
      const key = JSON.stringify(shown);
      const had = cards.get(run.id);
      if (had?.key === key) return had.node;
      const node = card(shown);
      cards.set(run.id, { node, key });
      return node;
    });
    empty.hidden = nodes.length > 0 || runsScope !== scope;
    pastList.replaceChildren(...nodes);
  }

  /**
   * One run: when it was sent and how, the conversation it went to (every conversation's), its
   * prompt (its title, the whole prompt a click away) and its answer.
   * @param {{ sent: string, state: string | null, unseen: boolean, open: boolean, where: string | null, run: ScheduledRun }} shown
   */
  function card({ sent, state, unseen, open, where, run }) {
    const node = el('li', `runs-card${run.notify ? ' is-notify' : ''}`);
    const head = el('div', 'runs-card-head');
    if (unseen) {
      const dot = el('span', 'runs-dot');
      dot.setAttribute('aria-label', 'Not seen yet');
      head.append(dot);
    }
    head.append(el('span', 'runs-when', sent), el('span', `runs-mark${run.notify ? ' is-notify' : ''}`, run.notify ? 'notify' : 'quiet'));
    if (run.failed) head.append(el('span', 'runs-mark is-failed', 'failed'));
    if (state) head.append(el('span', 'omp-muted runs-state', state));
    head.append(button('omp-tool-btn runs-show', 'Show in chat', () => show(run)));
    node.append(head);
    if (where !== null) node.append(el('div', 'runs-where', where));

    const whole = run.prompt.trim();
    if (run.title === whole) node.append(el('div', 'runs-prompt', whole));
    else {
      const prompt = el('details', 'runs-prompt');
      prompt.append(el('summary', undefined, run.title), el('div', 'runs-prompt-whole', whole));
      node.append(prompt);
    }

    if (run.answer) {
      const answer = el('div', `omp-md runs-answer${open ? '' : ' is-clipped'}`);
      answer.append(renderMarkdown(run.answer, { dataFiles: true })); // the agent's answer: its charts may read files (omp/visuals.js)
      node.append(answer);
      if (run.answer.split('\n').length > CLIP_LINES || run.answer.length > CLIP_CHARS) {
        node.append(
          button('omp-tool-btn runs-more', open ? 'less' : 'more', () => {
            if (expanded.has(run.id)) expanded.delete(run.id);
            else expanded.add(run.id);
            draw();
          }),
        );
      } else answer.classList.remove('is-clipped');
    }
    return node;
  }

  daemon
    .config()
    .then((c) => {
      home = c.home;
      if (!destroyed) draw();
    })
    .catch(() => {});
  const offSchedule = daemon.onSchedule(() => {
    draw();
    void loadRuns();
  });
  const offHistory = daemon.onHistory(() => void loadHistory());
  const offSessions = daemon.onSessions(draw);
  // Signed in, or the daemon back: the conversations are listed again; the runs are read again
  // on the `schedule` the daemon sends with its hello.
  const offStatus = daemon.onStatus((s) => {
    if (s === 'open') void loadHistory();
  });
  // Its user coming back to the page sees what ended while they were away.
  window.addEventListener('focus', see);
  document.addEventListener('visibilitychange', see);
  const tick = setInterval(draw, TICK_MS);
  void loadHistory();
  void loadRuns();
  draw();

  return {
    paramsChanged() {
      draw();
      void loadRuns();
    },
    shownChanged: see,
    destroy() {
      destroyed = true;
      clearInterval(tick);
      offSchedule();
      offHistory();
      offSessions();
      offStatus();
      window.removeEventListener('focus', see);
      document.removeEventListener('visibilitychange', see);
      ctx.headActions.replaceChildren();
      root.remove();
    },
  };
}
