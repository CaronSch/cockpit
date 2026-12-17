/** The agent pane: a conversation with an omp coding agent in a chosen directory, through the daemon, rendered from omp's structured event stream. */
import { button, el, setText } from '../ui/dom.js';
import { showImage } from '../ui/image-viewer.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { DaemonError, getDaemon } from '../daemon/client.js';
import { addAsides, addNote, applyEvent, conversationName, createTranscript, needsLogin, seedConversation } from '../omp/transcript.js';
import { renderItem, renderPending, renderTurn, renderResponseMark, renderReview, renderRuns, renderUnreadLine, renderWork, tickCompactions } from '../omp/items-view.js';
import { renderDialog } from '../omp/dialogs-view.js';
import { createComposer } from '../omp/composer.js';
import { afreshCommand, btwQuestion, composeSideQuestion, forkPrompt, improveId, improvePrompt, isCommand, isContinueDirective, outgoingPrompt, researchPrompt, shellCommand } from '../omp/message.js';
import { agyRefusal, commandsFor } from '../omp/commands.js';
import { attachMenu } from '../omp/menu.js';
import { createInfoBar } from '../omp/info-bar.js';
import { createFollow, MAC } from '../omp/follow.js';
import { createFootLines } from '../omp/foot-lines.js';
import { REFUSED, forkScreen, setupScreen, statusScreen } from '../omp/screens.js';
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
import { compactWork, foldTurns, isNarration, isResponse, responseStarts } from '../omp/visibility.js';
import { unreadLineAt } from '../omp/unread-line.js';
import { foldQuietRuns, readScheduled } from '../omp/scheduled-runs.js';
import { placeReviews } from '../omp/decisions.js';
import { coldAt } from '../omp/cold.js';
import { turnProgress } from '../omp/todos.js';
import { tallyCost } from '../omp/spend.js';
import { createPromptHistory, sentPrompts } from '../omp/prompt-history.js';
import { branchEntry, pointKey, rewindPoint } from '../omp/rewind.js';
import { conversationKey, isRunning, runningState, showConversation } from '../sessions/running.js';
import { familyOf, relatives } from '../omp/fork-family.js';
import { readDraft, writeDraft } from '../omp/drafts.js';
import { focusOnClick } from '../ui/click-focus.js';
import { settings } from '../ui/settings.js';
import * as frame from '../ui/frame.js';
import { openOnHover } from '../ui/hover-menu.js';
import { drawRecap } from '../ui/recap-card.js';
/** @import { WidgetContext, WindowActivity } from './registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Harness, RpcResponse, SessionMeta } from '../../daemon/wire.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SlashCommand } from '../omp/transcript.js' */
/** @import { MenuEntry } from '../omp/menu.js' */

/**
 * `fork`: a journal to fork as soon as the window is placed, with `prompt` for the fork (both cleared
 * once it runs).
 * @typedef {{ session: string | null, cwd: string | null, sessionFile: string | null, name: string | null, fork: string | null, prompt: string | null, harness: 'agy' | null }} OmpParams
 */
/** News the daemon broadcasts about some conversation, not always this window's. @typedef {'sessions' | 'activity' | 'unread' | 'decisions' | 'asides' | 'annotations' | 'plan' | 'forks' | 'schedule' | 'recaps' | 'rates' | 'improvements'} News */
/** A part of the window news redraws on its own. @typedef {'unread' | 'activity' | 'toolbar' | 'transcript' | 'marks' | 'scheduled' | 'plan'} Part */
/** One thing the transcript draws; `rev` says when to build it again. @typedef {{ key: string, rev: number | string, render: () => HTMLElement }} Entry */
/** How often, at most, a window being used tells the daemon (it keeps the session awake). */
const SEEN_EVERY_MS = 60_000;
const MAX_SUGGESTIONS = 8;
/**
 * A draw builds what changed newest first and leaves the rest for the next frame once it has
 * built DRAW_LEAST entries in DRAW_MS, so a long conversation opens at once on its latest part.
 */
const DRAW_LEAST = 60;
const DRAW_MS = 8;
const NO_FORKS = 'No forks yet. /fork <prompt> opens one as a new tab; dragging Send onto the grid places one where it is dropped.';
const NOTHING_TO_FORK = 'Nothing to fork yet: the conversation is saved once the agent has replied';

/** The page is going away: its cut-off requests say nothing of whether omp got them, so a message cut off then is not given back to the box. */
let leaving = false;
addEventListener('beforeunload', () => (leaving = true));
addEventListener('pagehide', () => (leaving = true));
addEventListener('pageshow', () => (leaving = false));

export default {
  type: 'omp',
  title: 'Agent',
  glyph: '✦',
  description: 'Chat with a coding agent in a directory',
  /** Another agent window beside it, in the same directory. @param {LeafParams} params */
  newTab: (params) => ({ cwd: typeof params.cwd === 'string' ? params.cwd : null, harness: params.harness === 'agy' ? 'agy' : null }),
  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount: (body, ctx) => createPane(body, ctx, getDaemon()),
};

/** @param {unknown} v @returns {string | null} */
const str = (v) => (typeof v === 'string' && v ? v : null);

/** The project a conversation is in, for the window's head: its directory's last segment. @param {string | null} cwd */
const project = (cwd) => cwd?.split('/').filter(Boolean).at(-1) ?? null;

