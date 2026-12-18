/** The agent pane. */
import { button, el, setText } from '../ui/dom.js';
import { showImage } from '../ui/image-viewer.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { DaemonError, getDaemon } from '../daemon/client.js';
import { ACP_BASE_CAPABILITIES, OMP_CAPABILITIES } from '../acp/profile.js';
import { addAsides, addNote, applyEvent, conversationName, createTranscript, needsLogin, seedConversation } from '../omp/transcript.js';
import { renderItem, renderPending, renderTurn, renderResponseMark, renderReview, renderRuns, renderUnreadLine, renderWork, tickCompactions } from '../omp/items-view.js';
import { renderDialog } from '../omp/dialogs-view.js';
import { createComposer } from '../omp/composer.js';
import { afreshCommand, btwQuestion, composeSideQuestion, forkPrompt, improveId, improvePrompt, isCommand, isContinueDirective, joinMessages, outgoingPrompt, researchPrompt, shellCommand, shellParsed } from '../omp/message.js';
import { commandsFor, unsupportedCommand } from '../omp/commands.js';
import { openPicker } from '../ui/picker.js';
import { openModelPicker, providerIcon, shortModelName } from '../ui/model-picker.js';
import { openContextMenu } from '../ui/context-menu.js';
import { copyIcon, historyIcon, mirrorIcon, sparkleIcon } from '../ui/icons.js';
import { dialogFrame } from '../ui/dialog.js';
import { onLongPress } from '../ui/long-press.js';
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
import { MENTIONS, SHELL_PATH, resolveDir } from '../omp/file-mention.js';
import { createPullSuggest } from '../omp/pr-suggest.js';
import { attachPullDrag } from '../github/pull-window.js';
import { attachFileRefs } from '../files/file-window.js';
import { toolFiles } from '../omp/tool-files.js';
import { awaitedAfter, signalOf } from '../omp/activity.js';
import { compactWork, foldTurns, isNarration, isResponse, responseStarts } from '../omp/visibility.js';
import { unreadLineAt } from '../omp/unread-line.js';
import { foldQuietRuns, isQuietPrompt, readScheduled } from '../omp/scheduled-runs.js';
import { placeReviews } from '../omp/decisions.js';
import { coldAt } from '../omp/cold.js';
import { turnProgress } from '../omp/todos.js';
import { tallyCost } from '../omp/spend.js';
import { createPromptHistory, sentPrompts } from '../omp/prompt-history.js';
import { branchEntry, pointKey, rewindPoint } from '../omp/rewind.js';
import { conversationKey, isRunning, runningState, showConversation } from '../sessions/running.js';
import { inherited, relatives } from '../omp/fork-family.js';
import { readDraft, writeDraft } from '../omp/drafts.js';
import { focusOnClick } from '../ui/click-focus.js';
import { settings } from '../ui/settings.js';
import { readPref, writePref } from '../ui/prefs.js';
import * as frame from '../ui/frame.js';
import { applyCockpit } from '../acp/transcript.js';
import { drawRecap } from '../ui/recap-card.js';
/** @import { WidgetContext, WindowActivity } from './registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Harness, PastSession, RpcResponse, SessionMeta } from '../../daemon/wire.js' */
/** @import { Capability } from '../acp/profile.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SlashCommand } from '../omp/transcript.js' */
/** @import { ModelMenu } from '../ui/model-picker.js' */
/** @import { RecapRelative } from '../ui/recap-card.js' */

/**
 * @typedef {{ session: string | null, cwd: string | null, sessionFile: string | null, name: string | null, fork: string | null, prompt: string | null, harness: Harness | null }} OmpParams
 */
