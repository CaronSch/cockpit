/** The agent pane. */
import { button, el, iconButton } from '../ui/dom.js';
import { showImage } from '../ui/image-viewer.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { DaemonError, getDaemon } from '../daemon/client.js';
import { addAsides, addNote, applyEvent, conversationName, createTranscript, needsLogin, seedConversation } from '../omp/transcript.js';
import { renderItem, renderPending, renderTurn, renderResponseMark, renderReview, renderRuns, renderUnreadLine, renderWork, tickCompactions } from '../omp/items-view.js';
import { renderDialog, renderQuestion } from '../omp/dialogs-view.js';
import { createComposer } from '../omp/composer.js';
import { afreshCommand, answerNote, btwQuestion, composeSideQuestion, forkPrompt, improveId, improvePrompt, isCommand, isContinueDirective, joinMessages, outgoingPrompt, researchPrompt, shellCommand } from '../omp/message.js';
import { agyRefusal, commandsFor } from '../omp/commands.js';
import { openPicker } from '../ui/picker.js';
import { openModelPicker, providerIcon, shortModelName } from '../ui/model-picker.js';
import { accountsCache, choicesFor, drawAccountChip, openAccountMenu } from '../ui/account-menu.js';
import { openContextMenu } from '../ui/context-menu.js';
import { arrowDownIcon, arrowUpIcon, copyIcon, historyIcon, mirrorIcon, sparkleIcon, wandIcon } from '../ui/icons.js';
import { onLongPress } from '../ui/long-press.js';
import { createInfoBar } from '../omp/info-bar.js';
import { createFollow, MAC } from '../omp/follow.js';
import { createFootLines } from '../omp/foot-lines.js';
import { createTelegramDrafts } from '../omp/telegram-drafts.js';
import { REFUSED, forkScreen, setupScreen, statusScreen } from '../omp/screens.js';
import { pickTip, renderWelcome } from '../omp/welcome.js';
import { attachSelectionPopup } from '../omp/selection-popup.js';
import { btwQuestions } from '../omp/side-questions.js';
import { untilReady } from '../omp/conversation-follow.js';
import { attachAnnotationMarks } from '../omp/annotation-marks.js';
import { attachDragHighlight } from '../omp/drag-highlight.js';
import { createSuggestions } from '../omp/suggestions.js';
import { createFileSuggest } from '../omp/file-suggest.js';
import { MENTIONS, SHELL_PATH, resolveDir } from '../omp/file-mention.js';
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
import { addPage, keepEarlier } from '../omp/latest.js';
import { inherited, relatives } from '../omp/fork-family.js';
import { hasDraft, holds, readDraft, writeDraft } from '../omp/drafts.js';
import { morph } from '../omp/morph.js';
import { focusOnClick } from '../ui/click-focus.js';
import { settings } from '../ui/settings.js';
import { readPref, writePref } from '../ui/prefs.js';
import * as frame from '../ui/frame.js';
import { drawRecap } from '../ui/recap-card.js';
/** @import { WidgetContext, WindowActivity } from './registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Harness, PastSession, RpcResponse, SessionEvent, SessionMeta, StepPart } from '../../daemon/wire.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Dialog, Item, SlashCommand } from '../omp/transcript.js' */
/** @import { UiPayload } from '../omp/dialogs-view.js' */
/** @import { HtmlFormData } from '../omp/html-form.js' */
/** @import { ModelMenu } from '../ui/model-picker.js' */
/** @import { RecapRelative } from '../ui/recap-card.js' */

/**
 * @typedef {{ session: string | null, cwd: string | null, sessionFile: string | null, name: string | null, fork: string | null, prompt: string | null, harness: 'agy' | null }} OmpParams
 */
/** News the daemon broadcasts about some conversation, not always this window's. @typedef {'sessions' | 'activity' | 'unread' | 'decisions' | 'asides' | 'annotations' | 'plan' | 'forks' | 'schedule' | 'recaps' | 'rates' | 'improvements' | 'mirror' | 'accounts' | 'telegram'} News */
/** @typedef {'unread' | 'activity' | 'toolbar' | 'transcript' | 'marks' | 'scheduled' | 'plan' | 'telegram'} Part */
/**
 * `render` is handed the entry's node as last drawn, if it was; `when` names a message, or a part of a reply, by its
 * time: the same in the agent's memory and in the journal, where its key is not.
 * @typedef {{ key: string, rev: number | string, render: (drawn: HTMLElement | null) => HTMLElement, when?: string }} Entry
 */
const SEEN_EVERY_MS = 60_000;
/** How long the unread line stays once what is under it is read: long enough to see where that starts. */
const LINE_STAYS_MS = 5_000;
const MAX_SUGGESTIONS = 8;
const DRAW_LEAST = 60;
const DRAW_MS = 8;
/** On the phone, streamed text is drawn this long apart at least: every draw lays out and paints, which its battery pays for. */
const STREAM_DRAW_MS = 80;
/** On the phone, the page before what is read is asked for once fewer entries than this wait to be drawn. */
const SPARE_ENTRIES = 12;
/** The entries its runway (follow.js) stands for besides, while there are pages to read: what one long flick may pass. */
const UNREAD_ENTRIES = 80;
/** On the desktop, once fewer views than this are above the reader. */
const SPARE_VIEWS = 2;
/** What belongs to the entry after it, so is drawn along with it. */
const LEADS = /^(response|unread):/;
const NOTHING_TO_FORK = 'Nothing to fork yet: the conversation is saved once the agent has replied';

let leaving = false;
addEventListener('beforeunload', () => (leaving = true));
addEventListener('pagehide', () => (leaving = true));
addEventListener('pageshow', () => (leaving = false));

export default {
  type: 'omp',
  title: 'Agent',
  icon: sparkleIcon,
  description: 'Chat with a coding agent',
  /** @param {LeafParams} params */
  newTab: (params) => ({ cwd: typeof params.cwd === 'string' ? params.cwd : null, harness: params.harness === 'agy' ? 'agy' : null }),
  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount: (body, ctx) => createPane(body, ctx, getDaemon()),
};

/** @param {unknown} v @returns {string | null} */
const str = (v) => (typeof v === 'string' && v ? v : null);

/** @param {string | null} cwd */
const project = (cwd) => cwd?.split('/').filter(Boolean).at(-1) ?? null;

/** @param {string | null} file */
const journalId = (file) => (file && /(?:^|[/_])([^_/]+)\.jsonl$/.exec(file)?.[1]) || null;

/** omp's effort level as a person says it. @param {string} level */
const effortName = (level) => (level === 'xhigh' ? 'Extra high' : `${level.charAt(0).toUpperCase()}${level.slice(1)}`);

const MODEL_NAMES = 'cockpit.modelNames';
/** The names omp gave models, by provider/id: a sleeping conversation's journal records only the id. @type {Record<string, string> | null} */
let modelNames = null;
function knownModelNames() {
  if (modelNames) return modelNames;
  try {
    const kept = JSON.parse(readPref(MODEL_NAMES) ?? '{}');
    modelNames = kept && typeof kept === 'object' ? kept : {};
  } catch {
    modelNames = {};
  }
  return /** @type {Record<string, string>} */ (modelNames);
}
/** @param {Iterable<{ provider: string, id: string, name: string }>} models */
function learnModelNames(models) {
  const names = knownModelNames();
  let learnt = false;
  for (const { provider, id, name } of models) {
    if (!name || name === id || names[`${provider}/${id}`] === name) continue;
    names[`${provider}/${id}`] = name;
    learnt = true;
  }
  if (learnt) writePref(MODEL_NAMES, JSON.stringify(names));
}
/** @param {{ provider: string, id: string, name: string }} model */
const modelName = (model) => (model.name && model.name !== model.id ? model.name : (knownModelNames()[`${model.provider}/${model.id}`] ?? model.id));