/** The omp id a journal's name carries (`<time>_<id>.jsonl` or `<id>.jsonl`). @param {string | null} file */
const journalId = (file) => (file && /(?:^|[/_])([^_/]+)\.jsonl$/.exec(file)?.[1]) || null;

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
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
    harness: ctx.params.harness === 'agy' ? 'agy' : null,
  });

  /** @type {string | null} */
  let mode = null;
  let destroyed = false;
  /** What the next draw redraws: the parts news changed, or (null) everything. @type {Set<Part> | null} */
  let dirty = new Set();
  let due = false;
  let afterReplay = false;
  /** @type {SessionView | null} */
  let view = null;
  let views = 0;
  /** The next view takes the focus: the agent was just started from the form. */
  let focusNext = false;
  /** @type {string | null} */
  let home = null;
  /** How long after its last request a window dims (omp/cold.js). @type {number | null} */
  let coldAfterMs = null;
  /** @type {string | null} */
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

  // Drawn now: the connection may already be settled, and then never changes.
  schedule();
  // News of any conversation: each window draws only what concerns its own (`heard`).
  const offs = [
    daemon.onStatus(() => schedule()),
    settings.subscribe(() => schedule()),
    daemon.onReset(() => {
      view?.destroy();
      view = null;
      schedule();
    }),
    daemon.onSessions(() => heard('sessions')),
    daemon.onActivity(() => heard('activity')),
    daemon.onUnread(() => heard('unread')),
    daemon.onDecisions(() => heard('decisions')),
    daemon.onImprovements(() => heard('improvements')),
    daemon.onAsides(() => heard('asides')),
    daemon.onSettings(() => heard('plan')),
    daemon.onForks(() => heard('forks')),
    daemon.onRecaps(() => heard('recaps')),
    daemon.onModelRates(() => heard('rates')),
    daemon.onSchedule(() => heard('schedule')),
    daemon.onPlans(() => heard('plan')),
    daemon.onAnnotations(() => heard('annotations')),
  ];

  /** @param {News} news */
  function heard(news) {
    if (!view) {
      if (news === 'sessions' || news === 'activity' || news === 'unread') schedule();
      return;
    }
    const part = view.concerns(news);
    if (part) schedule(part);
  }

  // Reading: what is unread stays so until the user comes into the window (click, key, focus),
  // not when it is hovered or scrolled, which only keeps its session awake.
  let pointerInside = false;
  let inside = false;
  /** The page lost focus and the user has not come back: focus given back by the browser is not them. */
  let away = !document.hasFocus();
  /** A touch screen: no pointer rests on a window, and Enter is a new line. */
  const coarse = matchMedia('(pointer: coarse)');
  const reading = () => (coarse.matches || (inside && pointerInside)) && document.visibilityState === 'visible' && document.hasFocus();
  const read = () => view?.read();
  const seen = () => view?.seen();
  const isHere = (/** @type {Event} */ event) => event.target instanceof Node && body.contains(event.target);
  const pressed = (/** @type {Event} */ event) => {
    away = false;
    inside = isHere(event);
  };
  const focused = (/** @type {Event} */ event) => {
    if (!away) inside = isHere(event);
  };
  const left = (/** @type {Event} */ event) => {
    if (event.target === window) away = true;
  };
  document.addEventListener('pointerdown', pressed, { capture: true });
  document.addEventListener('keydown', pressed, { capture: true });
  document.addEventListener('focusin', focused, { capture: true });
  window.addEventListener('blur', left);
  body.addEventListener('pointerenter', () => (pointerInside = true));
  body.addEventListener('pointerleave', () => (pointerInside = false));
  body.addEventListener('pointerdown', read, { passive: true });
  // A shortcut held with ⌘, Ctrl or Alt, or a modifier alone, types nothing here: it reads nothing.
  body.addEventListener('keydown', (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key !== 'Shift') read();
  });
  body.addEventListener('focusin', () => !away && read());
  for (const type of ['pointermove', 'wheel']) body.addEventListener(type, seen, { passive: true });

  /** Draws `part` in the next shared frame (ui/frame.js). @param {Part | 'all'} [part] */
  function schedule(part = 'all') {
    if (destroyed) return;
    if (part === 'all') dirty = null;
    else dirty?.add(part);
    if (due) return;
    // A replay is drawn once it is all in, not event by event.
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

  /** @param {string} next @param {() => HTMLElement} build */
  function show(next, build) {
    if (mode === next) return;
    mode = next;
    root.replaceChildren(build());
  }

  /** @param {Set<Part> | null} parts */
  function render(parts) {
    const status = daemon.status();
    const p = params();
    if (view && !view.shows(p)) {
      view.destroy();
      view = null;
      ctx.setUnread(false);
      ctx.setActivity(null);
    }
    // A tab behind another builds nothing until first shown; its tab still says what it shows.
    if (!view && !ctx.shown) return drawFace(p);
    ctx.setLabel(p.name);
    if (!view) ctx.setCrumb(null);
    if (!view && status !== 'open') {
      mode = null;
      return show('status', () => statusScreen(status));
    }
    if (!p.session && !p.sessionFile) {
      const { fork } = p;
      if (fork) return show(`fork:${fork}`, () => forkScreen({ daemon, ctx, fork, cwd: p.cwd, prompt: () => params().prompt, done: () => schedule() }));
      return show('setup', () =>
        setupScreen({
          daemon,
          ctx,
          cwd: p.cwd,
          harness: p.harness,
          waiting: Boolean(p.prompt),
          started: () => {
            focusNext = true;
            schedule();
          },
        }),
      );
    }
    if (!view) {
      mode = null;
      view = createSessionView();
      parts = null;
    }
    const shown = view;
    show(`view:${shown.id}`, () => shown.root);
    shown.update(parts);
    if (focusNext && ctx.shown) {
      focusNext = false;
      shown.focus();
    }
  }

  /** A tab not shown yet: its name, unread and activity, found without reading the conversation. @param {OmpParams} p */
  function drawFace(p) {
    const own = p.session ? daemon.meta(p.session) : null;
    const held = holding(p.sessionFile);
    const awake = own && isRunning(own) ? own : held ? daemon.meta(held) : null;
    const name = (awake && daemon.activity(awake.id)?.name) || p.name;
    if (name !== p.name) ctx.setParams({ name });
    ctx.setLabel(name);
    ctx.setCrumb(p.session || p.sessionFile ? project(p.cwd ?? awake?.cwd ?? null) : null);
    ctx.setUnread(daemon.unreadSince(awake?.ompId ?? journalId(p.sessionFile) ?? own?.ompId ?? null) !== null);
    ctx.setActivity(activityOf(awake));
  }

  /** @param {string} cwd */
  function shortCwd(cwd) {
    const display = tildeHome(cwd, home);
    const parts = display.split('/').filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : display;
  }

  /** The running session that holds journal `file`. @param {string | null} file */
  const holding = (file) => (file && daemon.sessions().find((m) => isRunning(m) && m.sessionFile === file)?.id) ?? null;

  /** What the agent is doing, as the window's glyph shows it (sessions/running.js). @param {SessionMeta | null} meta @returns {WindowActivity} */
  function activityOf(meta) {
    if (!meta || !isRunning(meta)) return null;
    const state = runningState(daemon.activity(meta.id), meta, false);
    return state === 'asking' ? 'asking' : state === 'idle' ? null : 'working';
  }

  /**
   * The conversation the params name, awake (a session's events) or asleep (its journal).
   * @typedef {{ id: number, root: HTMLElement, shows(p: OmpParams): boolean, concerns(news: News): Part | 'all' | null, update(parts: Set<Part> | null): void, focus(): void, read(): void, seen(): void, destroy(): void }} SessionView
   * @returns {SessionView}
   */
  function createSessionView() {
    const state = createTranscript();
    const started = params();
    /** The session whose events the window shows; null while it shows the journal. @type {string | null} */
    let session = null;
    let file = started.sessionFile;
    /** What the journal said, while asleep. @type {{ id: string, cwd: string | null, archived: boolean, harness: Harness } | null} */
    let asleep = null;
    /** Settles once the journal is read (`load`). @type {Promise<void>} */
    let loading = Promise.resolve();
    /** @type {Promise<string> | null} */
    let waking = null;
    let unsubscribe = () => {};
    /** When the session last waited on its user while they were reading, and the last mark this window read. */
    let readLive = 0;
    let readSent = -Infinity;
    let seenAt = -Infinity;
    let closed = false;
    const ompId = () => (session ? daemon.meta(session)?.ompId : null) ?? asleep?.id ?? null;
    /** When the conversation became unread, unless this window read that already. */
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
    /** omp's last request to fill the box carried out (none is, from replayed history). */
    let editorSeen = 0;
    /** A suggested reply (daemon/reply-suggestion.js), while the conversation ends at `after`. @type {{ after: string, text: string } | null} */
    let suggestion = null;
    /** @type {Set<string>} */
    const openDetails = new Set();

    const node = el('div', 'omp-session');
    const info = createInfoBar(() => ctx.shown);
    const forksBtn = button('btn btn-quiet omp-forks', 'Forks');
    // What the conversation is for (daemon/recaps.js): a card while pointed at, pinned by a click.
    const recapBtn = button('btn btn-quiet omp-recap', 'Recap');
    const recapCard = el('div', 'recap-card omp-recap-card');
    recapCard.popover = 'auto';
    recapBtn.popoverTargetElement = recapCard;
    openOnHover({ toggle: recapBtn, menu: recapCard });
    recapCard.addEventListener('toggle', (event) => {
      if (/** @type {ToggleEvent} */ (event).newState === 'open') drawRecapCard();
    });
    /** @type {string | null} */
    let recapFailed = null;
    // Stop and the response arrows show on the phone only: the desktop has Esc and ⌘↑ / ⌘↓.
    const stopBtn = button('btn btn-quiet omp-stop', 'Stop', () => void stop());
    const navKey = MAC ? 'Meta' : 'Control';
    const navButton = (/** @type {string} */ arrow, /** @type {string} */ label, /** @type {'previous' | 'next'} */ to) => {
      const b = button('btn btn-quiet omp-nav-btn', arrow, () => follow.toResponse(to));
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-keyshortcuts', `${navKey}+Arrow${to === 'previous' ? 'Up' : 'Down'}`);
      return b;
    };
    ctx.headActions.replaceChildren(navButton('↑', 'Previous response', 'previous'), navButton('↓', 'Next response', 'next'), forksBtn, recapBtn, recapCard, stopBtn);

    const strip = el('div', 'omp-strip');
    const loginStrip = el('div', 'omp-strip omp-login');
    const banner = el('div', 'omp-strip');
    const transcript = el('div', 'omp-transcript');
    transcript.setAttribute('role', 'log');
    transcript.setAttribute('aria-live', 'polite');
    /** What is drawn, by key: items, and decision reviews (`review:<at>`). @type {Map<string, { rev: number | string, node: HTMLElement }>} */
    const drawn = new Map();
    /** The last draw left older items for the next frame. */
    let partial = false;
    const follow = createFollow({
      transcript,
      node,
      ctx,
      nodeOf: (key) => drawn.get(key)?.node ?? null,
      streaming: () => state.streaming,
      unread: () => unreadSince() !== null,
      markRead,
      complete: () => partial && drawTranscript(true),
    });
    ctx.headActions.addEventListener('keydown', follow.onNavKey);
    /** When the news the unread line marks began (daemon/unread.js `from`). @type {number | null} */
    let lineFrom = null;

    const dialogs = el('div', 'omp-dialogs');
    const lines = createFootLines({
      ctx,
      daemon,
      file: () => file,
      session: () => session,
      ompId,
      name: () => params().name,
      onError: (text) => {
        addNote(state, 'error', 'schedule', text);
        schedule();
      },
    });
    const suggestions = createSuggestions();
    const composer = createComposer({
      pane: node,
      upload: (blob, name) => daemon.uploadAttachment(blob, name),
      onError: (text) => {
        addNote(state, 'error', 'attach', text);
        schedule();
      },
      shellDir: () => (agy() ? null : { label: tildeHome(cwd(), home), path: cwd() }),
      preview: (card) => {
        if (card.preview) showImage(card.preview, card.name);
        else if (card.path) ctx.openTab('file', { path: card.path, line: null });
      },
      onChange: () => keepDraft(),
      onAnnotation: (id, comment) => void (comment === null ? notes.remove(id) : notes.update(id, { comment })),
    });
    const { draft, sendBtn } = composer;
    const modelBtn = button('btn btn-quiet omp-model');
    const thinkingBtn = button('btn btn-quiet omp-thinking');
    composer.tools.append(modelBtn, thinkingBtn);
    /** @param {string} what @param {unknown} err */
    const noteFailed = (what, err) => {
      addNote(state, 'error', 'annotation', `Could not ${what} the annotation: ${errorMessage(err)}`);
      schedule();
    };
    /** This conversation's annotations (daemon/annotations.js); an edit reaches a comment's card still in the box. @type {import('../omp/selection-popup.js').AnnotationStore} */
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
      onComment: async (quote, comment, _cite, anchor) => {
        const id = anchor ? await notes.add({ kind: 'comment', ...anchor, quote, comment, thread: [] }) : null;
        composer.addComment(quote, comment, id);
        draft.focus();
      },
      // omp's `btw`: answered from the session's context, never added to it. Antigravity has none.
      ask: btwQuestions({ daemon, wake, session: () => session, answers: (id) => state.sideAnswers.get(id) }),
      canAsk: () => !agy(),
    });
    const marks = attachAnnotationMarks({ transcript, onOpen: (annotation, range) => selectionPopup.open(annotation, range) });
    node.append(info.root, strip, loginStrip, banner, follow.topWrap, transcript, follow.jumpWrap, dialogs, ...lines.roots, suggestions.root, composer.root);
    const highlight = attachDragHighlight({ host: node, transcript, enabled: () => settings.get().animatedSelection });
    const offHighlight = settings.subscribe(() => highlight.refresh());
    focusOnClick(node, draft, '.omp-dialogs, .omp-quote-pop, .omp-quote-panel');

    const meta = () => (session ? daemon.meta(session) : null);
    const ready = () => meta()?.status === 'ready';
    /** Google's Antigravity CLI (agy-session.js), which has none of omp's own commands. */
    const agy = () => (meta()?.harness ?? asleep?.harness ?? params().harness) === 'agy';
    const cwd = () => params().cwd ?? meta()?.cwd ?? asleep?.cwd ?? '';
    /** On disk, so it can be resumed or forked: read from a journal, resumed, forked, or replied to. */
    const saved = () =>
      asleep !== null || Boolean(meta()?.resume || meta()?.fork) || state.items.some((i) => (i.kind === 'assistant' && i.ended) || (i.kind === 'user' && agy()));
    const forkable = () => Boolean(file) && saved() && !agy();
    /** A new conversation of its own nothing was said or queued in yet. */
    const fresh = () =>
      session !== null &&
      !meta()?.resume &&
      !meta()?.fork &&
      !state.items.some((i) => i.kind === 'user' || i.kind === 'assistant' || i.kind === 'bash') &&
      state.waiting.length + state.queue.steering.length + state.queue.followUp.length === 0;
    const tipRoll = Math.random();

    /** Shows session `id`'s events from the start (its history comes first). @param {string} id */
    function followSession(id) {
      unsubscribe();
      session = id;
      const keep = asleep !== null && state.items.length > 0;
      asleep = null;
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
        // History's requests to fill the box were carried out already, and it is no news to read
        // live: news is read as it lands under its reader's eyes, else it waits for them.
        if (!live || daemon.replayed(event)) editorSeen = Math.max(editorSeen, target.editorText?.seq ?? 0);
        else if (reading()) readLive = awaitedAfter(readLive, event);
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

    /** Shows the conversation from its journal; one never saved is no conversation: New. */
    function load() {
      const want = file;
      if (!want) return;
      loading = daemon
        .conversation(want)
        .then((conversation) => {
          if (closed || session !== null || file !== want) return;
          asleep = { id: conversation.id, cwd: conversation.cwd, archived: conversation.archived === true, harness: conversation.harness ?? 'omp' };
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

    /** The session holding the conversation once ready: this one, one another window woke, or a new one resuming the journal. @returns {Promise<string>} */
    function wake() {
      if (ready() && session) return Promise.resolve(session);
      waking ??= (async () => {
        // Woken before the journal is read, it would start afresh instead of resuming.
        await loading;
        const own = meta();
        const running = own && isRunning(own) ? own.id : holding(file);
        const id = running ?? (await daemon.createSession(file && saved() ? { cwd: cwd() || '~', resume: file } : { cwd: cwd() || '~', workspace: ctx.workspace, harness: agy() ? 'agy' : 'omp' })).id;
        if (id !== session) followSession(id);
        await untilReady(daemon, id);
        return id;
      })().finally(() => {
        waking = null;
        schedule();
      });
      schedule();
      return waking;
    }

    /**
     * Asks the daemon (`call`), waking the conversation first; a transport failure becomes a note.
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
    /** @param {Record<string, unknown>} command @returns {Promise<RpcResponse | null>} */
    const rpc = (command) => viaDaemon(String(command.type), (s) => daemon.rpc(s, command));

    // Rewind puts one of the user's prompts back in the box and marks what sending would set
    // aside; only sending rewinds omp (`branch`, which keeps the old path in the journal).
    /** @type {{ key: string, point: import('../omp/rewind.js').RewindPoint, draft: string } | null} */
    let rewind = null;

    const draftKey = () => conversationKey({ sessionFile: file, session: session ?? started.session });
    /** Keeps what the box holds (omp/drafts.js); while rewinding, what it held before. */
    function keepDraft() {
      const key = draftKey();
      if (key) writeDraft(key, rewind ? { ...composer.kept, text: rewind.draft } : composer.kept);
    }
    const kept = draftKey();
    if (kept) composer.load(readDraft(kept));

    const rewindBar = el('div', 'omp-rewind-bar');
    rewindBar.setAttribute('role', 'status');
    const rewindText = el('span', 'omp-rewind-text');
    rewindBar.append(rewindText, button('btn', 'Undo', () => undoRewind()));
    /** Sends waiting for the transcript to be replaced after a rewind. @type {Array<{ after: number, resolve: () => void }>} */
    let reseedWaiters = [];

    transcript.addEventListener('click', (e) => {
      // A fold builds its content as it first opens (its own handler ran first): highlight in it too.
      if (/** @type {Element} */ (e.target).closest?.('.omp-fold-head')) drawMarks();
      const target = /** @type {Element} */ (e.target).closest?.('.omp-rewind-btn');
      const key = /** @type {HTMLElement | null} */ (target?.closest('.omp-user'))?.dataset.key;
      if (key) startRewind(key);
    });

    /** @param {string} key */
    function startRewind(key) {
      if (state.streaming || agy()) return;
      const point = rewindPoint(state.items, key);
      if (!point) return;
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

    /** The prompt rewound to, found again by place and text once the transcript was replaced; gone, the rewind is over. */
    function rewindKey() {
      if (rewind && !rewindPoint(state.items, rewind.key)) {
        const key = pointKey(state.items, rewind.point);
        if (key) rewind.key = key;
        else rewind = null;
      }
      return rewind?.key ?? null;
    }

    /** @type {Element[]} */
    let setAside = [];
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

    /** Rewinds omp to just before prompt `key`; resolves once the transcript was replaced. @param {string} key @returns {Promise<boolean>} */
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

    /** What `/improve <id>` sends: its catalog entry's brief; '' for an unknown id, null for any other draft. @param {string} text */
    function improvementPrompt(text) {
      const id = improveId(text);
      if (id === null) return null;
      const { catalog, hints } = daemon.improvements();
      const entry = catalog.find((e) => e.id === id);
      return entry ? improvePrompt(entry, hints.find((h) => h.id === id)?.why ?? null) : '';
    }

    /** @param {string} source @param {string} text */
    function refuse(source, text) {
      hideSuggestions();
      addNote(state, 'error', source, text);
      schedule();
    }

    async function send() {
      const refused = agy() && !afreshCommand(draft.value) ? agyRefusal(draft.value, state.streaming, state.dialogs.length > 0) : null;
      if (refused) {
        hideSuggestions();
        follow.followEnd();
        const last = state.items.at(-1);
        if (!(last?.kind === 'note' && last.text === refused)) addNote(state, 'warning', 'send', refused);
        return schedule();
      }
      // A bare `!` names no command.
      if (shellCommand(draft.value) === '') return;
      follow.followEnd();
      const forking = forkPrompt(draft.value);
      if (forking !== null) return forkInTab(forking);
      const afresh = afreshCommand(draft.value);
      if (afresh) return startAfresh(afresh);
      const aside = btwQuestion(draft.value);
      if (aside !== null) return askAside(aside);
      const research = researchPrompt(draft.value);
      if (research === '') return refuse('research', 'Nothing sent: say what to research, as in /research how do heat pumps compare with gas boilers in running cost.');
      const improvement = improvementPrompt(draft.value);
      if (improvement === '') {
        const ids = daemon.improvements().catalog.map((e) => e.id);
        return refuse('improve', `Nothing sent: /improve takes an id from your improvement catalog${ids.length ? `, one of ${ids.join(', ')}` : ', which is empty'}.`);
      }
      const improving = improvement ? improveId(draft.value) : null;
      const rewritten = research ?? improvement;
      // `/command` and `!shell` go as typed; their cards wait for the next prompt, as `/improve`'s do.
      const command = rewritten === null && isCommand(draft.value);
      if (!command) await composer.settled();
      if (!ready()) {
        try {
          await wake();
        } catch (err) {
          addNote(state, 'error', 'wake', `The agent did not start: ${errorMessage(err)}`);
          return schedule();
        }
      }
      // What the box holds now goes: it may have been edited while the conversation woke.
      const outgoing = composer.compose(rewritten ? { withCards: research !== null, draft: (text) => (researchPrompt(text) ?? improvementPrompt(text)) || text } : { withCards: !command });
      const text = outgoing.message;
      if (!text) return;
      const rewindTo = command ? null : rewindKey();
      if (rewindTo && state.streaming) {
        addNote(state, 'error', 'rewind', 'Not rewound, and nothing sent: the agent is working. Stop it first, or Undo.');
        return schedule();
      }
      const taken = outgoing.take();
      hideSuggestions();
      if (rewindTo && !(await applyRewind(rewindTo))) return taken.restore();
      const shell = shellCommand(text);
      const message = agy() ? text : outgoingPrompt(text);
      const taking =
        shell !== null
          ? rpc({ type: 'bash', command: shell }).then((res) => res?.success === true)
          : viaDaemon('prompt', (s) => daemon.prompt(s, message, state.streaming ? 'steer' : null)).then((res) => {
              // omp says why on its stream; Antigravity only in the answer.
              if (res && !res.ok && agy()) {
                addNote(state, 'warning', 'send', res.error);
                schedule();
              }
              return res?.ok === true;
            });
      void taking.then((took) => {
        if (took && improving) void daemon.answerImprovement(improving, 'taken').catch(() => {});
        if (!took && !leaving) taken.restore();
      });
    }

    /** `/fork <prompt>`: a fork as a new tab, sent `prompt` with the cards once up. @param {string} prompt */
    async function forkInTab(prompt) {
      hideSuggestions();
      if (!forkable()) return refuse('fork', `Not forked. ${NOTHING_TO_FORK}.`);
      await composer.settled();
      const outgoing = composer.compose({ withCards: true, draft: () => prompt });
      if (!outgoing.message) return refuse('fork', 'Not forked: say what the fork should do, as in /fork try the other approach.');
      outgoing.take();
      ctx.openTab('omp', { fork: file, cwd: cwd() || null, session: null, sessionFile: null, name: null, prompt: outgoing.message });
    }

    /** `/btw <question>`: omp's `btw`, answered where it was asked, outside the conversation. @param {string} question */
    async function askAside(question) {
      if (!question) return refuse('btw', 'Ask what? Type the question after it, as in /btw what does this function return?');
      hideSuggestions();
      const taken = composer.compose({ withCards: false }).take();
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
     * `/new` and `/archive`: a new conversation here, in the same directory; the old one stays in
     * Sessions or is archived, or, never saved, is ended.
     * @param {{ archive: boolean, rest: string }} command
     */
    async function startAfresh({ archive, rest }) {
      const source = archive ? 'archive' : 'new';
      if (rest) return refuse(source, `Nothing done: /${source} takes nothing after it.`);
      // The daemon refuses to archive a working conversation: say why first.
      if (archive && saved() && state.streaming) return refuse('archive', 'Not archived: the agent is working. Stop it (Esc) or let it finish, then /archive.');
      hideSuggestions();
      const taken = composer.compose({ withCards: false }).take();
      try {
        if (archive && file && saved()) await daemon.archivePastSession(file);
        else if (session && !saved()) await daemon.end(session);
        const made = await daemon.createSession({ cwd: cwd() || '~', workspace: ctx.workspace, harness: agy() ? 'agy' : 'omp' });
        focusNext = true;
        ctx.setParams({ session: made.id, cwd: made.cwd, sessionFile: null, name: null, harness: made.harness === 'agy' ? 'agy' : null });
      } catch (err) {
        taken.restore();
        addNote(state, 'error', source, `${archive ? 'Not archived' : 'No new conversation'}: ${errorMessage(err)}`);
      }
      schedule();
    }

    async function stop() {
      if (!ready() || !state.streaming) return;
      const res = await viaDaemon('stop', (s) => daemon.stop(s));
      if (!res?.stopped) return;
      const texts = res.restored.map((t) => (isContinueDirective(t) ? '.' : t));
      if (texts.length) {
        composer.setText([...texts, draft.value].filter(Boolean).join('\n\n'));
        draft.focus();
      }
    }

    /** @param {Record<string, unknown>} command @param {string} key */
    async function listFrom(command, key) {
      const res = await rpc(command);
      if (!res) throw new Error('daemon not reachable');
      if (!res.success) throw new Error(res.error ?? `${command.type} failed`);
      const list = res.data?.[key];
      return Array.isArray(list) ? list : [];
    }

    /** An Antigravity setting's values as menu entries (agy/transcript.js `ConfigOption`). @param {string} category @returns {MenuEntry[]} */
    function optionChoices(category) {
      const option = state.options.find((o) => o.category === category);
      return (option?.options ?? []).map((v) => ({
        label: v.name,
        current: v.value === option?.currentValue,
        pick: () => void viaDaemon('option', (s) => daemon.setOption(s, option?.id ?? '', v.value)),
      }));
    }

    attachMenu(
      modelBtn,
      async () =>
        agy()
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
      agy()
        ? optionChoices('thought_level')
        : (await listFrom({ type: 'get_available_thinking_levels' }, 'levels')).map((level) => ({
            label: String(level),
            current: level === state.session.thinkingLevel,
            pick: () => void rpc({ type: 'set_thinking_level', level }),
          })),
    );
    attachMenu(
      info.signIn,
      async () =>
        (await listFrom({ type: 'get_login_providers' }, 'providers'))
          .filter((p) => p?.available !== false)
          .map((p) => ({
            label: String(p?.name ?? p?.id),
            detail: p?.authenticated ? '✓ logged in' : undefined,
            current: Boolean(p?.authenticated),
            pick: () => void rpc({ type: 'login', providerId: p?.id }),
          })),
      { filter: true },
    );

    const asTarget = () => ({ sessionFile: file, session, cwd: cwd() });
    // Pull requests the conversation names drag out as pull request windows.
    const offPullDrag = attachPullDrag({ root: transcript, ctx, base: () => (cwd() ? { repo: githubRepo, cwd: cwd() } : null), parent: asTarget });
    // A shortened path is the file the agent's tools named nearest its message, else in its directory.
    const offFileRefs = attachFileRefs({
      root: transcript,
      ctx,
      cwd: () => cwd() || null,
      files: (ref) => toolFiles(state.items, state.tools, /** @type {HTMLElement | null} */ (ref.closest('.omp-msg'))?.dataset.key, cwd() || null),
    });
    let githubCwd = '';
    /** The GitHub repository (`owner/name`) of the directory, once GitHub has said. @type {string | null} */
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

    /** Shows a related conversation as a tab beside this one, or points at the window showing it. @param {LeafParams} shown */
    function openRelative(shown) {
      const open = ctx.screen
        .get()
        .windows.find((w) => w.widget === 'omp' && ((shown.sessionFile && w.params?.sessionFile === shown.sessionFile) || (shown.session && w.params?.session === shown.session)));
      if (!open) return ctx.openTab('omp', shown);
      ctx.outline([open.id]);
      setTimeout(() => ctx.outline([]), 1500);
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
          const m = awake.get(id) ?? null;
          if (!listed && !m) return [];
          // A fork's journal carries its source's title until its first prompt names it.
          const isFork = Object.hasOwn(forks, id);
          const name = isFork ? (forks[id].title ?? 'Fork, not named yet') : (listed?.title ?? listed?.firstPrompt ?? null);
          const label = name ?? 'Untitled';
          const shown = showConversation({ file: listed?.file ?? null, meta: m, cwd: listed?.cwd ?? null, name: isFork ? forks[id].title : name });
          return [
            {
              label,
              detail: [relation, m ? (m.status === 'starting' ? 'starting' : 'awake') : null, daemon.unreadSince(id) !== null ? 'unread' : null].filter(Boolean).join(' · '),
              pick: () => openRelative(shown),
              drag: (e, close) => ctx.dragWidget('omp', shown, e, { label, onEnd: ({ dropped }) => dropped && close() }),
            },
          ];
        };
        return [...(parent ? entry(parent, 'forked from') : []), ...children.flatMap((child) => entry(child, 'fork'))];
      },
      { empty: NO_FORKS },
    );
    // omp starts as the box is reached for, not once the message is sent.
    draft.addEventListener('focus', () => {
      if (!ready()) wake().catch(() => {});
    });

    const files = createFileSuggest({ draft, syntax: MENTIONS, list: suggestions, listDir: listMentioned, replace: (a, b, text) => composer.replace(a, b, text) });
    const noDir = { connected: /** @type {const} */ (false), reason: 'the conversation has no directory yet' };
    const pulls = createPullSuggest({
      draft,
      list: suggestions,
      repos: () => (cwd() ? daemon.repos(cwd()) : Promise.resolve(noDir)),
      pulls: (repo) => (repo ? daemon.pulls({ repo }) : cwd() ? daemon.pulls({ cwd: cwd() }) : Promise.resolve(noDir)),
      replace: (a, b, text) => composer.replace(a, b, text),
    });

    /** A path names a file in the conversation's directory, unless it says otherwise. @param {string} dir */
    function listMentioned(dir) {
      return daemon.listFiles(/^[~/]/.test(dir) || !cwd() ? dir : `${cwd().replace(/\/$/, '')}/${dir}`);
    }

    function hideSuggestions() {
      files.close();
      pulls.close();
      suggestions.hide();
    }

    /** Suggests a slash command, a file after `@`, or a pull request after `#`. */
    function updateSuggestions() {
      const match = /^\/(\S*)$/.exec(draft.value);
      if (!match) {
        if (!files.update() && !pulls.update()) suggestions.hide();
        return;
      }
      files.close();
      pulls.close();
      const q = match[1].toLowerCase();
      const names = (/** @type {SlashCommand} */ c) => [c.name, ...c.aliases].map((n) => n.toLowerCase());
      const all = commandsFor(agy(), state.commands);
      const starts = all.filter((c) => names(c).some((n) => n.startsWith(q)));
      const commands = [...starts, ...all.filter((c) => !starts.includes(c) && names(c).some((n) => n.includes(q)))].slice(0, MAX_SUGGESTIONS);
      suggestions.show(
        commands.map((c) => {
          const cells = [el('span', 'omp-suggestion-name', `/${c.name}`)];
          if (c.aliases.length) cells.push(el('span', 'omp-muted', c.aliases.map((a) => `/${a}`).join(' ')));
          if (c.hint) cells.push(el('span', 'omp-suggestion-hint', c.hint));
          if (c.description) cells.push(el('span', 'omp-suggestion-desc', c.description));
          return {
            cells,
            pick: () => {
              composer.setText(`/${c.name} `);
              hideSuggestions();
              draft.focus();
            },
          };
        }),
      );
    }

    /** The last item, past notes and side questions that land after a turn without moving it on. */
    const lastSaid = () => state.items.findLast((i) => i.kind !== 'note' && i.kind !== 'side')?.key;
    const offered = () => (suggestion && !state.streaming && suggestion.after === lastSaid() ? suggestion.text : null);

    /** Asks for a reply to suggest, from the three latest prompts and the agent's text since; none while a draft is typed. */
    function suggestNext() {
      suggestion = null;
      const after = lastSaid();
      const start = state.items.findLastIndex((i) => i.kind === 'user' && !i.byAgent);
      const prompt = state.items[start];
      // A quiet scheduled run hands nothing back to its user.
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
      // An open suggestion list takes the arrows, Tab and Enter first.
      if (e.isComposing || suggestions.key(e)) return;
      const plain = !(e.shiftKey || e.altKey || e.metaKey || e.ctrlKey);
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
      if (e.key === 'Enter' && !e.shiftKey && !coarse.matches) {
        e.preventDefault();
        void send();
      } else if (e.key === 'Escape') {
        if (suggestions.open) hideSuggestions();
        else if (rewind) undoRewind();
        else if (state.streaming) void stop();
        else if (offered()) {
          suggestion = null;
          drawComposer();
        }
      }
    });
    // A touch screen has no Tab: a tap on the grey suggestion takes it.
    draft.addEventListener('click', (e) => {
      const offer = coarse.matches && !draft.value ? offered() : null;
      if (offer && e.offsetX <= suggestionEnd(offer)) composer.setText(offer);
    });
    /** Where the grey `text` ends in the empty box. @param {string} text */
    function suggestionEnd(text) {
      const style = getComputedStyle(draft);
      const measure = document.createElement('canvas').getContext('2d');
      if (!measure) return Infinity;
      measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return parseFloat(style.paddingLeft) + measure.measureText(text).width;
    }
    sendBtn.addEventListener('click', () => void send());
    // Dragging Send sends the message in a fork placed where it is dropped.
    sendBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || sendBtn.disabled || !forkable() || afreshCommand(draft.value) || researchPrompt(draft.value) === '' || improveId(draft.value) !== null) return;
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

    /** @type {Map<string, HTMLElement>} */
    const dialogNodes = new Map();
    /** @type {ReturnType<typeof setInterval> | undefined} */
    let compactionTimer;
    let stripKey = '';
    let bannerKey = '';
    let loginKey = '';
    // What this conversation's news said as last drawn, so news of others redraws nothing.
    /** @type {unknown} */
    let drawnAsides = null;
    /** @type {unknown} */
    let drawnDecisions = null;
    /** @type {unknown} */
    let drawnAnnotations = null;
    let drawnMainChat = false;
    let forksKey = '';
    /** @type {import('../../daemon/recaps.js').RecapState | null | undefined} */
    let drawnRecap;
    /** @type {unknown} */
    let heardMeta = null;
    /** @type {string | null} */
    let heardHolding = null;
    /** @type {number | null} */
    let heardUnread = null;
    /** @type {WindowActivity} */
    let heardActivity = null;
    /** Says the agent is at work while its turn has nothing to show yet. */
    const workingEl = el('div', 'omp-working');
    workingEl.setAttribute('role', 'status');

    function clearDrawn() {
      for (const entry of drawn.values()) entry.node.remove();
      drawn.clear();
      follow.watch(null);
    }

    /** What the transcript draws, in order, and the keys following needs. */
    function entries() {
      const asides = daemon.asides(ompId());
      drawnAsides = asides;
      addAsides(state, asides ?? []);
      // omp's continue directive (`.`) is never shown; quiet scheduled runs fold into a line
      // unless the conversation shows its runs in its main chat.
      drawnMainChat = daemon.inMainChat(file);
      const visible = state.items.filter((i) => i.kind !== 'user' || !i.continues);
      const everything = drawnMainChat ? visible : foldQuietRuns(visible, { open: openDetails, streaming: state.streaming });
      const folded = foldTurns(compactWork(everything), state.streaming);
      const last = folded.at(-1);
      const liveWork = state.streaming && last?.kind === 'work' ? last.key : null;
      const shown = { items: folded, working: state.streaming && last?.kind === 'user' && !everything.some((i) => i.kind === 'runs' && i.runs.some((r) => r.going)) };
      /** @type {string[]} */
      const responses = [];
      /** @type {string | null} */
      let lastResponse = null;
      /** @type {string | null} */
      let ending = null;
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
      const decisions = daemon.decisions(ompId());
      drawnDecisions = decisions;
      /** Each turn's decision review, before the item at its index; one with no decisions shows nothing. @type {Map<number, Entry[]>} */
      const reviews = new Map();
      for (const { index, at, review } of placeReviews(shown.items, decisions ?? {})) {
        if (review.status === 'done' && review.decisions.length === 0) continue;
        reviews.set(index, [...(reviews.get(index) ?? []), { key: `review:${at}`, rev: JSON.stringify(review), render: () => renderReview(review) }]);
      }
      const starts = responseStarts(shown.items, state.streaming);
      /** @type {Entry[]} */
      const list = [];
      if (fresh()) list.push(welcome());
      const lineAt = lineFrom === null ? -1 : unreadLineAt(shown.items, lineFrom);
      const lineKey = lineAt === -1 ? null : `unread:${lineFrom}`;
      shown.items.forEach((item, i) => {
        list.push(...(reviews.get(i) ?? []));
        if (i === lineAt) list.push({ key: `unread:${lineFrom}`, rev: 0, render: renderUnreadLine });
        const start = starts.get(item.key);
        if (start) list.push({ key: `response:${item.key}`, rev: start, render: () => renderResponseMark(start === 'coming') });
        if (item.kind === 'turn') list.push({ key: item.key, rev: item.rev, render: () => renderTurn(item, itemCtx) });
        else if (item.kind === 'work') list.push({ key: item.key, rev: item.key === liveWork ? `${item.rev}:live` : item.rev, render: () => renderWork(item, itemCtx, item.key === liveWork) });
        else if (item.kind === 'runs') {
          const toggle = (/** @type {boolean} */ open) => {
            if (open) openDetails.add(item.key);
            else openDetails.delete(item.key);
            schedule('transcript');
          };
          list.push({ key: item.key, rev: JSON.stringify(item.runs), render: () => renderRuns(item, toggle) });
        } else list.push({ key: item.key, rev: item.rev, render: () => renderItem(item, itemCtx) });
      });
      list.push(...(reviews.get(shown.items.length) ?? []));
      // What was sent and omp has yet to take, then what it holds to send later.
      for (const { id, text } of state.waiting) {
        const which = state.compacting ? 'compacting' : 'sending';
        list.push({ key: `waiting:${id}`, rev: `${which}:${text}`, render: () => renderPending(text, which, isContinueDirective(text), null) });
      }
      for (const which of /** @type {const} */ (['steering', 'followUp'])) {
        state.queue[which].forEach((text, i) => {
          const actions = {
            sendNow: () => void rpc({ type: 'abort_and_deliver_queue' }),
            cancel: () => void rpc({ type: 'remove_queued_message', message: text, queue: which }),
          };
          list.push({ key: `pending:${which}:${i}`, rev: text, render: () => renderPending(text, which, isContinueDirective(text), actions) });
        });
      }
      follow.mark({ responses, lastResponse, ending, lineKey });
      return { list, working: shown.working };
    }

    /** A new conversation's welcome card, an improvement hint in its tip's place (omp only). @returns {Entry} */
    function welcome() {
      const hint = agy() ? null : (daemon.improvements().hints[0] ?? null);
      const answer = (/** @type {string} */ id, /** @type {'later' | 'never'} */ action) =>
        void daemon.answerImprovement(id, action).catch((err) => {
          addNote(state, 'error', 'improve', `Not saved: ${errorMessage(err)}`);
          schedule();
        });
      return {
        key: 'welcome',
        rev: `${version ?? ''}:${agy()}:${hint ? `${hint.id}:${hint.why}` : ''}`,
        render: () =>
          renderWelcome(pickTip(tipRoll, !agy()), version, hint && {
            ...hint,
            // What the box holds comes back after the brief goes, or in its place when nothing went.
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
      };
    }

    /** Draws what changed, newest first, the rest left for the next frame unless `whole`. @param {boolean} [whole] */
    function drawTranscript(whole = false) {
      const start = performance.now();
      rewindBar.remove(); // items are placed each before the next; drawRewind puts it back
      const { list, working } = entries();
      // What is gone goes first: left in place it would stand between new neighbours, and moving
      // a node loses the focus inside it (a comment being written on a reply).
      const keys = new Set(list.map((e) => e.key));
      for (const [key, entry] of drawn) {
        if (keys.has(key)) continue;
        entry.node.remove();
        drawn.delete(key);
      }
      let built = 0;
      partial = false;
      /** @type {Element | null} */
      let next = workingEl.parentNode === transcript ? workingEl : null;
      for (let i = list.length - 1; i >= 0; i--) {
        const { key, rev, render } = list[i];
        let entry = drawn.get(key);
        if (!entry || entry.rev !== rev) {
          if (!whole && built >= DRAW_LEAST && performance.now() - start > DRAW_MS) partial = true;
          else {
            const made = render();
            entry?.node.replaceWith(made);
            entry = { rev, node: made };
            drawn.set(key, entry);
            built++;
          }
        }
        if (!entry) continue;
        if (entry.node.parentNode !== transcript || entry.node.nextSibling !== next) transcript.insertBefore(entry.node, next);
        next = entry.node;
      }
      follow.watch(list.length ? (drawn.get(list[list.length - 1].key)?.node ?? null) : null);
      if (working) {
        workingEl.textContent = 'Working…';
        if (transcript.lastElementChild !== workingEl) transcript.append(workingEl);
      } else workingEl.remove();
      transcript.classList.toggle('is-streaming', state.streaming);
      if (state.compacting && !compactionTimer) compactionTimer = setInterval(() => ctx.shown && tickCompactions(transcript), 1000);
      else if (!state.compacting && compactionTimer) {
        clearInterval(compactionTimer);
        compactionTimer = undefined;
      }
      drawRewind();
      drawMarks();
      if (partial) schedule('transcript');
    }

    function drawMarks() {
      const annotations = daemon.annotations(ompId());
      drawnAnnotations = annotations;
      marks.draw(annotations ?? []);
    }

    function drawDialogs() {
      const ids = new Set(state.dialogs.map((d) => d.id));
      for (const [id, n] of dialogNodes) {
        if (ids.has(id)) continue;
        n.remove();
        dialogNodes.delete(id);
      }
      for (const dialog of state.dialogs) {
        if (dialogNodes.has(dialog.id)) continue;
        // The daemon reports the answer as `sent` before it replies, which removes the dialog.
        const n = renderDialog(
          dialog,
          (payload) => {
            daemon.respondUi(/** @type {string} */ (session), { type: 'extension_ui_response', id: dialog.id, ...payload }).catch((err) => {
              addNote(state, 'error', 'dialog', errorMessage(err));
              schedule();
            });
          },
          { listDir: listMentioned, cwd: cwd() || null },
        );
        dialogNodes.set(dialog.id, n);
        dialogs.append(n);
      }
      dialogs.hidden = state.dialogs.length === 0;
    }

    function drawStrips() {
      const key = JSON.stringify([state.title, state.statuses, state.widgets]);
      if (key !== stripKey) {
        stripKey = key;
        const parts = [];
        if (state.title) parts.push(el('span', 'omp-strip-title', state.title));
        for (const text of Object.values(state.statuses)) parts.push(el('span', '', text));
        for (const lines of Object.values(state.widgets)) parts.push(el('pre', 'omp-strip-widget', lines.join('\n')));
        strip.replaceChildren(...parts);
        strip.hidden = parts.length === 0;
      }
      const login = state.openUrl;
      const lkey = JSON.stringify(login);
      if (lkey === loginKey) return;
      loginKey = lkey;
      loginStrip.replaceChildren();
      if (login) {
        const target = login.launchUrl ?? login.url;
        const link = el('a', '', login.url);
        // Only http(s) targets are linked.
        if (/^https?:\/\//i.test(target)) link.href = target;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        loginStrip.append(el('span', 'omp-label', 'Sign in:'), link);
        if (login.instructions) loginStrip.append(el('p', 'omp-muted', login.instructions));
      }
      loginStrip.hidden = !login;
    }

    function drawBanner() {
      const m = meta();
      const connection = daemon.status();
      const archived = asleep?.archived === true;
      const key = JSON.stringify([m?.status, m?.exitCode, m?.error, connection, params().sessionFile, archived]);
      if (key === bannerKey) return;
      bannerKey = key;
      banner.replaceChildren();
      if (connection !== 'open') {
        banner.append(el('span', 'omp-error', connection === 'unauthorized' ? REFUSED : 'Daemon not reachable; reconnecting…'));
      } else if (m?.status === 'failed' || (m?.status === 'exited' && (m.error || (m.exitCode ?? 0) !== 0))) {
        // Going to sleep is not news; omp failing is (the next message tries again).
        const text = m.status === 'failed' ? `The agent failed${m.error ? `: ${m.error}` : ''}` : `The agent exited${m.exitCode !== null ? ` (code ${m.exitCode})` : ''}${m.error ? `: ${m.error}` : ''}`;
        banner.append(el('span', 'omp-error', text));
      } else if (archived) {
        banner.append(el('span', 'omp-muted', 'Archived: restore it to carry it on.'), button('btn', 'Restore', restore));
      }
      composer.root.hidden = archived;
      banner.hidden = banner.childElementCount === 0;
    }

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
      const s = state.session;
      const live = ready();
      const lastAt = state.items.findLast((i) => (i.kind === 'user' || i.kind === 'assistant') && i.at !== null);
      info.draw({
        cwd: shortCwd(cwd()),
        progress: turnProgress(state),
        context: s.contextPercent,
        cost: tallyCost(state.cost),
        lastAt: lastAt && (lastAt.kind === 'user' || lastAt.kind === 'assistant') ? lastAt.at : null,
        error: Boolean(state.lastError),
        // Only an awake session knows whether its model needs an account; Antigravity signs in with its own CLI.
        signIn: live && !agy() && needsLogin(state),
      });
      setText(modelBtn, `${agy() ? 'Antigravity · ' : ''}${s.model ? s.model.name || s.model.id : 'Model'}`);
      setText(thinkingBtn, s.thinkingLevel ?? 'Thinking');
      thinkingBtn.setAttribute('aria-label', `Thinking: ${s.thinkingLevel ?? 'not set'}`);
      forksBtn.hidden = agy();
      node.classList.toggle('is-agy', agy());
      // Once the session or journal says which agent this is, "+" starts that one (newTab).
      const known = meta()?.harness ?? asleep?.harness;
      if (known && (known === 'agy') !== (params().harness === 'agy')) ctx.setParams({ harness: known === 'agy' ? 'agy' : null });
      stopBtn.disabled = !live || !state.streaming;
      const forks = forksNow();
      forksKey = forks.key;
      forksBtn.textContent = forks.count ? `Forks ${forks.count}` : 'Forks';
      ctx.setFamily(forks.family);
      drawRecapCard();
    }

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

    function forksNow() {
      const forks = daemon.forks();
      const count = relatives(forks, ompId()).children.length;
      const family = familyOf(forks, ompId());
      return { count, family, key: `${count}:${family}` };
    }

    function drawComposer() {
      composer.root.classList.toggle('is-waking', waking !== null);
      // A phone's box is too narrow for the hints (and it has no Esc).
      const hints = coarse.matches ? '' : agy() ? '. @ files, # pull requests, / commands' : '. @ files, # pull requests, / commands, ! shell';
      const busy = agy() ? 'Antigravity is working…' : 'Steer the agent…';
      draft.placeholder = state.streaming ? `${busy}${coarse.matches ? '' : ' (Esc stops)'}` : (offered() ?? `Ask anything${hints}`);
      if (state.editorText && state.editorText.seq > editorSeen) {
        editorSeen = state.editorText.seq;
        composer.setText(state.editorText.text);
        updateSuggestions();
        draft.focus();
      }
    }

    /** The message a failed fork was to carry, put in the box once (the param cleared). */
    function fillCarried() {
      const { prompt } = params();
      if (!prompt) return;
      ctx.setParams({ prompt: null });
      composer.setText(prompt);
    }

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let coldTimer;
    /** Dims an omp window quiet past idle compaction's cutoff (omp/cold.js), its prompt cache about to expire. */
    function drawCold() {
      const at = coldAfterMs === null || agy() ? null : coldAt(state, coldAfterMs);
      const wait = at === null ? null : at - Date.now();
      node.classList.toggle('is-cold', wait !== null && wait <= 0);
      clearTimeout(coldTimer);
      coldTimer = wait !== null && wait > 0 ? setTimeout(() => schedule(), wait + 50) : undefined;
    }

    /** The part news redraws, if it concerns this conversation. @param {News} news @returns {Part | 'all' | null} */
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
          return lines.planChanged() ? 'plan' : null;
        case 'forks':
          return forksNow().key !== forksKey ? 'toolbar' : null;
        case 'recaps':
          return daemon.recap(id) !== drawnRecap ? 'toolbar' : null;
        case 'rates':
          return state.cost.unpriced.size ? 'toolbar' : null;
        case 'schedule':
          if (daemon.inMainChat(file) !== drawnMainChat) return 'all';
          return lines.scheduledChanged() ? 'scheduled' : null;
        case 'improvements':
          return fresh() ? 'transcript' : null;
      }
    }

    /** Draws all (`parts` null) or the parts news changed; behind another tab it only keeps up. @param {Set<Part> | null} parts */
    function update(parts) {
      // News that lands unread moves the unread line to where it begins; reading leaves it.
      const news = unreadSince();
      const from = news !== null && news > readLive ? daemon.unreadFrom(ompId()) : lineFrom;
      const lineMoved = from !== lineFrom;
      lineFrom = from;
      const has = (/** @type {Part} */ part) => parts === null || parts.has(part) || (part === 'transcript' && lineMoved);
      if (parts === null) {
        // Woken elsewhere: show the session that holds it now.
        const running = !ready() && !waking ? holding(file) : null;
        if (running && running !== session) followSession(running);
        // A rewind's prompt goes once the transcript holds the rewound conversation, or no session is left.
        const waiting = reseedWaiters;
        reseedWaiters = waiting.filter((w) => ready() && state.rewinds === w.after);
        for (const w of waiting) if (!reseedWaiters.includes(w)) w.resolve();
        if (ready()) fillCarried();
        // omp reports a new conversation's journal as it starts.
        const reported = meta()?.sessionFile;
        if (reported && reported !== file) {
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
        ctx.setCrumb(project(cwd() || null));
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
          follow.drawJump();
        } else if (has('marks')) drawMarks();
        if (has('transcript') || has('unread')) follow.drawTop(has('transcript'));
        if (parts === null) {
          drawDialogs();
          lines.drawRunning(state);
        }
        if (has('scheduled')) lines.drawScheduled();
        if (has('plan')) lines.drawPlan();
        if (parts === null) {
          drawComposer();
          selectionPopup.refresh();
        }
      }
      // News that landed under the reader's eyes is read; a mark they made themselves waits for them.
      const since = unreadSince();
      if (since !== null && since <= readLive) markRead();
      ctx.setUnread(unreadSince() !== null);
      heardUnread = daemon.unreadSince(ompId());
      heardActivity = activityOf(meta());
      ctx.setActivity(heardActivity);
    }

    /** The window is being used: the session stays awake. */
    function seenNow() {
      if (!ready() || !session || performance.now() - seenAt < SEEN_EVERY_MS) return;
      seenAt = performance.now();
      daemon.seen(session).catch(() => {});
    }

    // Awake, the session's events; asleep, the journal; a new conversation whose omp has gone
    // before anything was said has neither, and starts afresh.
    const startedIn = started.session && daemon.meta(started.session);
    const runningNow = startedIn && isRunning(startedIn) ? started.session : holding(file);
    if (runningNow) followSession(runningNow);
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
      read() {
        markRead();
        seenNow();
      },
      seen: seenNow,
      destroy() {
        closed = true;
        unsubscribe();
        lines.destroy();
        info.destroy();
        clearInterval(compactionTimer);
        ctx.headActions.replaceChildren();
        ctx.setFamily(null);
        ctx.headActions.removeEventListener('keydown', follow.onNavKey);
        follow.destroy();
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

  return {
    paramsChanged: () => schedule(),
    // Shown again, what was put off while hidden is drawn (built, the first time).
    shownChanged() {
      if (ctx.shown) schedule();
    },
    destroy() {
      destroyed = true;
      frame.cancel(drawDue);
      for (const off of offs) off();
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
