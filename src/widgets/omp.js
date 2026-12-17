/**
 * The agent pane: a conversation with an omp coding agent in a chosen directory, through the
 * daemon, rendered from omp's structured event stream.
 *
 * The window shows one conversation at a time, named by its journal (`sessionFile`). Whether
 * an omp process holds it is the daemon's business (daemon/sleep.js): awake, the window
 * follows the session's events; asleep, it shows the conversation from its journal, and
 * focusing or typing in the message box wakes it (`omp --resume`), anything sent meanwhile
 * going once it is up. New starts another conversation here and Sessions shows any other
 * here; the one shown before carries on, or sleeps.
 *
 * Params (persisted with the layout): `sessionFile` (the conversation), `session` (the daemon
 * session last seen holding it, or a new one's until omp names its journal), `cwd`, `name`
 * (the conversation's title, shown in the window's top bar), `fork` while the window is
 * starting a copy of another journal, and `prompt` while a fork waits to send the message it
 * was dragged off another pane's Send with. What the pane shows follows the app's settings
 * (ui/settings.js), the same in every agent window. Each turn's decision review, when the
 * daemon made one (daemon/decisions.js), shows where the turn ends (omp/decisions.js). A
 * scheduled prompt shows as its title, the prompt a click away, and quiet scheduled runs, the
 * checks an agent scheduled for itself, fold into one line (omp/scheduled-runs.js), unless the
 * conversation shows its runs in its main chat. At the
 * foot of the transcript, lines of chips say what goes with the conversation: the shells and
 * subagents running now, the prompts scheduled for it and the runs they sent, and its plan while
 * its agent keeps one (daemon/plans.js), with how far its steps are and the one under way. A chip
 * opens what it names in a window of its own (ui/window-link.js): a click shows it as a tab here,
 * or brings forward the window showing it; a drag places one where it is dropped.
 *
 * A window behind another tab of its stack builds nothing until it is first shown (no journal
 * read, no transcript), its tab kept saying what it shows and whether it is unread; once
 * built, it keeps up with the conversation while hidden but draws it only as it is shown again.
 * Every agent window draws in one shared frame (ui/frame.js), so the page is laid out once a
 * frame however many windows draw; news of some conversation redraws only the windows showing
 * it, and only the part it changes.
 *
 * Forks and Recap sit in the window's top bar, beside its close button; Stop is there too, shown
 * on the phone only (omp.css): on the desktop, Esc in the message box stops a turn. Another
 * provider or account is signed in from Config's Accounts (ui/login.js). Typing `#` in the
 * message box suggests the repository's pull requests (omp/pr-suggest.js).
 */
import { button, el, setText, svg } from '../ui/dom.js';
import { bellIcon, clockIcon, crossIcon } from '../ui/icons.js';
import { linkWindow } from '../ui/window-link.js';
import { showImage } from '../ui/image-viewer.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { DaemonError, getDaemon } from '../daemon/client.js';
import { ACP_BASE_CAPABILITIES, OMP_CAPABILITIES } from '../acp/profile.js';
import { addAsides, addNote, applyEvent, conversationName, createTranscript, needsLogin, seedConversation } from '../omp/transcript.js';
import { renderItem, renderPending, renderResponseMark, renderReview, renderRuns, renderUnreadLine, renderWork, tickCompactions } from '../omp/items-view.js';
import { renderDialog } from '../omp/dialogs-view.js';
import { createComposer } from '../omp/composer.js';
import { afreshCommand, btwQuestion, composeSideQuestion, forkPrompt, improveId, improvePrompt, isCommand, isContinueDirective, outgoingPrompt, researchPrompt, shellCommand } from '../omp/message.js';
import { pickTip, renderWelcome } from '../omp/welcome.js';
import { attachSelectionPopup } from '../omp/selection-popup.js';
import { btwQuestions } from '../omp/side-questions.js';
import { untilReady } from '../omp/conversation-follow.js';
import { attachAnnotationMarks } from '../omp/annotation-marks.js';
import { attachDragHighlight } from '../omp/drag-highlight.js';
import { createSuggestions } from '../omp/suggestions.js';
import { createFileSuggest } from '../omp/file-suggest.js';
import { MENTIONS } from '../omp/file-mention.js';
import { createPullSuggest } from '../omp/pr-suggest.js';
import { attachPullDrag } from '../github/pull-window.js';
import { attachFileRefs } from '../files/file-window.js';
import { toolFiles } from '../omp/tool-files.js';
import { awaitedAfter, signalOf } from '../omp/activity.js';
import { compactWork, isNarration, isResponse, promptsAndResponses, responseStarts } from '../omp/visibility.js';
import { unreadLineAt } from '../omp/unread-line.js';
import { foldQuietRuns, readScheduled } from '../omp/scheduled-runs.js';
import { responseTarget } from '../omp/response-nav.js';
import { placeReviews } from '../omp/decisions.js';
import { coldAt } from '../omp/cold.js';
import { todoProgress, turnProgress } from '../omp/todos.js';
import { runningWork } from '../omp/running-work.js';
import { runningChips, tickChips } from '../omp/running-chips.js';
import { subagentJournal } from '../omp/subagents.js';
import { tallyCost } from '../omp/spend.js';
import { agoPrecise, duration, whenLabel } from '../timeline/time.js';
import { linkRuns, linkScheduled, scheduledLabel } from '../timeline/scheduled-window.js';
import { createPromptHistory, sentPrompts } from '../omp/prompt-history.js';
import { branchEntry, pointKey, rewindPoint } from '../omp/rewind.js';
import { conversationKey, isRunning, runningState, showConversation } from '../sessions/running.js';
import { directoryForm } from '../ui/directory-form.js';
import { familyOf, relatives } from '../omp/fork-family.js';
import { readDraft, writeDraft } from '../omp/drafts.js';
import { focusOnClick } from '../ui/click-focus.js';
import { settings } from '../ui/settings.js';
import * as frame from '../ui/frame.js';
import { openOnHover } from '../ui/hover-menu.js';
import { drawRecap } from '../ui/recap-card.js';
/** @import { WidgetContext, WindowActivity } from './registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Harness, RpcResponse, SessionEvent, SessionMeta } from '../../daemon/wire.js' */
/** @import { Capability } from '../acp/profile.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Item, SlashCommand } from '../omp/transcript.js' */
/** @import { WorkItem } from '../omp/visibility.js' */
/** @import { RunsItem } from '../omp/scheduled-runs.js' */

/**
 * `fork` is a journal to fork into a new conversation as soon as the window is placed (set by
 * another pane's Send, dragged); it is cleared once the fork runs, so it is never taken twice.
 * `prompt` is the message the fork is sent once it is up (by the daemon), cleared with `fork`.
 * `harness` names the harness profile for a non-omp window until its conversation is saved; a
 * journal or a session says which harness from then on.
 * @typedef {{ session: string | null, cwd: string | null, sessionFile: string | null, name: string | null, fork: string | null, prompt: string | null, harness: Harness | null }} OmpParams
 */

/**
 * Why a command typed in the message box cannot run in this conversation (based on its
 * capabilities and harness), or null when it can.
 * @param {string} text @param {(cap: Capability) => boolean} has @param {Harness} harness @param {string} label
 */
function unsupportedCommand(text, has, harness, label) {
  if (forkPrompt(text) !== null && !has('fork')) return `${label} conversations cannot be forked.`;
  if (btwQuestion(text) !== null && !has('btw')) return `Side questions (/btw) are not supported by ${label}. Ask in the conversation instead.`;
  if (researchPrompt(text) !== null && harness !== 'omp') return 'Deep research (/research) runs on omp.';
  if (improveId(text) !== null && harness !== 'omp') return 'Improvements (/improve) are set up by an omp agent.';
  if (shellCommand(text) !== null && !has('shell')) return `! commands are not supported by ${label}. Ask ${label} to run it, or use a Terminal window.`;
  return null;
}

/** @typedef {{ label: string, detail?: string, current?: boolean, pick: () => void, drag?: (event: PointerEvent, close: () => void) => void }} MenuEntry */
/**
 * News the daemon broadcasts about some conversation (daemon/client.js), not always this window's.
 * @typedef {'sessions' | 'activity' | 'unread' | 'decisions' | 'asides' | 'annotations' | 'plan' | 'forks' | 'schedule' | 'recaps' | 'rates' | 'improvements' | 'harnesses'} News
 */
/** A part of the window that news redraws on its own, where the rest need not be. @typedef {'unread' | 'activity' | 'toolbar' | 'transcript' | 'marks' | 'scheduled' | 'plan'} Part */
/** One thing the transcript draws, by key; `rev` says when it must be built again. @typedef {{ key: string, rev: number | string, render: () => HTMLElement }} Entry */
/** How often, at most, a window being used tells the daemon so (it keeps the session awake). */
const SEEN_EVERY_MS = 60_000;
const MAX_SUGGESTIONS = 8;
const BOTTOM_SLACK_PX = 24;
/** Room left above a message's start where the transcript puts it at its top (held there, the arrow back to it, ⌘↑ / ⌘↓). */
const TOP_SLACK_PX = 12;
/** How near to where following holds the transcript it counts as being there. */
const HOLD_SLACK_PX = 4;
/** How long a jump (to the latest, to a response's start) takes, whatever the distance. */
const JUMP_MS = 150;
/**
 * A draw builds what changed newest first and leaves the rest for the next frame once it has
 * built DRAW_LEAST entries and spent DRAW_MS, so a long conversation shown for the first time
 * opens at once on its latest part (enough of it to fill the window) and the older part comes
 * in above it, a little each frame.
 */
const DRAW_LEAST = 60;
const DRAW_MS = 8;
/** ⌘ on Apple's keyboards, Ctrl elsewhere: the modifier of the previous/next response keys. */
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const REFUSED = 'The daemon refused this page.';
const NO_FORKS = 'No forks yet. /fork <prompt> opens one as a new tab; dragging Send onto the grid places one where it is dropped.';
const NOTHING_TO_FORK = 'Nothing to fork yet: the conversation is saved once the agent has replied';
/** The workbench's own command, in the suggestions beside omp's (`/fork` is omp's terminal UI's only). @type {SlashCommand} */
const FORK_COMMAND = { name: 'fork', aliases: [], hint: '<prompt>', description: 'Fork this conversation into a new tab and send the fork this prompt' };
/** The workbench's own: a new conversation in place of this one (`/new` is omp's terminal UI's only). @type {SlashCommand[]} */
const AFRESH_COMMANDS = [
  { name: 'new', aliases: [], hint: '', description: 'Start a new conversation here; this one stays in Sessions' },
  { name: 'archive', aliases: [], hint: '', description: 'Archive this conversation and start a new one here' },
];
/** The workbench's own: a side question (`/btw` is omp's terminal UI's only). @type {SlashCommand} */
const BTW_COMMAND = { name: 'btw', aliases: [], hint: '<question>', description: 'Ask a side question; the answer stays out of the conversation' };
/** The workbench's own: deep research, by the skill the daemon gives every omp (daemon/research/). @type {SlashCommand} */
const RESEARCH_COMMAND = { name: 'research', aliases: [], hint: '<question>', description: 'Deep research: subagents search the web, every quote is checked against its page, then a sourced report' };
/** The workbench's own: an improvement from the user's catalog, set up by this agent (daemon/improvements.js). @type {SlashCommand} */
const IMPROVE_COMMAND = { name: 'improve', aliases: [], hint: '<id>', description: 'Have this agent set up an improvement from your catalog, fitted to you' };
/** omp's commands the suggestions leave out: those the workbench has its own of, and the skill `/research` starts. */
const OWN_COMMANDS = new Set(['fork', 'new', 'archive', 'btw', 'research', 'improve', 'skill:cockpit-research']);

/**
 * Whether the page is going away: its requests are cut off then, which says nothing of whether
 * omp got them, so a message cut off this way is not given back to the box (and kept there).
 * Set from `beforeunload`, which comes before the browser cuts them off (a busy page can hear
 * of the cut-off request before `pagehide`), and from `pagehide`, for a page left without it.
 */
let leaving = false;
addEventListener('beforeunload', () => (leaving = true));
addEventListener('pagehide', () => (leaving = true));
addEventListener('pageshow', () => (leaving = false));

export default {
  type: 'omp',
  title: 'Agent',
  glyph: '✦',
  description: 'Chat with a coding agent in a directory',
  /** The + after its tabs: another agent window beside it, starting in the same directory and harness. @param {LeafParams} params */
  newTab: (params) => ({ cwd: typeof params.cwd === 'string' ? params.cwd : null, harness: typeof params.harness === 'string' && params.harness && params.harness !== 'omp' ? params.harness : null }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createPane(body, ctx, getDaemon());
  },
};

/** @param {unknown} v @returns {string | null} */
const str = (v) => (typeof v === 'string' && v ? v : null);

/** The omp id a journal's name carries: omp names it `<time>_<id>.jsonl` (or `<id>.jsonl`). @param {string | null} file */
const journalId = (file) => (file && /(?:^|[/_])([^_/]+)\.jsonl$/.exec(file)?.[1]) || null;

/**
 * The jump buttons' face: a ring (a faint track, and the arc that spins while the agent works)
 * round an arrow, down to the latest or up to the start of the response.
 * @param {'down' | 'up'} [direction]
 */
function jumpIcon(direction = 'down') {
  const icon = svg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true' });
  icon.append(
    svg('circle', { class: 'omp-jump-track', cx: '14', cy: '14', r: '13' }),
    svg('path', { class: 'omp-jump-arrow', d: direction === 'down' ? 'M14 8.5v11M9.5 15l4.5 4.5 4.5-4.5' : 'M14 19.5v-11M9.5 13l4.5-4.5 4.5 4.5' }),
  );
  return icon;
}

/**
 * @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon
 */
