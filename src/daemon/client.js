/**
 * Browser side of the daemon connection: one event stream per page, shared by every widget.
 *
 * Widgets subscribe per session and first receive everything still needed of it (see
 * omp/event-log.js), so a window mounted late (or after a reload) renders the same history as
 * one that was open all along. When the daemon restarts, its sessions are gone: buffers are cleared and
 * `onReset` listeners fire before any event from the new daemon is delivered.
 *
 * It keeps which conversations are unread (daemon/unread.js), pinned (daemon/pins.js), forked from which (daemon/forks.js) and recapped how (daemon/recaps.js), the daemon's settings
 * (daemon/settings.js), its Bugbot watches (daemon/bugbot.js), the prompts agents scheduled (daemon/schedule.js), the problems they reported (daemon/problems.js), Telegram (daemon/telegram.js), how each awake session is doing (`activity`) and whether
 * Phone access is on (`remote`), as the daemon last said: every window reads them here, so all of
 * them, and every page, agree. So are the decision reviews (daemon/decisions.js), plans (daemon/plans.js) and annotations (daemon/annotations.js) of the conversations windows show,
 * asked for when a window first shows one, and again after a reconnect.
 *
 * A scoped client (the phone's, `useScopedDaemon`) hears only the sessions its windows subscribed
 * to since the page loaded, besides every session's status: subscribing to another reopens the
 * stream with how far it got in each (`?follow=<id>:<seq>,…`), so the daemon sends only what
 * is new to it, and nothing is delivered twice.
 *
 * `replayed` tells events the daemon replays on (re)connecting, which happened before this
 * page heard of them, from those happening now: the replay is everything up to the `hello`'s
 * seq. While a replay is still arriving (the `hello` says how many events it holds), `replaying`
 * is true, and `afterReplay` waits for its end, so a window draws a conversation once instead
 * of typing it out again event by event. A session event too large for the stream (a resumed
 * conversation's history) comes as a stub (`large`) and is read over HTTP; its session's events
 * after it wait for it, so each session's still arrive in order, and the replay is in once it is.
 *
 * It also tracks the UI files' version (see daemon/ui-files.js): the first one the daemon
 * reports is the code this page loaded, and `onUiChange` hears when the files served stop
 * being, or become again, those; whether Cockpit's checkout is behind the newest `main`
 * (`update`, daemon/updates.js); which measured thresholds in RISKS.md are crossed (`risks`,
 * daemon/risks.js); and the improvement hints to offer, with the catalog `/improve` reads
 * (`improvements`, daemon/improvements.js), as the daemon last said.
 *
 * Terminals (daemon/terminals.js) come on the same stream: every page hears which are running,
 * and the output of those its windows watch. Watching one has the daemon send its scrollback
 * first (`replay`), on this connection; a new connection (a reconnect, a daemon restart) watches
 * them again. What is typed into a terminal is sent one request at a time, keystrokes typed
 * meanwhile together, so it arrives in order.
 *
 * So does news of the subagents its windows watch (daemon/subagents.js): the daemon tells this
 * connection each time a watched subagent's journal changes, and once as watching starts (again
 * on a new connection); the window then reads what is new over HTTP.
 */
import { withoutSpent } from '../omp/event-log.js';
import { setModelRates } from '../omp/spend.js';
/** @import { BugbotWatch, Conversation, ConversationTarget, DaemonConfig, DirListing, Harness, HelloEvent, ImprovementsView, LargeEvent, PastSession, ProblemReport, Pull, PullList, RemoteInfo, PromptBehavior, PromptResult, RemoteState, RepoList, RiskNotice, RpcResponse, ScheduledRun, ScheduledTask, ScheduleView, Scratchpad, ScratchpadSummary, SessionActivity, SessionEvent, SessionMeta, StopResult, StreamEvent, SubagentView, TaildropDevice, TerminalEvent, TerminalInfo, TextFile, UpdateState, Workspace } from '../../daemon/wire.js' */
/** @import { TelegramView } from '../../daemon/telegram.js' */
/** @import { Leaf, Tree } from '../layout/grid-model.js' */
/** @import { Unread } from '../../daemon/unread.js' */
/** @import { Pinned } from '../../daemon/pins.js' */
/** @import { Subscription } from '../../daemon/push.js' */
/** @import { Origins } from '../../daemon/origins.js' */
/** @import { Forks } from '../../daemon/forks.js' */
/** @import { DaemonSettings } from '../../daemon/settings.js' */
/** @import { HarnessInfo } from '../../daemon/harnesses.js' */
/** @import { AcpBase } from '../acp/profile.js' */
/** @import { Reviews } from '../omp/decisions.js' */
/** @import { Aside } from '../../daemon/asides.js' */
/** @import { RecapState, Recaps } from '../../daemon/recaps.js' */
/** @import { ModelRateBook } from '../../daemon/model-rates.js' */
/** @import { Plan, PlanSummary } from '../../daemon/plans.js' */
/** @import { StatsReport } from '../../daemon/stats.js' */
/** @import { ConnectorChange, ConnectorProposal, ConnectorsView } from '../../daemon/wire.js' */
/** @import { AccountsMode, AccountsView } from '../../daemon/accounts.js' */
/** @import { Annotation, AnnotationPatch, NewAnnotation } from '../../daemon/annotations.js' */
/** @import { LoginState, SetupStatus } from '../../daemon/setup.js' */
/** @import { BackupExport, BackupGroup, BackupPreview } from '../../daemon/backup.js' */
/** @typedef {Record<string, string>} BrowserData */
/** @typedef {{ groups: string[], mode: 'merge' | 'replace', choices: Record<string, 'current' | 'incoming' | 'both'> }} RestorePlan */
/** @typedef {{ ok: true, rev: string } | { ok: false, current: Scratchpad }} ScratchpadSave */
/** @typedef {{ ok: true, rev: number } | { ok: false, current: Workspace | null }} WorkspaceSave */

/** @typedef {'connecting' | 'open' | 'down' | 'unauthorized'} ConnectionStatus */

const RECONNECT_MS = 1500;
const KEEPALIVE_MAX_BYTES = 60_000;