/** News the daemon broadcasts about some conversation, not always this window's. @typedef {'sessions' | 'activity' | 'unread' | 'decisions' | 'asides' | 'annotations' | 'plan' | 'forks' | 'agents' | 'schedule' | 'recaps' | 'rates' | 'improvements' | 'mirror' | 'harnesses'} News */
/** @typedef {'unread' | 'activity' | 'toolbar' | 'transcript' | 'marks' | 'scheduled' | 'plan'} Part */
/** @typedef {{ key: string, rev: number | string, render: () => HTMLElement }} Entry */
const SEEN_EVERY_MS = 60_000;
const MAX_SUGGESTIONS = 8;
const DRAW_LEAST = 60;
const DRAW_MS = 8;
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
  newTab: (params) => ({ cwd: typeof params.cwd === 'string' ? params.cwd : null, harness: typeof params.harness === 'string' && params.harness && params.harness !== 'omp' ? params.harness : null }),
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
    harness: str(ctx.params.harness),
  });

  /** @type {string | null} */
  let mode = null;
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
  /** @type {number | null} */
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
    daemon.onAgents(() => heard('agents')),
    daemon.onRecaps(() => heard('recaps')),
    daemon.onModelRates(() => heard('rates')),
    daemon.onSchedule(() => heard('schedule')),
    daemon.onPlans(() => heard('plan')),
    daemon.onAnnotations(() => heard('annotations')),
    daemon.onMirror(() => heard('mirror')),
    daemon.onHarnesses(() => {
      refreshHarnesses?.();
      heard('harnesses');
    }),
    daemon.onSettings(() => heard('mirror')),
  ];

  /** Refreshes an open start screen when harness profiles change. @type {(() => void) | null} */
  let refreshHarnesses = null;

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
  function drawDue() {
    due = false;
    const parts = dirty;
    dirty = new Set();
    render(parts);
  }

  /** @param {string} next @param {() => HTMLElement} build */
  function show(next, build) {
    if (mode === next) return;
    if (next !== 'setup') refreshHarnesses = null;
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
          onRefresh: (fn) => (refreshHarnesses = fn),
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
    /** @type {{ id: string, cwd: string | null, archived: boolean, harness: Harness, capabilities: readonly Capability[] } | null} */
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
    const ompId = () => (session ? daemon.meta(session)?.ompId : null) ?? asleep?.id ?? null;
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
    const info = createInfoBar(() => ctx.shown);
    const stopBtn = button('btn btn-quiet omp-stop', 'Stop', () => void stop());
    const navKey = MAC ? 'Meta' : 'Control';
    const navButton = (/** @type {string} */ arrow, /** @type {string} */ label, /** @type {'previous' | 'next'} */ to) => {
      const b = button('btn btn-quiet omp-nav-btn', arrow, () => follow.toResponse(to));
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-keyshortcuts', `${navKey}+Arrow${to === 'previous' ? 'Up' : 'Down'}`);
      return b;
    };
    ctx.headActions.replaceChildren(navButton('↑', 'Previous response', 'previous'), navButton('↓', 'Next response', 'next'), stopBtn);

    const strip = el('div', 'omp-strip');
    const loginStrip = el('div', 'omp-strip omp-login');
    const banner = el('div', 'omp-strip');
    const transcript = el('div', 'omp-transcript');
    transcript.setAttribute('role', 'log');
    transcript.setAttribute('aria-live', 'polite');
    /** @type {Map<string, { rev: number | string, node: HTMLElement }>} */
    const drawn = new Map();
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
    /** @type {number | null} */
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
      shellDir: () => (has('shell') ? { label: tildeHome(cwd(), home), path: cwd() } : null),
      preview: (card) => {
        if (card.preview) showImage(card.preview, card.name);
        else if (card.path) ctx.openTab('file', { path: card.path, line: null });
      },
      onChange: () => keepDraft(),
      onAnnotation: (id, comment) => void (comment === null ? notes.remove(id) : notes.update(id, { comment })),
    });
    const { draft, sendBtn } = composer;
    const modelBtn = button('btn btn-quiet omp-model');
    modelBtn.setAttribute('aria-haspopup', 'dialog');
    let modelChipKey = '';
    const modeBtn = button('btn btn-quiet omp-mode');
    modeBtn.setAttribute('aria-haspopup', 'listbox');
    modeBtn.hidden = true;
    const mirrorBtn = button('btn btn-quiet omp-mirror');
    mirrorBtn.append(mirrorIcon(), el('span', '', 'Mirror'));
    mirrorBtn.hidden = true;
    const moreBtn = button('btn btn-quiet omp-more', '⋯');
    moreBtn.setAttribute('aria-label', 'Continue or compare in another harness');
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.hidden = true;
    composer.tools.append(modelBtn, modeBtn, moreBtn, mirrorBtn);
    /** This window's last click on Mirror, until the daemon keeps it. @type {boolean | null} */
    let mirrorClick = null;

    /** Whether this conversation's prompts are mirrored: the last click, else what the daemon kept for it or the conversation it was forked from, else the latest choice in any conversation. */
    function mirrorOn() {
      if (!daemon.settings()?.mirrorModel || harness() !== 'omp') return false;
      if (mirrorClick !== null) return mirrorClick;
      const id = ompId();
      return (id === null ? undefined : inherited(daemon.forks(), daemon.mirror(), id)) ?? Object.values(daemon.mirror()).at(-1) ?? false;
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
      onComment: async (quote, comment, _cite, anchor) => {
        // Before the wait, so a phone's keyboard moves to the message box instead of closing.
        draft.focus();
        const id = anchor ? await notes.add({ kind: 'comment', ...anchor, quote, comment, thread: [] }) : null;
        composer.addComment(quote, comment, id);
      },
      ask: btwQuestions({
        daemon,
        wake,
        session: () => session,
        answers: (id) => state.sideAnswers.get(id),
        harness: () => harness(),
        file: () => file,
        sideAnswers: () => state.sideAnswers,
        onChange: () => selectionPopup.refresh(),
      }),
      canAsk: () => has('btw'),
    });
    const marks = attachAnnotationMarks({ transcript, onOpen: (annotation, range) => selectionPopup.open(annotation, range) });
    node.append(info.root, strip, loginStrip, banner, follow.topWrap, transcript, follow.jumpWrap, dialogs, ...lines.roots, suggestions.root, quoteDock, composer.root);
    const highlight = attachDragHighlight({ host: node, transcript, enabled: () => settings.get().animatedSelection });
    const offHighlight = settings.subscribe(() => highlight.refresh());
    focusOnClick(node, draft, '.omp-dialogs, .omp-quote-pop, .omp-quote-panel');

    const meta = () => (session ? daemon.meta(session) : null);
    const ready = () => meta()?.status === 'ready';
    const harness = () => meta()?.harness ?? asleep?.harness ?? params().harness ?? 'omp';
    const harnessInfo = () => daemon.harnesses().find((h) => h.id === harness()) ?? null;
    const harnessLabel = () => harnessInfo()?.name ?? harness();
    const acpProvider = () => (harnessInfo()?.base === 'agy' || harness() === 'agy' ? 'antigravity' : harness());
    const capabilities = () =>
      meta()?.capabilities ??
      asleep?.capabilities ??
      harnessInfo()?.capabilities ??
      (harness() === 'omp' ? OMP_CAPABILITIES : ACP_BASE_CAPABILITIES);
    /** @param {Capability} cap */
    const has = (cap) => capabilities().includes(cap);
    const cwd = () => params().cwd ?? meta()?.cwd ?? asleep?.cwd ?? '';
    const saved = () =>
      asleep !== null || Boolean(meta()?.resume || meta()?.fork) || state.items.some((i) => (i.kind === 'assistant' && i.ended) || (i.kind === 'user' && harness() !== 'omp'));
    const forkable = () => Boolean(file) && saved() && has('fork');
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

    // Shows the conversation from its journal; one never saved is no conversation: New.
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
          // Apply omp-worker cockpit events stored beside the journal so asleep workers read like ACP ones.
          const agentsView = daemon.agents();
          const resolvedId = agentsView.aliases[conversation.id] ?? conversation.id;
          for (const entry of agentsView.events[resolvedId] ?? []) applyCockpit(state, entry, entry.at);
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

    /** @returns {Promise<string>} */
    function wake() {
      if (ready() && session) return Promise.resolve(session);
      waking ??= (async () => {
        await loading;
        const own = meta();
        const running = own && isRunning(own) ? own.id : holding(file);
        const id = running ?? (await daemon.createSession(file && saved() ? { cwd: cwd() || '~', resume: file } : { cwd: cwd() || '~', workspace: ctx.workspace, harness: harness() })).id;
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
    /** @type {Array<{ after: number, resolve: () => void }>} */
    let reseedWaiters = [];

    transcript.addEventListener('click', (e) => {
      if (/** @type {Element} */ (e.target).closest?.('.omp-fold-head')) drawMarks();
      const target = /** @type {Element} */ (e.target).closest?.('.omp-rewind-btn');
      const key = /** @type {HTMLElement | null} */ (target?.closest('.omp-user'))?.dataset.key;
      if (key) startRewind(key);
    });
    // The phone has no hover to show the Rewind button: a long-press on the user's card offers it, with Copy.
    if (body.closest('.phone')) onLongPress(transcript, '.omp-user[data-key]', openUserMenu);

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
      if (!state.streaming && has('rewind') && !card.classList.contains('is-set-aside') && rewindPoint(state.items, key)) items.push({ label: 'Rewind', icon: historyIcon, run: () => startRewind(key) });
      openContextMenu(card, items);
    }

    /** @param {string} key */
    function startRewind(key) {
      if (state.streaming || !has('rewind')) return;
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
    const queued = () => (has('queue') ? (state.queue.followUp.findLast((t) => !isContinueDirective(t)) ?? null) : null);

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
        composer.setText(draft.value ? `${text}\n\n${draft.value}` : text);
        draft.focus();
      });
    }

    /** A queued message goes to the agent now, mid-turn, as a steer. @param {string} text */
    const sendQueuedNow = (text) => void rpc({ type: 'promote_queued_message', message: text });

    /** @param {boolean} [now] while the agent works, give it this now (a steer) rather than once the turn ends */
    async function send(now = false) {
      const refused = !afreshCommand(draft.value) ? unsupportedCommand(draft.value, has, harness(), harnessLabel(), state.streaming, state.dialogs.length > 0) : null;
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
      const shell = shellParsed(text);
      const message = has('steer') ? outgoingPrompt(text) : text;
      const queue = state.streaming && !now && !command && has('queue');
      const behavior = queue ? 'followUp' : state.streaming && has('steer') ? 'steer' : null;
      const taking =
        shell !== null
          ? harness() === 'omp'
            ? rpc({ type: 'bash', command: shell.command }).then((res) => res?.success === true)
            : viaDaemon('shell', (s) => daemon.runShell(s, shell.command, shell.exclude)).then((res) => {
                if (res && !res.ok) {
                  addNote(state, 'warning', 'shell', res.error);
                  schedule();
                }
                return res?.ok === true;
              })
          : viaDaemon('prompt', async (s) => daemon.prompt(s, queue ? await joinQueued(message) : message, behavior, mirrorOn() && message)).then((res) => {
              if (res && !res.ok && harness() !== 'omp') {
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
      if (harness() !== 'omp') {
        try {
          const res = await daemon.btw({ session, file, question });
          if (!ompId()) {
            addAsides(state, [{ id: res.id, question, answer: res.answer, status: 'complete', error: null, createdAt: Date.now() }]);
            schedule();
          }
          return;
        } catch (err) {
          addNote(state, 'error', 'btw', `The helper did not answer: ${errorMessage(err)}`);
          if (!leaving) taken.restore();
          return schedule();
        }
      }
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

    /** Opens the quiet multi-harness actions menu (*Continue in…* and *Compare in…*). @param {HTMLElement} anchor @param {{ x: number, y: number }} [at] */
    function openHarnessMenu(anchor, at) {
      const installed = daemon.harnesses().filter((h) => h.installed);
      if (installed.length < 2) return;
      /** @type {import('../ui/context-menu.js').MenuItem[]} */
      const items = [];
      if (saved()) {
        for (const h of installed.filter((p) => p.id !== harness())) {
          items.push({
            label: `Continue in ${h.name}`,
            run: () => {
              void daemon
                .handoff({ fromSession: session, fromFile: file, cwd: cwd() || '~', harness: h.id })
                .then(({ session: next }) => {
                  ctx.openTab('omp', {
                    session: next.id,
                    cwd: next.cwd,
                    sessionFile: next.sessionFile,
                    name: null,
                    harness: next.harness === 'omp' ? null : next.harness,
                  });
                })
                .catch((err) => {
                  addNote(state, 'error', 'handoff', `Could not continue in ${h.name}: ${errorMessage(err)}`);
                  schedule();
                });
            },
          });
        }
        items.push('separator');
      }
      items.push({ label: 'Compare in…', run: openCompareIn });
      openContextMenu(anchor, items, at);
    }

    /** Opens a dialog to send the current draft to several harnesses side-by-side. */
    function openCompareIn() {
      const installed = daemon.harnesses().filter((h) => h.installed);
      if (installed.length < 2) return;
      const { dialog, body: modalBody, status } = dialogFrame('Compare in…', {
        className: 'compare-dialog',
        detail: 'Send the same prompt to several harnesses side-by-side',
      });
      const promptBox = el('textarea', 'field');
      promptBox.rows = 3;
      promptBox.placeholder = 'Prompt to send to each chosen harness';
      promptBox.value = composer.compose({ withCards: true }).message;
      const list = el('div', 'compare-targets');
      const boxes = installed.map((h) => {
        const row = el('label', 'config-setting');
        const box = el('input');
        box.type = 'checkbox';
        box.checked = true;
        row.append(box, el('span', 'config-name', h.name), el('span', 'config-detail', h.kind === 'acp' ? (h.base ?? 'acp') : 'omp'));
        list.append(row);
        return { harness: h.id, box };
      });
      const goBtn = button('btn btn-accent', 'Compare', async () => {
        const prompt = promptBox.value.trim();
        const targets = boxes.filter((b) => b.box.checked).map((b) => ({ harness: b.harness }));
        if (!prompt) return (status.textContent = 'Write a prompt first.');
        if (!targets.length) return (status.textContent = 'Pick at least one harness.');
        goBtn.disabled = true;
        status.textContent = 'Starting conversations…';
        try {
          const { sessions } = await daemon.compare({ cwd: cwd() || '~', prompt, parent: ompId(), targets });
          if (composer.text.trim() === prompt) composer.setText('');
          dialog.close();
          for (const next of sessions) {
            ctx.addWidget('omp', {
              session: next.id,
              cwd: next.cwd,
              sessionFile: next.sessionFile,
              name: null,
              harness: next.harness === 'omp' ? null : next.harness,
            });
          }
        } catch (err) {
          goBtn.disabled = false;
          status.textContent = errorMessage(err);
        }
      });
      const actions = el('div', 'omp-row');
      actions.append(goBtn, button('btn', 'Cancel', () => dialog.close()));
      modalBody.append(promptBox, list, actions);
      dialog.addEventListener('close', () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
      promptBox.focus();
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
        const made = await daemon.createSession({ cwd: cwd() || '~', workspace: ctx.workspace, harness: harness() });
        focusNext = true;
        ctx.setParams({ session: made.id, cwd: made.cwd, sessionFile: null, name: null, harness: made.harness === 'omp' ? null : made.harness });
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

    /** Switches this window to a model on another harness (deferred handoff; stays put on failure). @param {Harness} targetHarness @param {string | null} targetModel */
    function switchToHarnessModel(targetHarness, targetModel) {
      void daemon
        .switchModel({ fromSession: session, fromFile: file, cwd: cwd() || '~', harness: targetHarness, model: targetModel })
        .then(({ session: next }) => {
          ctx.setParams({
            session: next.id,
            cwd: next.cwd,
            sessionFile: next.sessionFile,
            name: null,
            harness: next.harness === 'omp' ? null : next.harness,
          });
        })
        .catch((err) => {
          addNote(state, 'error', 'model', `Could not switch to ${targetHarness}: ${errorMessage(err)}`);
          schedule();
        });
    }

    /** Models in the order the harness lists them, plus *May lead* harnesses, and the effort levels of the current one. @returns {Promise<ModelMenu>} */
    async function modelMenu() {
      const curHarness = harness();
      const mayLead = daemon.settings()?.harnessMayLead ?? {};
      const leadProfiles = daemon.harnesses().filter((h) => h.kind === 'acp' && h.installed && Boolean(mayLead[h.id]));
      /** @type {{ omp: Array<{ provider: string, id: string, name: string }>, acp: Record<string, Array<{ value: string, name: string }>> }} */
      const emptyCatalog = { omp: [], acp: {} };
      const catalog = leadProfiles.length || curHarness !== 'omp' ? await daemon.modelsCatalog().catch(() => emptyCatalog) : emptyCatalog;
      /** @type {import('../ui/model-picker.js').ModelChoice[]} */
      const models = [];
      /** @type {import('../ui/model-picker.js').EffortChoice[]} */
      let efforts = [];

      if (curHarness === 'omp') {
        const [listed, levels] = await Promise.all([listFrom({ type: 'get_available_models' }, 'models'), listFrom({ type: 'get_available_thinking_levels' }, 'levels')]);
        const ompModels = listed.map((m) => ({ provider: String(m?.provider ?? ''), id: String(m?.id ?? ''), name: String(m?.name || m?.id || '?') }));
        learnModelNames(ompModels);
        for (const m of ompModels) {
          models.push({
            ...m,
            current: m.provider === state.session.model?.provider && m.id === state.session.model?.id,
            pick: () => void rpc({ type: 'set_model', provider: m.provider, modelId: m.id }),
          });
        }
        efforts = levels.map((level) => ({
          label: effortName(String(level)),
          current: level === state.session.thinkingLevel,
          pick: () => void rpc({ type: 'set_thinking_level', level }),
        }));
      } else {
        for (const m of catalog.omp) {
          models.push({
            ...m,
            subtitle: `${m.provider} via omp`,
            current: false,
            pick: () => switchToHarnessModel('omp', `${m.provider}/${m.id}`),
          });
        }
        if (!catalog.omp.length) {
          models.push({
            provider: 'omp',
            id: 'default',
            name: 'omp',
            subtitle: 'via omp',
            current: false,
            pick: () => switchToHarnessModel('omp', null),
          });
        }
        for (const o of optionChoices('model')) {
          models.push({
            provider: acpProvider(),
            id: o.id,
            name: o.label,
            subtitle: `via ${harnessLabel()}`,
            current: o.current,
            pick: o.pick,
          });
        }
        efforts = has('thinking') ? optionChoices('thought_level') : [];
      }

      for (const profile of leadProfiles) {
        if (profile.id === curHarness) continue;
        const prov = profile.base === 'agy' ? 'antigravity' : profile.id;
        const known = catalog.acp[profile.id] ?? [];
        if (known.length) {
          for (const m of known) {
            models.push({
              provider: prov,
              id: `${profile.id}:${m.value}`,
              name: m.name,
              subtitle: `via ${profile.name}`,
              current: false,
              pick: () => switchToHarnessModel(profile.id, m.value),
            });
          }
        } else {
          models.push({
            provider: prov,
            id: `${profile.id}:default`,
            name: profile.name,
            subtitle: `via ${profile.name}`,
            current: false,
            pick: () => switchToHarnessModel(profile.id, null),
          });
        }
      }

      const crossesHarnesses = curHarness !== 'omp' || leadProfiles.length > 0;
      return {
        models,
        efforts,
        ...(crossesHarnesses ? { note: 'Switching harnesses carries a summary of recent exchanges on your next message.' } : {}),
      };
    }
    modelBtn.addEventListener('click', () => openModelPicker(modelBtn, modelMenu, harness() !== 'omp' ? null : () => openSignIn(modelBtn)));
    modeBtn.addEventListener('click', () =>
      openPicker(
        modeBtn,
        (state.modes?.availableModes ?? []).map((m) => ({
          label: m.name,
          detail: m.description ?? undefined,
          current: m.id === state.modes?.currentModeId,
          pick: () => void viaDaemon('mode', (s) => daemon.setMode(s, m.id)),
        })),
      ),
    );
    moreBtn.addEventListener('click', () => openHarnessMenu(moreBtn));
    sendBtn.addEventListener('contextmenu', (e) => {
      if (daemon.harnesses().filter((p) => p.installed).length < 2) return;
      e.preventDefault();
      openHarnessMenu(sendBtn, { x: e.clientX, y: e.clientY });
    });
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
      if (!match && has('shell') && shellCommand(draft.value) !== null) {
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
      const all = commandsFor(has, harness(), state.commands);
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
      if (prompt?.kind === 'user' && isQuietPrompt(prompt.text)) return;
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
      if (e.isComposing || suggestions.key(e)) return;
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
    /** @type {WindowActivity} */
    let heardActivity = null;
    const workingEl = el('div', 'omp-working');
    workingEl.setAttribute('role', 'status');

    function clearDrawn() {
      for (const entry of drawn.values()) entry.node.remove();
      drawn.clear();
      follow.watch(null);
    }

    function entries() {
      const asides = daemon.asides(ompId());
      drawnAsides = asides;
      addAsides(state, asides ?? []);
      // omp's continue directive (`.`) is never shown.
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
      /** @type {Map<number, Entry[]>} */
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
      for (const { id, text } of state.waiting) {
        const which = state.compacting ? 'compacting' : 'sending';
        list.push({ key: `waiting:${id}`, rev: `${which}:${text}`, render: () => renderPending(text, which, isContinueDirective(text), null) });
      }
      for (const which of /** @type {const} */ (['steering', 'followUp'])) {
        state.queue[which].forEach((text, i) => {
          const cancel = () => void rpc({ type: 'remove_queued_message', message: text, queue: which });
          const actions =
            harness() === 'omp'
              ? which === 'followUp' && !isContinueDirective(text)
                ? { sendNow: () => sendQueuedNow(text), edit: () => takeBack(text), cancel }
                : { cancel }
              : null;
          list.push({ key: `pending:${which}:${i}`, rev: text, render: () => renderPending(text, which, isContinueDirective(text), actions) });
        });
      }
      follow.mark({ responses, lastResponse, ending, lineKey });
      return { list, working: shown.working };
    }

    /** @returns {Entry} */
    function welcome() {
      const isOmp = harness() === 'omp';
      const hint = isOmp ? (daemon.improvements().hints[0] ?? null) : null;
      const answer = (/** @type {string} */ id, /** @type {'later' | 'never'} */ action) =>
        void daemon.answerImprovement(id, action).catch((err) => {
          addNote(state, 'error', 'improve', `Not saved: ${errorMessage(err)}`);
          schedule();
        });
      return {
        key: 'welcome',
        rev: `${version ?? ''}:${harness()}:${hint ? `${hint.id}:${hint.why}` : ''}`,
        render: () =>
          renderWelcome(pickTip(tipRoll, isOmp), version, hint && {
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

    /** @param {boolean} [whole] */
    function drawTranscript(whole = false) {
      const start = performance.now();
      rewindBar.remove();
      const { list, working } = entries();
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
      const h = harness();
      const live = ready();
      const hasModels = has('models');
      const lastAt = state.items.findLast((i) => (i.kind === 'user' || i.kind === 'assistant') && i.at !== null);
      info.draw({
        cwd: shortCwd(cwd()),
        harness: h !== 'omp' && !hasModels ? harnessLabel() : null,
        progress: has('todo') ? turnProgress(state) : null,
        context: s.contextPercent,
        cost: has('cost') ? tallyCost(state.cost) : 0,
        lastAt: lastAt && (lastAt.kind === 'user' || lastAt.kind === 'assistant') ? lastAt.at : null,
        error: Boolean(state.lastError),
        signIn: live && h === 'omp' && needsLogin(state),
      });
      if (s.model) learnModelNames([s.model]);
      modelBtn.hidden = !hasModels;
      if (hasModels) {
        const chipProvider = h !== 'omp' ? acpProvider() : (s.model?.provider ?? '');
        const chipName = `${h !== 'omp' ? `${harnessLabel()} · ` : ''}${s.model ? shortModelName(modelName(s.model)) : 'Model'}`;
        const chipEffort =
          h !== 'omp'
            ? has('thinking')
              ? (optionChoices('thought_level').find((o) => o.current)?.label ?? '')
              : ''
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
      }
      const modes = state.modes;
      const hasModes = Boolean(modes && modes.availableModes.length > 0);
      modeBtn.hidden = !hasModes;
      if (modes && hasModes) {
        const currentMode = modes.availableModes.find((mode) => mode.id === modes.currentModeId);
        setText(modeBtn, `Mode: ${currentMode?.name ?? modes.currentModeId}`);
      }
      const installedHarnesses = daemon.harnesses().filter((p) => p.installed);
      moreBtn.hidden = installedHarnesses.length < 2;
      // A saved conversation whose id is not known yet (still loading, or waking) keeps what Mirror showed, rather than flicker.
      const target = daemon.settings()?.mirrorModel;
      if (ompId() !== null || (file === null && !saved())) {
        mirrorBtn.hidden = !target || harness() !== 'omp' || s.model?.provider === target.provider;
        if (target && !mirrorBtn.hidden) {
          mirrorBtn.setAttribute('aria-label', `Mirror to ${shortModelName(target.name)}`);
          mirrorBtn.setAttribute('aria-pressed', String(mirrorOn()));
        }
      }
      node.classList.toggle('no-rewind', !has('rewind'));
      const known = meta()?.harness ?? asleep?.harness;
      const paramHarness = known && known !== 'omp' ? known : null;
      if (known && paramHarness !== params().harness) ctx.setParams({ harness: paramHarness });
      stopBtn.disabled = !live || !state.streaming;
    }

    function drawComposer() {
      composer.root.classList.toggle('is-waking', waking !== null);
      const hints = coarse.matches ? '' : has('shell') ? '. @ files, # pull requests, / commands, ! shell' : '. @ files, # pull requests, / commands';
      const steerKey = MAC ? '⌘↵' : 'Ctrl+↵';
      const canQueue = has('queue');
      const canSteer = has('steer');
      const busy =
        !canQueue && !canSteer
          ? `${harnessLabel()} is working…${coarse.matches ? '' : ' (Esc stops)'}`
          : coarse.matches
            ? 'Queue a message for when it’s done'
            : queued() !== null
              ? `↑ edits the queued message${canSteer ? ` · ${steerKey} sends it now` : ''}`
              : canQueue
                ? `Queue a message for when it’s done${canSteer ? ` · ${steerKey} sends now` : ''} · Esc stops`
                : 'Steer the agent… (Esc stops)';
      draft.placeholder = state.streaming ? busy : (offered() ?? `Ask anything${hints}`);
      composer.setHint(!state.streaming ? '↵ send · ⇧↵ new line' : canQueue ? `↵ queue${canSteer ? ` · ${steerKey} send now` : ''}` : canSteer ? '↵ steer' : '');
      if (state.editorText && state.editorText.seq > editorSeen) {
        editorSeen = state.editorText.seq;
        composer.setText(state.editorText.text);
        updateSuggestions();
        draft.focus();
      }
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
      const at = coldAfterMs === null || !has('compaction') ? null : coldAt(state, coldAfterMs);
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
        case 'agents':
          return 'all';
        case 'forks':
        case 'recaps':
          return null;
        case 'rates':
          return state.cost.unpriced.size ? 'toolbar' : null;
        case 'harnesses':
          return 'toolbar';
        case 'schedule':
          if (daemon.inMainChat(file) !== drawnMainChat) return 'all';
          return lines.scheduledChanged() ? 'scheduled' : null;
        case 'improvements':
          return fresh() ? 'transcript' : null;
        case 'mirror':
          return 'toolbar';
      }
    }

    /** @param {Set<Part> | null} parts */
    function update(parts) {
      const news = unreadSince();
      const from = news !== null && news > readLive ? daemon.unreadFrom(ompId()) : lineFrom;
      const lineMoved = from !== lineFrom;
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
      const since = unreadSince();
      if (since !== null && since <= readLive) markRead();
      ctx.setUnread(unreadSince() !== null);
      heardUnread = daemon.unreadSince(ompId());
      heardActivity = activityOf(meta());
      ctx.setActivity(heardActivity);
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
        unsubscribe();
        lines.destroy();
        info.destroy();
        clearInterval(compactionTimer);
        ctx.headActions.replaceChildren();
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
      view?.destroy();
      view = null;
      root.remove();
    },
  };
}