/** Whether an event only adds to a reply or a step's output, so that nothing outside the transcript changes. @param {SessionEvent} event */
function streams(event) {
  if (event.kind !== 'frame') return false;
  const { type, assistantMessageEvent, partialResult } = event.frame;
  if (type === 'message_update') return typeof assistantMessageEvent?.type === 'string' && assistantMessageEvent.type.endsWith('_delta');
  // A job handed to the background reports its end this way too.
  return type === 'tool_stream_update' || (type === 'tool_execution_update' && !partialResult?.details?.async);
}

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
  const phone = body.closest('.phone') !== null;
  let destroyed = false;
  /** @type {Set<Part> | null} */
  let dirty = new Set();
  let due = false;
  let afterReplay = false;
  /** @type {SessionView | null} */
  let view = null;
  let views = 0;
  let focusNext = false;
  /** @type {string | null} */
  let home = null;
  /** @type {string | null} */
  let version = null;
  daemon
    .config()
    .then((c) => {
      home = c.home;
      version = c.version;
      schedule();
    })
    .catch(() => {});

  // Drawn now: the connection may already be settled, and then never changes.
  schedule();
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
    daemon.onMirror(() => heard('mirror')),
    daemon.onAccountPicks(() => heard('accounts')),
    daemon.onTelegram(() => heard('telegram')),
    accountsCache(daemon).subscribe(() => heard('accounts')),
    daemon.onSettings(() => heard('mirror')),
  ];

  /** @param {News} news */
  function heard(news) {
    if (news === 'recaps' || news === 'forks') {
      if (news === 'forks') past = null;
      if (hoverCard) ctx.setHoverCard(fillRecap);
      if (news === 'recaps') return;
    }
    if (!view) {
      if (news === 'sessions' || news === 'activity' || news === 'unread') schedule();
      return;
    }
    const part = view.concerns(news);
    if (part) schedule(part);
  }

  let pointerInside = false;
  let inside = false;
  let away = !document.hasFocus();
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
  body.addEventListener('keydown', (event) => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key !== 'Shift') read();
  });
  body.addEventListener('focusin', () => !away && read());
  for (const type of ['pointermove', 'wheel']) body.addEventListener(type, seen, { passive: true });

  /** @param {Part | 'all'} [part] */
  function schedule(part = 'all') {
    if (destroyed) return;
    if (part === 'all') dirty = null;
    else dirty?.add(part);
    if (due) return;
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
  let drawnAt = -Infinity;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let streamTimer;
  /** Draws the transcript with what just streamed in. */
  function scheduleStreamed() {
    // Another part drawn before the wait is over takes this along.
    dirty?.add('transcript');
    if (due || streamTimer !== undefined) return;
    const wait = phone ? drawnAt + STREAM_DRAW_MS - performance.now() : 0;
    if (wait <= 0) return schedule('transcript');
    streamTimer = setTimeout(() => {
      streamTimer = undefined;
      schedule('transcript');
    }, wait);
  }
  function drawDue() {
    due = false;
    drawnAt = performance.now();
    clearTimeout(streamTimer);
    streamTimer = undefined;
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
    const card = Boolean(p.sessionFile);
    if (card !== hoverCard) {
      hoverCard = card;
      ctx.setHoverCard(card ? fillRecap : null);
    }
    if (view && !view.shows(p)) {
      view.destroy();
      view = null;
      ctx.setUnread(false);
      ctx.setActivity(null);
      ctx.setDraft(false);
    }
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

  /** @param {OmpParams} p */
  function awakeFor(p) {
    const own = p.session ? daemon.meta(p.session) : null;
    const held = holding(p.sessionFile);
    const awake = own && isRunning(own) ? own : held ? daemon.meta(held) : null;
    return { awake, id: awake?.ompId ?? journalId(p.sessionFile) ?? own?.ompId ?? null };
  }

  /** @param {OmpParams} p */
  function drawFace(p) {
    const { awake, id } = awakeFor(p);
    const name = (awake && daemon.activity(awake.id)?.name) || p.name;
    if (name !== p.name) ctx.setParams({ name });
    ctx.setLabel(name);
    ctx.setCrumb(p.session || p.sessionFile ? project(p.cwd ?? awake?.cwd ?? null) : null);
    ctx.setUnread(daemon.unreadSince(id) !== null);
    ctx.setActivity(activityOf(awake));
    const key = conversationKey({ sessionFile: p.sessionFile ?? null, session: p.session ?? null });
    ctx.setDraft(key !== null && hasDraft(key));
  }

  /** @param {string} cwd */
  function shortCwd(cwd) {
    const display = tildeHome(cwd, home);
    const parts = display.split('/').filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : display;
  }

  /** @param {string | null} file */
  const holding = (file) => (file && daemon.sessions().find((m) => isRunning(m) && m.sessionFile === file)?.id) ?? null;

  /** @param {SessionMeta | null} meta @returns {WindowActivity} */
  function activityOf(meta) {
    if (!meta || !isRunning(meta)) return null;
    const state = runningState(daemon.activity(meta.id), meta, false);
    return state === 'asking' ? 'asking' : state === 'idle' ? null : 'working';
  }

  let hoverCard = false;
  /** @type {string | null} */
  let recapFailed = null;
  /** Past conversations by id, for naming and opening forks; null until asked for. @type {Map<string, PastSession> | null} */
  let past = null;
  let pastAsked = false;

  /** The conversation the window's hover card recaps: the one it shows, or the one a stacked tab names. */
  function recapTarget() {
    if (view) return view.recapTarget();
    const p = params();
    return { id: awakeFor(p).id, journal: p.sessionFile, name: p.name, cwd: p.cwd };
  }

  /** @param {HTMLElement} card */
  function fillRecap(card) {
    const { id, journal, name, cwd } = recapTarget();
    const onRecap =
      id && journal
        ? () => {
            recapFailed = null;
            daemon.requestRecap(id, journal).catch((err) => {
              recapFailed = errorMessage(err);
              ctx.setHoverCard(fillRecap);
            });
          }
        : null;
    drawRecap(card, { name, path: cwd ? tildeHome(cwd, home) : null, state: daemon.recap(id), now: Date.now(), failed: recapFailed, onRecap, relatives: relativesOf(id, card) });
  }

  /** The conversation this one was forked from and its own forks, each opened with a click. @param {string | null} id @param {HTMLElement} card @returns {RecapRelative[]} */
  function relativesOf(id, card) {
    const forks = daemon.forks();
    const { parent, children } = relatives(forks, id);
    if (!parent && !children.length) return [];
    if (!past && !pastAsked) {
      pastAsked = true;
      daemon.history().then(
        (list) => {
          past = new Map(list.map((s) => [s.id, s]));
          pastAsked = false;
          ctx.setHoverCard(fillRecap);
        },
        () => (pastAsked = false),
      );
    }
    /** @type {Map<string, SessionMeta>} */
    const awake = new Map(daemon.sessions().flatMap((m) => (m.ompId && isRunning(m) ? [[m.ompId, m]] : [])));
    /** @param {string} rid @param {string} relation @returns {RecapRelative[]} */
    const entry = (rid, relation) => {
      const listed = past?.get(rid) ?? null;
      const m = awake.get(rid) ?? null;
      if (!listed && !m) return [];
      const isFork = Object.hasOwn(forks, rid);
      const name = isFork ? forks[rid].title : (listed?.title ?? listed?.firstPrompt ?? null);
      const shown = showConversation({ file: listed?.file ?? null, meta: m, cwd: listed?.cwd ?? null, name });
      return [
        {
          relation,
          label: name ?? (isFork ? 'Fork, not named yet' : 'Untitled'),
          open: () => {
            card.hidePopover();
            openRelative(shown);
          },
        },
      ];
    };
    return [...(parent ? entry(parent, 'Forked from') : []), ...children.flatMap((child) => entry(child, 'Fork'))];
  }

  /** @param {LeafParams} shown */
  function openRelative(shown) {
    const open = ctx.screen
      .get()
      .windows.find((w) => w.widget === 'omp' && ((shown.sessionFile && w.params?.sessionFile === shown.sessionFile) || (shown.session && w.params?.session === shown.session)));
    if (!open) return ctx.openTab('omp', shown);
    ctx.outline([open.id]);
    setTimeout(() => ctx.outline([]), 1500);
  }

  /**
   * @typedef {{ id: number, root: HTMLElement, shows(p: OmpParams): boolean, concerns(news: News): Part | 'all' | null, update(parts: Set<Part> | null): void, focus(): void, read(): void, seen(): void, recapTarget(): { id: string | null, journal: string | null, name: string | null, cwd: string | null }, destroy(): void }} SessionView
   * @returns {SessionView}
   */
  function createSessionView() {
    const state = createTranscript();
    const started = params();
    /** @type {string | null} */
    let session = null;
    let file = started.sessionFile;
    /** @type {{ id: string, cwd: string | null, archived: boolean, harness: Harness } | null} */
    let asleep = null;
    /** @type {Promise<void>} */
    let loading = Promise.resolve();
    /** @type {Promise<string> | null} */
    let waking = null;
    let unsubscribe = () => {};
    let readLive = 0;
    let readSent = -Infinity;
    let seenAt = -Infinity;
    let closed = false;
    /** The conversation's id while the agent that takes it up has yet to say it. @type {string | null} */
    let wakingId = null;
    const ompId = () => (session ? daemon.meta(session)?.ompId : null) ?? asleep?.id ?? wakingId;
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
    let editorSeen = 0;
    /** @type {{ after: string, text: string } | null} */
    let suggestion = null;
    /** @type {Set<string>} */
    const openDetails = new Set();

    const node = el('div', 'omp-session');
    const inView = () => ctx.shown && document.visibilityState === 'visible';
    const info = createInfoBar(inView);
    const stopBtn = button('btn btn-quiet omp-stop', 'Stop', () => void stop());
    const navKey = MAC ? 'Meta' : 'Control';
    const navButton = (/** @type {SVGElement} */ arrow, /** @type {string} */ label, /** @type {'previous' | 'next'} */ to) => {
      const b = iconButton(arrow, label, () => follow.toResponse(to));
      b.classList.add('omp-nav-btn');
      b.setAttribute('aria-keyshortcuts', `${navKey}+Arrow${to === 'previous' ? 'Up' : 'Down'}`);
      return b;
    };
    ctx.headActions.replaceChildren(navButton(arrowUpIcon(), 'Previous response', 'previous'), navButton(arrowDownIcon(), 'Next response', 'next'), stopBtn);

    const strip = el('div', 'omp-strip');
    const loginStrip = el('div', 'omp-strip omp-login');
    const banner = el('div', 'omp-strip');
    const transcript = el('div', 'omp-transcript');
    transcript.setAttribute('role', 'log');
    transcript.setAttribute('aria-live', 'polite');
    // What stays under the transcript's end: the phone floats it over the transcript (phone.css).
    const dock = el('div', 'omp-dock');
    /** @type {Map<string, { rev: number | string, node: HTMLElement, when: string | undefined }>} */
    const drawn = new Map();
    let partial = false;
    /** The entries above the drawn ones that the phone has yet to draw, oldest first. @type {readonly Entry[]} */
    let older = [];
    /** The page before what `state` holds, as it is read from the journal. @type {Promise<boolean> | null} */
    let readingEarlier = null;
    /** Why it was not read; the reader asks again. @type {string | null} */
    let earlierFailed = null;
    const follow = createFollow({
      transcript,
      dock,
      node,
      ctx,
      nodeOf: (key) => drawn.get(key)?.node ?? null,
      streaming: () => state.streaming,
      unread: () => unreadSince() !== null,
      markRead,
      windowed: phone,
      older: () => older.length + (state.earlier === null || earlierFailed !== null ? 0 : UNREAD_ENTRIES),
      undrawn: (key) => older.some((e) => e.key === key),
      drawMore: () => schedule('transcript'),
      drawTo: (key) => {
        if (phone ? older.length && (key === null || !drawn.has(key)) : partial) drawTranscript(key);
      },
      readEarlier,
    });
    transcript.addEventListener('scroll', wantEarlier, { passive: true });
    ctx.headActions.addEventListener('keydown', follow.onNavKey);
    /** @type {number | null} */
    let lineFrom = null;
    /** @type {number | null} */
    let lineReadTo = null;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let lineTimer;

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
    const telegramDrafts = createTelegramDrafts({
      daemon,
      file: () => file,
      onError: (err) => {
        addNote(state, 'error', 'telegram', errorMessage(err));
        schedule();
      },
    });
    dialogs.append(telegramDrafts.root);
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
      onChange: () => {
        // Something other than Optimize put new text in the draft: that text wins over the search.
        if (optimizing && draft.value !== optimizing.shown) optimizing.run.abort();
        keepDraft();
        drawOptimize();
      },
      onAnnotation: (id, comment) => void (comment === null ? notes.remove(id) : notes.update(id, { comment })),
    });
    const { draft, sendBtn } = composer;
    const modelBtn = button('btn btn-quiet omp-model');
    modelBtn.setAttribute('aria-haspopup', 'dialog');
    let modelChipKey = '';
    const accountBtn = button('btn btn-quiet omp-account');
    accountBtn.setAttribute('aria-haspopup', 'menu');
    accountBtn.hidden = true;
    let accountChipKey = '';
    const accounts = accountsCache(daemon);
    /** Which account omp last said this window's session is on. @type {{ session: string, provider: string, key: string | null } | null} */
    let inUse = null;
    let readingInUse = false;
    /** @type {Set<() => void>} */
    const inUseHeard = new Set();
    /** The picks this window last drew, and the session that still runs with picks made since. @type {{ picks: string | null, switchingIn: string | null }} */
    const accountsSeen = { picks: null, switchingIn: null };
    const mirrorBtn = button('btn btn-quiet omp-mirror');
    mirrorBtn.append(mirrorIcon(), el('span', '', 'Mirror'));
    mirrorBtn.hidden = true;
    const optimizeBtn = button('btn btn-quiet omp-optimize');
    const optimizeLabel = el('span', '', 'Optimize');
    optimizeBtn.append(wandIcon(), optimizeLabel);
    optimizeBtn.hidden = true;
    optimizeBtn.setAttribute('aria-keyshortcuts', 'Alt+Enter');
    composer.tools.append(modelBtn, accountBtn, mirrorBtn, optimizeBtn);
    /** This window's last click on Mirror, until the daemon keeps it. @type {boolean | null} */
    let mirrorClick = null;
    /**
     * Optimize's run under way (a second click stops it): the draft as the user wrote it, and the text
     * the draft shows of the search meanwhile.
     * @type {{ run: AbortController, original: string, shown: string } | null}
     */
    let optimizing = null;
    /** The draft's way to the rewrite it shows next. @type {{ morph: ReturnType<typeof morph>, step: number } | null} */
    let morphing = null;
    /** The draft before Optimize replaced it, while the draft is still Optimize's. @type {{ before: string, after: string } | null} */
    let optimized = null;

    function drawOptimize() {
      optimizeBtn.hidden = !daemon.settings()?.promptOptimizer;
      if (optimized && draft.value !== optimized.after) optimized = null;
      optimizeLabel.textContent = optimizing ? 'Optimizing…' : optimized ? 'Undo' : 'Optimize';
      optimizeBtn.setAttribute('aria-label', optimizing ? 'Stop optimizing' : optimized ? 'Undo the optimized draft' : 'Optimize this draft with GEPA');
      optimizeBtn.setAttribute('aria-busy', String(optimizing !== null));
      optimizeBtn.disabled = !optimizing && !optimized && !draft.value.trim();
    }

    /** About a second from one rewrite to the next, however much of it changes. */
    const MORPH_FRAMES = 60;
    /**
     * Erases and types the draft, word by word, into `text`; resolves once it shows it, or a later
     * rewrite or the run's end takes over.
     * @param {string} text @returns {Promise<void>}
     */
    function morphTo(text) {
      const way = { morph: morph(draft.value, text), step: 0 };
      morphing = way;
      const speed = matchMedia('(prefers-reduced-motion: reduce)').matches ? Infinity : Math.max(1, Math.ceil(way.morph.steps / MORPH_FRAMES));
      return new Promise((arrived) => {
        const step = () => {
          if (morphing !== way || !optimizing || optimizing.run.signal.aborted || closed) return arrived();
          way.step = Math.min(way.morph.steps, way.step + speed);
          composer.show((optimizing.shown = way.morph.at(way.step)));
          if (way.step < way.morph.steps) return frame.draw(step);
          morphing = null;
          arrived();
        };
        frame.draw(step);
      });
    }

    async function startOptimize() {
      const run = new AbortController();
      const current = (optimizing = { run, original: draft.value, shown: draft.value });
      const unchanged = { text: current.original, improved: false };
      draft.readOnly = true;
      draft.focus();
      drawOptimize();
      let end = unchanged;
      try {
        const result = await daemon.optimizePrompt(current.original, run.signal, (candidate) => void morphTo(candidate));
        if (result.improved) end = result;
        else addNote(state, 'info', 'optimize', 'Optimize found no clearer version of this draft.');
      } catch (err) {
        if (!run.signal.aborted) addNote(state, 'error', 'optimize', `Not optimized: ${errorMessage(err)}`);
      }
      if (!run.signal.aborted) await morphTo(end.text);
      if (run.signal.aborted) end = unchanged;
      optimizing = morphing = null;
      draft.readOnly = false;
      if (closed) return;
      // The exact text, not the animation's last frame; and nothing over text someone else put there.
      if (draft.value === current.shown) {
        composer.setText(end.text);
        optimized = end.improved ? { before: current.original, after: draft.value } : null;
      }
      drawOptimize();
      schedule();
    }

    /** The draft as the user wrote it, while Optimize shows its search in the box. */
    const typedDraft = () => (optimizing?.shown === draft.value ? optimizing.original : draft.value);

    /** Whether this conversation's prompts are mirrored: the last click, else what the daemon kept for it or the conversation it was forked from, else the latest choice in any conversation. */
    function mirrorOn() {
      if (!daemon.settings()?.mirrorModel || agy()) return false;
      if (mirrorClick !== null) return mirrorClick;
      const id = ompId();
      return (id === null ? undefined : inherited(daemon.forks(), daemon.mirror(), id)) ?? Object.values(daemon.mirror()).at(-1) ?? false;
    }
    /** This conversation's account picks: its own, else those of the conversation it was forked from. */
    function accountPicks() {
      const id = ompId();
      return (id === null ? undefined : inherited(daemon.forks(), daemon.accountPicks(), id)) ?? {};
    }

    /**
     * The account chip's state, or null when the model's provider offers no choice. A pick runs from the next launch,
     * so the session already running is marked switching rather than read as omp falling back.
     * @returns {import('../ui/account-menu.js').AccountChoice | null}
     */
    function accountChoice() {
      const view = accounts.view();
      const provider = agy() ? null : state.session.model?.provider;
      const choices = view && provider && ompId() !== null ? choicesFor(view, provider) : null;
      if (!choices) return null;
      const picks = accountPicks();
      const said = JSON.stringify(picks);
      if (accountsSeen.picks !== null && accountsSeen.picks !== said) {
        accountsSeen.switchingIn = session;
        inUse = null;
      }
      accountsSeen.picks = said;
      const picked = picks[choices.id] ?? null;
      return {
        provider: choices,
        picked: picked !== null && choices.accounts.some((a) => a.key === picked && a.routable) ? picked : null,
        inUse: inUse && inUse.session === session && inUse.provider === choices.id ? inUse.key : null,
        switching: session !== null && accountsSeen.switchingIn === session,
      };
    }

    /** Asks the running omp which account the conversation is on; never wakes it. */
    function readInUse() {
      const choice = accountChoice();
      const at = session;
      if (!choice || !at || !ready() || readingInUse) return;
      const provider = choice.provider.id;
      readingInUse = true;
      daemon
        .rpc(at, { type: 'get_logout_accounts', providerId: provider })
        .then(
          (res) => {
            const listed = res.success && Array.isArray(res.data?.accounts) ? res.data.accounts : [];
            const active = listed.find((/** @type {any} */ a) => a?.active === true && a?.type === 'oauth');
            const key = active ? (choice.provider.accounts.find((a) => a.credentialId === active.credentialId)?.key ?? null) : null;
            inUse = { session: at, provider, key };
            schedule('toolbar');
            for (const fn of inUseHeard) fn();
          },
          () => {},
        )
        .finally(() => {
          readingInUse = false;
        });
    }

    /** @param {string | null} key */
    async function pickAccount(key) {
      const choice = accountChoice();
      const id = ompId();
      if (!choice || id === null) return;
      await daemon.pickAccount(id, choice.provider.id, key);
    }

    /** @param {string} what @param {unknown} err */
    const noteFailed = (what, err) => {
      addNote(state, 'error', 'annotation', `Could not ${what} the annotation: ${errorMessage(err)}`);
      schedule();
    };
    /** @type {import('../omp/selection-popup.js').AnnotationStore} */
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
    const quoteDock = el('div', 'omp-quote-dock');
    const selectionPopup = attachSelectionPopup({
      host: node,
      transcript,
      listDir: listMentioned,
      annotations: notes,
      tapDock: coarse.matches ? quoteDock : undefined,
      onComment: (quote, comment, _cite, anchor) => {
        draft.focus();
        composer.addComment(quote, comment, anchor ? notes.add({ kind: 'comment', ...anchor, quote, comment, thread: [] }) : null);
      },
      // omp's `btw`: answered from the session's context, never added to it. Antigravity has none.
      ask: btwQuestions({ daemon, wake, session: () => session, answers: (id) => state.sideAnswers.get(id) }),
      canAsk: () => !agy(),
      onDraft: () => keepDraft(),
    });
    const marks = attachAnnotationMarks({ transcript, onOpen: (annotation, range) => selectionPopup.open(annotation, range) });
    dock.append(follow.jumpWrap, dialogs, ...lines.roots, suggestions.root, quoteDock, composer.root);
    if (ctx.headInfo) ctx.headInfo.replaceChildren(info.root);
    else node.append(info.root);
    node.append(strip, loginStrip, banner, follow.topWrap, transcript, dock);
    const highlight = attachDragHighlight({ host: node, transcript, enabled: () => settings.get().animatedSelection });
    const offHighlight = settings.subscribe(() => highlight.refresh());
    focusOnClick(node, draft, '.omp-dialogs, .omp-quote-pop, .omp-quote-panel');
    // While the agent asks, ⌘↵ anywhere in the window answers, not only in the box.
    node.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.isComposing || !asked()) return;
        e.preventDefault();
        e.stopPropagation();
        void submitAnswer();
      },
      { capture: true },
    );

    const meta = () => (session ? daemon.meta(session) : null);
    const ready = () => meta()?.status === 'ready';
    const agy = () => (meta()?.harness ?? asleep?.harness ?? params().harness) === 'agy';
    const cwd = () => params().cwd ?? meta()?.cwd ?? asleep?.cwd ?? '';
    const saved = () =>
      asleep !== null || Boolean(meta()?.resume || meta()?.fork) || state.items.some((i) => (i.kind === 'assistant' && i.ended) || (i.kind === 'user' && agy()));
    const forkable = () => Boolean(file) && saved() && !agy();
    const fresh = () =>
      session !== null &&
      !meta()?.resume &&
      !meta()?.fork &&
      !state.items.some((i) => i.kind === 'user' || i.kind === 'assistant' || i.kind === 'bash') &&
      state.waiting.length + state.queue.steering.length + state.queue.followUp.length === 0;
    const tipRoll = Math.random();

    /** @param {string} id */
    function followSession(id) {
      unsubscribe();
      // What is shown stays until the agent has the conversation, and then as much of it as is the same.
      const keep = state.items.length > 0;
      wakingId = keep ? ompId() : null;
      session = id;
      asleep = null;
      let target = keep ? createTranscript() : state;
      let live = false;
      editorSeen = 0;
      unsubscribe = daemon.subscribe(id, (event) => {
        applyEvent(target, event);
        if (target !== state) {
          const status = event.kind === 'session' ? event.meta.status : null;
          // An agent that never got ready has no conversation to show instead: only what it said, and its end, is added.
          const ended = status === 'failed' || status === 'exited';
          if (ended || event.kind === 'stderr' || event.kind === 'garbled') applyEvent(state, event);
          if (status === 'ready') {
            keepEarlier(target, state);
            Object.assign(state, target);
            settled = null;
            // Notes are numbered per transcript, so one drawn may share its key with another of the agent's.
            for (const [key, entry] of drawn) if (/\bn:\d/.test(key)) entry.rev = NaN;
          }
          if (ended || status === 'ready') target = state;
        }
        if (target === state) sendHeldNote();
        if (!live || daemon.replayed(event)) editorSeen = Math.max(editorSeen, target.editorText?.seq ?? 0);
        else if (reading()) readLive = awaitedAfter(readLive, event);
        if (live && !daemon.replayed(event) && target === state) {
          const signal = signalOf(event);
          if (signal?.kind === 'turnEnd' && signal.handsBack) {
            suggestNext();
            readInUse();
          }
        }
        if (live && target === state && streams(event)) scheduleStreamed();
        else schedule();
      });
      live = true;
      if (params().session !== id) ctx.setParams({ session: id });
      schedule();
    }

    // Shows the conversation from its journal; one never saved is no conversation: New.
    function load() {
      const want = file;
      if (!want) return;
      loading = daemon
        .conversation(want, 'latest')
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

    /** Reads and draws the page before what is shown. Whether there was one. @returns {Promise<boolean>} */
    function readEarlier() {
      const before = state.earlier;
      const want = file;
      if (before === null || !want) return Promise.resolve(false);
      earlierFailed = null;
      return (readingEarlier ??= daemon
        .conversation(want, { before })
        .then((page) => {
          if (closed || file !== want || state.earlier !== before) return false;
          addPage(state, page);
          settled = null;
          if (ctx.shown) follow.drawAbove(() => (phone ? drawTranscript() : drawTranscript(null)));
          return true;
        })
        .catch((err) => {
          earlierFailed = errorMessage(err);
          return false;
        })
        .finally(() => {
          readingEarlier = null;
          if (!closed) schedule('transcript');
        }));
    }

    /** Reads the page before what is shown once the reader nears its start, or something they left is in it. */
    function wantEarlier() {
      if (state.earlier === null || readingEarlier || earlierFailed !== null || !ctx.shown || !transcript.clientHeight) return;
      const left = (lineFrom !== null && state.earlier >= (lineReadTo ?? lineFrom)) || (unplaced !== null && unplaced.at < state.earlier);
      const near = phone ? older.length < SPARE_ENTRIES : follow.roomAbove() < SPARE_VIEWS * transcript.clientHeight;
      if (left || near) void readEarlier();
    }

    function renderEarlier() {
      const row = el('div', 'omp-earlier omp-muted', earlierFailed === null ? 'Loading earlier messages…' : `Earlier messages did not load: ${earlierFailed}`);
      if (earlierFailed !== null) row.append(button('btn btn-quiet', 'Try again', () => {
        void readEarlier();
        schedule('transcript');
      }));
      return row;
    }

    /** @returns {Promise<string>} */
    function wake() {
      if (ready() && session) return Promise.resolve(session);
      waking ??= (async () => {
        await loading;
        const own = meta();
        const running = own && isRunning(own) ? own.id : holding(file);
        // A conversation without messages is replaced, not resumed: its account picks come along.
        const carried = accountPicks();
        const id =
          running ??
          (
            await daemon.createSession(
              file && saved()
                ? { cwd: cwd() || '~', resume: file }
                : { cwd: cwd() || '~', workspace: ctx.workspace, harness: agy() ? 'agy' : 'omp', ...(Object.keys(carried).length ? { accounts: carried } : {}) },
            )
          ).id;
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
     * @template T
     * @param {string} label
     * @param {(session: string) => Promise<T>} call
     * @returns {Promise<T | null>}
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

    /** @type {{ key: string, point: import('../omp/rewind.js').RewindPoint, draft: string } | null} */
    let rewind = null;

    const draftKey = () => conversationKey({ sessionFile: file, session: session ?? started.session });
    /** A kept comment or question whose reply is not drawn yet: the draft's until it is back by its quote. @type {import('../omp/selection-popup.js').Pending | null} */
    let unplaced = null;
    function keepDraft() {
      const key = draftKey();
      const kept = { ...composer.kept, text: rewind ? rewind.draft : typedDraft(), pending: selectionPopup.pending() ?? unplaced };
      if (key) writeDraft(key, kept);
      ctx.setDraft(holds(kept) || selectionPopup.drafted());
    }
    const kept = draftKey();
    if (kept) {
      const saved = readDraft(kept);
      unplaced = saved.pending;
      composer.load(saved);
    }
    keepDraft();
    /** Reopens the kept comment or question once its reply is drawn; a reply that is gone or no longer holds its quote (or another box open) turns it into a card in the message box rather than losing it. */
    function placeUnsent() {
      const saved = unplaced;
      if (!saved) return;
      let range = marks.find(saved, saved.quote);
      if (range === undefined) {
        // Undrawn is not gone: a long transcript draws back to front over frames, and a closed fold builds its body when opened. Gone is the conversation holding later items but not the reply (a rewind took it).
        const at = state.items.flatMap((i) => ('at' in i && typeof i.at === 'number' ? [i.at] : []));
        if (at.includes(saved.at) || !at.some((t) => t > saved.at) || (state.earlier !== null && saved.at < state.earlier)) return;
        range = null;
      }
      unplaced = null;
      if (!range || !selectionPopup.restore(saved, range)) composer.addComment(saved.quote, saved.text.trim(), null);
      keepDraft();
    }

    const rewindBar = el('div', 'omp-rewind-bar');
    rewindBar.setAttribute('role', 'status');
    const rewindText = el('span', 'omp-rewind-text');
    rewindBar.append(rewindText, button('btn', 'Undo', () => undoRewind()));
    /** @type {Array<{ after: number, resolve: () => void }>} */
    let reseedWaiters = [];

    transcript.addEventListener('click', (e) => {
      if (/** @type {Element} */ (e.target).closest?.('.omp-fold-head')) {
        drawMarks();
        if (phone) follow.stay();
      }
      const target = /** @type {Element} */ (e.target).closest?.('.omp-rewind-btn');
      const key = /** @type {HTMLElement | null} */ (target?.closest('.omp-user'))?.dataset.key;
      if (key) startRewind(key);
    });
    // The phone has no hover to show the Rewind button: a long-press on the user's card offers it, with Copy.
    if (phone) onLongPress(transcript, '.omp-user[data-key]', openUserMenu);

    /** @param {HTMLElement} card */
    function openUserMenu(card) {
      const key = card.dataset.key ?? '';
      const item = state.items.find((i) => i.key === key);
      if (item?.kind !== 'user') return;
      const text = (item.byAgent ? null : readScheduled(item.text)?.prompt) ?? item.text;
      const copy = () =>
        navigator.clipboard.writeText(text).catch((err) => {
          addNote(state, 'error', 'copy', `Not copied: ${errorMessage(err)}`);
          schedule();
        });
      /** @type {import('../ui/context-menu.js').MenuItem[]} */
      const items = [{ label: 'Copy', icon: copyIcon, run: () => void copy() }];
      if (!state.streaming && !agy() && !card.classList.contains('is-set-aside') && rewindPoint(state.items, key)) items.push({ label: 'Rewind', icon: historyIcon, run: () => startRewind(key) });
      openContextMenu(card, items);
    }

    /** @param {string} key */
    function startRewind(key) {
      if (state.streaming || agy()) return;
      const point = rewindPoint(state.items, key);
      if (!point) return;
      rewind = { key, point, draft: rewind?.draft ?? typedDraft() };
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

    /** @param {string} key @returns {Promise<boolean>} */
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

    /** @param {string} text */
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

    /** The message queued for when the turn ends that the user can still edit: the last one. */
    const queued = () => (agy() ? null : (state.queue.followUp.findLast((t) => !isContinueDirective(t)) ?? null));

    /** A message typed while another waits joins it, so one message goes once the turn ends. @param {string} message */
    async function joinQueued(message) {
      const waiting = queued();
      if (waiting === null) return message;
      const res = await rpc({ type: 'remove_queued_message', message: waiting, queue: 'followUp' });
      return res?.success && res.data?.removed ? joinMessages(waiting, message) : message;
    }

    /** A queued message back into the box, to edit. @param {string} text */
    function takeBack(text) {
      void rpc({ type: 'remove_queued_message', message: text, queue: 'followUp' }).then((res) => {
        if (!res?.success || !res.data?.removed) return;
        const typed = typedDraft();
        composer.setText(typed ? `${text}\n\n${typed}` : text);
        draft.focus();
      });
    }

    /** A queued message goes to the agent now, mid-turn, as a steer. @param {string} text */
    const sendQueuedNow = (text) => void rpc({ type: 'promote_queued_message', message: text });

    /** @param {boolean} [now] while the agent works, give it this now (a steer) rather than once the turn ends */
    async function send(now = false) {
      if (optimizing) return;
      const refused = agy() && !afreshCommand(draft.value) ? agyRefusal(draft.value, state.streaming, state.dialogs.length > 0) : null;
      if (refused) {
        hideSuggestions();
        follow.followEnd();
        const last = state.items.at(-1);
        if (!(last?.kind === 'note' && last.text === refused)) addNote(state, 'warning', 'send', refused);
        return schedule();
      }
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
      const queue = state.streaming && !now && !command && !agy();
      const taking =
        shell !== null
          ? rpc({ type: 'bash', command: shell }).then((res) => res?.success === true)
          : viaDaemon('prompt', async (s) => daemon.prompt(s, queue ? await joinQueued(message) : message, queue ? 'followUp' : state.streaming ? 'steer' : null, mirrorOn() && message)).then((res) => {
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

    /** @param {string} prompt */
    async function forkInTab(prompt) {
      hideSuggestions();
      if (!forkable()) return refuse('fork', `Not forked. ${NOTHING_TO_FORK}.`);
      await composer.settled();
      const outgoing = composer.compose({ withCards: true, draft: () => prompt });
      if (!outgoing.message) return refuse('fork', 'Not forked: say what the fork should do, as in /fork try the other approach.');
      outgoing.take();
      ctx.openTab('omp', { fork: file, cwd: cwd() || null, session: null, sessionFile: null, name: null, prompt: outgoing.message });
    }

    /** @param {string} question */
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

    /** @param {{ archive: boolean, rest: string }} command */
    async function startAfresh({ archive, rest }) {
      const source = archive ? 'archive' : 'new';
      if (rest) return refuse(source, `Nothing done: /${source} takes nothing after it.`);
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
        composer.setText([...texts, typedDraft()].filter(Boolean).join('\n\n'));
        draft.focus();
      }
    }

    /** What a menu lists, asked of omp; a failure says why, in the menu, not the transcript. @param {Record<string, unknown>} command @param {string} key */
    async function listFrom(command, key) {
      const id = await wake().catch((err) => {
        throw new Error(`The agent couldn’t start: ${errorMessage(err)}`);
      });
      const res = await daemon.rpc(id, command);
      if (!res.success) throw new Error(res.error ?? `${command.type} failed`);
      const list = res.data?.[key];
      return Array.isArray(list) ? list : [];
    }

    /** @param {string} category */
    function optionChoices(category) {
      const option = state.options.find((o) => o.category === category);
      return (option?.options ?? []).map((v) => ({
        id: v.value,
        label: v.name,
        current: v.value === option?.currentValue,
        pick: () => void viaDaemon('option', (s) => daemon.setOption(s, option?.id ?? '', v.value)),
      }));
    }

    /** Models in the order omp lists them, and the effort levels of the current one. @returns {Promise<ModelMenu>} */
    async function modelMenu() {
      if (agy())
        return {
          models: optionChoices('model').map((o) => ({ provider: 'antigravity', id: o.id, name: o.label, current: o.current, pick: o.pick })),
          efforts: optionChoices('thought_level'),
        };
      const [listed, levels] = await Promise.all([listFrom({ type: 'get_available_models' }, 'models'), listFrom({ type: 'get_available_thinking_levels' }, 'levels')]);
      const models = listed.map((m) => ({ provider: String(m?.provider ?? ''), id: String(m?.id ?? ''), name: String(m?.name || m?.id || '?') }));
      learnModelNames(models);
      return {
        models: models.map((m) => ({
          ...m,
          current: m.provider === state.session.model?.provider && m.id === state.session.model?.id,
          pick: () => void rpc({ type: 'set_model', provider: m.provider, modelId: m.id }),
        })),
        efforts: levels.map((level) => ({
          label: effortName(String(level)),
          current: level === state.session.thinkingLevel,
          pick: () => void rpc({ type: 'set_thinking_level', level }),
        })),
      };
    }
    modelBtn.addEventListener('click', () => openModelPicker(modelBtn, modelMenu, agy() ? null : () => openSignIn(modelBtn)));
    accountBtn.addEventListener('click', () =>
      openAccountMenu(accountBtn, {
        daemon,
        cache: accounts,
        current: accountChoice,
        pick: pickAccount,
        watch: (fn) => {
          inUseHeard.add(fn);
          return () => inUseHeard.delete(fn);
        },
        onOpen: readInUse,
      }),
    );
    // Each prompt carries the toggle as shown, so a click counts at once; keeping it is only for other windows and later.
    mirrorBtn.addEventListener('click', () => {
      const on = !mirrorOn();
      const id = ompId();
      mirrorClick = on;
      drawToolbar();
      if (id === null) return;
      daemon.setMirror(id, on).then(
        () => mirrorClick === on && (mirrorClick = null),
        (err) => {
          if (mirrorClick === on) mirrorClick = null;
          addNote(state, 'error', 'mirror', `Mirroring was not turned ${on ? 'on' : 'off'} for later: ${errorMessage(err)}`);
          schedule();
        },
      );
    });
    optimizeBtn.addEventListener('click', () => {
      if (optimizing) return optimizing.run.abort();
      hideSuggestions();
      if (optimized) {
        composer.setText(optimized.before);
        draft.focus();
        return;
      }
      void startOptimize();
    });
    /** omp's providers to sign in to, the ones it is signed in to marked. @param {HTMLElement} anchor */
    const openSignIn = (anchor) =>
      openPicker(
        anchor,
        async () =>
          (await listFrom({ type: 'get_login_providers' }, 'providers'))
            .filter((p) => p?.available !== false)
            .map((p) => ({
              label: String(p?.name ?? p?.id),
              detail: p?.authenticated ? 'signed in' : undefined,
              current: Boolean(p?.authenticated),
              pick: () => void rpc({ type: 'login', providerId: p?.id }),
            })),
        { placeholder: 'Search providers' },
      );
    info.signIn.addEventListener('click', () => openSignIn(info.signIn));

    const asTarget = () => ({ sessionFile: file, session, cwd: cwd() });
    const offPullDrag = attachPullDrag({ root: transcript, ctx, base: () => (cwd() ? { repo: githubRepo, cwd: cwd() } : null), parent: asTarget });
    const offFileRefs = attachFileRefs({
      root: transcript,
      ctx,
      cwd: () => cwd() || null,
      files: (ref) => toolFiles(state.items, state.tools, /** @type {HTMLElement | null} */ (ref.closest('.omp-msg'))?.dataset.key, cwd() || null),
    });
    let githubCwd = '';
    /** @type {string | null} */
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

    draft.addEventListener('focus', () => {
      if (!ready()) wake().catch(() => {});
    });

    const files = createFileSuggest({ draft, syntax: MENTIONS, list: suggestions, listDir: listMentioned, replace: (a, b, text) => composer.replace(a, b, text) });
    const shellFiles = createFileSuggest({ draft, syntax: SHELL_PATH, list: suggestions, listDir: listMentioned, replace: (a, b, text) => composer.replace(a, b, text) });
    const noDir = { connected: /** @type {const} */ (false), reason: 'the conversation has no directory yet' };
    const pulls = createPullSuggest({
      draft,
      list: suggestions,
      repos: () => (cwd() ? daemon.repos(cwd()) : Promise.resolve(noDir)),
      pulls: (repo) => (repo ? daemon.pulls({ repo }) : cwd() ? daemon.pulls({ cwd: cwd() }) : Promise.resolve(noDir)),
      replace: (a, b, text) => composer.replace(a, b, text),
    });

    /** @param {string} dir */
    function listMentioned(dir) {
      return daemon.listFiles(resolveDir(cwd(), dir));
    }

    function hideSuggestions() {
      files.close();
      shellFiles.close();
      pulls.close();
      suggestions.hide();
    }

    function updateSuggestions() {
      const match = /^\/(\S*)$/.exec(draft.value);
      if (!match && !agy() && shellCommand(draft.value) !== null) {
        if (!shellFiles.update()) suggestions.hide();
        return;
      }
      shellFiles.close();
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
      // Enter completes the highlighted command, as in Claude Code, unless what is typed is one already.
      const typedOne = all.some((c) => names(c).includes(q));
      suggestions.show(
        commands.map((c) => {
          const [, prefix, rest] = /^(skill:)?(.*)$/.exec(c.name) ?? [];
          const name = el('span', 'omp-command');
          name.append(el('span', 'omp-command-faint', `/${prefix ?? ''}`), rest);
          const takes = [...c.aliases.map((a) => `/${a}`), c.hint].filter(Boolean).join(' ');
          const cells = [name, el('span', 'omp-command-hint', takes), el('span', 'omp-command-desc', c.description)];
          return {
            cells,
            pick: () => {
              composer.setText(`/${c.name} `);
              hideSuggestions();
              draft.focus();
            },
          };
        }),
        { enter: typedOne ? 'moved' : true },
      );
    }

    const lastSaid = () => state.items.findLast((i) => i.kind !== 'note' && i.kind !== 'side')?.key;
    const offered = () => (suggestion && !state.streaming && suggestion.after === lastSaid() ? suggestion.text : null);

    function suggestNext() {
      suggestion = null;
      const after = lastSaid();
      const start = state.items.findLastIndex((i) => i.kind === 'user' && !i.byAgent);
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

    const history = createPromptHistory(() => sentPrompts(state.items, state.waiting), () => void readEarlier());
    draft.addEventListener('input', updateSuggestions);
    draft.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && e.altKey && !(e.shiftKey || e.metaKey || e.ctrlKey) && !optimizeBtn.hidden && !asked()) {
        e.preventDefault();
        optimizeBtn.click();
        return;
      }
      if (suggestions.key(e)) return;
      if (e.key === 'Enter' && asked()) return;
      // The draft is the search's until it ends: Esc stops it, and nothing sends or replaces what it shows.
      if (optimizing) {
        if (e.key === 'Escape') optimizing.run.abort();
        if (e.key === 'Enter' || e.key === 'Tab') e.preventDefault();
        return;
      }
      const plain = !(e.shiftKey || e.altKey || e.metaKey || e.ctrlKey);
      const offer = e.key === 'Tab' && plain && !draft.value ? offered() : null;
      if (offer) {
        e.preventDefault();
        composer.setText(offer);
        return;
      }
      const waiting = !draft.value && e.key === 'ArrowUp' && plain ? queued() : null;
      if (waiting !== null) {
        e.preventDefault();
        takeBack(waiting);
        return;
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && plain && draft.selectionStart === draft.selectionEnd) {
        const older = e.key === 'ArrowUp';
        const text = history.step(older ? 'older' : 'newer', draft.value, draft.selectionStart);
        if (text !== null) {
          e.preventDefault();
          composer.setText(text);
          const at = older ? 0 : text.length;
          draft.setSelectionRange(at, at);
        }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !coarse.matches) {
        e.preventDefault();
        const now = state.streaming && (MAC ? e.metaKey : e.ctrlKey);
        const held = now && !draft.value.trim() ? queued() : null;
        if (held !== null) sendQueuedNow(held);
        else void send(now);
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
    draft.addEventListener('click', (e) => {
      const offer = coarse.matches && !draft.value ? offered() : null;
      if (offer && e.offsetX <= suggestionEnd(offer)) composer.setText(offer);
    });
    /** @param {string} text */
    function suggestionEnd(text) {
      const style = getComputedStyle(draft);
      const measure = document.createElement('canvas').getContext('2d');
      if (!measure) return Infinity;
      measure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return parseFloat(style.paddingLeft) + measure.measureText(text).width;
    }
    sendBtn.addEventListener('click', () => void send());
    composer.submitBtn.addEventListener('click', () => void submitAnswer());
    composer.dismissBtn.addEventListener('click', () => {
      const dialog = asked();
      if (dialog && !answered.has(dialog.id)) answerDialog(dialog, { cancelled: true });
    });
    sendBtn.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || sendBtn.disabled || optimizing || !forkable() || afreshCommand(draft.value) || researchPrompt(draft.value) === '' || improveId(draft.value) !== null) return;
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
    /** The agent's `form` questions, drawn in the conversation and answered from the message box. @type {Map<string, { node: HTMLElement, data: () => HtmlFormData }>} */
    const questions = new Map();
    /** Dialogs this window answered that omp has not yet closed. @type {Set<string>} */
    const answered = new Set();
    /**
     * A note typed with an answer, held until omp hands the agent the answers: omp closes a question that a message
     * reaches first, so the note would arrive and the answers be lost.
     * @type {{ tool: string | null, message: string, taken: { restore(): void } } | null}
     */
    let heldNote = null;
    /** The question the message box answers. */
    const asked = () => state.dialogs.find((d) => d.method === 'form') ?? null;
    /** @param {Dialog} dialog */
    function question(dialog) {
      let drawnQuestion = questions.get(dialog.id);
      if (!drawnQuestion) questions.set(dialog.id, (drawnQuestion = renderQuestion(dialog, { listDir: listMentioned, cwd: cwd() || null })));
      return drawnQuestion;
    }

    /** @param {Dialog} dialog @param {UiPayload} payload */
    function answerDialog(dialog, payload) {
      answered.add(dialog.id);
      daemon.respondUi(/** @type {string} */ (session), { type: 'extension_ui_response', id: dialog.id, ...payload }).catch((err) => {
        answered.delete(dialog.id);
        heldNote?.taken.restore();
        heldNote = null;
        addNote(state, 'error', 'dialog', errorMessage(err));
        schedule();
      });
    }

    /** Sends the held note once the agent has the answers: its `ask` has a result, or the turn is over. */
    function sendHeldNote() {
      if (!heldNote || !session) return;
      const ask = heldNote.tool === null ? undefined : state.tools.get(heldNote.tool);
      if (state.streaming && (ask?.status === 'pending' || ask?.status === 'running')) return;
      const { message, taken } = heldNote;
      heldNote = null;
      daemon
        .prompt(session, answerNote(message), state.streaming ? 'steer' : null, false)
        .catch((err) => ({ ok: /** @type {const} */ (false), error: errorMessage(err) }))
        .then((res) => {
          if (res.ok) return;
          taken.restore();
          addNote(state, 'error', 'answer', `Your answers were sent, your note was not (${res.error}). It is back in the message box.`);
          schedule();
        });
    }

    async function submitAnswer() {
      const dialog = asked();
      const drawnQuestion = dialog && questions.get(dialog.id);
      if (!dialog || !drawnQuestion || !session || answered.has(dialog.id)) return;
      answered.add(dialog.id);
      const data = drawnQuestion.data();
      await composer.settled();
      if (!state.dialogs.includes(dialog)) return;
      const outgoing = composer.compose({ withCards: true });
      if (outgoing.message) {
        const ask = [...state.tools.values()].findLast((run) => run.name === 'ask' && (run.status === 'pending' || run.status === 'running'));
        heldNote = { tool: ask?.id ?? null, message: outgoing.message, taken: outgoing.take() };
        hideSuggestions();
      }
      answerDialog(dialog, { data });
    }
    /** @type {ReturnType<typeof setInterval> | undefined} */
    let compactionTimer;
    let stripKey = '';
    let bannerKey = '';
    let loginKey = '';
    /** @type {unknown} */
    let drawnAsides = null;
    /** @type {unknown} */
    let drawnDecisions = null;
    /** @type {unknown} */
    let drawnAnnotations = null;
    let drawnMainChat = false;
    /** @type {unknown} */
    let heardMeta = null;
    /** @type {string | null} */
    let heardHolding = null;
    /** @type {number | null} */
    let heardUnread = null;
    /** @type {number | null} */
    let heardFrom = null;
    /** @type {WindowActivity} */
    let heardActivity = null;
    const workingEl = el('div', 'omp-working');
    workingEl.setAttribute('role', 'status');

    /**
     * What the turns before the newest draw, kept while nothing of theirs changes: a long conversation is not gone
     * through again for each word of a reply.
     * @type {{ says: string, decisions: unknown, turns: ReturnType<typeof drawTurns> } | null}
     */
    let settled = null;
    /** Whether a turn that is over is drawn unfolded yet, as the reader is in it. */
    let keptOpen = false;

    /** Whether the reader is in the steps of a turn that would now fold away: on the phone it waits for them to leave. @param {import('../omp/visibility.js').TurnItem} turn */
    const readIn = (turn) => phone && (!follow.atEnd() || quoteDock.childElementCount > 0) && !drawn.has(turn.key) && turn.parts.some((p) => drawn.has(p.key));

    /** @param {readonly Item[]} items @param {boolean} streaming */
    function drawTurns(items, streaming) {
      // omp's continue directive (`.`) is never shown, nor a note its answer shows.
      const visible = items.filter((i) => i.kind !== 'user' || !(i.continues || i.withAnswer));
      const everything = drawnMainChat ? visible : foldQuietRuns(visible, { open: openDetails, streaming });
      const shown = foldTurns(compactWork(everything), streaming).flatMap((item) => {
        if (item.kind !== 'turn' || !readIn(item)) return [item];
        keptOpen = true;
        return item.parts;
      });
      const last = shown.at(-1);
      const liveWork = streaming && last?.kind === 'work' ? last.key : null;
      const working = streaming && last?.kind === 'user' && !everything.some((i) => i.kind === 'runs' && i.runs.some((r) => r.going));
      /** @type {string[]} */
      const responses = [];
      /** @type {string | null} */
      let lastResponse = null;
      /** @type {string | null} */
      let ending = null;
      for (const item of shown) {
        if ((item.kind === 'user' && !item.byAgent) || item.kind === 'runs') lastResponse = ending = null;
        else if (item.kind === 'assistant') {
          if (isResponse(item)) {
            responses.push(item.key);
            lastResponse = item.key;
          }
          ending = isNarration(item) ? null : item.key;
        } else if (item.kind === 'work' && item.parts.some((part) => part.kind !== 'note')) ending = null;
      }
      const itemCtx = { tools: state.tools, open: openDetails, whole: (/** @type {StepPart} */ part) => daemon.step(file ?? '', part) };
      /** @type {Map<number, Entry[]>} */
      const reviews = new Map();
      for (const { index, at, review } of placeReviews(shown, daemon.decisions(ompId()) ?? {})) {
        if (review.status === 'done' && review.decisions.length === 0) continue;
        reviews.set(index, [...(reviews.get(index) ?? []), { key: `review:${at}`, rev: JSON.stringify(review), render: () => renderReview(review) }]);
      }
      const starts = responseStarts(shown, streaming);
      /** @type {Entry[]} */
      const list = [];
      shown.forEach((item, i) => {
        list.push(...(reviews.get(i) ?? []));
        const start = starts.get(item.key);
        if (start) list.push({ key: `response:${item.key}`, rev: start, render: () => renderResponseMark(start === 'coming') });
        if (item.kind === 'turn') list.push({ key: item.key, rev: item.rev, render: () => renderTurn(item, itemCtx) });
        else if (item.kind === 'work') list.push({ key: item.key, rev: item.key === liveWork ? `${item.rev}:live` : item.rev, render: () => renderWork(item, itemCtx, item.key === liveWork) });
        else if (item.kind === 'runs') {
          const toggle = (/** @type {boolean} */ open) => {
            if (open) openDetails.add(item.key);
            else openDetails.delete(item.key);
            settled = null;
            schedule('transcript');
          };
          list.push({ key: item.key, rev: JSON.stringify(item.runs), render: () => renderRuns(item, toggle) });
        } else {
          const at = item.kind === 'assistant' || item.kind === 'user' ? item.at : null;
          const part = item.kind === 'assistant' ? item.key.slice(item.key.lastIndexOf(':')) : '';
          list.push({ key: item.key, rev: item.rev, when: at === null ? undefined : `${at}${part}`, render: (drawn) => renderItem(item, itemCtx, drawn) });
        }
      });
      list.push(...(reviews.get(shown.length) ?? []));
      return { shown, list, responses, lastResponse, ending, working };
    }

    /** The turns before the one starting at `items[from]`. @param {number} from */
    function settledTurns(from) {
      const { items } = state;
      // Every change of an item counts up its `rev`, and none but the newest turn's change as a rule.
      let revs = 0;
      for (let i = 0; i < from; i++) revs += items[i].rev;
      const says = `${from}:${revs}:${items[0]?.key}:${items[from]?.key}:${drawnMainChat}`;
      if (settled?.says !== says || settled.decisions !== drawnDecisions) settled = { says, decisions: drawnDecisions, turns: drawTurns(items.slice(0, from), false) };
      const { turns } = settled;
      if (keptOpen) settled = null;
      return turns;
    }

    function entries() {
      const asides = daemon.asides(ompId());
      drawnAsides = asides;
      const { earlier } = state;
      // One asked in a turn not read yet comes with it.
      addAsides(state, (asides ?? []).filter((aside) => earlier === null || aside.createdAt >= earlier));
      drawnMainChat = daemon.inMainChat(file);
      drawnDecisions = daemon.decisions(ompId());
      keptOpen = false;
      const { items } = state;
      // The user's last message to start a turn: what comes before it draws the same whatever follows.
      const from = Math.max(0, items.findLastIndex((i) => i.kind === 'user' && !(i.byAgent || i.steered || i.withAnswer) && !readScheduled(i.text)?.quiet));
      const before = settledTurns(from);
      const newest = drawTurns(items.slice(from), state.streaming);
      // The phone has its runway for that, which only a page that did not come leaves without an end.
      /** @type {Entry[]} */
      const first = state.earlier !== null && (!phone || earlierFailed !== null) ? [{ key: 'earlier', rev: String(earlierFailed), render: renderEarlier }] : [];
      const list = [...(fresh() ? [welcome()] : []), ...first, ...before.list, ...newest.list];
      const responses = [...before.responses, ...newest.responses];
      let { ending } = newest;
      /** @type {string | null} */
      let lineKey = null;
      if (lineFrom !== null) {
        const shown = [...before.shown, ...newest.shown];
        const lineAt = unreadLineAt(shown, lineFrom, lineReadTo);
        if (lineAt !== -1) lineKey = `unread:${lineFrom}`;
        const under = shown[lineAt]?.key;
        const at = list.findIndex((e) => e.key === under || e.key === `response:${under}`);
        if (lineKey !== null && at !== -1) list.splice(at, 0, { key: lineKey, rev: 0, render: renderUnreadLine });
      }
      const asking = asked();
      if (asking) {
        ending = `ask:${asking.id}`;
        responses.push(ending);
      }
      for (const { id, text } of state.waiting) {
        const which = state.compacting ? 'compacting' : 'sending';
        list.push({ key: `waiting:${id}`, rev: `${which}:${text}`, render: () => renderPending(text, which, isContinueDirective(text), null) });
      }
      for (const which of /** @type {const} */ (['steering', 'followUp'])) {
        state.queue[which].forEach((text, i) => {
          const cancel = () => void rpc({ type: 'remove_queued_message', message: text, queue: which });
          const actions = which === 'followUp' && !isContinueDirective(text) ? { sendNow: () => sendQueuedNow(text), edit: () => takeBack(text), cancel } : { cancel };
          list.push({ key: `pending:${which}:${i}`, rev: text, render: () => renderPending(text, which, isContinueDirective(text), actions) });
        });
      }
      for (const dialog of state.dialogs) if (dialog.method === 'form') list.push({ key: `ask:${dialog.id}`, rev: 0, render: () => question(dialog).node });
      follow.mark({ responses, lastResponse: newest.lastResponse, ending, lineKey });
      return { list, working: newest.working };
    }

    /** @returns {Entry} */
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

    /**
     * Draws what changed, from the end back. A long conversation takes several frames; the phone draws only as far back
     * as the reader is near (follow.js).
     * @param {string | null} [upTo] an entry to draw back to at once, null for the first (the desktop then leaves nothing for later)
     */
    function drawTranscript(upTo) {
      const start = performance.now();
      const whole = upTo !== undefined;
      rewindBar.remove();
      const { list, working } = entries();
      follow.drawing();
      const keys = new Set(list.map((e) => e.key));
      const spare = phone && !whole && !unplaced && !rewind ? follow.spare() : null;
      let changed = false;
      /** What the reader's text was held by, and where it is now that the conversation is drawn under other keys. */
      let moved = null;
      for (const [key, entry] of drawn) {
        if (keys.has(key) && !spare?.(entry.node)) continue;
        if (!moved && follow.holds(entry.node)) {
          const to = list.findIndex((e) => e.when !== undefined && e.when === entry.when);
          if (to !== -1) moved = { was: entry.node, to };
        }
        entry.node.remove();
        follow.dropped(entry.node);
        drawn.delete(key);
        changed = true;
      }
      const oldest = phone ? list.findIndex((e) => drawn.has(e.key)) : 0;
      const now = upTo === null ? 0 : (moved?.to ?? list.findIndex((e) => e.key === upTo));
      // A reply the user left a comment unsent on is drawn however far back.
      const later = unplaced ? list.findIndex((e) => e.when?.startsWith(`${unplaced?.at}:`)) : -1;
      const near = oldest === -1 || (oldest > 0 && follow.wantsOlder('near'));
      let built = 0;
      /** Whether the entry at `i`, above all that is drawn, waits for the reader to come near. @param {number} i */
      const waits = (i) => {
        if (LEADS.test(list[i].key) || (now !== -1 && i >= now)) return false;
        const wanted = (later !== -1 && i >= later) || (near && (drawn.size === 0 || follow.wantsOlder('far')));
        partial = wanted && built > 0 && performance.now() - start > DRAW_MS && follow.covered();
        return !wanted || partial;
      };
      partial = false;
      older = [];
      /** @type {Element | null} */
      let next = workingEl.parentNode === transcript ? workingEl : null;
      for (let i = list.length - 1; i >= 0; i--) {
        const { key, rev, render } = list[i];
        if (phone && (i < oldest || oldest === -1) && waits(i)) {
          older = list.slice(0, i + 1);
          break;
        }
        let entry = drawn.get(key);
        if (!entry || entry.rev !== rev) {
          if (!phone && !whole && built >= DRAW_LEAST && performance.now() - start > DRAW_MS) partial = true;
          else {
            const was = entry?.node;
            const made = render(was ?? null);
            if (made !== was) {
              was?.replaceWith(made);
              follow.drew(made, was);
            }
            entry = { rev, node: made, when: list[i].when };
            drawn.set(key, entry);
            built++;
          }
        }
        if (!entry) continue;
        if (entry.node.parentNode !== transcript || entry.node.nextSibling !== next) transcript.insertBefore(entry.node, next);
        next = entry.node;
      }
      if (moved) follow.drew(/** @type {HTMLElement} */ (drawn.get(list[moved.to].key)?.node), moved.was);
      follow.watch(list.length ? (drawn.get(list[list.length - 1].key)?.node ?? null) : null);
      if (working) {
        workingEl.textContent = 'Working…';
        if (transcript.lastElementChild !== workingEl) transcript.append(workingEl);
      } else workingEl.remove();
      transcript.classList.toggle('is-streaming', state.streaming);
      if (state.compacting && !compactionTimer) compactionTimer = setInterval(() => inView() && tickCompactions(transcript), 1000);
      else if (!state.compacting && compactionTimer) {
        clearInterval(compactionTimer);
        compactionTimer = undefined;
      }
      drawRewind();
      if (changed || built || daemon.annotations(ompId()) !== drawnAnnotations) drawMarks();
      if (partial) schedule('transcript');
      frame.measure(wantEarlier);
    }

    function drawMarks() {
      const annotations = daemon.annotations(ompId());
      drawnAnnotations = annotations;
      marks.draw(annotations ?? []);
      placeUnsent();
    }

    function drawDialogs() {
      const ids = new Set(state.dialogs.map((d) => d.id));
      for (const [id, n] of dialogNodes) {
        if (ids.has(id)) continue;
        n.remove();
        dialogNodes.delete(id);
        telegramDrafts.settle();
      }
      for (const id of questions.keys()) if (!ids.has(id)) questions.delete(id);
      for (const id of answered) if (!ids.has(id)) answered.delete(id);
      const cards = state.dialogs.filter((d) => d.method !== 'form');
      for (const dialog of cards) {
        if (dialogNodes.has(dialog.id)) continue;
        const n = renderDialog(dialog, (payload) => answerDialog(dialog, payload), { listDir: listMentioned });
        dialogNodes.set(dialog.id, n);
        // Above the Telegram messages: the agent waits on these.
        telegramDrafts.root.before(n);
        telegramDrafts.settle();
      }
      drawTelegramDrafts();
    }

    function drawTelegramDrafts() {
      telegramDrafts.draw();
      dialogs.hidden = dialogNodes.size === 0 && telegramDrafts.root.hidden;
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
        signIn: live && !agy() && needsLogin(state),
      });
      if (s.model) learnModelNames([s.model]);
      const chipProvider = agy() ? 'antigravity' : (s.model?.provider ?? '');
      const chipName = s.model ? shortModelName(modelName(s.model)) : 'Model';
      const chipEffort = agy()
        ? (optionChoices('thought_level').find((o) => o.current)?.label ?? '')
        : !s.thinkingLevel
          ? ''
          : s.thinkingLevel === 'off'
            ? 'Effort off'
            : effortName(s.thinkingLevel);
      const chipKey = `${chipProvider}\n${chipName}\n${chipEffort}`;
      if (chipKey !== modelChipKey) {
        modelChipKey = chipKey;
        modelBtn.replaceChildren(...(chipProvider ? [providerIcon(chipProvider)] : []), el('span', 'omp-model-name', chipName), ...(chipEffort ? [el('span', 'omp-model-effort', chipEffort)] : []));
        modelBtn.setAttribute('aria-label', `Model: ${chipName}${chipEffort ? `, effort ${chipEffort}` : ''}`);
      }
      if (!agy()) accounts.ensure();
      const account = accountChoice();
      accountBtn.hidden = account === null;
      if (account) {
        accountChipKey = drawAccountChip(accountBtn, account, accountChipKey);
        if (live && inUse?.session !== session) readInUse();
      }
      // A saved conversation whose id is not known yet (still loading, or waking) keeps what Mirror showed, rather than flicker.
      const target = daemon.settings()?.mirrorModel;
      if (ompId() !== null || (file === null && !saved())) {
        mirrorBtn.hidden = !target || agy() || s.model?.provider === target.provider;
        if (target && !mirrorBtn.hidden) {
          mirrorBtn.setAttribute('aria-label', `Mirror to ${shortModelName(target.name)}`);
          mirrorBtn.setAttribute('aria-pressed', String(mirrorOn()));
        }
      }
      drawOptimize();
      drawHint();
      node.classList.toggle('is-agy', agy());
      const known = meta()?.harness ?? asleep?.harness;
      if (known && (known === 'agy') !== (params().harness === 'agy')) ctx.setParams({ harness: known === 'agy' ? 'agy' : null });
      stopBtn.disabled = !live || !state.streaming;
    }

    function drawComposer() {
      composer.root.classList.toggle('is-waking', waking !== null);
      const hints = coarse.matches ? '' : agy() ? '. @ files, # pull requests, / commands' : '. @ files, # pull requests, / commands, ! shell';
      const busy = agy()
        ? `Antigravity is working…${coarse.matches ? '' : ' (Esc stops)'}`
        : coarse.matches
          ? 'Queue a message for when it’s done'
          : 'Queue a message for when it’s done · Esc stops';
      const asking = asked();
      // A question's form takes the box: the search gives it back as the user wrote it.
      if (asking && optimizing) optimizing.run.abort();
      const seconds = typeof asking?.timeout === 'number' ? Math.round(asking.timeout / 1000) : null;
      composer.setAnswer(asking && { waits: seconds === null ? null : `Sends the preselected answers after ${seconds} s` });
      draft.placeholder = asking ? 'Add a note to your answer…' : state.streaming ? busy : (offered() ?? `Ask anything${hints}`);
      drawHint();
      if (state.editorText && state.editorText.seq > editorSeen) {
        editorSeen = state.editorText.seq;
        composer.setText(state.editorText.text);
        updateSuggestions();
        draft.focus();
      }
    }

    /** What Enter does, and the Optimize key while its chip shows. */
    function drawHint() {
      const optimizeKey = optimizeBtn.hidden ? '' : ` · ${MAC ? '⌥↵' : 'Alt+↵'} optimize`;
      composer.setHint(!state.streaming ? `↵ send · ⇧↵ new line${optimizeKey}` : agy() ? '' : `↵ queue · ${MAC ? '⌘↵' : 'Ctrl+↵'} send now`);
    }

    function fillCarried() {
      const { prompt } = params();
      if (!prompt) return;
      ctx.setParams({ prompt: null });
      composer.setText(prompt);
    }

    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let coldTimer;
    function drawCold() {
      // The phone shows one conversation at a time, so dimming it marks nothing apart and only makes it harder to read.
      const at = agy() || phone ? null : coldAt(state);
      const wait = at === null ? null : at - Date.now();
      node.classList.toggle('is-cold', wait !== null && wait <= 0);
      clearTimeout(coldTimer);
      coldTimer = wait !== null && wait > 0 ? setTimeout(() => schedule(), wait + 50) : undefined;
    }

    /** @param {News} news @returns {Part | 'all' | null} */
    function concerns(news) {
      if (!ctx.shown && news !== 'sessions' && news !== 'unread' && news !== 'activity') return null;
      const id = ompId();
      switch (news) {
        case 'sessions':
          return meta() !== heardMeta || holding(file) !== heardHolding ? 'all' : null;
        case 'unread':
          return daemon.unreadSince(id) !== heardUnread || daemon.unreadFrom(id) !== heardFrom ? 'unread' : null;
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
        case 'telegram':
          return telegramDrafts.changed() ? 'telegram' : null;
        case 'forks':
        case 'recaps':
          return null;
        case 'rates':
          return state.cost.unpriced.size ? 'toolbar' : null;
        case 'schedule':
          if (daemon.inMainChat(file) !== drawnMainChat) return 'all';
          return lines.scheduledChanged() ? 'scheduled' : null;
        case 'improvements':
          return fresh() ? 'transcript' : null;
        case 'mirror':
        case 'accounts':
          return 'toolbar';
      }
    }

    /** @param {Set<Part> | null} parts */
    function update(parts) {
      const news = unreadSince();
      const from = news !== null && news > readLive ? daemon.unreadFrom(ompId()) : lineFrom;
      const lineMoved = from !== lineFrom;
      if (lineMoved) lineReadTo = daemon.readTo(ompId());
      lineFrom = from;
      const has = (/** @type {Part} */ part) => parts === null || parts.has(part) || (part === 'transcript' && lineMoved);
      if (parts === null) {
        const running = !ready() && !waking ? holding(file) : null;
        if (running && running !== session) followSession(running);
        const waiting = reseedWaiters;
        reseedWaiters = waiting.filter((w) => ready() && state.rewinds === w.after);
        for (const w of waiting) if (!reseedWaiters.includes(w)) w.resolve();
        if (ready()) fillCarried();
        const reported = meta()?.sessionFile;
        if (reported && reported !== file) {
          const before = draftKey();
          file = reported;
          if (before && before !== draftKey()) writeDraft(before, { text: '', cards: [], pending: null });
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
          selectionPopup.refresh();
        } else if (has('marks')) drawMarks();
        if (has('transcript') || has('unread')) follow.drawTop(has('transcript'));
        if (parts === null) {
          drawDialogs();
          lines.drawRunning(state);
        } else if (has('telegram')) drawTelegramDrafts();
        if (has('scheduled')) lines.drawScheduled();
        if (has('plan')) lines.drawPlan();
        if (parts === null) {
          drawComposer();
        }
      }
      const since = unreadSince();
      if (since !== null && since <= readLive) markRead();
      if (lineFrom === null || unreadSince() !== null) {
        clearTimeout(lineTimer);
        lineTimer = undefined;
      } else lineTimer ??= setTimeout(dropLine, LINE_STAYS_MS);
      ctx.setUnread(unreadSince() !== null);
      heardUnread = daemon.unreadSince(ompId());
      heardFrom = daemon.unreadFrom(ompId());
      heardActivity = activityOf(meta());
      ctx.setActivity(heardActivity);
    }

    function dropLine() {
      lineTimer = undefined;
      // Out of view it holds the reader's place: its time starts again once shown.
      if (unreadSince() !== null || !ctx.shown) return;
      lineFrom = lineReadTo = null;
      follow.lineGoes(() => drawTranscript());
      schedule('transcript');
    }

    function seenNow() {
      if (!ready() || !session || performance.now() - seenAt < SEEN_EVERY_MS) return;
      seenAt = performance.now();
      daemon.seen(session).catch(() => {});
    }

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
      recapTarget: () => ({ id: ompId(), journal: file, name: conversationName(state) ?? params().name ?? null, cwd: cwd() || null }),
      destroy() {
        closed = true;
        optimizing?.run.abort();
        unsubscribe();
        lines.destroy();
        info.destroy();
        clearInterval(compactionTimer);
        ctx.headActions.replaceChildren();
        ctx.headActions.removeEventListener('keydown', follow.onNavKey);
        ctx.headInfo?.replaceChildren();
        follow.destroy();
        composer.destroy();
        selectionPopup.destroy();
        marks.destroy();
        offHighlight();
        highlight.destroy();
        offPullDrag();
        offFileRefs();
        clearTimeout(coldTimer);
        clearTimeout(lineTimer);
      },
    };
  }

  return {
    paramsChanged: () => schedule(),
    shownChanged() {
      if (ctx.shown) schedule();
    },
    destroy() {
      destroyed = true;
      frame.cancel(drawDue);
      clearTimeout(streamTimer);
      for (const off of offs) off();
      document.removeEventListener('pointerdown', pressed, { capture: true });
      document.removeEventListener('keydown', pressed, { capture: true });
      document.removeEventListener('focusin', focused, { capture: true });
      window.removeEventListener('blur', left);
      view?.destroy();
      view = null;
      root.remove();
    },
  };
}