export class DaemonError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * @typedef {{
 *   status(): ConnectionStatus,
 *   onStatus(fn: (status: ConnectionStatus) => void): () => void,
 *   onReset(fn: () => void): () => void,
 *   subscribe(session: string, fn: (event: SessionEvent) => void): () => void,
 *   replayed(event: SessionEvent): boolean,
 *   replaying(): boolean,
 *   afterReplay(fn: () => void): void,
 *   meta(session: string): SessionMeta | null,
 *   sessions(): SessionMeta[],
 *   onSessions(fn: () => void): () => void,
 *   onHistory(fn: () => void): () => void,
 *   unreadSince(ompId: string | null): number | null,
 *   unreadFrom(ompId: string | null): number | null,
 *   onUnread(fn: () => void): () => void,
 *   markRead(ompId: string, at: number): Promise<void>,
 *   markUnread(ompId: string): Promise<void>,
 *   isPinned(ompId: string | null): boolean,
 *   onPins(fn: () => void): () => void,
 *   pin(ompId: string, pinned: boolean): Promise<void>,
 *   forks(): Forks,
 *   onForks(fn: () => void): () => void,
 *   recap(ompId: string | null): RecapState | null,
 *   onRecaps(fn: () => void): () => void,
 *   requestRecap(ompId: string, file: string): Promise<void>,
 *   onModelRates(fn: () => void): () => void,
 *   decisions(ompId: string | null): Reviews | null,
 *   onDecisions(fn: () => void): () => void,
 *   asides(ompId: string | null): Aside[] | null,
 *   onAsides(fn: () => void): () => void,
 *   plan(ompId: string | null): Plan | null | undefined,
 *   onPlans(fn: () => void): () => void,
 *   plans(): Promise<PlanSummary[]>,
 *   annotations(ompId: string | null): Annotation[] | null,
 *   onAnnotations(fn: () => void): () => void,
 *   addAnnotation(ompId: string, annotation: NewAnnotation): Promise<Annotation>,
 *   updateAnnotation(ompId: string, id: string, patch: AnnotationPatch): Promise<void>,
 *   deleteAnnotation(ompId: string, id: string): Promise<void>,
 *   settings(): DaemonSettings | null,
 *   onSettings(fn: () => void): () => void,
 *   changeSettings(patch: Partial<DaemonSettings>): Promise<void>,
 *   harnesses(): readonly HarnessInfo[],
 *   onHarnesses(fn: () => void): () => void,
 *   addHarness(input: { name: string, command: string[], base: AcpBase, id?: string }): Promise<HarnessInfo>,
 *   updateHarness(id: string, input: { name: string, command: string[], base: AcpBase }): Promise<HarnessInfo>,
 *   removeHarness(id: string): Promise<void>,
 *   history(query?: string, options?: { archived?: boolean }): Promise<PastSession[]>,
 *   ask(question: string): Promise<{ answer: string, sessions: PastSession[] }>,
 *   suggestReply(prompts: string[], reply: string): Promise<string | null>,
 *   conversation(file: string): Promise<Conversation>,
 *   subagent(file: string, from: number): Promise<SubagentView>,
 *   watchSubagent(file: string, fn: () => void): () => void,
 *   archivePastSession(file: string): Promise<string>,
 *   restorePastSession(file: string): Promise<string>,
 *   scratchpads(): Promise<ScratchpadSummary[]>,
 *   scratchpad(id: string): Promise<Scratchpad>,
 *   saveScratchpad(id: string, text: string, base: string, options?: { keepalive?: boolean }): Promise<ScratchpadSave>,
 *   deleteScratchpad(id: string): Promise<void>,
 *   uploadScratchpadFile(id: string, file: Blob, name: string): Promise<string>,
 *   uploadAttachment(file: Blob, name: string): Promise<string>,
 *   onScratchpad(fn: (id: string, pad: Scratchpad) => void): () => void,
 *   workspaces(): readonly Workspace[] | null,
 *   onWorkspaces(fn: () => void): () => void,
 *   loadWorkspaces(): Promise<readonly Workspace[]>,
 *   createWorkspace(name?: string): Promise<Workspace>,
 *   renameWorkspace(id: string, name: string): Promise<void>,
 *   deleteWorkspace(id: string): Promise<void>,
 *   saveWorkspace(id: string, tree: Tree, base: number, options?: { keepalive?: boolean }): Promise<WorkspaceSave>,
 *   moveWindow(workspace: string, leaf: Leaf): Promise<void>,
 *   origins(): Origins,
 *   onOrigins(fn: () => void): () => void,
 *   config(): Promise<DaemonConfig>,
 *   stats(): Promise<StatsReport>,
 *   backupInventory(browser: BrowserData): Promise<{ groups: BackupGroup[], warnings: string[], lastExport: BackupExport | null }>,
 *   exportBackup(browser: BrowserData, groups: string[], passphrase: string): Promise<{ id: string, warnings: string[] }>,
 *   startBackupUpload(): Promise<{ id: string }>,
 *   uploadBackupPart(id: string, offset: number, part: Blob): Promise<void>,
 *   inspectBackup(id: string, passphrase: string, browser: BrowserData): Promise<BackupPreview>,
 *   previewBackup(id: string, browser: BrowserData, remap: Record<string, string>): Promise<BackupPreview>,
 *   compareBackup(id: string, path: string): Promise<{ current: string, incoming: string }>,
 *   restoreBackup(id: string, browser: BrowserData, plan: RestorePlan): Promise<{ browser: BrowserData, rollback: string, restarting: boolean }>,
 *   discardBackup(id: string): Promise<void>,
 *   connectors(project: string | null): Promise<ConnectorsView>,
 *   changeConnectors(project: string | null, changes: ConnectorChange[], options?: { suggested?: boolean }): Promise<void>,
 *   suggestConnectors(project: string): Promise<ConnectorProposal[]>,
 *   accounts(): Promise<AccountsView>,
 *   chooseAccounts(provider: string, mode: AccountsMode, order?: string[]): Promise<void>,
 *   renameAccount(key: string, name: string): Promise<void>,
 *   removeAccount(provider: string, credentialId: number): Promise<{ warning: string | null }>,
 *   onAccounts(fn: () => void): () => void,
 *   createSession(options: { cwd: string, resume?: string, fork?: string, prompt?: string, workspace?: string | null, harness?: Harness }): Promise<SessionMeta>,
 *   seen(session: string): Promise<void>,
 *   end(session: string): Promise<void>,
 *   prompt(session: string, message: string, behavior?: PromptBehavior | null): Promise<PromptResult>,
 *   stop(session: string): Promise<StopResult>,
 *   setOption(session: string, configId: string, value: string): Promise<PromptResult>,
 *   setMode(session: string, modeId: string): Promise<PromptResult>,
 *   rpc(session: string, command: Record<string, unknown>): Promise<RpcResponse>,
 *   respondUi(session: string, response: Record<string, unknown>): Promise<void>,
 *   listFiles(dir: string): Promise<DirListing>,
 *   textFile(path: string): Promise<TextFile>,
 *   wikiTarget(target: string, from: string): Promise<{ path: string }>,
 *   saveTextFile(path: string, text: string, base: string): Promise<{ ok: true, file: TextFile } | { ok: false, current: TextFile }>,
 *   onUiChange(fn: (outdated: boolean) => void): () => void,
 *   uiVersion(): string | null,
 *   checkUi(): Promise<void>,
 *   update(): UpdateState | null,
 *   onUpdate(fn: () => void): () => void,
 *   checkUpdate(): Promise<void>,
 *   applyUpdate(): Promise<void>,
 *   risks(): readonly RiskNotice[],
 *   onRisks(fn: () => void): () => void,
 *   dismissRisks(): Promise<void>,
 *   improvements(): ImprovementsView,
 *   onImprovements(fn: () => void): () => void,
 *   answerImprovement(id: string, action: 'taken' | 'later' | 'never'): Promise<void>,
 *   scheduleUpdate(on: boolean): Promise<void>,
 *   pulls(at: { repo: string } | { cwd: string }): Promise<PullList>,
 *   repos(cwd: string): Promise<RepoList>,
 *   pull(at: { repo: string } | { cwd: string }, number: number): Promise<Pull>,
 *   deliver(target: ConversationTarget, message: string): Promise<string>,
 *   bugbot(): readonly BugbotWatch[],
 *   onBugbot(fn: () => void): () => void,
 *   askBugbot(request: { repo: string, number: number, target: ConversationTarget }): Promise<BugbotWatch>,
 *   schedule(): readonly ScheduledTask[],
 *   runCounts(sessionFile: string | null): { runs: number, unseen: number },
 *   scheduledRuns(sessionFile: string | null): Promise<ScheduledRun[]>,
 *   inMainChat(sessionFile: string | null): boolean,
 *   onSchedule(fn: () => void): () => void,
 *   editScheduled(id: string, patch: { prompt?: string, dueAt?: number, notify?: boolean }): Promise<ScheduledTask>,
 *   setMainChat(sessionFile: string, on: boolean): Promise<void>,
 *   seeRuns(sessionFile: string | null): Promise<void>,
 *   unschedule(id: string): Promise<void>,
 *   problems(): readonly ProblemReport[],
 *   onProblems(fn: () => void): () => void,
 *   onConnectors(fn: () => void): () => void,
 *   dismissProblem(id: string): Promise<void>,
 *   telegram(): TelegramView | null,
 *   onTelegram(fn: () => void): () => void,
 *   connectTelegramBot(token: string): Promise<void>,
 *   startTelegramAccount(account: { apiId: number, apiHash: string, phone: string }): Promise<void>,
 *   telegramCode(code: string): Promise<void>,
 *   telegramPassword(password: string): Promise<void>,
 *   cancelTelegramLogin(): Promise<void>,
 *   disconnectTelegram(via: 'bot' | 'account'): Promise<void>,
 *   setTelegramReadOnly(readOnly: boolean): Promise<void>,
 *   setTelegramReadAllChats(readAllChats: boolean): Promise<void>,
 *   setTelegramAnyone(id: string, anyone: boolean): Promise<void>,
 *   unlinkTelegram(id: string): Promise<void>,
 *   decideTelegramLink(id: string, allow: boolean): Promise<void>,
 *   setup(): Promise<SetupStatus>,
 *   login(): LoginState | null,
 *   onLogin(fn: () => void): () => void,
 *   startLogin(provider?: string): Promise<void>,
 *   answerLogin(line: string): Promise<void>,
 *   cancelLogin(): Promise<void>,
 *   activity(session: string): SessionActivity | null,
 *   onActivity(fn: () => void): () => void,
 *   remote(): RemoteState | null,
 *   onRemote(fn: () => void): () => void,
 *   remoteInfo(): Promise<RemoteInfo>,
 *   phoneDevices(): Promise<TaildropDevice[]>,
 *   sendCertificate(to: string): Promise<void>,
 *   renewCertificate(): Promise<void>,
 *   forgetPasskeys(): Promise<void>,
 *   pushKey(): Promise<string>,
 *   subscribePush(subscription: Subscription): Promise<void>,
 *   unsubscribePush(endpoint: string): Promise<void>,
 *   terminals(): readonly TerminalInfo[],
 *   onTerminals(fn: () => void): () => void,
 *   startTerminal(options: { cwd: string, cols: number, rows: number }): Promise<TerminalInfo>,
 *   endTerminal(id: string): Promise<void>,
 *   watchTerminal(id: string, fn: (event: TerminalEvent) => void): () => void,
 *   typeInto(id: string, data: string, binary?: boolean): void,
 *   resizeTerminal(id: string, cols: number, rows: number): Promise<void>,
 * }} DaemonClient
 */