function createPane(body, ctx, daemon) {
  const root = el('div', 'omp');
  body.append(root);

  /** @returns {OmpParams} */
  const params = () => ({
    session: str(ctx.params.session),
    cwd: str(ctx.params.cwd),
    sessionFile: str(ctx.params.sessionFile),
    name: str(ctx.params.name),
    fork: str(ctx.params.fork),
    prompt: str(ctx.params.prompt),
    harness: str(ctx.params.harness),
  });

  /** @type {string | null} */
  let mode = null;
  let destroyed = false;
  /** What the next draw redraws: the parts news changed, or (null) everything. @type {Set<Part> | null} */
  let dirty = new Set();
  /** Whether a draw is due in the next frame. */
  let due = false;
  /** Whether a draw waits for the replay to finish (see `schedule`). */
  let afterReplay = false;
  /** @type {SessionView | null} */
  let view = null;
  /** Views made so far, so each gets its own id. */
  let views = 0;
  /** Whether the next view to show takes the focus: the agent just started from the setup form. */
  let focusNext = false;
  /** @type {string | null} */
  let home = null;
  /** How long after its last request a conversation's window dims (omp/cold.js); null until the daemon says. @type {number | null} */
  let coldAfterMs = null;
  /** Cockpit's version, for a new conversation's welcome card; null until the daemon says. @type {string | null} */
  let version = null;
  daemon
    .config()
    .then((c) => {
      home = c.home;
      coldAfterMs = c.idleCompactAfterMs;
      version = c.version;
      schedule();
    })
    .catch(() => {});

  // Draw now, then on every status change: the connection may already be settled (open,
  // or refused for want of the token) when this window mounts, and then never changes.
  schedule();
  const offStatus = daemon.onStatus(() => schedule());
  const offSettings = settings.subscribe(() => schedule());
  const offReset = daemon.onReset(() => {
    // The daemon restarted: its sessions are gone, and the conversation is in its journal.
    view?.destroy();
    view = null;
    schedule();
  });
  // What follows is news of any conversation: each window draws only what concerns its own (`heard`).
  // Another window may wake the conversation this one shows: follow it then.
  const offSessions = daemon.onSessions(() => heard('sessions'));
  // An awake conversation's name, for a tab not shown yet (`drawFace`), and what its agent is doing.
  const offActivity = daemon.onActivity(() => heard('activity'));

  // ── unread: a final response or question nobody has looked at (omp/activity.js) ──
  // Which conversations are unread is the daemon's (daemon/unread.js), so every window showing
  // the session, and the Sessions window, agree on it, across reloads and restarts.
  const offUnread = daemon.onUnread(() => heard('unread'));
  // Decision reviews (daemon/decisions.js) arrive after the turn, for any conversation.
  const offDecisions = daemon.onDecisions(() => heard('decisions'));
  // Improvement hints (daemon/improvements.js): a new conversation's welcome card offers the first.
  const offImprovements = daemon.onImprovements(() => heard('improvements'));
  // Kept `/btw` side questions (daemon/asides.js), shown where they were asked after a reload or sleep.
  const offAsides = daemon.onAsides(() => heard('asides'));
  // The daemon's settings: plans switched off hide the Plan line.
  const offDaemonSettings = daemon.onSettings(() => heard('plan'));
  /** Refreshes open start screens or toolbars when harness profiles change. @type {(() => void) | null} */
  let refreshHarnesses = null;
  const offHarnesses = daemon.onHarnesses(() => {
    refreshHarnesses?.();
    heard('harnesses');
  });
  // Forks started or moved (daemon/forks.js): the Forks count, and which windows are related.
  const offForks = daemon.onForks(() => heard('forks'));
  // Recaps (daemon/recaps.js): the Recap button's card, for this conversation's.
  const offRecaps = daemon.onRecaps(() => heard('recaps'));
  // Token prices looked up (daemon/model-rates.js): the cost of replies omp recorded at nothing.
  const offRates = daemon.onModelRates(() => heard('rates'));
  // Prompts agents scheduled and the runs they sent (daemon/schedule.js): the Scheduled line, for
  // this conversation's, and its transcript as its main-chat switch flips.
  const offSchedule = daemon.onSchedule(() => heard('schedule'));
  // Plans agents keep (daemon/plans.js): the Plan line, for this conversation's.
  const offPlans = daemon.onPlans(() => heard('plan'));
  // Comments and questions on replies (daemon/annotations.js): their highlights.
  const offAnnotations = daemon.onAnnotations(() => heard('annotations'));

  /**
   * News of some conversation: drawn only where it concerns this window's, and then only the
   * part it changes (`concerns`). Without a conversation view, the window draws its screen or
   * its tab's face again, which costs next to nothing.
   * @param {News} news
   */
  function heard(news) {
    if (!view) {
      if (news === 'sessions' || news === 'activity' || news === 'unread') schedule();
      return;
    }
    const part = view.concerns(news);
    if (part) schedule(part);
  }
  let pointerInside = false;
  /** The user's last click, keystroke or move of focus was in this window. */
  let inside = false;
  /**
   * The page lost focus and the user has not clicked or typed in it since: the focus the browser
   * gives back to a message box as they return to the page is not them coming back to its window.
   */
  let away = !document.hasFocus();
  /** A touch screen (a phone): no pointer rests on a window, and Enter is a new line. */
  const coarse = matchMedia('(pointer: coarse)');
  /**
   * Looking at this window: the user is in it and pointing at it, in a page that has focus. On a
   * touch screen, which leaves no pointer anywhere, a focused page showing it is enough.
   */
  const reading = () => (coarse.matches || (inside && pointerInside)) && document.visibilityState === 'visible' && document.hasFocus();
  const read = () => view?.read();
  const seen = () => view?.seen();
  /** @param {Event} event */
  const isHere = (event) => event.target instanceof Node && body.contains(event.target);
  /** @param {Event} event */
  const pressed = (event) => {
    away = false;
    inside = isHere(event);
  };
  /** @param {Event} event */
  const focused = (event) => {
    if (!away) inside = isHere(event);
  };
  /** @param {Event} event */
  const left = (event) => {
    if (event.target === window) away = true;
  };
  document.addEventListener('pointerdown', pressed, { capture: true });
  document.addEventListener('keydown', pressed, { capture: true });
  document.addEventListener('focusin', focused, { capture: true });
  window.addEventListener('blur', left);
  body.addEventListener('pointerenter', () => {
    pointerInside = true;
  });
  body.addEventListener('pointerleave', () => {
    pointerInside = false;
  });
  // Clicking in the window, typing in it or moving focus into it reads it. Hovering over it or
  // scrolling it does not: what is unread stays so until the user comes into the window. Both
  // still use the window, which keeps its session awake. A shortcut held with ⌘, Ctrl or Alt
  // (⌘K, ⌘-Tab to another app) or a modifier on its own types nothing here: it reads nothing.
  body.addEventListener('pointerdown', read, { passive: true });
  body.addEventListener('keydown', (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key !== 'Shift') read();
  });
  body.addEventListener('focusin', () => {
    if (!away) read();
  });
  for (const type of ['pointermove', 'wheel']) body.addEventListener(type, seen, { passive: true });

  /** Draws `part` of the window in the next frame (ui/frame.js), with every other window that draws. @param {Part | 'all'} [part] */
  function schedule(part = 'all') {
    if (destroyed) return;
    if (part === 'all') dirty = null;
    else dirty?.add(part);
    if (due) return;
    // A replay (a reload, a reconnect) is drawn once it is all in, not event by event.
    if (daemon.replaying()) {
      if (afterReplay) return;
      afterReplay = true;
      daemon.afterReplay(() => {
        afterReplay = false;
        schedule();
      });
      return;
    }
    due = true;
    frame.draw(drawDue);
  }
  function drawDue() {
    due = false;
    const parts = dirty;
    dirty = new Set();
    render(parts);
  }

  /** @param {string} next @param {() => HTMLElement[]} build */
  function show(next, build) {
    if (mode === next) return;
    if (next !== 'setup') refreshHarnesses = null;
    mode = next;
    root.replaceChildren(...build());
  }

  /** @param {Set<Part> | null} parts what news changed; null: anything may have */
  function render(parts) {
    const status = daemon.status();
    const p = params();
    if (view && !view.shows(p)) {
      view.destroy();
      view = null;
      ctx.setUnread(false);
      ctx.setActivity(null);
    }
    // A tab behind another window builds nothing until it is first shown: no journal read, no
    // transcript drawn. Its tab still says what it shows, whether it is unread, and what its agent
    // is doing.
    if (!view && !ctx.shown) return drawFace(p);
    ctx.setLabel(p.name);
    if (!view && status !== 'open') {
      mode = null; // the status text changes with the status: always redraw it
      return show('status', () => statusScreen(status));
    }
    if (!p.session && !p.sessionFile) return p.fork ? show(`fork:${p.fork}`, forkScreen) : show('setup', setupScreen);
    if (!view) {
      mode = null;
      view = createSessionView();
      parts = null;
    }
    show(`view:${view.id}`, () => [view?.root ?? el('div')]);
    view.update(parts);
    if (focusNext && ctx.shown) {
      focusNext = false;
      view.focus();
    }
  }

  /**
   * The face of a tab that has not been shown yet: its conversation's name, whether it is unread
   * and what its agent is doing, found without reading the conversation. Its omp id is the awake
   * session's, else the one its journal's name carries.
   * @param {OmpParams} p
   */
  function drawFace(p) {
    const own = p.session ? daemon.meta(p.session) : null;
    const held = holding(p.sessionFile);
    const awake = own && isRunning(own) ? own : held ? daemon.meta(held) : null;
    // An awake conversation is named as it goes (as `update` names it, from the same transcript).
    const name = (awake && daemon.activity(awake.id)?.name) || p.name;
    if (name !== p.name) ctx.setParams({ name });
    ctx.setLabel(name);
    ctx.setUnread(daemon.unreadSince(awake?.ompId ?? journalId(p.sessionFile) ?? own?.ompId ?? null) !== null);
    ctx.setActivity(activityOf(awake));
  }

  /** @param {string} status */
  function statusScreen(status) {
    const box = el('div', 'omp-center');
    if (status === 'unauthorized') {
      box.append(
        el('p', 'omp-error', REFUSED),
        el('p', 'omp-muted', 'Open the URL printed by `bun start` to authorise this browser.'),
      );
    } else if (status === 'down') {
      box.append(el('p', 'omp-error', 'Daemon not reachable.'), el('p', 'omp-muted', 'Start it with `bun start`; this pane reconnects by itself.'));
    } else {
      const waiting = el('p', 'omp-muted omp-waiting');
      waiting.append(el('span', 'omp-spin'), 'Connecting…');
      box.append(waiting);
    }
    return [box];
  }

  /** Which agent a new conversation runs: omp, plus every installed ACP harness profile. */
  function harnessChoice() {
    const group = el('div', 'omp-harness');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Agent');
    group.hidden = true;
    const radioName = `harness-${Math.random().toString(36).slice(2)}`;
    const fill = () => {
      const checked = /** @type {HTMLInputElement | null} */ (group.querySelector('input:checked'))?.value ?? params().harness ?? 'omp';
      const installed = daemon.harnesses().filter((h) => h.installed);
      group.hidden = installed.length <= 1;
      if (installed.length <= 1) {
        group.replaceChildren();
        return;
      }
      const picked = installed.some((h) => h.id === checked) ? checked : 'omp';
      group.replaceChildren(
        el('span', 'omp-label', 'Agent'),
        ...installed.map((h) => {
          const label = el('label', 'omp-harness-option');
          const input = el('input', '');
          input.type = 'radio';
          input.name = radioName;
          input.value = h.id;
          input.checked = h.id === picked;
          label.append(input, h.name);
          return label;
        }),
      );
    };
    fill();
    refreshHarnesses = fill;
    return group;
  }

  function setupScreen() {
    const agents = harnessChoice();
    return [
      directoryForm({
        daemon,
        title: 'Start an agent',
        startLabel: 'Start agent',
        recentLabel: (dir) => `Start an agent in ${dir}`,
        cwd: params().cwd,
        note: params().prompt ? 'A message waits for this conversation: it goes in the message box once the agent starts, for you to read and send.' : null,
        choice: agents,
        start: async (dir) => {
          const picked = /** @type {HTMLInputElement | null} */ (agents.querySelector('input:checked'))?.value ?? 'omp';
          const meta = await daemon.createSession({ cwd: dir, workspace: ctx.workspace, harness: picked });
          ctx.setParams({ session: meta.id, cwd: meta.cwd, sessionFile: null, harness: meta.harness === 'omp' ? null : meta.harness });
          // The folder picked, the prompt comes next: its box takes the focus from the form.
          focusNext = true;
          schedule();
        },
      }),
    ];
  }

  /**
   * Forks `params.fork` right away, with the message dragged off another pane's Send for the
   * daemon to send once the fork is up (daemon/forks.js); on failure offers to retry or start
   * fresh (the message then waits in the new conversation's box).
   */
  function forkScreen() {
    const { fork, cwd } = params();
    const box = el('div', 'omp-center');
    const status = el('p', 'omp-muted', 'Forking session…');
    box.append(status);
    if (!fork) return [box];
    const actions = el('div', 'omp-row');
    actions.hidden = true;
    const attempt = () => {
      status.className = 'omp-muted';
      status.textContent = 'Forking session…';
      actions.hidden = true;
      const { prompt } = params();
      daemon
        .createSession({ cwd: cwd ?? '~', fork, ...(prompt ? { prompt } : {}), workspace: ctx.workspace })
        .then((meta) => {
          // A fork's own journal is not known until omp reports it; update() saves it then.
          ctx.setParams({ session: meta.id, cwd: meta.cwd, sessionFile: meta.sessionFile, fork: null, prompt: null });
          schedule();
        })
        .catch((err) => {
          status.className = 'omp-error';
          status.textContent = `Could not fork: ${errorMessage(err)}`;
          actions.hidden = false;
        });
    };
    const retry = button('btn btn-accent', 'Try again', attempt);
    const fresh = button('btn', 'New session', () => {
      ctx.setParams({ fork: null });
      schedule();
    });
    actions.append(retry, fresh);
    box.append(actions);
    attempt();
    return [box];
  }

  /** @param {string} cwd */
  function shortCwd(cwd) {
    const display = tildeHome(cwd, home);
    const parts = display.split('/').filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : display;
  }

  /** The running session that holds journal `file`, if one does. @param {string | null} file */
  const holding = (file) => (file && daemon.sessions().find((m) => isRunning(m) && m.sessionFile === file)?.id) ?? null;

  /**
   * What the agent of session `meta` is doing, as its window's glyph shows it: at work (starting
   * or working) or asking its user, as its row in Sessions says (sessions/running.js); asleep or
   * idle, neither. Work left running after its turn (shells, subagents) counts for neither there.
   * @param {SessionMeta | null} meta @returns {WindowActivity}
   */
  function activityOf(meta) {
    if (!meta || !isRunning(meta)) return null;
    const state = runningState(daemon.activity(meta.id), meta, false);
    return state === 'asking' ? 'asking' : state === 'idle' ? null : 'working';
  }

  /**
   * The conversation the window's params name: awake (a session's events) or asleep (its
   * journal), and woken by what needs omp.
   * @typedef {{ id: number, root: HTMLElement, shows(p: OmpParams): boolean, concerns(news: News): Part | 'all' | null, update(parts: Set<Part> | null): void, focus(): void, read(): void, seen(): void, destroy(): void }} SessionView
   * @returns {SessionView}
   */
  function createSessionView() {
    const state = createTranscript();
    const started = params();
    /** The session whose events the window shows, or null while it shows the journal. @type {string | null} */
    let session = null;
    /** The conversation's journal, as the window was given it or omp has reported it. */
    let file = started.sessionFile;
    /** What the journal said of the conversation, while asleep. @type {{ id: string, cwd: string | null, archived: boolean, harness: Harness, capabilities: readonly Capability[] } | null} */
    let asleep = null;
    /** Reading the journal (`load`): settles once what it says is known, or that it could not be read. @type {Promise<void>} */
    let loading = Promise.resolve();
    /** Waking the conversation: resolves with the session once it is ready. @type {Promise<string> | null} */
    let waking = null;
    let unsubscribe = () => {};
    /**
     * When the session last waited on its user (omp/activity.js) as they were looking at the
     * window (`reading`), and the last mark this window read.
     */
    let readLive = 0;
    let readSent = -Infinity;
    let seenAt = -Infinity;
    let closed = false;
    const ompId = () => (session ? daemon.meta(session)?.ompId : null) ?? asleep?.id ?? null;
    /** When the conversation became unread, unless this window has read that already. */
    const unreadSince = () => {
      const since = daemon.unreadSince(ompId());
      return since !== null && since > readSent ? since : null;
    };
    function markRead() {
      const id = ompId();
      const since = unreadSince();
      if (id === null || since === null) return;
      readSent = since;
      ctx.setUnread(false);
      daemon.markRead(id, since).catch(() => {});
    }
    /** omp's last request to fill the box that was carried out (none is, from replayed history). */
    let editorSeen = 0;
    /**
     * The message the user may send next, suggested as the agent handed its turn back
     * (daemon/reply-suggestion.js), and the item the conversation ended on then (`lastSaid`): the
     * empty box shows it greyed while the conversation still ends there, and Tab takes it.
     * @type {{ after: string, text: string } | null}
     */
    let suggestion = null;
    /** @type {Set<string>} */
    const openDetails = new Set();

    // ── skeleton ──
    const node = el('div', 'omp-session');
    const toolbar = el('div', 'omp-toolbar omp-agent-bar');
    const cwdEl = el('span', 'omp-cwd');
    const harnessTag = el('span', 'omp-harness-tag');
    harnessTag.hidden = true;
    const modelBtn = toolButton('model…');
    modelBtn.classList.add('omp-model');
    const thinkingBtn = toolButton('think…');
    const modeBtn = toolButton('mode…', 'omp-mode');
    modeBtn.hidden = true;
    // How far through its todo list the agent is, while a turn runs (omp/todos.js).
    const progressEl = el('span', 'omp-progress');
    const progressBar = el('progress');
    progressBar.setAttribute('aria-label', 'Tasks done');
    const progressCount = el('span', 'omp-progress-count');
    progressEl.append(progressBar, progressCount);
    progressEl.hidden = true;
    const contextEl = el('span', 'omp-meter');
    const costEl = el('span', 'omp-meter');
    // How long ago the conversation's latest message was, the user's or the agent's.
    const lastText = el('span');
    const lastEl = el('span', 'omp-last');
    lastEl.append(clockIcon(), lastText);
    const errorBadge = el('span', 'omp-badge-error', 'error');
    const spacer = el('span', 'omp-spacer');
    // The conversation's forks and the one it was forked from; forks start from `/fork <prompt>`
    // (a new tab) or by dragging Send onto the grid (where it is dropped).
    const forksBtn = toolButton('Forks', 'omp-forks');
    // What the conversation is for, in three sentences (daemon/recaps.js): a card under the
    // button while it is pointed at, pinned open by a click.
    const recapBtn = toolButton('Recap', 'omp-recap');
    const recapCard = el('div', 'recap-card omp-recap-card');
    recapCard.popover = 'auto';
    recapBtn.popoverTargetElement = recapCard;
    openOnHover({ toggle: recapBtn, menu: recapCard });
    recapCard.addEventListener('toggle', (event) => {
      if (/** @type {ToggleEvent} */ (event).newState === 'open') drawRecapCard();
    });
    /** Why the last Recap asked for here was refused, until the next. @type {string | null} */
    let recapFailed = null;
    const stopBtn = toolButton('Stop', 'omp-stop');
    // Shown only while the session's model has no account signed in to talk to it with.
    const signInBtn = toolButton('Sign in');
    toolbar.append(cwdEl, harnessTag, modelBtn, thinkingBtn, modeBtn, progressEl, contextEl, costEl, lastEl, errorBadge, spacer, signInBtn);
    // Previous/next response: in a long conversation, steps through the agent's answers.
    const navKey = MAC ? '⌘' : 'Ctrl+';
    const prevBtn = navButton('↑', `Previous response (${navKey}↑)`, () => toResponse('previous'));
    const nextBtn = navButton('↓', `Next response (${navKey}↓)`, () => toResponse('next'));
    // The conversation's own controls go in the window's top bar, for as long as it is shown.
    ctx.headActions.replaceChildren(prevBtn, nextBtn, forksBtn, recapBtn, recapCard, stopBtn);

    const strip = el('div', 'omp-strip');
    const loginStrip = el('div', 'omp-login');
    const banner = el('div', 'omp-banner');
    const transcript = el('div', 'omp-transcript');
    transcript.setAttribute('role', 'log');
    transcript.setAttribute('aria-live', 'polite');
    // The transcript follows new output, but no further than where the message it ends with
    // starts, when that is the agent's own (a response, or one still coming in): its start stays
    // at the top, read from there while the rest comes in below. Scrolling away stops it.
    let following = true;
    /** The message the transcript ends with, if the agent's and not narration (drawTranscript). @type {string | null} */
    let ending = null;
    /** The ending message the reader went on from, to the bottom: following it is following its end. @type {string | null} */
    let released = null;
    /** Whether the transcript's bottom is in view, as last measured (`locate`, `pin`). */
    let atBottom = true;
    // The unread line (omp/unread-line.js) marks where the news its user had not read begins.
    // Reading the conversation leaves it there; only news that lands unread moves it. While it
    // shows, following new output holds it at the top, ahead of the ending message, until the
    // reader goes on past it; one that comes in above where the transcript is going (a
    // conversation opened long after) never moves it there: the arrow at its head goes back.
    /** When the news the line marks began (daemon/unread.js `from`). @type {number | null} */
    let lineFrom = null;
    /** The line's key as drawn (drawTranscript), null while it has no place. @type {string | null} */
    let lineKey = null;
    /** The line following no longer holds at: gone on past, or out of view as it came. @type {string | null} */
    let lineReleased = null;
    /** The line weighed as it first showed (`weighLine`). @type {string | null} */
    let lineWeighed = null;
    /** Where a message drawn starts: its Response mark, else its first line. @param {string} key */
    const startOf = (key) => (drawn.get(`response:${key}`) ?? drawn.get(key))?.node ?? null;
    /** How far `at` is below the transcript's top edge (negative: scrolled past). @param {HTMLElement} at */
    const below = (at) => at.getBoundingClientRect().top - transcript.getBoundingClientRect().top - transcript.clientTop;
    const bottom = () => transcript.scrollHeight - transcript.clientHeight;
    /** The scroll position with `at` at the top, or the bottom if that is less far. @param {HTMLElement} at */
    const topAt = (at) => Math.max(0, Math.min(bottom(), transcript.scrollTop + below(at) - TOP_SLACK_PX));
    /** The ending message's start as the scroll position at it (`topAt`); null without one. */
    function holdAt() {
      const at = ending ? startOf(ending) : null;
      return at?.isConnected ? topAt(at) : null;
    }
    /** The unread line, while following holds the transcript at it. */
    function lineHold() {
      const at = lineKey !== null && lineKey !== lineReleased ? drawn.get(lineKey)?.node : null;
      return at?.isConnected ? at : null;
    }
    /**
     * A line just drawn holds only if it showed where the transcript was going: at or below its
     * top, or right above the response it is held at, which it marks.
     */
    function weighLine() {
      const at = lineKey !== null && lineKey !== lineWeighed ? drawn.get(lineKey)?.node : null;
      if (!at?.isConnected) return;
      lineWeighed = lineKey;
      const end = following && ending && ending !== released ? startOf(ending) : null;
      const target = !following ? transcript.scrollTop : end?.isConnected ? topAt(end) : bottom();
      if (at.nextElementSibling !== end && topAt(at) < target - HOLD_SLACK_PX) lineReleased = lineKey;
    }
    /**
     * Where the transcript is says what it does next: at the ending message's start or at the
     * bottom it follows new output, anywhere else it stays. Read from the position, not from who
     * moved it, so a scroll the browser makes itself (keeping what is in view where it was as
     * older items come in above) changes nothing.
     */
    function locate() {
      const top = transcript.scrollTop;
      atBottom = bottom() - top < BOTTOM_SLACK_PX;
      // Above the line it is read back from; at it, held there; past it, let go for good.
      const line = lineHold();
      if (line) {
        const at = topAt(line);
        if (top < at + HOLD_SLACK_PX) {
          following = top > at - HOLD_SLACK_PX;
          return;
        }
        lineReleased = lineKey;
      }
      const hold = holdAt();
      const atHold = hold !== null && Math.abs(top - hold) < HOLD_SLACK_PX;
      following = atHold || atBottom;
      // Both, where the message fits above the bottom: which of the two it follows stays as it was.
      if (atBottom && !atHold) released = ending;
      else if (atHold && !atBottom) released = null;
    }
    transcript.addEventListener('scroll', () => {
      locate();
      drawJump();
      drawTop(false);
    });
    // With its bottom out of view (scrolled up, or held at a response's start), a small arrow at
    // the transcript's foot goes to the latest; its ring spins while the agent works (the
    // window's outline says when it is done or asks).
    const jump = button('omp-jump', '', jumpToLatest);
    /**
     * Scrolls the transcript to `target()` in a quick glide (JUMP_MS, easing out; at once if the
     * user asks for less motion): the browser's own smooth scroll takes longer the further it
     * goes. The target is aimed at afresh each frame, as new output may move it.
     * @param {() => number} target @param {() => void} done
     */
    function glide(target, done) {
      const from = transcript.scrollTop;
      const start = performance.now();
      const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
      /** @param {number} now */
      const step = (now) => {
        const t = instant ? 1 : Math.min(1, (now - start) / JUMP_MS);
        transcript.scrollTop = from + (target() - from) * (1 - (1 - t) ** 3);
        if (t < 1) return void requestAnimationFrame(step);
        done();
      };
      requestAnimationFrame(step);
    }
    function jumpToLatest() {
      following = false; // the glide moves it, until it lands
      glide(bottom, () => {
        locate(); // at the bottom: follows new output again, past the start it was held at
        drawJump();
      });
    }
    jump.append(jumpIcon());
    const jumpWrap = el('div', 'omp-jump-wrap');
    jumpWrap.hidden = true;
    jumpWrap.append(jump);
    function drawJump() {
      jumpWrap.hidden = atBottom;
      if (atBottom) return;
      jump.classList.toggle('is-working', state.streaming);
      jump.setAttribute('aria-label', jump.title);
    }

    /** The keys of the responses as drawn (drawTranscript), in order, for ⌘↑ / ⌘↓ (toResponse). @type {string[]} */
    let responses = [];

    // A long response is held at its start, but going on to its end (the arrow at the foot, the
    // scrollbar) or the agent working on after it leaves that start far above: a small arrow at
    // the transcript's head goes back there while it is scrolled past. It is offered for a
    // response that ended in this window, watched or not, and for one still unread, and goes to
    // the unread line instead while the window has news it has not read; a click on it
    // (which reads the conversation), typing in the window or scrolling the transcript takes it away.
    /** The key of the latest turn's response as drawn (drawTranscript), if it has one. @type {string | null} */
    let lastResponse = null;
    /** Whether this window has drawn the agent at work since its last response: the next one ended here. */
    let sawWork = false;
    /** The response the arrow is offered for. @type {string | null} */
    let topOffered = null;
    /** The response whose arrow was taken away: it does not come back for it. @type {string | null} */
    let topTaken = null;
    const topBtn = button('omp-jump omp-jump-top', '', toResponseStart);
    topBtn.setAttribute('aria-label', 'Start of the response');
    topBtn.append(jumpIcon('up'));
    // Pressing it is not coming into the window (which would read it, and hide it, before the
    // click lands), and it keeps the focus where it was.
    topBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    const topWrap = el('div', 'omp-jump-wrap omp-jump-wrap-top');
    topWrap.hidden = true;
    topWrap.append(topBtn);
    /** Where the latest response starts. */
    const responseStart = () => (lastResponse ? startOf(lastResponse) : null);
    /** Whether the arrow is offered for the unread line, which it then goes back to, rather than the latest response. */
    const toLine = () => topOffered !== null && topOffered === lineKey;
    /** Where the arrow goes back to. */
    const topTarget = () => (toLine() ? (drawn.get(/** @type {string} */ (lineKey))?.node ?? null) : responseStart());
    /**
     * Offers the arrow for the latest response, or for the unread line while there is news this
     * window has not read, and shows it while that start is scrolled past, measured once every
     * window has drawn (ui/frame.js): after the transcript is pinned (`settle`) when it was
     * drawn, else as it is now.
     * @param {boolean} pin
     */
    function drawTop(pin) {
      if (state.streaming) sawWork = true;
      // While the window has news it has not read, the arrow is the unread line's alone.
      if (lineKey !== null && unreadSince() !== null) {
        if (lineKey !== topTaken) topOffered = lineKey;
      } else if (!state.streaming && lastResponse && (sawWork || unreadSince() !== null)) {
        sawWork = false;
        topOffered = lastResponse;
      }
      frame.measure(pin ? settle : placeTop);
    }
    /** Whether the arrow shows, from where its start is now; its write, if it changes. */
    function placeTop() {
      const at = topTarget();
      const line = toLine();
      const offered = line || (topOffered === lastResponse && !state.streaming);
      const hide = !(at?.isConnected && offered && topOffered !== topTaken && below(at) < 0);
      const label = line ? 'Where the unread part starts' : 'Start of the response';
      if (hide === topWrap.hidden && label === topBtn.getAttribute('aria-label')) return;
      return () => {
        topWrap.hidden = hide;
        topBtn.setAttribute('aria-label', label);
      };
    }
    /** The user is reading on their own (typing, scrolling): the arrow goes for what it was offered for. */
    function takeTop() {
      if (!topOffered || (topOffered !== lastResponse && !toLine())) return;
      topTaken = topOffered;
      topWrap.hidden = true;
    }
    node.addEventListener('keydown', takeTop);
    for (const type of ['wheel', 'touchmove']) transcript.addEventListener(type, takeTop, { passive: true });
    function toResponseStart() {
      const at = topTarget();
      const line = toLine() ? lineKey : null;
      takeTop();
      markRead();
      if (!at?.isConnected) return;
      following = false; // the glide moves it; landed on a response the transcript ends with, or the line, it is held there
      glide(
        () => transcript.scrollTop + below(at) - TOP_SLACK_PX,
        () => {
          // Taken to the line, the reader is held there as output comes in below it, though the
          // glide's own scrolls on the way up passed it.
          if (line !== null && line === lineKey) lineReleased = null;
          locate();
          drawJump();
        },
      );
    }
    /**
     * Follows new output: the transcript at its bottom, or less far down, where the unread line
     * is or the message it ends with starts. Reading the transcript's height lays the page out if
     * a draw changed it.
     */
    const pin = () => {
      if (!following || !ctx.shown) return;
      const line = lineHold();
      const hold = line ? topAt(line) : ending === released ? null : holdAt();
      transcript.scrollTop = hold ?? transcript.scrollHeight;
      atBottom = hold === null || bottom() - hold < BOTTOM_SLACK_PX;
    };
    /**
     * What the user sends shows as it lands: the transcript follows its end again, from wherever
     * it was read to, past the line and the start it was held at.
     */
    function followEnd() {
      following = true;
      released = ending;
      lineReleased = lineKey;
      frame.measure(settle);
    }
    /**
     * After a draw, once every window has drawn (ui/frame.js), so the page is laid out once for
     * them all: the transcript pinned while it follows new output (a scroll, which lays nothing
     * out again), then its two arrows placed, the one to the latest if the pin changed whether
     * the bottom is in view.
     */
    function settle() {
      if (!ctx.shown) return;
      weighLine();
      pin();
      const top = placeTop();
      if (jumpWrap.hidden === atBottom) return top;
      return () => {
        top?.();
        drawJump();
      };
    }
    // Heights keep changing after a draw: the dialogs and composer below resize the transcript,
    // and the latest item grows as it streams, or as its fonts, images and diagrams come in.
    // Re-pin whenever one moves. Only the transcript's box and its last item are watched (an
    // older item seldom changes, and watching thousands costs every frame), and an image coming
    // in anywhere re-pins too.
    const resizes = new ResizeObserver(() => {
      pin();
      if (jumpWrap.hidden !== atBottom) drawJump();
    });
    resizes.observe(transcript);
    transcript.addEventListener('load', () => frame.measure(settle), { capture: true });
    /** The last item drawn, watched by `resizes`. @type {Element | null} */
    let watched = null;
    /** @param {Element | null} last */
    function watchLast(last) {
      if (last === watched) return;
      if (watched) resizes.unobserve(watched);
      if (last) resizes.observe(last);
      watched = last;
    }
    /**
     * Scrolls the transcript so the previous or next response starts at its top, or to its very
     * top or bottom when there is none (omp/response-nav.js). Where that leaves it says whether it
     * follows new output (`locate`), at once, before the next draw re-pins. It counts
     * every response, so a transcript still coming in is drawn whole first, what was in view kept
     * where it was.
     * @param {'previous' | 'next'} direction
     */
    function toResponse(direction) {
      if (partial) {
        const oldest = transcript.firstElementChild;
        const was = oldest?.getBoundingClientRect().top ?? 0;
        drawTranscript(true);
        if (oldest) transcript.scrollTop += oldest.getBoundingClientRect().top - was;
      }
      const origin = transcript.getBoundingClientRect().top + transcript.clientTop - transcript.scrollTop;
      /** @type {number[]} */
      const tops = [];
      for (const key of responses) {
        const at = startOf(key);
        if (at?.isConnected) tops.push(at.getBoundingClientRect().top - origin - TOP_SLACK_PX);
      }
      const max = bottom();
      const target = responseTarget(tops, transcript.scrollTop, max, direction);
      transcript.scrollTop = target >= max ? transcript.scrollHeight : target;
      locate();
    }
    // ⌘↑ / ⌘↓ (Ctrl elsewhere) anywhere in the window, the message box too, where they would
    // move its caret to the start or end; an open suggestion list keeps its arrows.
    /** @param {KeyboardEvent} e */
    const onNavKey = (e) => {
      if (e.defaultPrevented || e.isComposing || e.shiftKey || e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      if (MAC ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      toResponse(e.key === 'ArrowUp' ? 'previous' : 'next');
    };
    node.addEventListener('keydown', onNavKey);
    ctx.headActions.addEventListener('keydown', onNavKey);
    const dialogs = el('div', 'omp-dialogs');
    const running = el('div', 'omp-running');
    running.hidden = true;
    const scheduled = el('div', 'omp-scheduled');
    scheduled.hidden = true;
    const planLine = el('div', 'omp-plan');
    planLine.hidden = true;
    const planChip = button('omp-chip is-plan');
    planLine.append(el('span', 'omp-label', 'Plan'), planChip);
    // A click shows the plan in a Plan window, a drag places one (ui/window-link.js).
    linkWindow(planChip, ctx, {
      type: 'plan',
      params: () => (ompId() === null ? null : { ompId: ompId(), name: daemon.plan(ompId())?.title ?? null }),
      same: (shown, wanted) => shown.ompId === wanted.ompId,
      label: (wanted) => (typeof wanted.name === 'string' ? wanted.name : 'Plan'),
    });
    const suggestions = createSuggestions();
    const composer = createComposer({
      pane: node,
      upload: (file, name) => daemon.uploadAttachment(file, name),
      onError: (text) => {
        addNote(state, 'error', 'attach', text);
        schedule();
      },
      // A `!` command runs where the harness supports shell commands.
      shellDir: () => (has('shell') ? { label: tildeHome(cwd(), home), path: cwd() } : null),
      // An attached image shows in the image viewer; any other file as a file window's tab.
      preview: (card) => {
        if (card.preview) showImage(card.preview, card.name);
        else if (card.path) ctx.openTab('file', { path: card.path, line: null });
      },
      // Kept for the conversation; while rewinding, what the box held before (see `rewind`).
      onChange: () => keepDraft(),
      // A comment card's edits reach the annotation highlighting its quote.
      onAnnotation: (id, comment) => void (comment === null ? notes.remove(id) : notes.update(id, { comment })),
    });
    const { draft, sendBtn } = composer;
    /** @param {string} what @param {unknown} err */
    const noteFailed = (what, err) => {
      addNote(state, 'error', 'annotation', `Could not ${what} the annotation: ${errorMessage(err)}`);
      schedule();
    };
    /**
     * This conversation's annotations (daemon/annotations.js); a change made in the transcript's
     * box reaches the comment's card too, if it is still waiting in the message box.
     * @type {import('../omp/selection-popup.js').AnnotationStore}
     */
    const notes = {
      anchor: (range, quote) => marks.anchor(range, quote),
      async add(annotation) {
        const id = ompId();
        if (id === null) return null;
        try {
          return (await daemon.addAnnotation(id, annotation)).id;
        } catch (err) {
          noteFailed('keep', err);
          return null;
        }
      },
      async update(note, patch) {
        const id = ompId();
        if (patch.comment !== undefined) composer.annotationChanged(note, patch.comment);
        if (id !== null) await daemon.updateAnnotation(id, note, patch).catch((err) => noteFailed('save', err));
      },
      async remove(note) {
        const id = ompId();
        composer.annotationChanged(note, null);
        if (id !== null) await daemon.deleteAnnotation(id, note).catch((err) => noteFailed('delete', err));
      },
    };
    const selectionPopup = attachSelectionPopup({
      host: node,
      transcript,
      listDir: listMentioned,
      annotations: notes,
      // The comment is kept as an annotation as it is posted, so its text is highlighted at once.
      onComment: async (quote, comment, _cite, anchor) => {
        const id = anchor ? await notes.add({ kind: 'comment', ...anchor, quote, comment, thread: [] }) : null;
        composer.addComment(quote, comment, id);
        draft.focus();
      },
      // Side questions go to omp's `btw`: answered from the session's context, never added to it.
      ask: btwQuestions({ daemon, wake, session: () => session, answers: (id) => state.sideAnswers.get(id) }),
      // Side questions require the `btw` capability.
      canAsk: () => has('btw'),
    });
    const marks = attachAnnotationMarks({ transcript, onOpen: (annotation, range) => selectionPopup.open(annotation, range) });
    node.append(toolbar, strip, loginStrip, banner, topWrap, transcript, jumpWrap, dialogs, running, scheduled, planLine, suggestions.root, composer.root);
    const highlight = attachDragHighlight({ host: node, transcript, enabled: () => settings.get().animatedSelection });
    const offHighlight = settings.subscribe(() => highlight.refresh());
    // A click on the pane that is not on a control, in a dialog omp asked for or in the
    // selection popup puts the caret in the message box, as in a terminal.
    focusOnClick(node, draft, '.omp-dialogs, .omp-quote-pop, .omp-quote-panel');

    const meta = () => (session ? daemon.meta(session) : null);
    const ready = () => meta()?.status === 'ready';
    /** Which harness profile holds this conversation (`omp`, `agy`, or a user profile id). */
    const harness = () => meta()?.harness ?? asleep?.harness ?? params().harness ?? 'omp';
    /** Human-readable name for this conversation's harness, from the daemon's profile registry. */
    const harnessLabel = () => daemon.harnesses().find((h) => h.id === harness())?.name ?? harness();
    /** Capabilities of this conversation: live from `SessionMeta`, else from its profile while asleep. */
    const capabilities = () =>
      meta()?.capabilities ??
      asleep?.capabilities ??
      daemon.harnesses().find((h) => h.id === harness())?.capabilities ??
      (harness() === 'omp' ? OMP_CAPABILITIES : ACP_BASE_CAPABILITIES);
    /** Whether this conversation supports capability `cap`. @param {Capability} cap */
    const has = (cap) => capabilities().includes(cap);
    /** The conversation's directory: where the agent runs, and where `!` commands run. */
    const cwd = () => params().cwd ?? meta()?.cwd ?? asleep?.cwd ?? '';
    /**
     * Whether the conversation is on disk, so it can be resumed or forked: read from its
     * journal, or a journal the session started from, or omp wrote a new one's as the model
     * replied, or (ACP, whose journal the daemon writes at start) a prompt was sent.
     */
    const saved = () =>
      asleep !== null || Boolean(meta()?.resume || meta()?.fork) || state.items.some((i) => (i.kind === 'assistant' && i.ended) || (i.kind === 'user' && harness() !== 'omp'));
    const forkable = () => Boolean(file) && saved() && has('fork');
    /**
     * A new conversation nothing was said in yet: a session of its own (not a journal being read,
     * resumed or forked), with no prompt, reply or `!` run, and nothing sent or queued to send.
     */
    const fresh = () =>
      session !== null &&
      !meta()?.resume &&
      !meta()?.fork &&
      !state.items.some((i) => i.kind === 'user' || i.kind === 'assistant' || i.kind === 'bash') &&
      state.waiting.length + state.queue.steering.length + state.queue.followUp.length === 0;
    /** Where the welcome card's tip falls among those true of its harness (omp/welcome.js), one per window's view of a conversation. */
    const tipRoll = Math.random();

    // ── awake or asleep ──
    /**
     * Shows session `id`'s events from the start: its history is the first thing in them (the
     * daemon fetched it), so whatever the window showed before is replaced. A conversation shown
     * from its journal stays on screen while omp wakes it: the session's events build a
     * transcript of their own until it is ready (its history replayed by then), and only then
     * take the window's place, so waking it never blanks the window.
     * @param {string} id
     */
    function follow(id) {
      unsubscribe();
      session = id;
      const keep = asleep !== null && state.items.length > 0;
      asleep = null;
      /** What the session's events build: the window's transcript, or one of their own until it is ready. */
      let target = keep ? createTranscript() : state;
      if (!keep) {
        Object.assign(state, createTranscript());
        clearDrawn();
      }
      let live = false;
      editorSeen = 0;
      unsubscribe = daemon.subscribe(id, (event) => {
        applyEvent(target, event);
        if (target !== state && event.kind === 'session' && event.meta.status !== 'starting') {
          Object.assign(state, target);
          target = state;
          clearDrawn();
        }
        // History, replayed now or (from a stream reopened for it) a moment later: requests to
        // fill the box in it were carried out already, and it is no news to read live. News is
        // read as it lands under its reader's eyes. News that landed while they were elsewhere,
        // the history included, waits for them to come into the window, even once they are
        // looking at it again.
        if (!live || daemon.replayed(event)) editorSeen = Math.max(editorSeen, target.editorText?.seq ?? 0);
        else if (reading()) readLive = awaitedAfter(readLive, event);
        // A turn handed back live, not replayed, gets a suggested reply.
        if (live && !daemon.replayed(event) && target === state) {
          const signal = signalOf(event);
          if (signal?.kind === 'turnEnd' && signal.handsBack) suggestNext();
        }
        schedule();
      });
      live = true;
      if (params().session !== id) ctx.setParams({ session: id });
      schedule();
    }

    /** Shows the conversation from its journal; one never saved (nothing was said) is no conversation: New. */
    function load() {
      const want = file;
      if (!want) return;
      loading = daemon
        .conversation(want)
        .then((conversation) => {
          if (closed || session !== null || file !== want) return;
          const h = conversation.harness ?? 'omp';
          const caps = conversation.capabilities ?? daemon.harnesses().find((p) => p.id === h)?.capabilities ?? (h === 'omp' ? OMP_CAPABILITIES : ACP_BASE_CAPABILITIES);
          asleep = { id: conversation.id, cwd: conversation.cwd, archived: conversation.archived === true, harness: h, capabilities: caps };
          seedConversation(state, conversation);
          schedule();
        })
        .catch((err) => {
          if (closed || session !== null || file !== want) return;
          if (err instanceof DaemonError && err.status === 404) {
            ctx.setParams({ session: null, sessionFile: null, name: null });
            return schedule();
          }
          addNote(state, 'error', 'conversation', errorMessage(err));
          schedule();
        });
    }

    /**
     * The session holding the conversation, once it is ready: this one (still starting, perhaps),
     * the one another window woke, or a new one resuming the journal (or, for a conversation omp
     * never saved, a new one in its directory). Rejects when omp cannot start.
     * @returns {Promise<string>}
     */
    function wake() {
      if (ready() && session) return Promise.resolve(session);
      waking ??= (async () => {
        // Whether there is a journal to resume is known once it has been read: woken any sooner
        // (the box focused as the window shows it), the conversation would start afresh instead.
        await loading;
        const own = meta();
        const running = own && isRunning(own) ? own.id : holding(file);
        const id = running ?? (await daemon.createSession(file && saved() ? { cwd: cwd() || '~', resume: file } : { cwd: cwd() || '~', workspace: ctx.workspace, harness: harness() })).id;
        if (id !== session) follow(id);
        await untilReady(daemon, id);
        return id;
      })().finally(() => {
        waking = null;
        schedule();
      });
      schedule();
      return waking;
    }

    // ── commands ──
    /**
     * Asks the daemon for something (`call`, given the session), waking the conversation first.
     * Failed answers are surfaced by the transcript (they come back through the stream); a
     * transport failure becomes a note here, under `label`, and null.
     * @template T @param {string} label @param {(session: string) => Promise<T>} call @returns {Promise<T | null>}
     */
    async function viaDaemon(label, call) {
      try {
        return await call(await wake());
      } catch (err) {
        addNote(state, 'error', label, errorMessage(err));
        schedule();
        return null;
      }
    }
    /** Sends one of omp's own commands (see `viaDaemon`). @param {Record<string, unknown>} command @returns {Promise<RpcResponse | null>} */
    const rpc = (command) => viaDaemon(String(command.type), (session) => daemon.rpc(session, command));

    // ── rewind ──
    // Rewind on one of the user's prompts puts it back in the box to reword, and marks what
    // sending would set aside; nothing reaches omp until then, so Undo (or Esc) only puts the
    // box back. Sending rewinds omp to just before the prompt (`branch`, which keeps the old
    // path in the journal) and sends the box as the prompt in its place.
    /** The prompt this window is rewinding to (`key` as the transcript has it now), and the box as it was before. @type {{ key: string, point: import('../omp/rewind.js').RewindPoint, draft: string } | null} */
    let rewind = null;

    // ── the unsent message, kept for the conversation (omp/drafts.js) ──
    const draftKey = () => conversationKey({ sessionFile: file, session: session ?? started.session });
    /** Keeps what the box holds; while rewinding, what it held before (see `rewind`). */
    function keepDraft() {
      const key = draftKey();
      if (key) writeDraft(key, rewind ? { ...composer.kept, text: rewind.draft } : composer.kept);
    }
    const kept = draftKey();
    if (kept) composer.load(readDraft(kept));

    const rewindBar = el('div', 'omp-rewind-bar');
    rewindBar.setAttribute('role', 'status');
    const rewindText = el('span', 'omp-rewind-text');
    rewindBar.append(rewindText, button('btn omp-rewind-undo', 'Undo', () => undoRewind()));
    /** Sends waiting for the transcript to be replaced after a rewind (`state.rewinds` passing `after`). @type {Array<{ after: number, resolve: () => void }>} */
    let reseedWaiters = [];

    transcript.addEventListener('click', (e) => {
      const target = /** @type {Element} */ (e.target).closest?.('.omp-rewind-btn');
      const key = /** @type {HTMLElement | null} */ (target?.closest('.omp-user'))?.dataset.key;
      if (key) startRewind(key);
    });

    /** @param {string} key */
    function startRewind(key) {
      if (state.streaming || !has('rewind')) return;
      const point = rewindPoint(state.items, key);
      if (!point) return;
      // Picking another prompt keeps the box as it was before the first.
      rewind = { key, point, draft: rewind?.draft ?? draft.value };
      composer.setText(point.text);
      hideSuggestions();
      draft.focus();
      schedule();
    }

    function undoRewind() {
      if (!rewind) return;
      composer.setText(rewind.draft);
      rewind = null;
      draft.focus();
      schedule();
    }

    /**
     * The prompt being rewound to, as the transcript has it now: found again by its place and
     * text when the transcript was replaced. Gone (another window rewound past it), the rewind
     * is over: there is nothing left to rewind to here.
     */
    function rewindKey() {
      if (rewind && !rewindPoint(state.items, rewind.key)) {
        const key = pointKey(state.items, rewind.point);
        if (key) rewind.key = key;
        else rewind = null;
      }
      return rewind?.key ?? null;
    }

    /** What drawRewind dimmed as set aside, to undim at the next draw. @type {Element[]} */
    let setAside = [];
    /** Marks the prompt being rewound to and dims what sending would set aside. */
    function drawRewind() {
      for (const n of setAside) n.classList.remove('is-set-aside');
      setAside = [];
      rewindBar.remove();
      const key = rewindKey();
      const point = key && rewindPoint(state.items, key);
      const at = key && drawn.get(key)?.node;
      if (!point || !at) return;
      rewindText.textContent = `Rewinding here: sending sets aside ${point.setAside} prompt${point.setAside === 1 ? '' : 's'} and what followed`;
      for (let n = /** @type {Element | null} */ (at); n; n = n.nextElementSibling) {
        n.classList.add('is-set-aside');
        setAside.push(n);
      }
      transcript.insertBefore(rewindBar, at);
    }

    /**
     * Rewinds omp to just before the prompt `key`, once omp's conversation is the one this
     * window shows; resolves once the transcript has been replaced, so the prompt sent next
     * lands after it. False, with a note why, when it did not rewind.
     * @param {string} key @returns {Promise<boolean>}
     */
    async function applyRewind(key) {
      const point = rewindPoint(state.items, key);
      const listed = point && (await rpc({ type: 'get_branch_messages' }));
      if (!point || !listed?.success) return false;
      const entryId = branchEntry(listed.data?.messages ?? [], point);
      if (!entryId) {
        addNote(state, 'error', 'rewind', 'Not rewound, and nothing sent: the agent’s conversation no longer matches this window’s.');
        schedule();
        return false;
      }
      const after = state.rewinds;
      const res = await rpc({ type: 'branch', entryId });
      if (!res?.success) return false;
      rewind = null;
      keepDraft();
      if (state.rewinds === after) await new Promise((resolve) => reseedWaiters.push({ after, resolve: () => resolve(undefined) }));
      return true;
    }

    /**
     * The prompt a `/improve <id>` draft sends: its catalog entry's brief, with why it was
     * suggested when it is a hint now; '' for an id the catalog does not hold, null for any
     * other draft.
     * @param {string} text
     */
    function improvementPrompt(text) {
      const id = improveId(text);
      if (id === null) return null;
      const { catalog, hints } = daemon.improvements();
      const entry = catalog.find((e) => e.id === id);
      return entry ? improvePrompt(entry, hints.find((h) => h.id === id)?.why ?? null) : '';
    }

    async function send() {
      // Commands this harness does not support (based on its capabilities) are refused clearly.
      const refused = !afreshCommand(draft.value) ? unsupportedCommand(draft.value, has, harness(), harnessLabel()) : null;
      if (refused) {
        hideSuggestions();
        followEnd();
        const last = state.items.at(-1);
        if (!(last?.kind === 'note' && last.text === refused)) addNote(state, 'warning', 'send', refused);
        return schedule();
      }
      // A bare `!` names no command: leave it in the box rather than run nothing.
      if (shellCommand(draft.value) === '') return;
      followEnd();
      // `/fork <prompt>` is the workbench's: a fork of this conversation, in a new tab.
      const forking = forkPrompt(draft.value);
      if (forking !== null) return forkInTab(forking);
      // So are `/new` and `/archive`: a new conversation in this one's place.
      const afresh = afreshCommand(draft.value);
      if (afresh) return startAfresh(afresh);
      // And `/btw <question>`: a side question, answered in the transcript, outside the conversation.
      const aside = btwQuestion(draft.value);
      if (aside !== null) return askAside(aside);
      // `/research <question>` is the workbench's too, and goes to omp as a prompt: the question,
      // then where the agent reads how deep research is done. Comments and files go with it.
      const research = researchPrompt(draft.value);
      if (research === '') {
        hideSuggestions();
        addNote(state, 'error', 'research', 'Nothing sent: say what to research, as in /research how do heat pumps compare with gas boilers in running cost.');
        return schedule();
      }
      // `/improve <id>` too: the brief of an entry of its user's improvement catalog, for the agent
      // to set up (daemon/improvements.js).
      const improvement = improvementPrompt(draft.value);
      if (improvement === '') {
        hideSuggestions();
        const ids = daemon.improvements().catalog.map((e) => e.id);
        addNote(state, 'error', 'improve', `Nothing sent: /improve takes an id from your improvement catalog${ids.length ? `, one of ${ids.join(', ')}` : ', which is empty'}.`);
        return schedule();
      }
      const improving = improvement ? improveId(draft.value) : null;
      const rewritten = research ?? improvement;
      // `/command` and `!shell` go as typed; comments and attachments wait for the next prompt, as
      // they do for `/improve`, whose brief is about the user's setup, not what they attached.
      const command = rewritten === null && isCommand(draft.value);
      // A file dropped a moment ago may still be on its way to the daemon: send it too.
      if (!command) await composer.settled();
      // Asleep, the message waits in the box while the conversation wakes, then goes.
      if (!ready()) {
        try {
          await wake();
        } catch (err) {
          addNote(state, 'error', 'wake', `The agent did not start: ${errorMessage(err)}`);
          return schedule();
        }
      }
      // The box may have been edited while the conversation woke: what it holds now is what goes.
      const outgoing = composer.compose(rewritten ? { withCards: research !== null, draft: (text) => (researchPrompt(text) ?? improvementPrompt(text)) || text } : { withCards: !command });
      const text = outgoing.message;
      if (!text) return;
      // A command runs as it would anyway; the rewind waits for a prompt.
      const rewindTo = command ? null : rewindKey();
      if (rewindTo && state.streaming) {
        addNote(state, 'error', 'rewind', 'Not rewound, and nothing sent: the agent is working. Stop it first, or Undo.');
        return schedule();
      }
      const taken = outgoing.take();
      hideSuggestions();
      if (rewindTo && !(await applyRewind(rewindTo))) return taken.restore();
      const shell = shellCommand(text);
      // A bare `.` goes to omp as its continue directive, a steer like any message while a turn
      // runs: the agent carries on with what it was doing instead of answering a prompt.
      const message = has('steer') ? outgoingPrompt(text) : text;
      const streamingBehavior = state.streaming ? (has('steer') ? 'steer' : 'followUp') : null;
      const taking =
        shell !== null
          ? rpc({ type: 'bash', command: shell }).then((res) => res?.success === true)
          : viaDaemon('prompt', (session) => daemon.prompt(session, message, streamingBehavior)).then((res) => {
              // omp says why on its stream; an ACP session's refusal comes only in the answer.
              if (res && !res.ok && harness() !== 'omp') {
                addNote(state, 'warning', 'send', res.error);
                schedule();
              }
              return res?.ok === true;
            });
      void taking.then((took) => {
        // A hint taken up, once the agent has it, is never offered again, sent from its card or typed.
        if (took && improving) void daemon.answerImprovement(improving, 'taken').catch(() => {});
        // Give it all back if the agent refused it and nothing new has been written since.
        if (!took && !leaving) taken.restore();
      });
    }

    /**
     * `/fork <prompt>`: opens a fork of this conversation as a new tab beside it, which gets
     * `prompt` (with the comment and file cards) once it is up, as dragging Send does where it is
     * dropped. The daemon forks a working conversation as of its last completed response.
     * @param {string} prompt
     */
    async function forkInTab(prompt) {
      hideSuggestions();
      if (!forkable()) {
        addNote(state, 'error', 'fork', `Not forked. ${NOTHING_TO_FORK}.`);
        return schedule();
      }
      await composer.settled();
      const outgoing = composer.compose({ withCards: true, draft: () => prompt });
      if (!outgoing.message) {
        addNote(state, 'error', 'fork', 'Not forked: say what the fork should do, as in /fork try the other approach.');
        return schedule();
      }
      outgoing.take();
      ctx.openTab('omp', { fork: file, cwd: cwd() || null, session: null, sessionFile: null, name: null, prompt: outgoing.message });
    }

    /**
     * `/btw <question>`: asks omp's `btw` a side question, answered from the conversation's
     * context without joining it; the question and its answer show where it was asked (the
     * transcript's `side` item, from omp's `btw_record`). The command leaves the box; its cards
     * wait for the next prompt. Asleep, the conversation wakes first.
     * @param {string} question
     */
    async function askAside(question) {
      hideSuggestions();
      if (!question) {
        addNote(state, 'error', 'btw', 'Ask what? Type the question after it, as in /btw what does this function return?');
        return schedule();
      }
      const outgoing = composer.compose({ withCards: false });
      const taken = outgoing.take();
      try {
        const res = await daemon.rpc(await wake(), { type: 'btw', question: composeSideQuestion(question) });
        if (res.success) return;
        addNote(state, 'error', 'btw', `The agent did not take the question: ${res.error ?? 'refused'}`);
      } catch (err) {
        addNote(state, 'error', 'btw', `The agent did not take the question: ${errorMessage(err)}`);
      }
      if (!leaving) taken.restore();
      schedule();
    }

    /**
     * `/new` and `/archive`: a new conversation in this window, in the same directory. The one it
     * showed stays in Sessions (and goes to sleep once idle, as any does), or with `/archive` is
     * archived first, as Sessions' Archive does; a conversation nothing was sent to has no
     * journal, so it is ended instead, either way. The command's own text leaves the box; the
     * rest of the draft (its cards) waits with the conversation it was written in.
     * @param {{ archive: boolean, rest: string }} command
     */
    async function startAfresh({ archive, rest }) {
      hideSuggestions();
      const name = archive ? '/archive' : '/new';
      if (rest) {
        addNote(state, 'error', archive ? 'archive' : 'new', `Nothing done: ${name} takes nothing after it.`);
        return schedule();
      }
      // Archiving a working conversation is refused (the daemon's 409): say why first.
      if (archive && saved() && state.streaming) {
        addNote(state, 'error', 'archive', 'Not archived: the agent is working. Stop it (Esc) or let it finish, then /archive.');
        return schedule();
      }
      const taken = composer.compose({ withCards: false }).take();
      const old = session;
      try {
        if (archive && file && saved()) await daemon.archivePastSession(file);
        else if (old && !saved()) await daemon.end(old);
        const meta = await daemon.createSession({ cwd: cwd() || '~', workspace: ctx.workspace, harness: harness() });
        focusNext = true;
        ctx.setParams({ session: meta.id, cwd: meta.cwd, sessionFile: null, name: null, harness: meta.harness === 'omp' ? null : meta.harness });
      } catch (err) {
        taken.restore();
        addNote(state, 'error', archive ? 'archive' : 'new', `${archive ? 'Not archived' : 'No new conversation'}: ${errorMessage(err)}`);
      }
      schedule();
    }

    async function stop() {
      if (!ready() || !state.streaming) return;
      const res = await viaDaemon('stop', (session) => daemon.stop(session));
      if (!res?.stopped) return;
      const texts = res.restored.map((t) => (isContinueDirective(t) ? '.' : t));
      if (texts.length) {
        composer.setText([...texts, draft.value].filter(Boolean).join('\n\n'));
        draft.focus();
      }
    }

    // ── menus (model, thinking, login) ──
    /**
     * Gives `anchor` a popover menu of what `load` lists, loaded afresh each time it opens.
     * @param {HTMLButtonElement} anchor @param {() => Promise<MenuEntry[]>} load
     * @param {{ filter?: boolean, className?: string, empty?: string }} [options] `className` places it (a top-bar menu); `empty` says why nothing is listed
     */
    function attachMenu(anchor, load, options = {}) {
      const menu = el('div', `omp-menu${options.className ? ` ${options.className}` : ''}`);
      menu.popover = 'auto';
      anchor.popoverTargetElement = menu;
      const isOpen = () => menu.matches(':popover-open');
      menu.addEventListener('toggle', (event) => {
        if (/** @type {ToggleEvent} */ (event).newState !== 'open') return menu.replaceChildren();
        menu.replaceChildren(el('p', 'omp-muted', 'Loading…'));
        load()
          .then((entries) => {
            if (!isOpen()) return;
            const list = el('div', 'omp-menu-list');
            const filter = el('input', 'omp-field');
            const fill = () => {
              const q = filter.value.trim().toLowerCase();
              list.replaceChildren(
                ...entries
                  .filter((e) => !q || e.label.toLowerCase().includes(q) || e.detail?.toLowerCase().includes(q))
                  .map((entry) => {
                    const item = button(`omp-menu-item${entry.current ? ' is-current' : ''}`);
                    item.append(el('span', '', entry.label));
                    if (entry.detail) item.append(el('span', 'omp-muted', entry.detail));
                    item.addEventListener('click', () => {
                      menu.hidePopover();
                      entry.pick();
                    });
                    if (entry.drag) {
                      const drag = entry.drag;
                      item.addEventListener('pointerdown', (e) => {
                        if (e.button === 0) drag(e, () => menu.hidePopover());
                      });
                    }
                    return item;
                  }),
              );
              if (!list.childElementCount) list.append(el('p', 'omp-muted omp-menu-empty', q ? 'Nothing to choose.' : (options.empty ?? 'Nothing to choose.')));
            };
            menu.replaceChildren();
            if (options.filter) {
              filter.type = 'search';
              filter.placeholder = 'Filter';
              filter.addEventListener('input', fill);
              // Esc closes the menu at once, where a search field would first clear itself.
              filter.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') menu.hidePopover();
              });
              menu.append(filter);
              filter.focus();
            }
            fill();
            menu.append(list);
          })
          .catch((err) => {
            if (isOpen()) menu.replaceChildren(el('p', 'omp-error', errorMessage(err)));
          });
      });
      anchor.after(menu);
    }

    /** @param {Record<string, unknown>} command @param {string} key */
    async function listFrom(command, key) {
      const res = await rpc(command);
      if (!res) throw new Error('daemon not reachable');
      if (!res.success) throw new Error(res.error ?? `${command.type} failed`);
      const list = res.data?.[key];
      return Array.isArray(list) ? list : [];
    }

    /**
     * An Antigravity setting's values (agy/transcript.js `ConfigOption`) as a menu's entries,
     * picking one sets it; a setting it does not offer lists nothing.
     * @param {string} category
     */
    function optionChoices(category) {
      const option = state.options.find((o) => o.category === category);
      if (!option) return [];
      return option.options.map((v) => ({
        label: v.name,
        current: v.value === option.currentValue,
        pick: () => void viaDaemon('option', (session) => daemon.setOption(session, option.id, v.value)),
      }));
    }

    attachMenu(
      modelBtn,
      async () =>
        harness() !== 'omp'
          ? optionChoices('model')
          : (await listFrom({ type: 'get_available_models' }, 'models')).map((m) => ({
              label: String(m?.name ?? m?.id ?? '?'),
              detail: `${m?.provider}/${m?.id}`,
              current: m?.provider === state.session.model?.provider && m?.id === state.session.model?.id,
              pick: () => void rpc({ type: 'set_model', provider: m?.provider, modelId: m?.id }),
            })),
      { filter: true },
    );

    attachMenu(thinkingBtn, async () =>
      harness() !== 'omp'
        ? optionChoices('thought_level')
        : (await listFrom({ type: 'get_available_thinking_levels' }, 'levels')).map((level) => ({
            label: String(level),
            current: level === state.session.thinkingLevel,
            pick: () => void rpc({ type: 'set_thinking_level', level }),
          })),
    );

    attachMenu(modeBtn, async () => {
      const modes = state.modes?.availableModes ?? [];
      return modes.map((m) => ({
        label: m.name,
        detail: m.description ?? undefined,
        current: m.id === state.modes?.currentModeId,
        pick: () => void viaDaemon('mode', (session) => daemon.setMode(session, m.id)),
      }));
    });

    const loginProviders = async () =>
      (await listFrom({ type: 'get_login_providers' }, 'providers'))
        .filter((p) => p?.available !== false)
        .map((p) => ({
          label: String(p?.name ?? p?.id),
          detail: p?.authenticated ? '✓ logged in' : undefined,
          current: Boolean(p?.authenticated),
          pick: () => void rpc({ type: 'login', providerId: p?.id }),
        }));
    attachMenu(signInBtn, loginProviders, { filter: true });

    // ── pull requests of the conversation's repository (widgets/github.js) ──
    /** The conversation, for a pull request window reviewing for it. */
    const asTarget = () => ({ sessionFile: file, session, cwd: cwd() });
    // Pull requests the conversation links or refers to (`#123`: of its directory's repository)
    // drag out of the transcript as pull request windows, and a click opens one on GitHub.
    const offPullDrag = attachPullDrag({ root: transcript, ctx, base: () => (cwd() ? { repo: githubRepo, cwd: cwd() } : null), parent: asTarget });
    // Text files the conversation names open in a file window: a shortened path is the file the
    // agent's tools named nearest the message it is in, else it is in the conversation's directory.
    const offFileRefs = attachFileRefs({
      root: transcript,
      ctx,
      cwd: () => cwd() || null,
      files: (ref) => toolFiles(state.items, state.tools, /** @type {HTMLElement | null} */ (ref.closest('.omp-msg'))?.dataset.key, cwd() || null),
    });
    /** The directory GitHub was last asked about, so it is asked once per directory. */
    let githubCwd = '';
    /** The GitHub repository (`owner/name`) that directory is in, once GitHub has said. @type {string | null} */
    let githubRepo = null;
    function checkGithub() {
      const dir = cwd();
      if (!dir || dir === githubCwd) return;
      githubCwd = dir;
      githubRepo = null;
      daemon
        .repos(dir)
        .then((found) => {
          if (githubCwd === dir && found.connected) githubRepo = found.repo;
        })
        .catch(() => {});
    }

    stopBtn.addEventListener('click', () => void stop());

    // ── forks (daemon/forks.js): the conversation this one was forked from, and its own ──
    /** Shows a conversation as a tab beside this one, or points at the window already showing it. @param {LeafParams} shown */
    function openRelative(shown) {
      const open = ctx.screen
        .get()
        .windows.find((w) => w.widget === 'omp' && ((shown.sessionFile && w.params?.sessionFile === shown.sessionFile) || (shown.session && w.params?.session === shown.session)));
      if (open) {
        ctx.outline([open.id]);
        setTimeout(() => ctx.outline([]), 1500);
        return;
      }
      ctx.openTab('omp', shown);
    }
    attachMenu(
      forksBtn,
      async () => {
        const forks = daemon.forks();
        const { parent, children } = relatives(forks, ompId());
        if (!parent && !children.length) return [];
        const past = new Map((await daemon.history()).map((s) => [s.id, s]));
        /** @type {Map<string, SessionMeta>} */
        const awake = new Map(daemon.sessions().flatMap((m) => (m.ompId && isRunning(m) ? [[m.ompId, m]] : [])));
        /** @param {string} id @param {string} relation @returns {MenuEntry[]} */
        const entry = (id, relation) => {
          const listed = past.get(id) ?? null;
          const meta = awake.get(id) ?? null;
          if (!listed && !meta) return []; // deleted or archived since
          // A fork by the title the daemon keeps for it: its journal's is its source's until
          // its first prompt has named it.
          const name = Object.hasOwn(forks, id) ? (forks[id].title ?? 'Fork, not named yet') : (listed?.title ?? listed?.firstPrompt ?? null);
          const label = name ?? 'Untitled';
          const shown = showConversation({ file: listed?.file ?? null, meta, cwd: listed?.cwd ?? null, name: Object.hasOwn(forks, id) ? forks[id].title : name });
          const unread = daemon.unreadSince(id) !== null;
          return [
            {
              label,
              detail: [relation, meta ? (meta.status === 'starting' ? 'starting' : 'awake') : null, unread ? 'unread' : null].filter(Boolean).join(' · '),
              pick: () => openRelative(shown),
              drag: (e, close) => ctx.dragWidget('omp', shown, e, { label, onEnd: ({ dropped }) => dropped && close() }),
            },
          ];
        };
        return [...(parent ? entry(parent, 'forked from') : []), ...children.flatMap((child) => entry(child, 'fork'))];
      },
      { className: 'omp-head-menu', empty: NO_FORKS },
    );
    // Whatever needs omp is about to: start it as the box is reached for, not once it is sent.
    draft.addEventListener('focus', () => {
      if (!ready()) wake().catch(() => {}); // send() says why, if the message cannot go
    });

    // ── composer: `/` commands and `@` files suggested as they are typed ──
    const files = createFileSuggest({
      draft,
      syntax: MENTIONS,
      list: suggestions,
      listDir: listMentioned,
      replace: (start, end, text) => composer.replace(start, end, text),
    });
    const pulls = createPullSuggest({
      draft,
      list: suggestions,
      repos: () => (cwd() ? daemon.repos(cwd()) : Promise.resolve({ connected: false, reason: 'the conversation has no directory yet' })),
      pulls: (repo) =>
        repo ? daemon.pulls({ repo }) : cwd() ? daemon.pulls({ cwd: cwd() }) : Promise.resolve({ connected: false, reason: 'the conversation has no directory yet' }),
      replace: (start, end, text) => composer.replace(start, end, text),
    });

    /** A path in a message names a file in the conversation's directory, unless it says otherwise. @param {string} dir */
    function listMentioned(dir) {
      return daemon.listFiles(/^[~/]/.test(dir) || !cwd() ? dir : `${cwd().replace(/\/$/, '')}/${dir}`);
    }

    function hideSuggestions() {
      files.close();
      pulls.close();
      suggestions.hide();
    }

    /** Suggests what the draft is starting to name: a slash command, a file after `@`, or a pull request after `#`. */
    function updateSuggestions() {
      const match = /^\/(\S*)$/.exec(draft.value);
      if (!match) {
        if (!files.update() && !pulls.update()) suggestions.hide();
        return;
      }
      files.close();
      pulls.close();
      const q = match[1].toLowerCase();
      const starts = (/** @type {SlashCommand} */ c) => [c.name, ...c.aliases].some((n) => n.toLowerCase().startsWith(q));
      const contains = (/** @type {SlashCommand} */ c) => [c.name, ...c.aliases].some((n) => n.toLowerCase().includes(q));
      // Workbench commands offered according to what this session supports.
      const own = [
        ...(has('fork') ? [FORK_COMMAND] : []),
        ...(has('btw') ? [BTW_COMMAND] : []),
        ...AFRESH_COMMANDS,
        ...(harness() === 'omp' ? [RESEARCH_COMMAND, IMPROVE_COMMAND] : []),
      ];
      const all = [...own, ...state.commands.filter((c) => !OWN_COMMANDS.has(c.name))];
      const commands = [...all.filter(starts), ...all.filter((c) => !starts(c) && contains(c))].slice(0, MAX_SUGGESTIONS);
      suggestions.show(
        commands.map((c) => {
          const cells = [el('span', 'omp-suggestion-name', `/${c.name}`)];
          if (c.aliases.length) cells.push(el('span', 'omp-muted', c.aliases.map((a) => `/${a}`).join(' ')));
          if (c.hint) cells.push(el('span', 'omp-suggestion-hint', c.hint));
          if (c.description) cells.push(el('span', 'omp-suggestion-desc', c.description));
          return { cells, pick: () => complete(c) };
        }),
      );
    }

    /** @param {SlashCommand} command */
    function complete(command) {
      composer.setText(`/${command.name} `);
      hideSuggestions();
      draft.focus();
    }

    /**
     * The key of the conversation's last item, past the notes (the title the daemon asks omp for
     * after a first turn, say) and side questions that land after a turn without moving it on.
     */
    const lastSaid = () => state.items.findLast((i) => i.kind !== 'note' && i.kind !== 'side')?.key;
    /** The suggested reply, while the conversation still ends where it did when it was suggested. */
    const offered = () => (suggestion && !state.streaming && suggestion.after === lastSaid() ? suggestion.text : null);

    /**
     * Asks for a suggested reply to the turn just handed back, from the user's three latest
     * prompts and the agent's text since the last; none while a draft is being typed.
     */
    function suggestNext() {
      suggestion = null;
      const after = lastSaid();
      const start = state.items.findLastIndex((i) => i.kind === 'user' && !i.byAgent);
      // A quiet scheduled run hands nothing back to its user: no reply to suggest.
      const prompt = state.items[start];
      if (prompt?.kind === 'user' && readScheduled(prompt.text)?.quiet) return;
      const reply = state.items
        .slice(start + 1)
        .flatMap((i) => (i.kind === 'assistant' ? i.blocks.flatMap((b) => (b.kind === 'text' && b.text.trim() ? [b.text.trim()] : [])) : []))
        .join('\n\n');
      if (!after || !reply || draft.value) return;
      const prompts = state.items.flatMap((i) => (i.kind === 'user' && !i.byAgent ? [i.text] : [])).slice(-3);
      daemon.suggestReply(prompts, reply).then(
        (text) => {
          if (!text || lastSaid() !== after) return;
          suggestion = { after, text };
          schedule();
        },
        () => {},
      );
    }

    const history = createPromptHistory(() => sentPrompts(state.items, state.waiting));
    draft.addEventListener('input', updateSuggestions);
    draft.addEventListener('keydown', (e) => {
      // An open suggestion list takes the arrows, Tab and Enter first; closed, Up and Down
      // step through what was sent, as in omp's own editor (omp/prompt-history.js).
      if (e.isComposing || suggestions.key(e)) return;
      const plain = !(e.shiftKey || e.altKey || e.metaKey || e.ctrlKey);
      // Tab in the empty box takes the suggested reply, before it would indent.
      const offer = e.key === 'Tab' && plain && !draft.value ? offered() : null;
      if (offer) {
        e.preventDefault();
        composer.setText(offer);
        return;
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && plain && draft.selectionStart === draft.selectionEnd) {
        const older = e.key === 'ArrowUp';
        const text = history.step(older ? 'older' : 'newer', draft.value, draft.selectionStart);
        if (text !== null) {
          e.preventDefault();
          composer.setText(text);
          // Up opens an entry at its top and Down at its bottom, so one press steps one entry.
          const at = older ? 0 : text.length;
          draft.setSelectionRange(at, at);
        }
        return;
      }
      // On a touch screen Enter is a new line, as its keyboard shows it; Send sends.
      if (e.key === 'Enter' && !e.shiftKey && !coarse.matches) {
        e.preventDefault();
        void send();
      } else if (e.key === 'Escape') {
        if (suggestions.open) hideSuggestions();
        else if (rewind) undoRewind();
        else if (state.streaming) void stop();
        // Dismissed, so Esc then Tab leaves the box here too (ui/indent.js).
        else if (offered()) {
          suggestion = null;
          drawComposer();
        }
      }
    });
    // A touch screen has no Tab: a tap on the grey suggestion takes it, and a tap beside it only
    // puts the caret in the box, to type something else.
    draft.addEventListener('click', (e) => {
      const offer = coarse.matches && !draft.value ? offered() : null;
      if (offer && e.offsetX <= suggestionEnd(offer)) composer.setText(offer);
    });
    /** Where the grey `text` ends in the empty box, from its left edge: the box's padding, then the text in its font. @param {string} text */
    function suggestionEnd(text) {
      const style = getComputedStyle(draft);
      const measure = document.createElement('canvas').getContext('2d');
      if (!measure) return Infinity;
      measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return parseFloat(style.paddingLeft) + measure.measureText(text).width;
    }
    sendBtn.addEventListener('click', () => void send());
    // Dragging Send sends the message in a fork instead: a new window, placed where it is
    // dropped, continuing a copy of this conversation (named anew by its first prompt, by the
    // daemon). This box lets go of it once it is placed.
    sendBtn.addEventListener('pointerdown', (e) => {
      // A bare `/research` is no prompt, here as on Send; `/improve` is set up in this conversation.
      if (e.button !== 0 || sendBtn.disabled || !forkable() || afreshCommand(draft.value) || researchPrompt(draft.value) === '' || improveId(draft.value) !== null) return;
      // A fork takes `/fork`'s prompt, or `/research`'s, as Send here would send it.
      const prompt = forkPrompt(draft.value) ?? researchPrompt(draft.value);
      const outgoing = prompt !== null ? composer.compose({ withCards: true, draft: () => prompt }) : composer.compose({ withCards: !isCommand(draft.value) });
      const line = outgoing.message.replace(/\s+/g, ' ').trim();
      ctx.dragWidget('omp', { fork: file, cwd: cwd() || null, session: null, sessionFile: null, name: null, prompt: outgoing.message || null }, e, {
        label: line ? `Fork: ${line.length > 40 ? `${line.slice(0, 39)}…` : line}` : 'Fork',
        onEnd: ({ dropped }) => {
          if (!dropped) return;
          outgoing.take();
          hideSuggestions();
        },
      });
    });

    // ── drawing ──
    /** What is drawn, by key: transcript items, and decision reviews (`review:<prompt time>`, `rev` their JSON). @type {Map<string, { rev: number | string, node: HTMLElement }>} */
    const drawn = new Map();
    /** @type {Map<string, HTMLElement>} */
    const dialogNodes = new Map();
    let runningKey = '';
    let scheduledKey = '';
    let planKey = '';
    /** Ticks the Running line's times while it shows. @type {ReturnType<typeof setInterval> | null} */
    let runningTimer = null;
    /** Ticks a running compaction's time in the transcript while one runs. @type {ReturnType<typeof setInterval> | undefined} */
    let compactionTimer;
    /** When the conversation's latest message was sent (omp's timestamp), if one says. @type {number | null} */
    let lastAt = null;
    /** Says again each second how long ago that was, while the window shows. */
    const lastTimer = setInterval(() => ctx.shown && tickLast(), 1000);
    function tickLast() {
      lastEl.hidden = lastAt === null;
      if (lastAt === null) return;
      setText(lastText, `${agoPrecise(Date.now() - lastAt)} ago`);
    }
    let stripKey = '';
    let bannerKey = '';
    let loginKey = '';
    /** How the transcript was drawn (which view), so changing it redraws every item. */
    let drawnView = '';
    // The daemon's news of this conversation as last drawn or heard, so news of others redraws
    // nothing here (`concerns`): its side questions, decision reviews, annotations and forks,
    // the session holding it, since when it is unread, and what its agent is doing.
    /** @type {unknown} */
    let drawnAsides = null;
    /** @type {unknown} */
    let drawnDecisions = null;
    /** @type {unknown} */
    let drawnAnnotations = null;
    /** Whether the transcript was drawn with every scheduled run in full (the main-chat switch). */
    let drawnMainChat = false;
    let forksKey = '';
    /** The recap state the Recap button was last drawn from. @type {import('../../daemon/recaps.js').RecapState | null | undefined} */
    let drawnRecap;
    /** @type {unknown} */
    let heardMeta = null;
    /** @type {string | null} */
    let heardHolding = null;
    /** @type {number | null} */
    let heardUnread = null;
    /** @type {WindowActivity} */
    let heardActivity = null;
    /** Stands in for the hidden work of a running turn when only responses show. */
    const workingEl = el('div', 'omp-working');
    workingEl.setAttribute('role', 'status');

    /** Forgets every item drawn, so the next draw builds them all afresh. */
    function clearDrawn() {
      for (const entry of drawn.values()) entry.node.remove();
      drawn.clear();
      watchLast(null);
    }

    /** Whether the last draw left older items for the next frame (drawTranscript). */
    let partial = false;

    /**
     * Draws the transcript: what changed, newest first, the rest left for the next frame once
     * this one has done its share (DRAW_LEAST, DRAW_MS), unless `whole`, for what reads all of it.
     * @param {boolean} [whole]
     */
    function drawTranscript(whole = false) {
      const start = performance.now();
      rewindBar.remove(); // items are placed each before the next; drawRewind puts it back
      const asides = daemon.asides(ompId());
      drawnAsides = asides;
      addAsides(state, asides ?? []);
      const { onlyResponses } = settings.get();
      const view = onlyResponses ? 'responses' : 'work';
      if (view !== drawnView) {
        drawnView = view;
        clearDrawn();
      }
      // omp's continue directive (a `.` sent) is never shown, in any view. Quiet scheduled runs
      // fold into a line, unless the conversation shows its runs in its main chat.
      drawnMainChat = daemon.inMainChat(file);
      const visible = state.items.filter((i) => i.kind !== 'user' || !i.continues);
      const everything = drawnMainChat ? visible : foldQuietRuns(visible, { open: openDetails, streaming: state.streaming });
      const folded = onlyResponses ? null : compactWork(everything);
      // A turn still running has the agent at it: its latest stretch of work still goes, and a
      // turn with nothing to show yet says it is working. A quiet run under way is not work for
      // its user, and its line says it is going.
      const last = folded?.at(-1);
      const liveWork = state.streaming && last?.kind === 'work' ? last.key : null;
      /** @type {{ items: Array<Item | WorkItem | RunsItem>, working: { steps: number } | null }} */
      const shown = folded ? { items: folded, working: state.streaming && last?.kind === 'user' ? { steps: 0 } : null } : promptsAndResponses(everything, state.streaming);
      if (everything.some((i) => i.kind === 'runs' && i.runs.some((r) => r.going))) shown.working = null;
      // Every response, for ⌘↑ / ⌘↓ (toResponse); the latest turn's, for the arrow back to its
      // start (drawTop); and the message the transcript ends with, held at its start (pin): a
      // response or one still coming in, with none of the agent's work after it. What only omp
      // adds after it (a note, a compaction, a message injected) leaves it the ending one.
      responses = [];
      lastResponse = null;
      ending = null;
      for (const item of shown.items) {
        if ((item.kind === 'user' && !item.byAgent) || item.kind === 'runs') lastResponse = ending = null;
        else if (item.kind === 'assistant') {
          if (isResponse(item)) {
            responses.push(item.key);
            lastResponse = item.key;
          }
          ending = isNarration(item) ? null : item.key;
        } else if (item.kind === 'work' && item.parts.some((part) => part.kind !== 'note')) ending = null;
      }
      const itemCtx = { tools: state.tools, open: openDetails };
      // Each turn's decision review shows where the turn ends, before the item at its index;
      // one that found no decisions shows nothing.
      const decisions = daemon.decisions(ompId());
      drawnDecisions = decisions;
      /** @type {Map<number, Entry[]>} */
      const reviews = new Map();
      for (const { index, at, review } of placeReviews(shown.items, decisions ?? {})) {
        if (review.status === 'done' && review.decisions.length === 0) continue;
        const here = reviews.get(index) ?? [];
        here.push({ key: `review:${at}`, rev: JSON.stringify(review), render: () => renderReview(review) });
        reviews.set(index, here);
      }
      // A response after the agent's work starts under a quiet mark, so the answer stands apart;
      // a message still coming in after it has the mark's room, the mark itself if it ends as one.
      const starts = responseStarts(shown.items, state.streaming);
      /** @type {Entry[]} */
      const entries = [];
      // A new conversation, nothing said in it yet, opens on the welcome card, as omp's TUI does.
      if (fresh()) {
        // An improvement hint takes the tip's place: omp conversations only, as `/improve` briefs omp's agent.
        const isOmp = harness() === 'omp';
        const hint = isOmp ? (daemon.improvements().hints[0] ?? null) : null;
        const answer = (/** @type {string} */ id, /** @type {'later' | 'never'} */ action) =>
          void daemon.answerImprovement(id, action).catch((err) => {
            addNote(state, 'error', 'improve', `Not saved: ${errorMessage(err)}`);
            schedule();
          });
        entries.push({
          key: 'welcome',
          rev: `${version ?? ''}:${harness()}:${hint ? `${hint.id}:${hint.why}` : ''}`,
          render: () =>
            renderWelcome(pickTip(tipRoll, isOmp), version, hint && {
              ...hint,
              // What the box holds stays: the brief goes on its own, and the text comes back after,
              // or in its place when nothing went (the agent did not start, the id is gone).
              setUp: async () => {
                const before = composer.text;
                const command = `/improve ${hint.id}`;
                composer.setText(command);
                await send();
                if (!composer.text || composer.text === command) composer.setText(before);
              },
              later: () => answer(hint.id, 'later'),
              never: () => answer(hint.id, 'never'),
            }),
        });
      }
      const lineAt = lineFrom === null ? -1 : unreadLineAt(shown.items, lineFrom);
      lineKey = lineAt === -1 ? null : `unread:${lineFrom}`;
      shown.items.forEach((item, i) => {
        for (const review of reviews.get(i) ?? []) entries.push(review);
        if (i === lineAt) entries.push({ key: `unread:${lineFrom}`, rev: 0, render: renderUnreadLine });
        const start = starts.get(item.key);
        if (start) entries.push({ key: `response:${item.key}`, rev: start, render: () => renderResponseMark(start === 'coming') });
        entries.push(
          item.kind === 'work'
            ? { key: item.key, rev: item.key === liveWork ? `${item.rev}:live` : item.rev, render: () => renderWork(item, itemCtx, item.key === liveWork) }
            : item.kind === 'runs'
              ? // The line opens and closes itself, keeping the focus: only its runs build it again.
                {
                  key: item.key,
                  rev: JSON.stringify(item.runs),
                  render: () =>
                    renderRuns(item, (open) => {
                      if (open) openDetails.add(item.key);
                      else openDetails.delete(item.key);
                      schedule('transcript');
                    }),
                }
              : { key: item.key, rev: item.rev, render: () => renderItem(item, itemCtx) },
        );
      });
      for (const review of reviews.get(shown.items.length) ?? []) entries.push(review);
      // What was sent and omp has yet to add to the conversation (it compacts first), then what
      // omp holds to send later, end the transcript, as the prompts they will be.
      for (const { id, text } of state.waiting) {
        const which = state.compacting ? 'compacting' : 'sending';
        entries.push({ key: `waiting:${id}`, rev: `${which}:${text}`, render: () => renderPending(text, which, isContinueDirective(text), null) });
      }
      for (const which of /** @type {const} */ (['steering', 'followUp'])) {
        state.queue[which].forEach((text, i) => {
          const actions =
            harness() === 'omp'
              ? {
                  // omp stops the step under way (tools it runs go on in the background) and carries on
                  // at once with everything it holds, as its own TUI's empty Enter does.
                  sendNow: () => void rpc({ type: 'abort_and_deliver_queue' }),
                  cancel: () => void rpc({ type: 'remove_queued_message', message: text, queue: which }),
                }
              : null;
          entries.push({ key: `pending:${which}:${i}`, rev: text, render: () => renderPending(text, which, isContinueDirective(text), actions) });
        });
      }
      // What is no longer shown goes first: left until the rest is placed, it would stand between
      // items that are now neighbours, and placing them would move one. A moved node loses the
      // focus of what is in it, such as the box of a comment being written on a reply.
      const keys = new Set(entries.map((e) => e.key));
      for (const [key, entry] of drawn) {
        if (!keys.has(key)) {
          entry.node.remove();
          drawn.delete(key);
        }
      }
      // Newest first, each put before the one after it, so what is left for later leaves no gap;
      // an item changed but left for later shows as it was until then.
      let built = 0;
      partial = false;
      /** @type {Element | null} */
      let next = workingEl.parentNode === transcript ? workingEl : null;
      for (let i = entries.length - 1; i >= 0; i--) {
        const { key, rev, render } = entries[i];
        let entry = drawn.get(key);
        if (!entry || entry.rev !== rev) {
          if (!whole && built >= DRAW_LEAST && performance.now() - start > DRAW_MS) partial = true;
          else {
            const fresh = render();
            entry?.node.replaceWith(fresh);
            entry = { rev, node: fresh };
            drawn.set(key, entry);
            built++;
          }
        }
        if (!entry) continue;
        if (entry.node.parentNode !== transcript || entry.node.nextSibling !== next) transcript.insertBefore(entry.node, next);
        next = entry.node;
      }
      watchLast(entries.length ? (drawn.get(entries[entries.length - 1].key)?.node ?? null) : null);
      if (shown.working) {
        const { steps } = shown.working;
        workingEl.textContent = steps ? `Working… ${steps} step${steps === 1 ? '' : 's'}` : 'Working…';
        if (transcript.lastElementChild !== workingEl) transcript.append(workingEl);
      } else {
        workingEl.remove();
      }
      transcript.classList.toggle('is-streaming', state.streaming);
      tickCompaction();
      drawRewind();
      drawMarks();
      if (partial) schedule('transcript');
    }

    /** The highlights of the conversation's annotations (omp/annotation-marks.js). */
    function drawMarks() {
      const annotations = daemon.annotations(ompId());
      drawnAnnotations = annotations;
      marks.draw(annotations ?? []);
    }

    function drawDialogs() {
      const ids = new Set(state.dialogs.map((d) => d.id));
      for (const [id, n] of dialogNodes) {
        if (!ids.has(id)) {
          n.remove();
          dialogNodes.delete(id);
        }
      }
      for (const dialog of state.dialogs) {
        if (dialogNodes.has(dialog.id)) continue;
        // The daemon reports the answer as `sent` before it replies, which removes the dialog.
        const n = renderDialog(dialog, (payload) => {
          // A dialog only comes from a session that is awake.
          daemon.respondUi(/** @type {string} */ (session), { type: 'extension_ui_response', id: dialog.id, ...payload }).catch((err) => {
            addNote(state, 'error', 'dialog', errorMessage(err));
            schedule();
          });
        }, { listDir: listMentioned, cwd: cwd() || null });
        dialogNodes.set(dialog.id, n);
        dialogs.append(n);
      }
      dialogs.hidden = state.dialogs.length === 0;
    }

    /**
     * The shells and subagents running now, each with how long it has run (omp/running-work.js);
     * a subagent's chip shows its work in a Subagent window (omp/subagents.js).
     */
    function drawRunning() {
      const work = runningWork(state);
      const key = JSON.stringify([work, file, session]);
      if (key === runningKey) return;
      runningKey = key;
      running.replaceChildren(
        ...runningChips(work, ctx, {
          subagent: (agent) => (file ? subagentJournal(file, agent) : null),
          shell: (w) => ({ sessionFile: file, session, subagent: null, call: w.call, name: w.label }),
        }),
      );
      running.hidden = work.length === 0;
      tickRunning();
      if (work.length && !runningTimer) runningTimer = setInterval(tickRunning, 1000);
      else if (!work.length && runningTimer) {
        clearInterval(runningTimer);
        runningTimer = null;
      }
    }
    function tickRunning() {
      if (ctx.shown) tickChips(running); // else drawn again as it is shown
    }

    /** While a compaction runs, says how long it has run, again each second (items-view.js `tickCompactions`). */
    function tickCompaction() {
      if (state.compacting && !compactionTimer) compactionTimer = setInterval(() => ctx.shown && tickCompactions(transcript), 1000);
      else if (!state.compacting && compactionTimer) {
        clearInterval(compactionTimer);
        compactionTimer = undefined;
      }
    }

    /**
     * The prompts scheduled for this conversation, soonest first, and what the Scheduled line says
     * of each; how many runs they sent and how many quiet ones its user has yet to see; and whether
     * the conversation shows its runs in its main chat.
     */
    function scheduledNow() {
      const at = Date.now();
      const tasks = daemon
        .schedule()
        .filter((t) => (t.target.sessionFile ? t.target.sessionFile === file : t.target.session !== null && t.target.session === session))
        .sort((a, b) => a.dueAt - b.dueAt);
      const { runs, unseen } = daemon.runCounts(file);
      const mainChat = daemon.inMainChat(file);
      const shown = tasks.map((t) => ({
        id: t.id,
        title: t.title,
        when: t.paused ? 'paused' : whenLabel(t.dueAt, at),
        missed: t.missedAt !== null,
        failed: Boolean(t.error),
        notify: t.notify,
        every: t.every ? duration(t.every.ms) : null,
      }));
      return { tasks, shown, runs, unseen, mainChat, key: JSON.stringify([shown, runs, unseen, mainChat, file]) };
    }

    /**
     * The prompts scheduled for this conversation (its agent's `schedule` tool), soonest first,
     * each with when it runs (and how often, for one that repeats), a bell for one that notifies
     * its user, and an × that removes it: it never runs, and nothing wakes the agent. A click on
     * one shows it in a Scheduled prompt window, to read whole and edit; a drag places one. Then
     * the runs they sent: a ◷ chip counting the quiet ones its user has yet to see (`Runs` once
     * none is left), which shows them in a Scheduled runs window; and Runs in chat, which shows
     * every run in the chat, each sent as a notify run, instead of folding quiet ones away.
     */
    function drawScheduled() {
      const { tasks, shown, runs, unseen, mainChat, key } = scheduledNow();
      if (key === scheduledKey) return;
      scheduledKey = key;
      /** @type {HTMLElement[]} */
      const chips = tasks.map((t, i) => {
        const { when, missed, failed, notify, every } = shown[i];
        const time = missed ? `missed · ${when}` : when;
        const c = el('span', `omp-chip is-scheduled${missed ? ' is-missed' : ''}${failed ? ' is-failed' : ''}`);
        const open = button('omp-chip-open');
        open.append(el('span', 'omp-chip-kind', every ? `${time} · every ${every}` : time), ...(notify ? [bellIcon()] : []), el('span', 'omp-chip-text', t.title));
        linkScheduled(open, ctx, t);
        open.setAttribute('aria-label', scheduledLabel(t, when));
        const remove = button('omp-chip-remove', '', () => {
          remove.disabled = true;
          daemon.unschedule(t.id).catch((err) => {
            remove.disabled = false;
            addNote(state, 'error', 'schedule', `Could not remove the scheduled prompt: ${errorMessage(err)}`);
            schedule();
          });
        });
        remove.append(crossIcon());
        remove.setAttribute('aria-label', `Remove the prompt scheduled for ${when}`);
        c.append(open, remove);
        return c;
      });
      if (runs) {
        const chip = button(`omp-chip is-link is-runs${unseen ? ' is-unseen' : ''}`);
        if (unseen) chip.append(clockIcon(), el('span', 'omp-chip-kind', String(unseen)));
        else chip.append(el('span', 'omp-chip-text', 'Runs'));
        chip.setAttribute('aria-label', unseen ? `${unseen} quiet scheduled run${unseen === 1 ? '' : 's'} you have not seen. Opens them` : 'Scheduled runs. Opens them');
        linkRuns(chip, ctx, () => (file ? { sessionFile: file, name: params().name } : null));
        chips.push(chip);
      }
      // A conversation without a journal yet has nothing to name it by.
      if (file) {
        const journal = file;
        const toggle = button('omp-runs-switch', 'Runs in chat', () => {
          toggle.disabled = true;
          daemon.setMainChat(journal, !mainChat).catch((err) => {
            toggle.disabled = false;
            addNote(state, 'error', 'schedule', `Could not change where scheduled runs show: ${errorMessage(err)}`);
            schedule();
          });
        });
        toggle.setAttribute('aria-pressed', String(mainChat));
        chips.push(toggle);
      }
      scheduled.replaceChildren(el('span', 'omp-label', 'Scheduled'), ...chips);
      scheduled.hidden = tasks.length === 0 && runs === 0;
    }

    /** This conversation's plan as the Plan line shows it; none while plans are switched off (Config), even one kept before. */
    function planNow() {
      const plan = daemon.settings()?.plans === false ? null : daemon.plan(ompId());
      const progress = plan ? todoProgress(plan.todo) : null;
      const shown = plan ? { title: plan.title, done: progress?.done ?? 0, total: progress?.total ?? 0, current: progress?.current ?? null } : null;
      return { shown, key: JSON.stringify(shown) };
    }

    /** This conversation's plan, if its agent keeps one: its title, how far its steps are, and the one under way. */
    function drawPlan() {
      const { shown, key } = planNow();
      if (key === planKey) return;
      planKey = key;
      planLine.hidden = !shown;
      if (!shown) return;
      const parts = [el('span', 'omp-chip-kind', shown.total ? `${shown.done}/${shown.total}` : 'plan'), el('span', 'omp-chip-text', shown.title)];
      if (shown.current) parts.push(el('span', 'omp-chip-step', shown.current));
      planChip.replaceChildren(...parts);
      planChip.classList.toggle('is-done', shown.total > 0 && shown.done === shown.total);
      planChip.setAttribute('aria-label', `Plan: ${shown.title}, ${shown.done} of ${shown.total} steps done${shown.current ? `, now ${shown.current}` : ''}. Opens the plan`);
    }

    function drawStrips() {
      const key = JSON.stringify([state.title, state.statuses, state.widgets]);
      if (key !== stripKey) {
        stripKey = key;
        const parts = [];
        if (state.title) parts.push(el('span', 'omp-strip-title', state.title));
        for (const text of Object.values(state.statuses)) parts.push(el('span', 'omp-strip-status', text));
        for (const lines of Object.values(state.widgets)) parts.push(el('pre', 'omp-strip-widget', lines.join('\n')));
        strip.replaceChildren(...parts);
        strip.hidden = parts.length === 0;
      }
      const login = state.openUrl;
      const lkey = JSON.stringify(login);
      if (lkey !== loginKey) {
        loginKey = lkey;
        loginStrip.replaceChildren();
        if (login) {
          const target = login.launchUrl ?? login.url;
          const link = el('a', 'omp-login-link', login.url);
          // Only http(s) targets are clickable; anything else is shown, not linked.
          if (/^https?:\/\//i.test(target)) link.href = target;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          loginStrip.append(el('span', 'omp-label', 'Sign in:'), link);
          if (login.instructions) loginStrip.append(el('p', 'omp-muted', login.instructions));
        }
        loginStrip.hidden = !login;
      }
    }

    function drawBanner() {
      const m = meta();
      const connection = daemon.status();
      const archived = asleep?.archived === true;
      const key = JSON.stringify([m?.status, m?.exitCode, m?.error, connection, params().sessionFile, archived]);
      if (key === bannerKey) return;
      bannerKey = key;
      banner.replaceChildren();
      banner.className = 'omp-banner';
      if (connection !== 'open') {
        banner.append(el('span', 'omp-error', connection === 'unauthorized' ? REFUSED : 'Daemon not reachable; reconnecting…'));
      } else if (m?.status === 'failed' || (m?.status === 'exited' && (m.error || (m.exitCode ?? 0) !== 0))) {
        // Going to sleep is not news; omp failing is (the next message tries again).
        banner.classList.add('is-ended');
        const text = m.status === 'failed' ? `The agent failed${m.error ? `: ${m.error}` : ''}` : `The agent exited${m.exitCode !== null ? ` (code ${m.exitCode})` : ''}${m.error ? `: ${m.error}` : ''}`;
        banner.append(el('span', 'omp-error', text));
      } else if (archived) {
        // An archived conversation is only to read here: carrying it on means restoring it.
        banner.append(el('span', 'omp-muted', 'Archived: restore it to carry it on.'), button('btn', 'Restore', restore));
      }
      composer.root.hidden = archived;
      banner.hidden = banner.childElementCount === 0;
    }

    /** Moves the archived conversation back into omp's sessions, and shows it from there. */
    function restore() {
      const want = file;
      if (!want) return;
      daemon
        .restorePastSession(want)
        .then((restored) => {
          if (!closed && file === want) ctx.setParams({ sessionFile: restored });
        })
        .catch((err) => {
          addNote(state, 'error', 'restore', `Not restored: ${errorMessage(err)}`);
          schedule();
        });
    }

    function drawToolbar() {
      setText(cwdEl, shortCwd(cwd()));
      const s = state.session;
      const h = harness();
      // Non-omp harnesses are named beside their model, or on their own when the harness offers no model picker.
      const hasModels = has('models');
      harnessTag.hidden = h === 'omp' || hasModels;
      if (!harnessTag.hidden) setText(harnessTag, harnessLabel());
      modelBtn.hidden = !hasModels;
      setText(modelBtn, `${h !== 'omp' ? `${harnessLabel()} · ` : ''}${s.model ? s.model.name || s.model.id : 'model…'}`);
      thinkingBtn.hidden = !has('thinking');
      setText(thinkingBtn, s.thinkingLevel ? `think: ${s.thinkingLevel}` : 'think…');
      const modes = state.modes;
      const hasModes = Boolean(modes && modes.availableModes.length > 0);
      modeBtn.hidden = !hasModes;
      if (modes && hasModes) {
        const currentMode = modes.availableModes.find((m) => m.id === modes.currentModeId);
        setText(modeBtn, `mode: ${currentMode?.name ?? modes.currentModeId}`);
      }
      const progress = has('todo') ? turnProgress(state) : null;
      progressEl.hidden = !progress;
      if (progress) {
        progressBar.max = progress.total;
        progressBar.value = progress.done;
        setText(progressCount, `${progress.done}/${progress.total}`);
      }
      setText(contextEl, s.contextPercent !== null ? `ctx ${s.contextPercent.toFixed(1)}%` : '');
      const cost = has('cost') ? tallyCost(state.cost) : 0;
      setText(costEl, cost > 0 ? `$${cost < 1 ? cost.toFixed(3) : cost.toFixed(2)}` : '');
      lastAt = null;
      for (let i = state.items.length - 1; i >= 0 && lastAt === null; i--) {
        const item = state.items[i];
        if ((item.kind === 'user' || item.kind === 'assistant') && item.at !== null) lastAt = item.at;
      }
      tickLast();
      errorBadge.hidden = !state.lastError;
      const live = ready();
      // Only an awake omp session knows whether its model needs an account; non-omp harnesses sign in on their own.
      signInBtn.hidden = !live || h !== 'omp' || !needsLogin(state);
      forksBtn.hidden = !has('fork');
      node.classList.toggle('no-rewind', !has('rewind'));
      // Once the session or journal says which harness this is, "+" starts that one (newTab).
      const known = meta()?.harness ?? asleep?.harness;
      const paramHarness = known && known !== 'omp' ? known : null;
      if (known && paramHarness !== params().harness) ctx.setParams({ harness: paramHarness });
      stopBtn.disabled = !live || !state.streaming;
      // Its forks counted; related windows on the screen coloured alike (app.js).
      const forks = forksNow();
      forksKey = forks.key;
      setText(forksBtn, forks.count ? `Forks ${forks.count}` : 'Forks');
      ctx.setFamily(forks.family);
      drawRecapCard();
    }

    /** The Recap button (busy while one is written) and, while open, its card. */
    function drawRecapCard() {
      const id = ompId();
      drawnRecap = daemon.recap(id);
      recapBtn.classList.toggle('is-pending', drawnRecap?.pending === true);
      if (!recapCard.matches(':popover-open')) return;
      const journal = file;
      const onRecap =
        id && journal
          ? () => {
              recapFailed = null;
              daemon.requestRecap(id, journal).catch((err) => {
                recapFailed = errorMessage(err);
                drawRecapCard();
              });
            }
          : null;
      drawRecap(recapCard, { name: conversationName(state) ?? params().name ?? null, state: drawnRecap, now: Date.now(), failed: recapFailed, onRecap });
    }

    /** How many forks the conversation has, and the family of related ones it belongs to (omp/fork-family.js). */
    function forksNow() {
      const forks = daemon.forks();
      const count = relatives(forks, ompId()).children.length;
      const family = familyOf(forks, ompId());
      return { count, family, key: `${count}:${family}` };
    }

    function drawComposer() {
      // The message waits in the box while the conversation wakes; it goes once the agent is up.
      composer.root.classList.toggle('is-waking', waking !== null);
      if (state.streaming) {
        draft.placeholder = has('steer') ? 'Steer the agent… (Esc stops)' : has('queue') ? 'Queue a message… (Esc stops)' : `${harnessLabel()} is working… (Esc stops)`;
      } else {
        draft.placeholder =
          offered() ??
          (has('shell')
            ? 'Message the agent… (@ files, # pull requests, / commands, ! shell)'
            : `Message ${harnessLabel()}… (@ files, # pull requests, / commands)`);
      }
      if (state.editorText && state.editorText.seq > editorSeen) {
        editorSeen = state.editorText.seq;
        composer.setText(state.editorText.text);
        updateSuggestions();
        draft.focus();
      }
    }

    /**
     * Puts the message this window was to be forked with (dragged off another pane's Send) in
     * the box, unsent, once: the param is cleared as it goes. A fork gets it from the daemon
     * (forkScreen); a window holding it still is one whose fork failed, and the user started a
     * fresh conversation instead.
     */
    function fillCarried() {
      const { prompt } = params();
      if (!prompt) return;
      ctx.setParams({ prompt: null });
      composer.setText(prompt);
    }

    /** Redraws the window when it is due to dim. @type {ReturnType<typeof setTimeout> | undefined} */
    let coldTimer;
    /** Dims the window once its conversation is quiet past idle compaction's cutoff (omp/cold.js): an omp one's, as that cutoff is about its prompt cache. */
    function drawCold() {
      const at = coldAfterMs === null || !has('compaction') ? null : coldAt(state, coldAfterMs);
      const wait = at === null ? null : at - Date.now();
      node.classList.toggle('is-cold', wait !== null && wait <= 0);
      clearTimeout(coldTimer);
      coldTimer = wait !== null && wait > 0 ? setTimeout(() => schedule(), wait + 50) : undefined;
    }

    /**
     * Which part of the window news of some conversation redraws, if it concerns this one's: what
     * it says now is compared with what was drawn from it last. Behind another tab only what the
     * window keeps up with while hidden counts (see `update`): it is drawn in full as it is shown.
     * @param {News} news @returns {Part | 'all' | null}
     */
    function concerns(news) {
      if (!ctx.shown && news !== 'sessions' && news !== 'unread' && news !== 'activity') return null;
      const id = ompId();
      switch (news) {
        case 'sessions':
          return meta() !== heardMeta || holding(file) !== heardHolding ? 'all' : null;
        case 'unread':
          return daemon.unreadSince(id) !== heardUnread ? 'unread' : null;
        case 'activity':
          return activityOf(meta()) !== heardActivity ? 'activity' : null;
        case 'decisions':
          return daemon.decisions(id) !== drawnDecisions ? 'transcript' : null;
        case 'asides':
          return daemon.asides(id) !== drawnAsides ? 'transcript' : null;
        case 'annotations':
          return daemon.annotations(id) !== drawnAnnotations ? 'marks' : null;
        case 'plan':
          return planNow().key !== planKey ? 'plan' : null;
        case 'forks':
          return forksNow().key !== forksKey ? 'toolbar' : null;
        case 'recaps':
          return daemon.recap(id) !== drawnRecap ? 'toolbar' : null;
        case 'rates':
          return state.cost.unpriced.size ? 'toolbar' : null;
        case 'harnesses':
          return 'toolbar';
        case 'schedule':
          // The main-chat switch folds quiet runs away or shows them in full: the transcript too.
          if (daemon.inMainChat(file) !== drawnMainChat) return 'all';
          return scheduledNow().key !== scheduledKey ? 'scheduled' : null;
        case 'improvements':
          return fresh() ? 'transcript' : null;
      }
    }

    /**
     * Draws the window: all of it (`parts` null), or only the parts news changed. Behind another
     * tab it keeps up with the conversation (the session holding it, its journal, its name, whether
     * it is unread and what its agent is doing) but draws nothing: it is drawn in full as it is
     * shown again.
     * @param {Set<Part> | null} parts
     */
    function update(parts) {
      // News that lands unread, not under its reader's eyes (see follow), moves the unread line to
      // where it begins; reading it leaves the line where it is.
      const news = unreadSince();
      const from = news !== null && news > readLive ? daemon.unreadFrom(ompId()) : lineFrom;
      const lineMoved = from !== lineFrom;
      lineFrom = from;
      /** @param {Part} part */
      const has = (part) => parts === null || parts.has(part) || (part === 'transcript' && lineMoved);
      if (parts === null) {
        // Woken elsewhere (another window, another tab): show the session that holds it now.
        const running = !ready() && !waking ? holding(file) : null;
        if (running && running !== session) follow(running);
        // A rewind's prompt goes once the transcript holds the rewound conversation, or once
        // there is no session left to send it to.
        const waiting = reseedWaiters;
        reseedWaiters = waiting.filter((w) => ready() && state.rewinds === w.after);
        for (const w of waiting) if (!reseedWaiters.includes(w)) w.resolve();
        // A ready session holds its earlier history already (the daemon fetched it first).
        if (ready()) fillCarried();
        // The journal names the conversation, and the name labels the window: both are saved
        // with it. omp reports a new conversation's journal as it starts (and another on /new).
        const reported = meta()?.sessionFile;
        if (reported && reported !== file) {
          // The conversation's key may change with it (a new one's session named it so far).
          const before = draftKey();
          file = reported;
          if (before && before !== draftKey()) writeDraft(before, { text: '', cards: [] });
          keepDraft();
          ctx.setParams({ sessionFile: reported });
        }
        const name = conversationName(state);
        if (name && name !== params().name) {
          ctx.setParams({ name });
          ctx.setLabel(name);
        }
        heardMeta = meta();
        heardHolding = holding(file);
      }
      if (ctx.shown) {
        if (parts === null) {
          drawCold();
          drawToolbar();
          checkGithub();
          drawStrips();
          drawBanner();
        } else if (has('toolbar')) drawToolbar();
        if (has('transcript')) {
          drawTranscript();
          drawJump();
        } else if (has('marks')) drawMarks();
        if (has('transcript') || has('unread')) drawTop(has('transcript'));
        if (parts === null) {
          drawDialogs();
          drawRunning();
        }
        if (has('scheduled')) drawScheduled();
        if (has('plan')) drawPlan();
        if (parts === null) {
          drawComposer();
          selectionPopup.refresh();
        }
      }
      // News heard as it landed under the reader's eyes is read (see follow). A mark the user
      // made themselves (newer than any news here) waits for them to come into the window.
      const since = unreadSince();
      if (since !== null && since <= readLive) markRead();
      ctx.setUnread(unreadSince() !== null);
      heardUnread = daemon.unreadSince(ompId());
      heardActivity = activityOf(meta());
      ctx.setActivity(heardActivity);
    }

    /** The window is being used: the session stays awake. */
    function seen() {
      if (!ready() || !session || performance.now() - seenAt < SEEN_EVERY_MS) return;
      seenAt = performance.now();
      daemon.seen(session).catch(() => {});
    }

    // Awake, the session's events; asleep, the journal. A new conversation whose omp has gone
    // before anything was said has neither: the window starts afresh.
    const startedIn = started.session && daemon.meta(started.session);
    const runningNow = startedIn && isRunning(startedIn) ? started.session : holding(file);
    if (runningNow) follow(runningNow);
    else if (file) load();
    else
      queueMicrotask(() => {
        ctx.setParams({ session: null });
        schedule();
      });

    return {
      id: ++views,
      root: node,
      shows: (p) => (p.sessionFile !== null && p.sessionFile === file) || (p.session !== null && (p.session === session || p.session === started.session)),
      concerns,
      update,
      focus: () => draft.focus(),
      /** The user came into the window: what it shows is read, and the session stays awake. */
      read() {
        markRead();
        seen();
      },
      seen,
      destroy() {
        closed = true;
        unsubscribe();
        if (runningTimer) clearInterval(runningTimer);
        clearInterval(compactionTimer);
        clearInterval(lastTimer);
        ctx.headActions.replaceChildren();
        ctx.setFamily(null);
        ctx.headActions.removeEventListener('keydown', onNavKey);
        resizes.disconnect();
        frame.cancel(settle);
        frame.cancel(placeTop);
        composer.destroy();
        selectionPopup.destroy();
        marks.destroy();
        offHighlight();
        highlight.destroy();
        offPullDrag();
        offFileRefs();
        clearTimeout(coldTimer);
      },
    };
  }

  /** @param {string} label @param {string} [name] a class naming it, for styles */
  function toolButton(label, name) {
    const b = button(name ? `omp-tool-btn ${name}` : 'omp-tool-btn', label);
    return b;
  }

  /** An arrow of the top bar, named by its title. @param {string} arrow @param {string} title @param {() => void} onClick */
  function navButton(arrow, title, onClick) {
    const b = button('omp-tool-btn omp-nav-btn', arrow, onClick);
    b.setAttribute('aria-label', title);
    return b;
  }

  return {
    // Sessions or a drop switched this window to another session: show it.
    paramsChanged: () => schedule(),
    // Shown again, what was put off while it was a tab behind another is drawn (built, the first time).
    shownChanged() {
      if (ctx.shown) schedule();
    },
    destroy() {
      destroyed = true;
      frame.cancel(drawDue);
      offStatus();
      offSettings();
      offReset();
      offSessions();
      offActivity();
      offUnread();
      offDecisions();
      offImprovements();
      offAsides();
      offDaemonSettings();
      offHarnesses();
      offForks();
      offRecaps();
      offRates();
      offSchedule();
      offPlans();
      offAnnotations();
      document.removeEventListener('pointerdown', pressed, { capture: true });
      document.removeEventListener('keydown', pressed, { capture: true });
      document.removeEventListener('focusin', focused, { capture: true });
      window.removeEventListener('blur', left);
      // The session runs on: the daemon's, not this window's.
      view?.destroy();
      view = null;
      root.remove();
    },
  };
}