/** The browser globals the client uses, injectable for tests. @typedef {{ fetch: (path: string, init?: RequestInit) => Promise<Response>, EventSource: typeof EventSource, setTimeout: typeof setTimeout }} ClientEnv */

/**
 * @param {Partial<ClientEnv>} [env]
 * @param {{ scoped?: boolean }} [options] scoped: hear only the sessions subscribed to (see above)
 * @returns {DaemonClient}
 */
function createDaemonClient(env = {}, { scoped = false } = {}) {
  const { fetch: doFetch, EventSource: Source, setTimeout: later } = {
    fetch: globalThis.fetch.bind(globalThis),
    EventSource: globalThis.EventSource,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    ...env,
  };

  /** @type {ConnectionStatus} */
  let status = 'connecting';
  /** @type {string | null} */
  let bootId = null;
  /** The newest event's seq when this connection opened: the events up to it are a replay. */
  let replayedTo = 0;
  /** How many events of the replay this connection opened with are still to come. */
  let replayLeft = 0;
  /** How many connections have opened (`hello`s heard): which one a replayed event belongs to. */
  let connections = 0;
  /** Called once the replay is in. @type {Set<() => void>} */
  const replayWaiters = new Set();
  function replayDone() {
    const waiting = [...replayWaiters];
    replayWaiters.clear();
    for (const fn of waiting) fn();
  }
  /** Counts one replayed event in; the last one calls those waiting for the replay. */
  function replayArrived() {
    if (replayLeft > 0 && --replayLeft === 0) replayDone();
  }
  /** @type {Map<string, SessionEvent[]>} */
  const buffers = new Map();
  /** @type {Map<string, SessionMeta>} */
  const metas = new Map();
  /** @type {Map<string, Set<(event: SessionEvent) => void>>} */
  const subscribers = new Map();
  /**
   * Scoped: the sessions followed, each with the seq of the last of its events received (0
   * before any): where the stream picks it up when reopened. Never shrinks before a reload.
   * @type {Map<string, number>}
   */
  const cursors = new Map();
  /** The stream open now, if any. @type {EventSource | null} */
  let source = null;
  /** A reopen is due at the end of this task, for the sessions subscribed to in it. */
  let reopening = false;
  /** @type {Set<(status: ConnectionStatus) => void>} */
  const statusListeners = new Set();
  /** @type {Set<() => void>} */
  const resetListeners = new Set();
  /** @type {Set<() => void>} */
  const sessionListeners = new Set();
  /** @type {Set<(id: string, pad: Scratchpad) => void>} */
  const scratchpadListeners = new Set();
  /** @type {Set<() => void>} */
  const historyListeners = new Set();
  /** @type {Unread} */
  let unread = {};
  /** @type {Unread} */
  let unreadFrom = {};
  /** @type {Set<() => void>} */
  const unreadListeners = new Set();
  /** @param {Unread} marks @param {Unread} from */
  const setUnread = (marks, from) => {
    unread = marks;
    unreadFrom = from;
    for (const fn of unreadListeners) fn();
  };
  /** @type {Set<string>} */
  let pinned = new Set();
  /** @type {Set<() => void>} */
  const pinsListeners = new Set();
  /** @param {Pinned} ids */
  const setPins = (ids) => {
    pinned = new Set(ids);
    for (const fn of pinsListeners) fn();
  };
  /** Every workspace, as the daemon last said; null until it has. @type {readonly Workspace[] | null} */
  let workspaces = null;
  /** @type {Set<() => void>} */
  const workspacesListeners = new Set();
  /** @param {readonly Workspace[]} all */
  const setWorkspaces = (all) => {
    workspaces = all;
    for (const fn of workspacesListeners) fn();
  };
  /** The workspace each conversation was started in, by omp id (daemon/origins.js). @type {Origins} */
  let origins = {};
  /** @type {Set<() => void>} */
  const originsListeners = new Set();
  /** @param {Origins} all */
  const setOrigins = (all) => {
    origins = all;
    for (const fn of originsListeners) fn();
  };
  /** @type {Forks} */
  let forks = {};
  /** @type {Set<() => void>} */
  const forksListeners = new Set();
  /** @param {Forks} next */
  const setForks = (next) => {
    forks = next;
    for (const fn of forksListeners) fn();
  };
  /** Every conversation's recap, by omp id (daemon/recaps.js). @type {Recaps} */
  let recaps = {};
  /** @type {Set<() => void>} */
  const recapsListeners = new Set();
  /** @param {Recaps} next */
  const setRecaps = (next) => {
    recaps = next;
    for (const fn of recapsListeners) fn();
  };
  /** @type {Set<() => void>} */
  const ratesListeners = new Set();
  /** The token prices of models omp records at no cost (daemon/model-rates.js), for omp/spend.js. @param {ModelRateBook} next */
  const setRates = (next) => {
    setModelRates(next);
    for (const fn of ratesListeners) fn();
  };
  /** Null until the daemon first says. @type {DaemonSettings | null} */
  let settings = null;
  /** @type {Set<() => void>} */
  const settingsListeners = new Set();
  /** @param {DaemonSettings} next */
  const setSettings = (next) => {
    settings = next;
    for (const fn of settingsListeners) fn();
  };
  /** @type {readonly BugbotWatch[]} */
  let watches = [];
  /** @type {Set<() => void>} */
  const bugbotListeners = new Set();
  /** @param {readonly BugbotWatch[]} next */
  const setWatches = (next) => {
    watches = next;
    for (const fn of bugbotListeners) fn();
  };
  /** @type {ScheduleView} */
  let scheduled = { tasks: [], mainChat: [], runCounts: {} };
  /** @type {Set<() => void>} */
  const scheduleListeners = new Set();
  /** @param {ScheduleView} next */
  const setScheduled = (next) => {
    scheduled = next;
    for (const fn of scheduleListeners) fn();
  };
  /** @type {readonly ProblemReport[]} */
  let problems = [];
  /** @type {Set<() => void>} */
  const problemListeners = new Set();
  /** Hear a change to the connector choices (connectors.js). @type {Set<() => void>} */
  const connectorListeners = new Set();
  /** Hear a change to the account choices, or an account signed out (accounts.js). @type {Set<() => void>} */
  const accountListeners = new Set();
  /** @param {readonly ProblemReport[]} next */
  const setProblems = (next) => {
    problems = next;
    for (const fn of problemListeners) fn();
  };
  /** @type {TelegramView | null} */
  let telegram = null;
  /** @type {Set<() => void>} */
  const telegramListeners = new Set();
  /** @param {TelegramView | null} next */
  const setTelegram = (next) => {
    telegram = next;
    for (const fn of telegramListeners) fn();
  };
  /** @type {LoginState | null} */
  let login = null;
  /** @type {Set<() => void>} */
  const loginListeners = new Set();
  /** @param {LoginState | null} next */
  const setLogin = (next) => {
    login = next;
    for (const fn of loginListeners) fn();
  };
  /** The decision reviews of the conversations asked about, by omp id. @type {Map<string, Reviews>} */
  const decisions = new Map();
  /** Conversations whose reviews are being asked for. @type {Set<string>} */
  const askingDecisions = new Set();
  /** @type {Set<() => void>} */
  const decisionsListeners = new Set();
  const decisionsChanged = () => {
    for (const fn of decisionsListeners) fn();
  };
  /** The kept `/btw` side questions of the conversations asked about, by omp id. @type {Map<string, Aside[]>} */
  const asides = new Map();
  /** Conversations whose side questions are being asked for. @type {Set<string>} */
  const askingAsides = new Set();
  /** @type {Set<() => void>} */
  const asidesListeners = new Set();
  const asidesChanged = () => {
    for (const fn of asidesListeners) fn();
  };
  /** The plans of the conversations asked about, by omp id (null: none). @type {Map<string, Plan | null>} */
  const plans = new Map();
  /** Conversations whose plans are being asked for. @type {Set<string>} */
  const askingPlans = new Set();
  /** @type {Set<() => void>} */
  const plansListeners = new Set();
  const plansChanged = () => {
    for (const fn of plansListeners) fn();
  };
  /** The annotations of the conversations asked about, by omp id. @type {Map<string, Annotation[]>} */
  const annotations = new Map();
  /** Conversations whose annotations are being asked for. @type {Set<string>} */
  const askingAnnotations = new Set();
  /** @type {Set<() => void>} */
  const annotationsListeners = new Set();
  const annotationsChanged = () => {
    for (const fn of annotationsListeners) fn();
  };
  /** @type {Set<(outdated: boolean) => void>} */
  const uiListeners = new Set();
  /** The UI version this page loaded: the first one heard. @type {string | null} */
  let loadedUi = null;
  /** The UI version served, as last heard. @type {string | null} */
  let servedUi = null;
  /** @type {Promise<DaemonConfig> | null} */
  let config = null;
  /** How each awake session is doing, by session id. @type {Map<string, SessionActivity>} */
  let activities = new Map();
  /** @type {Set<() => void>} */
  const activityListeners = new Set();
  const activityChanged = () => {
    for (const fn of activityListeners) fn();
  };
  /** Null until the daemon first says. @type {RemoteState | null} */
  let remote = null;
  /** @type {Set<() => void>} */
  const remoteListeners = new Set();
  /** @param {RemoteState} next */
  const setRemote = (next) => {
    remote = next;
    for (const fn of remoteListeners) fn();
  };
  /** Null while unknown. @type {UpdateState | null} */
  let update = null;
  /** @type {Set<() => void>} */
  const updateListeners = new Set();
  /** @param {UpdateState | null} next */
  const setUpdate = (next) => {
    update = next;
    for (const fn of updateListeners) fn();
  };
  /** The measured thresholds in RISKS.md that are crossed. @type {readonly RiskNotice[]} */
  let risks = [];
  /** @type {Set<() => void>} */
  const riskListeners = new Set();
  /** @param {readonly RiskNotice[]} next */
  const setRisks = (next) => {
    risks = next;
    for (const fn of riskListeners) fn();
  };
  /** The improvement hints and catalog. @type {ImprovementsView} */
  let improvements = { hints: [], catalog: [] };
  /** @type {Set<() => void>} */
  const improvementListeners = new Set();
  /** @param {ImprovementsView} next */
  const setImprovements = (next) => {
    improvements = next;
    for (const fn of improvementListeners) fn();
  };
  /** The terminals running, as the daemon last said. @type {readonly TerminalInfo[]} */
  let terminals = [];
  /** @type {Set<() => void>} */
  const terminalsListeners = new Set();
  /** @param {readonly TerminalInfo[]} next */
  const setTerminals = (next) => {
    terminals = next;
    for (const fn of terminalsListeners) fn();
  };
  /** Harness profiles (built-in and user-defined), as the daemon last said. @type {readonly HarnessInfo[]} */
  let harnesses = [];
  /** @type {Set<() => void>} */
  const harnessesListeners = new Set();
  /** @param {readonly HarnessInfo[]} next */
  const setHarnesses = (next) => {
    harnesses = next;
    for (const fn of harnessesListeners) fn();
  };
  /** What the stream open now is called, for watching terminals on it (`hello`'s `stream`). @type {string | null} */
  let streamId = null;
  /** The windows showing each terminal: they hear its output. @type {Map<string, Set<(event: TerminalEvent) => void>>} */
  const terminalViewers = new Map();
  /** What is waiting to be typed into each terminal, in pieces of one kind (`binary` or not). @type {Map<string, Array<{ data: string, binary: boolean }>>} */
  const typing = new Map();
  const terminalPath = (/** @type {string} */ id) => `/api/terminals/${encodeURIComponent(id)}`;
  /** The windows showing each subagent, by its journal: they hear when it changed. @type {Map<string, Set<() => void>>} */
  const subagentViewers = new Map();
  const subagentWatchers = (/** @type {string} */ file) => `/api/subagent/watchers/${streamId}?file=${encodeURIComponent(file)}`;
  /** Has the daemon tell this page's stream when subagent journal `file` changes, and once now. @param {string} file */
  function watchSubagentOn(file) {
    if (streamId) request(subagentWatchers(file), { method: 'PUT' }).catch(() => {});
  }
  /** Has the daemon send terminal `id`'s scrollback, then its output, on this page's stream. @param {string} id */
  function watchOn(id) {
    // A terminal that has ended is not watched (404): the list tells its windows so.
    if (streamId) request(`${terminalPath(id)}/watchers/${streamId}`, { method: 'PUT' }).catch(() => {});
  }
  /** Sends what waits to be typed into `id`, one request at a time, until nothing does. @param {string} id @param {Array<{ data: string, binary: boolean }>} queue */
  async function sendTyping(id, queue) {
    for (let next = queue[0]; next; next = queue[0]) {
      await request(`${terminalPath(id)}/input`, { method: 'POST', body: JSON.stringify(next) }).catch(() => {});
      queue.shift();
    }
    typing.delete(id);
  }
  const sessionsChanged = () => {
    for (const fn of sessionListeners) fn();
  };

  /** @param {unknown} version */
  function noteUi(version) {
    if (typeof version !== 'string' || version === servedUi) return;
    servedUi = version;
    if (loadedUi === null) loadedUi = version;
    else for (const fn of uiListeners) fn(version !== loadedUi);
  }

  /** @param {ConnectionStatus} next */
  function setStatus(next) {
    if (next === status) return;
    status = next;
    for (const fn of statusListeners) fn(next);
  }

  /** @param {HelloEvent} hello */
  function onHello(hello) {
    connections++;
    if (bootId !== null && hello.bootId !== bootId) {
      buffers.clear();
      behind.clear();
      metas.clear();
      config = null;
      // The new daemon's seqs start over.
      for (const id of cursors.keys()) cursors.set(id, 0);
      for (const fn of resetListeners) fn();
    }
    bootId = hello.bootId;
    replayedTo = hello.seq;
    // A daemon from before `replay` says nothing: nothing to wait for.
    replayLeft = hello.replay > 0 ? hello.replay : 0;
    if (replayLeft === 0) replayDone();
    for (const meta of hello.sessions) metas.set(meta.id, meta);
    noteUi(hello.ui);
    streamId = hello.stream;
    setTerminals(hello.terminals);
    setStatus('open');
    sessionsChanged();
    // A daemon from before unread starts says nothing: each starts with its last news.
    setUnread(hello.unread, hello.unreadFrom ?? hello.unread);
    setPins(hello.pinned);
    // A daemon from before workspaces were named layouts says nothing: keep what was loaded.
    if (hello.workspaces) setWorkspaces(hello.workspaces);
    setOrigins(hello.origins ?? {});
    setForks(hello.forks);
    // A daemon from before recaps says nothing: none known.
    setRecaps(hello.recaps ?? {});
    setRates(hello.modelRates ?? {});
    setSettings(hello.settings);
    if (Array.isArray(hello.harnesses)) setHarnesses(hello.harnesses);
    setWatches(hello.bugbot);
    setScheduled(hello.schedule);
    setProblems(hello.problems);
    setTelegram(hello.telegram);
    setLogin(hello.login);
    activities = new Map(Object.entries(hello.activity));
    activityChanged();
    setRemote(hello.remote);
    // A daemon from before updates.js says nothing: no update known.
    setUpdate(hello.update ?? null);
    // Nor one from before risks.js: none crossed.
    setRisks(hello.risks ?? []);
    // Nor one from before improvements.js: nothing to offer.
    setImprovements(hello.improvements ?? { hints: [], catalog: [] });
    // Changes made while this page was away were not heard: ask again.
    decisions.clear();
    decisionsChanged();
    asides.clear();
    asidesChanged();
    plans.clear();
    plansChanged();
    annotations.clear();
    annotationsChanged();
    // A new connection: the terminals shown are watched on it, from their scrollback again, and
    // the subagents shown, each read again.
    for (const id of terminalViewers.keys()) watchOn(id);
    for (const file of subagentViewers.keys()) watchSubagentOn(file);
  }

  /** @param {StreamEvent} event */
  function onEvent(event) {
    if (event.kind === 'hello') return onHello(event);
    if (event.kind === 'scratchpad') {
      for (const fn of scratchpadListeners) fn(event.id, { text: event.text, rev: event.rev });
      return;
    }
    if (event.kind === 'history') {
      for (const fn of historyListeners) fn();
      return;
    }
    if (event.kind === 'unread') return setUnread(event.unread, event.from ?? event.unread);
    if (event.kind === 'pins') return setPins(event.pinned);
    if (event.kind === 'workspaces') return setWorkspaces(event.workspaces);
    if (event.kind === 'origins') return setOrigins(event.origins);
    if (event.kind === 'forks') return setForks(event.forks);
    if (event.kind === 'recap') return setRecaps({ ...recaps, [event.ompId]: event.state });
    if (event.kind === 'model-rates') return setRates(event.rates);
    if (event.kind === 'settings') return setSettings(event.settings);
    if (event.kind === 'harnesses') return setHarnesses(event.harnesses);
    if (event.kind === 'bugbot') return setWatches(event.watches);
    if (event.kind === 'schedule') return setScheduled({ tasks: event.tasks, mainChat: event.mainChat, runCounts: event.runCounts });
    if (event.kind === 'problems') return setProblems(event.reports);
    if (event.kind === 'telegram') {
      const { kind, ...view } = event;
      return setTelegram(view);
    }
    if (event.kind === 'connectors') return connectorListeners.forEach((fn) => fn());
    if (event.kind === 'accounts') return accountListeners.forEach((fn) => fn());
    if (event.kind === 'login') return setLogin(event.login);
    if (event.kind === 'remote') return setRemote({ state: event.state, error: event.error });
    if (event.kind === 'update') return setUpdate(event.update);
    if (event.kind === 'risks') return setRisks(event.risks);
    if (event.kind === 'improvements') return setImprovements({ hints: event.hints, catalog: event.catalog });
    if (event.kind === 'terminals') return setTerminals(event.terminals);
    if (event.kind === 'terminal') {
      for (const fn of terminalViewers.get(event.id) ?? []) fn(event);
      return;
    }
    if (event.kind === 'subagent') {
      for (const fn of subagentViewers.get(event.file) ?? []) fn();
      return;
    }
    if (event.kind === 'activity') {
      if (event.activity) activities.set(event.session, event.activity);
      else activities.delete(event.session);
      return activityChanged();
    }
    if (event.kind === 'decisions') {
      decisions.set(event.ompId, event.reviews);
      return decisionsChanged();
    }
    if (event.kind === 'asides') {
      asides.set(event.ompId, event.asides);
      return asidesChanged();
    }
    if (event.kind === 'plan') {
      plans.set(event.ompId, event.plan);
      return plansChanged();
    }
    if (event.kind === 'annotations') {
      annotations.set(event.ompId, event.annotations);
      return annotationsChanged();
    }
    if (event.kind === 'large' || behind.has(event.session)) return hold(event);
    replayArrived();
    deliver(event);
  }

  /**
   * Per session, the end of the chain of its events still on their way: one the stream sent as
   * a stub (`large`, read from the daemon), and those that came after it, delivered in order.
   * @type {Map<string, Promise<void>>}
   */
  const behind = new Map();

  /** Delivers `event` in its session's order, once the stub ahead of it (or it) is read. @param {LargeEvent | SessionEvent} event */
  function hold(event) {
    const { session } = event;
    const boot = bootId;
    const connection = connections;
    // Gone from the log (its session ended, which a later event says): nothing to deliver.
    /** @type {Promise<SessionEvent | null>} */
    const read = event.kind === 'large' ? request(`/api/events/${event.seq}`).catch(() => null) : Promise.resolve(event);
    const done = (behind.get(session) ?? Promise.resolve()).then(async () => {
      const got = await read;
      // Only the connection whose replay it was in counts it; a new daemon's log is another.
      if (connections === connection) replayArrived();
      if (got && bootId === boot) deliver(got);
    });
    behind.set(session, done);
    void done.then(() => {
      if (behind.get(session) === done) behind.delete(session);
    });
  }

  /** @param {SessionEvent} event */
  function deliver(event) {
    const cursor = cursors.get(event.session);
    // Scoped, a reopened stream may repeat what the last one delivered.
    if (cursor !== undefined) {
      if (event.seq <= cursor) return;
      cursors.set(event.session, event.seq);
    }
    if (event.kind === 'session') {
      metas.set(event.session, event.meta);
      sessionsChanged();
    }
    // Scoped, only a followed session's events are kept: the others' come for their status alone.
    if (scoped && cursor === undefined) return;
    let buffer = buffers.get(event.session);
    if (!buffer) buffers.set(event.session, (buffer = []));
    buffer.push(event);
    buffers.set(event.session, withoutSpent(buffer, event));
    for (const fn of subscribers.get(event.session) ?? []) fn(event);
  }

  /** The stream's address: scoped, with each followed session and how far it got. */
  const streamUrl = () =>
    scoped ? `/api/stream?follow=${[...cursors].map(([id, seq]) => `${encodeURIComponent(id)}:${seq}`).join(',')}` : '/api/stream';

  function open() {
    const opened = new Source(streamUrl());
    source = opened;
    opened.onmessage = (message) => onEvent(JSON.parse(message.data));
    opened.onerror = () => {
      if (opened.readyState === Source.CLOSED) {
        source = null;
        setStatus('down');
        later(connect, RECONNECT_MS);
      } else {
        setStatus('down'); // the browser reconnects by itself, resuming after the last event id
      }
    };
  }

  /** Scoped: follows `session` from its start, reopening the stream once for all those subscribed to in this task. @param {string} session */
  function addFollowed(session) {
    if (cursors.has(session)) return;
    cursors.set(session, 0);
    if (reopening) return;
    reopening = true;
    queueMicrotask(() => {
      reopening = false;
      // No stream yet (or between retries): the next one opens with every session followed.
      if (!source) return;
      source.close();
      open();
    });
  }

  async function connect() {
    // EventSource cannot report an HTTP status, so probe authentication first.
    try {
      const res = await doFetch('/api/config');
      if (res.status === 401 || res.status === 403) return setStatus('unauthorized');
    } catch {
      setStatus('down');
      later(connect, RECONNECT_MS);
      return;
    }
    open();
  }

  /** The daemon's JSON answer, or null when it has none. @param {Response} res @returns {Promise<any>} */
  const readJson = (res) => res.json().catch(() => null);

  /** `body`, unless the daemon answered with an error: that throws. @param {Response} res @param {any} body */
  function check(res, body) {
    if (!res.ok) throw new DaemonError(res.status, body?.error ?? `daemon answered ${res.status}`);
    return body;
  }

  /** @param {string} path @param {RequestInit} [init] */
  async function request(path, init) {
    const res = await doFetch(path, {
      ...init,
      headers: typeof init?.body === 'string' ? { 'content-type': 'application/json' } : undefined,
    });
    if (res.status === 204) return null;
    return check(res, await readJson(res));
  }

  /** Posts a file as the raw body; the daemon answers with where it stored it. @param {string} path @param {Blob} file @param {string} name @returns {Promise<string>} */
  async function upload(path, file, name) {
    const res = await doFetch(path, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
      body: file,
    });
    return check(res, await readJson(res)).path;
  }

  /**
   * PUTs `payload` as JSON: the daemon's answer, or `{ conflict }` when it refused the save
   * as made from an older version (409).
   * @param {string} path @param {unknown} payload @param {boolean} keepalive
   * @returns {Promise<{ answer: any } | { conflict: any }>}
   */
  async function save(path, payload, keepalive) {
    const body = JSON.stringify(payload);
    const res = await doFetch(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body,
      // Browsers refuse keepalive bodies over 64 KiB outright; a plain request may still land.
      keepalive: keepalive && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES,
    });
    const answer = await readJson(res);
    if (res.status === 409 && answer && 'current' in answer) return { conflict: answer.current };
    return { answer: check(res, answer) };
  }

  const sessionPath = (/** @type {string} */ session) => `/api/sessions/${encodeURIComponent(session)}`;
  const padPath = (/** @type {string} */ id) => `/api/scratchpads/${encodeURIComponent(id)}`;
  const workspacePath = (/** @type {string} */ id) => `/api/workspaces/${encodeURIComponent(id)}`;
  const unreadPath = (/** @type {string} */ ompId) => `/api/unread/${encodeURIComponent(ompId)}`;
  const annotationsPath = (/** @type {string} */ ompId) => `/api/annotations/${encodeURIComponent(ompId)}`;
  /** @param {string} action @param {object} data */
  const backup = (action, data) => request(`/api/backup/${action}`, { method: 'POST', body: JSON.stringify(data), keepalive: action === 'discard' });

  /** @param {string} session @param {(event: SessionEvent) => void} fn @returns {() => void} */
  function subscribe(session, fn) {
    if (scoped) addFollowed(session);
    for (const event of buffers.get(session) ?? []) fn(event);
    let set = subscribers.get(session);
    if (!set) subscribers.set(session, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /**
   * omp's answer to the command the daemon accepted as `id`. It arrives on the stream like
   * every frame, possibly already; the request fails if omp or the daemon goes away first.
   * @param {string} session @param {string} id @returns {Promise<RpcResponse>}
   */
  function streamedResponse(session, id) {
    return new Promise((resolve, reject) => {
      let done = false;
      let stop = () => {};
      /** @param {() => void} settle */
      const finish = (settle) => {
        if (done) return;
        done = true;
        stop();
        resetListeners.delete(onReset);
        settle();
      };
      const onReset = () => finish(() => reject(new DaemonError(409, 'the daemon restarted before the agent answered')));
      resetListeners.add(onReset);
      stop = subscribe(session, (event) => {
        if (event.kind === 'frame' && event.frame.type === 'response' && event.frame.id === id) {
          finish(() => resolve(/** @type {RpcResponse} */ (event.frame)));
        } else if (event.kind === 'session' && (event.meta.status === 'exited' || event.meta.status === 'failed')) {
          finish(() => reject(new DaemonError(409, 'the agent exited before answering')));
        }
      });
      if (done) stop(); // settled during the synchronous replay, before `stop` was assigned
    });
  }

  void connect();

  return {
    status: () => status,
    onStatus(fn) {
      statusListeners.add(fn);
      return () => statusListeners.delete(fn);
    },
    onReset(fn) {
      resetListeners.add(fn);
      return () => resetListeners.delete(fn);
    },
    subscribe,
    replayed: (event) => event.seq <= replayedTo,
    replaying: () => replayLeft > 0,
    afterReplay(fn) {
      if (replayLeft > 0) replayWaiters.add(fn);
      else fn();
    },
    meta: (session) => metas.get(session) ?? null,
    sessions: () => [...metas.values()],
    onSessions(fn) {
      sessionListeners.add(fn);
      return () => sessionListeners.delete(fn);
    },
    onHistory(fn) {
      historyListeners.add(fn);
      return () => historyListeners.delete(fn);
    },
    /** When conversation `ompId` became unread (daemon time), or null while it is read. */
    unreadSince: (ompId) => (ompId !== null && Object.hasOwn(unread, ompId) ? unread[ompId] : null),
    /** When conversation `ompId`'s unread news began (daemon time), or null while it is read. */
    unreadFrom: (ompId) => (ompId !== null && Object.hasOwn(unreadFrom, ompId) ? unreadFrom[ompId] : null),
    onUnread(fn) {
      unreadListeners.add(fn);
      return () => unreadListeners.delete(fn);
    },
    async markRead(ompId, at) {
      await request(`${unreadPath(ompId)}/read`, { method: 'POST', body: JSON.stringify({ at }) });
    },
    async markUnread(ompId) {
      await request(unreadPath(ompId), { method: 'PUT' });
    },
    /** Whether conversation `ompId` is pinned to the top of the Sessions list. */
    isPinned: (ompId) => ompId !== null && pinned.has(ompId),
    onPins(fn) {
      pinsListeners.add(fn);
      return () => pinsListeners.delete(fn);
    },
    async pin(ompId, on) {
      await request(`/api/pins/${encodeURIComponent(ompId)}`, { method: on ? 'PUT' : 'DELETE' });
    },
    /** Which conversation each fork came from, by omp id (daemon/forks.js). */
    forks: () => forks,
    onForks(fn) {
      forksListeners.add(fn);
      return () => forksListeners.delete(fn);
    },
    /** How conversation `ompId` was last recapped, or null if it never was. */
    recap: (ompId) => (ompId !== null && Object.hasOwn(recaps, ompId) ? recaps[ompId] : null),
    onRecaps(fn) {
      recapsListeners.add(fn);
      return () => recapsListeners.delete(fn);
    },
    async requestRecap(ompId, file) {
      await request(`/api/recaps/${encodeURIComponent(ompId)}`, { method: 'POST', body: JSON.stringify({ file }) });
    },
    /** Hears that rates were looked up: spend priced at nothing so far may now have a price. */
    onModelRates(fn) {
      ratesListeners.add(fn);
      return () => ratesListeners.delete(fn);
    },
    /** Conversation `ompId`'s decision reviews; null until the daemon has said (asking it, if no one has). */
    decisions(ompId) {
      if (ompId === null) return null;
      const known = decisions.get(ompId);
      if (known || askingDecisions.has(ompId) || status !== 'open') return known ?? null;
      askingDecisions.add(ompId);
      request(`/api/decisions/${encodeURIComponent(ompId)}`)
        // News heard meanwhile is newer than this answer. One that failed is not asked again until a reconnect.
        .then((body) => !decisions.has(ompId) && decisions.set(ompId, body.reviews))
        .catch(() => !decisions.has(ompId) && decisions.set(ompId, {}))
        .finally(() => {
          askingDecisions.delete(ompId);
          decisionsChanged();
        });
      return null;
    },
    onDecisions(fn) {
      decisionsListeners.add(fn);
      return () => decisionsListeners.delete(fn);
    },
    /** Conversation `ompId`'s kept `/btw` side questions; null until the daemon has said (asking it, if no one has). */
    asides(ompId) {
      if (ompId === null) return null;
      const known = asides.get(ompId);
      if (known || askingAsides.has(ompId) || status !== 'open') return known ?? null;
      askingAsides.add(ompId);
      request(`/api/asides/${encodeURIComponent(ompId)}`)
        // News heard meanwhile is newer than this answer. One that failed is not asked again until a reconnect.
        .then((body) => !asides.has(ompId) && asides.set(ompId, body.asides))
        .catch(() => !asides.has(ompId) && asides.set(ompId, []))
        .finally(() => {
          askingAsides.delete(ompId);
          asidesChanged();
        });
      return null;
    },
    onAsides(fn) {
      asidesListeners.add(fn);
      return () => asidesListeners.delete(fn);
    },
    /** Conversation `ompId`'s plan (null: it has none); undefined until the daemon has said (asking it, if no one has). */
    plan(ompId) {
      if (ompId === null) return null;
      if (plans.has(ompId)) return plans.get(ompId);
      if (askingPlans.has(ompId) || status !== 'open') return undefined;
      askingPlans.add(ompId);
      request(`/api/plans/${encodeURIComponent(ompId)}`)
        // News heard meanwhile is newer than this answer. One that failed is not asked again until a reconnect.
        .then((body) => !plans.has(ompId) && plans.set(ompId, body.plan))
        .catch(() => !plans.has(ompId) && plans.set(ompId, null))
        .finally(() => {
          askingPlans.delete(ompId);
          plansChanged();
        });
      return undefined;
    },
    onPlans(fn) {
      plansListeners.add(fn);
      return () => plansListeners.delete(fn);
    },
    plans: async () => (await request('/api/plans')).plans,
    /** Conversation `ompId`'s annotations; null until the daemon has said (asking it, if no one has). */
    annotations(ompId) {
      if (ompId === null) return null;
      const known = annotations.get(ompId);
      if (known || askingAnnotations.has(ompId) || status !== 'open') return known ?? null;
      askingAnnotations.add(ompId);
      request(annotationsPath(ompId))
        // News heard meanwhile is newer than this answer. One that failed is not asked again until a reconnect.
        .then((body) => !annotations.has(ompId) && annotations.set(ompId, body.annotations))
        .catch(() => !annotations.has(ompId) && annotations.set(ompId, []))
        .finally(() => {
          askingAnnotations.delete(ompId);
          annotationsChanged();
        });
      return null;
    },
    onAnnotations(fn) {
      annotationsListeners.add(fn);
      return () => annotationsListeners.delete(fn);
    },
    async addAnnotation(ompId, annotation) {
      return (await request(annotationsPath(ompId), { method: 'POST', body: JSON.stringify(annotation) })).annotation;
    },
    async updateAnnotation(ompId, id, patch) {
      await request(`${annotationsPath(ompId)}/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) });
    },
    async deleteAnnotation(ompId, id) {
      await request(`${annotationsPath(ompId)}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    settings: () => settings,
    onSettings(fn) {
      settingsListeners.add(fn);
      return () => settingsListeners.delete(fn);
    },
    async changeSettings(patch) {
      await request('/api/settings', { method: 'PUT', body: JSON.stringify(patch) });
    },
    async history(query = '', { archived = false } = {}) {
      const params = new URLSearchParams({ ...(query ? { q: query } : {}), ...(archived ? { archived: '1' } : {}) });
      const body = await request(`/api/history${params.size ? `?${params}` : ''}`);
      return body.sessions;
    },
    ask: (question) => request('/api/ask', { method: 'POST', body: JSON.stringify({ question }) }),
    async suggestReply(prompts, reply) {
      const body = await request('/api/reply-suggestion', { method: 'POST', body: JSON.stringify({ prompts, reply }) });
      return body.text;
    },
    conversation: (file) => request(`/api/conversation?file=${encodeURIComponent(file)}`),
    subagent: (file, from) => request(`/api/subagent?file=${encodeURIComponent(file)}&from=${from}`),
    /** Has `fn` hear when subagent journal `file` changed: once as it starts, then with each change; again after a reconnect, or when another window of this page starts watching it. */
    watchSubagent(file, fn) {
      let viewers = subagentViewers.get(file);
      if (!viewers) subagentViewers.set(file, (viewers = new Set()));
      viewers.add(fn);
      watchSubagentOn(file);
      return () => {
        viewers.delete(fn);
        if (viewers.size || subagentViewers.get(file) !== viewers) return;
        subagentViewers.delete(file);
        if (streamId) request(subagentWatchers(file), { method: 'DELETE' }).catch(() => {});
      };
    },
    async archivePastSession(file) {
      return (await request('/api/history/archive', { method: 'POST', body: JSON.stringify({ file }) })).file;
    },
    async restorePastSession(file) {
      return (await request('/api/history/restore', { method: 'POST', body: JSON.stringify({ file }) })).file;
    },
    async scratchpads() {
      return (await request('/api/scratchpads')).pads;
    },
    scratchpad: (id) => request(padPath(id)),
    async saveScratchpad(id, text, base, { keepalive = false } = {}) {
      const result = await save(padPath(id), { text, base }, keepalive);
      return 'conflict' in result ? { ok: false, current: result.conflict } : { ok: true, rev: result.answer.rev };
    },
    async deleteScratchpad(id) {
      await request(padPath(id), { method: 'DELETE' });
    },
    uploadScratchpadFile(id, file, name) {
      return upload(`${padPath(id)}/assets`, file, name);
    },
    uploadAttachment(file, name) {
      return upload('/api/attachments', file, name);
    },
    onScratchpad(fn) {
      scratchpadListeners.add(fn);
      return () => scratchpadListeners.delete(fn);
    },
    origins: () => origins,
    onOrigins(fn) {
      originsListeners.add(fn);
      return () => originsListeners.delete(fn);
    },
    workspaces: () => workspaces,
    onWorkspaces(fn) {
      workspacesListeners.add(fn);
      return () => workspacesListeners.delete(fn);
    },
    async loadWorkspaces() {
      const { workspaces: all } = await request('/api/workspaces');
      setWorkspaces(all);
      return all;
    },
    createWorkspace: (name) => request('/api/workspaces', { method: 'POST', body: JSON.stringify(name === undefined ? {} : { name }) }),
    async renameWorkspace(id, name) {
      await request(workspacePath(id), { method: 'PATCH', body: JSON.stringify({ name }) });
    },
    async deleteWorkspace(id) {
      await request(workspacePath(id), { method: 'DELETE' });
    },
    async saveWorkspace(id, tree, base, { keepalive = false } = {}) {
      const result = await save(workspacePath(id), { tree, base }, keepalive);
      return 'conflict' in result ? { ok: false, current: result.conflict } : { ok: true, rev: result.answer.rev };
    },
    async moveWindow(workspace, leaf) {
      await request(`${workspacePath(workspace)}/windows`, { method: 'POST', body: JSON.stringify({ leaf }) });
    },
    /** The version of the UI files this page runs (daemon/ui-files.js), null until the daemon has said. */
    uiVersion: () => loadedUi,
    onUiChange(fn) {
      uiListeners.add(fn);
      return () => uiListeners.delete(fn);
    },
    /** Asks which UI version is served now: files can change under a running daemon. */
    async checkUi() {
      const body = await request('/api/ui').catch(() => null);
      noteUi(body?.version);
    },
    update: () => update,
    onUpdate(fn) {
      updateListeners.add(fn);
      return () => updateListeners.delete(fn);
    },
    risks: () => risks,
    onRisks(fn) {
      riskListeners.add(fn);
      return () => riskListeners.delete(fn);
    },
    /** Dismisses the risk notices shown, until what they measured moves on: the daemon says so with `risks`. */
    async dismissRisks() {
      await request('/api/risks/dismissed', { method: 'POST' });
    },
    improvements: () => improvements,
    onImprovements(fn) {
      improvementListeners.add(fn);
      return () => improvementListeners.delete(fn);
    },
    /** What the user did with an improvement hint: the daemon says what is offered now with `improvements`. */
    async answerImprovement(id, action) {
      await request(`/api/improvements/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action }) });
    },
    /** Has the daemon count again what the checkout lacks: a `git pull` made by hand ends the offer. */
    async checkUpdate() {
      const body = await request('/api/update').catch(() => null);
      if (body && 'update' in body) setUpdate(body.update);
    },
    /** Takes the update: the daemon fast-forwards to the newest `main` and restarts (`onReset` follows). */
    async applyUpdate() {
      await request('/api/update', { method: 'POST' });
    },
    /** Has the daemon take the update the first time no agent is at work (`on`), or not. @param {boolean} on */
    async scheduleUpdate(on) {
      const body = await request('/api/update/scheduled', { method: on ? 'PUT' : 'DELETE' });
      if (body && 'update' in body) setUpdate(body.update);
    },
    config() {
      // Fixed for the daemon's lifetime: asked once, and again after a failure or a restart.
      config ??= request('/api/config').catch((err) => {
        config = null;
        throw err;
      });
      return config;
    },
    stats: () => request('/api/stats'),
    backupInventory: (browser) => backup('inventory', { browser }),
    exportBackup: (browser, groups, passphrase) => backup('export', { browser, groups, passphrase }),
    startBackupUpload: () => backup('upload', {}),
    uploadBackupPart: (id, offset, part) => request(`/api/backup/upload/${encodeURIComponent(id)}?offset=${offset}`, { method: 'PUT', body: part }),
    inspectBackup: (id, passphrase, browser) => backup('inspect', { id, passphrase, browser }),
    previewBackup: (id, browser, remap) => backup('preview', { id, browser, remap }),
    compareBackup: (id, path) => backup('compare', { id, path }),
    restoreBackup: (id, browser, plan) => backup('restore', { id, browser, ...plan }),
    discardBackup: (id) => backup('discard', { id }),
    connectors: (project) => request(project === null ? '/api/connectors' : `/api/connectors?project=${encodeURIComponent(project)}`),
    changeConnectors: async (project, changes, { suggested = false } = {}) => {
      await request('/api/connectors', { method: 'PUT', body: JSON.stringify({ project, changes, suggested }) });
    },
    suggestConnectors: async (project) => (await request('/api/connectors/suggest', { method: 'POST', body: JSON.stringify({ project }) })).proposals,
    accounts: () => request('/api/accounts'),
    async chooseAccounts(provider, mode, order) {
      await request(`/api/accounts/${encodeURIComponent(provider)}`, { method: 'PUT', body: JSON.stringify({ mode, order }) });
    },
    async renameAccount(key, name) {
      await request('/api/accounts/names', { method: 'PUT', body: JSON.stringify({ key, name }) });
    },
    removeAccount: (provider, credentialId) => request(`/api/accounts/${encodeURIComponent(provider)}/${credentialId}`, { method: 'DELETE' }),
    onAccounts(fn) {
      accountListeners.add(fn);
      return () => accountListeners.delete(fn);
    },
    async createSession({ cwd, resume, fork, prompt, workspace, harness }) {
      const body = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd, resume, fork, prompt, workspace, harness }) });
      // The stream may have told of the session already, and newer: its answer is the oldest news.
      if (!metas.has(body.session.id)) {
        metas.set(body.session.id, body.session);
        sessionsChanged();
      }
      return metas.get(body.session.id) ?? body.session;
    },
    async seen(session) {
      await request(`${sessionPath(session)}/seen`, { method: 'POST' });
    },
    async end(session) {
      await request(sessionPath(session), { method: 'DELETE' });
    },
    prompt: (session, message, behavior = null) => request(`${sessionPath(session)}/prompt`, { method: 'POST', body: JSON.stringify({ message, behavior }) }),
    stop: (session) => request(`${sessionPath(session)}/stop`, { method: 'POST' }),
    setOption: (session, configId, value) => request(`${sessionPath(session)}/option`, { method: 'POST', body: JSON.stringify({ configId, value }) }),
    setMode: (session, modeId) => request(`${sessionPath(session)}/mode`, { method: 'POST', body: JSON.stringify({ modeId }) }),
    harnesses: () => harnesses,
    onHarnesses(fn) {
      harnessesListeners.add(fn);
      return () => harnessesListeners.delete(fn);
    },
    addHarness: async (input) => (await request('/api/harnesses', { method: 'POST', body: JSON.stringify(input) })).harness,
    updateHarness: async (id, input) => (await request(`/api/harnesses/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) })).harness,
    async removeHarness(id) {
      await request(`/api/harnesses/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async rpc(session, command) {
      const { id } = await request(`${sessionPath(session)}/rpc`, { method: 'POST', body: JSON.stringify(command) });
      return streamedResponse(session, id);
    },
    async respondUi(session, response) {
      await request(`${sessionPath(session)}/ui`, { method: 'POST', body: JSON.stringify(response) });
    },
    // A folder is found relative to home, as a new session's directory is.
    listFiles: (dir) => request(`/api/files?dir=${encodeURIComponent(dir)}`),
    textFile: (path) => request(`/api/text?path=${encodeURIComponent(path)}`),
    wikiTarget: (target, from) => request(`/api/wiki?${new URLSearchParams({ target, from })}`),
    async saveTextFile(path, text, base) {
      const result = await save('/api/text', { path, text, base }, false);
      return 'conflict' in result ? { ok: false, current: result.conflict } : { ok: true, file: result.answer };
    },
    pulls: (at) => request(`/api/github/pulls?${new URLSearchParams(at)}`),
    repos: (cwd) => request(`/api/github/repos?cwd=${encodeURIComponent(cwd)}`),
    pull: (at, number) => request(`/api/github/pull?${new URLSearchParams({ ...at, number: String(number) })}`),
    async deliver(target, message) {
      return (await request('/api/deliver', { method: 'POST', body: JSON.stringify({ target, message }) })).session;
    },
    bugbot: () => watches,
    onBugbot(fn) {
      bugbotListeners.add(fn);
      return () => bugbotListeners.delete(fn);
    },
    askBugbot: ({ repo, number, target }) => request('/api/github/bugbot', { method: 'POST', body: JSON.stringify({ repo, number, target }) }),
    schedule: () => scheduled.tasks,
    runCounts: (sessionFile) => (sessionFile !== null && scheduled.runCounts[sessionFile]) || { runs: 0, unseen: 0 },
    scheduledRuns: async (sessionFile) => (await request(`/api/schedule/runs${sessionFile === null ? '' : `?${new URLSearchParams({ sessionFile })}`}`)).runs,
    inMainChat: (sessionFile) => sessionFile !== null && scheduled.mainChat.includes(sessionFile),
    onSchedule(fn) {
      scheduleListeners.add(fn);
      return () => scheduleListeners.delete(fn);
    },
    editScheduled: (id, patch) => request(`/api/schedule/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    async setMainChat(sessionFile, on) {
      await request('/api/schedule/main-chat', { method: 'PUT', body: JSON.stringify({ sessionFile, on }) });
    },
    async seeRuns(sessionFile) {
      await request('/api/schedule/runs/seen', { method: 'POST', body: JSON.stringify({ sessionFile }) });
    },
    async unschedule(id) {
      await request(`/api/schedule/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    problems: () => problems,
    onProblems(fn) {
      problemListeners.add(fn);
      return () => problemListeners.delete(fn);
    },
    onConnectors(fn) {
      connectorListeners.add(fn);
      return () => connectorListeners.delete(fn);
    },
    async dismissProblem(id) {
      await request(`/api/problems/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    telegram: () => telegram,
    onTelegram(fn) {
      telegramListeners.add(fn);
      return () => telegramListeners.delete(fn);
    },
    async connectTelegramBot(token) {
      await request('/api/telegram/bot', { method: 'POST', body: JSON.stringify({ token }) });
    },
    async startTelegramAccount(account) {
      await request('/api/telegram/account', { method: 'POST', body: JSON.stringify(account) });
    },
    async telegramCode(code) {
      await request('/api/telegram/account/code', { method: 'POST', body: JSON.stringify({ code }) });
    },
    async telegramPassword(password) {
      await request('/api/telegram/account/password', { method: 'POST', body: JSON.stringify({ password }) });
    },
    async cancelTelegramLogin() {
      await request('/api/telegram/account', { method: 'DELETE' });
    },
    async disconnectTelegram(via) {
      await request(`/api/telegram/connections/${via}`, { method: 'DELETE' });
    },
    async setTelegramReadOnly(readOnly) {
      await request('/api/telegram/account', { method: 'PATCH', body: JSON.stringify({ readOnly }) });
    },
    async setTelegramReadAllChats(readAllChats) {
      await request('/api/telegram/account', { method: 'PATCH', body: JSON.stringify({ readAllChats }) });
    },
    async setTelegramAnyone(id, anyone) {
      await request(`/api/telegram/links/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ anyone }) });
    },
    async unlinkTelegram(id) {
      await request(`/api/telegram/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async decideTelegramLink(id, allow) {
      await request(`/api/telegram/pending/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ allow }) });
    },
    setup: () => request('/api/setup'),
    login: () => login,
    onLogin(fn) {
      loginListeners.add(fn);
      return () => loginListeners.delete(fn);
    },
    // The login's output and end arrive on the stream, for every page.
    async startLogin(provider) {
      await request('/api/setup/login', { method: 'POST', body: JSON.stringify(provider ? { provider } : {}) });
    },
    async answerLogin(line) {
      await request('/api/setup/login/input', { method: 'POST', body: JSON.stringify({ line }) });
    },
    async cancelLogin() {
      await request('/api/setup/login', { method: 'DELETE' });
    },
    /** How awake session `session` is doing, or null when the daemon tells of none (it is asleep, or not heard of yet). */
    activity: (session) => activities.get(session) ?? null,
    onActivity(fn) {
      activityListeners.add(fn);
      return () => activityListeners.delete(fn);
    },
    remote: () => remote,
    onRemote(fn) {
      remoteListeners.add(fn);
      return () => remoteListeners.delete(fn);
    },
    // Answered on the Mac's own (loopback) address only, as the three below: it carries the sign-in QR code.
    remoteInfo: () => request('/api/remote'),
    phoneDevices: async () => (await request('/api/remote/devices')).devices,
    async sendCertificate(to) {
      await request('/api/remote/certificate', { method: 'POST', body: JSON.stringify({ to }) });
    },
    async renewCertificate() {
      await request('/api/remote/certificate/renew', { method: 'POST' });
    },
    async forgetPasskeys() {
      await request('/api/remote/passkeys', { method: 'DELETE' });
    },
    pushKey: async () => (await request('/api/push')).key,
    async subscribePush(subscription) {
      await request('/api/push', { method: 'PUT', body: JSON.stringify(subscription) });
    },
    async unsubscribePush(endpoint) {
      await request('/api/push', { method: 'DELETE', body: JSON.stringify({ endpoint }) });
    },
    terminals: () => terminals,
    onTerminals(fn) {
      terminalsListeners.add(fn);
      return () => terminalsListeners.delete(fn);
    },
    async startTerminal({ cwd, cols, rows }) {
      return (await request('/api/terminals', { method: 'POST', body: JSON.stringify({ cwd, cols, rows }) })).terminal;
    },
    async endTerminal(id) {
      await request(terminalPath(id), { method: 'DELETE' });
    },
    /** Has `fn` hear terminal `id`'s output: its scrollback first (`replay`), then as it comes; again from the scrollback after a reconnect, or when another window of this page starts watching it. */
    watchTerminal(id, fn) {
      let viewers = terminalViewers.get(id);
      if (!viewers) terminalViewers.set(id, (viewers = new Set()));
      viewers.add(fn);
      watchOn(id);
      return () => {
        viewers.delete(fn);
        if (viewers.size || terminalViewers.get(id) !== viewers) return;
        terminalViewers.delete(id);
        if (streamId) request(`${terminalPath(id)}/watchers/${streamId}`, { method: 'DELETE' }).catch(() => {});
      };
    },
    typeInto(id, data, binary = false) {
      let queue = typing.get(id);
      if (!queue) typing.set(id, (queue = []));
      // The first piece is on its way: what is typed meanwhile joins the next one.
      const last = queue.length > 1 ? queue[queue.length - 1] : undefined;
      if (last && last.binary === binary) last.data += data;
      else queue.push({ data, binary });
      if (queue.length === 1) void sendTyping(id, queue);
    },
    async resizeTerminal(id, cols, rows) {
      await request(`${terminalPath(id)}/size`, { method: 'POST', body: JSON.stringify({ cols, rows }) });
    },
  };
}

/** @type {DaemonClient | null} */
let shared = null;

/** The page's one connection, opened on first use. */
export const getDaemon = () => (shared ??= createDaemonClient());

/**
 * Makes the page's one connection a scoped one (the phone's), its requests through `env` (the
 * phone's lock, src/phone-lock.js): call before anything uses `getDaemon`.
 * @param {Partial<ClientEnv>} env
 */
export function useScopedDaemon(env) {
  if (shared) throw new Error('the page’s daemon connection is already open');
  shared = createDaemonClient(env, { scoped: true });
}
