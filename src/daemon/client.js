/** Browser side of the daemon connection: one event stream per page, shared by every widget. */
import { withoutSpent } from '../omp/event-log.js';
import { setModelRates } from '../omp/spend.js';
import { setPullHosts } from '../github/pr-refs.js';
/** @import { BugbotWatch, Conversation, ConversationTarget, DaemonConfig, DirListing, FoundNote, Harness, HelloEvent, ImprovementsView, LargeEvent, PastSession, ProblemReport, Pull, PullList, Enrolment, RemoteInfo, PromptBehavior, PromptResult, RemoteState, RepoList, RiskNotice, RpcResponse, ScheduledRun, ScheduledTask, ScheduleView, Scratchpad, ScratchpadSummary, SessionActivity, SessionEvent, SessionMeta, StopResult, StreamEvent, SubagentView, TailnetDevice, TerminalEvent, TerminalInfo, TextFile, UpdateState, Workspace } from '../../daemon/wire.js' */
/** @import { DeviceKind } from '../../daemon/device-lock.js' */
/** @import { TelegramView } from '../../daemon/telegram.js' */
/** @import { MirrorChoices, MirrorModel } from '../../daemon/mirror.js' */
/** @import { OrchestratorView } from '../../daemon/orchestrator.js' */
/** @import { OptimizePrompt } from '../../daemon/prompt-optimizer.js' */
/** @import { Leaf, Tree } from '../layout/grid-model.js' */
/** @import { Unread } from '../../daemon/unread.js' */
/** @import { Pinned } from '../../daemon/pins.js' */
/** @import { Subscription } from '../../daemon/push.js' */
/** @import { Origins } from '../../daemon/origins.js' */
/** @import { Forks } from '../../daemon/forks.js' */
/** @import { DaemonSettings } from '../../daemon/settings.js' */
/** @import { Reviews } from '../omp/decisions.js' */
/** @import { Aside } from '../../daemon/asides.js' */
/** @import { RecapState, Recaps } from '../../daemon/recaps.js' */
/** @import { AskState } from '../../daemon/ask.js' */
/** @import { ModelRateBook } from '../../daemon/model-rates.js' */
/** @import { Plan, PlanSummary } from '../../daemon/plans.js' */
/** @import { StatsReport } from '../../daemon/stats.js' */
/** @import { ConnectorChange, ConnectorProposal, ConnectorsView } from '../../daemon/wire.js' */
/** @import { AccountsMode, AccountsView } from '../../daemon/accounts.js' */
/** @import { AccountPicks, AllAccountPicks } from '../../daemon/account-picks.js' */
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
 *   history(query?: string, options?: { archived?: boolean }): Promise<PastSession[]>,
 *   ask(): AskState | null,
 *   onAsk(fn: () => void): () => void,
 *   startAsk(question: string): Promise<AskState>,
 *   dismissAsk(): Promise<void>,
 *   askSeen(): Promise<void>,
 *   suggestReply(prompts: string[], reply: string): Promise<string | null>,
 *   optimizePrompt: OptimizePrompt,
 *   conversation(file: string): Promise<Conversation>,
 *   subagent(file: string, from: number): Promise<SubagentView>,
 *   watchSubagent(file: string, fn: () => void): () => void,
 *   archivePastSession(file: string): Promise<string>,
 *   restorePastSession(file: string): Promise<string>,
 *   scratchpads(): Promise<ScratchpadSummary[]>,
 *   findNotes(query: string): Promise<FoundNote[]>,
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
 *   accountPicks(): AllAccountPicks,
 *   onAccountPicks(fn: () => void): () => void,
 *   pickAccount(ompId: string, provider: string, key: string | null): Promise<void>,
 *   createSession(options: { cwd: string, resume?: string, fork?: string, prompt?: string, workspace?: string | null, harness?: Harness, accounts?: AccountPicks | null }): Promise<SessionMeta>,
 *   seen(session: string): Promise<void>,
 *   end(session: string): Promise<void>,
 *   prompt(session: string, message: string, behavior?: PromptBehavior | null, mirror?: string | false): Promise<PromptResult>,
 *   stop(session: string): Promise<StopResult>,
 *   setOption(session: string, configId: string, value: string): Promise<PromptResult>,
 *   rpc(session: string, command: Record<string, unknown>): Promise<RpcResponse>,
 *   respondUi(session: string, response: Record<string, unknown>): Promise<void>,
 *   listFiles(dir: string): Promise<DirListing>,
 *   textFile(path: string): Promise<TextFile>,
 *   fetchText(url: string): Promise<string>,
 *   fetchBlob(url: string): Promise<Blob>,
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
 *   mirror(): MirrorChoices,
 *   onMirror(fn: () => void): () => void,
 *   setMirror(ompId: string, on: boolean): Promise<void>,
 *   mirrorModels(): Promise<MirrorModel[]>,
 *   orchestrator(): OrchestratorView | null,
 *   onOrchestrator(fn: () => void): () => void,
 *   orchestratorInfo(): Promise<Record<string, any>>,
 *   startOrchestratorWorkflow(body: Record<string, unknown>): Promise<Record<string, any>>,
 *   readOrchestratorWorkflow(runId: string): Promise<Record<string, any>>,
 *   signalOrchestratorWorkflow(runId: string, wait: string, value: Record<string, unknown>): Promise<Record<string, any>>,
 *   cancelOrchestratorWorkflow(runId: string, reason?: string): Promise<Record<string, any>>,
 *   resumeOrchestratorWorkflow(runId: string): Promise<Record<string, any>>,
 *   refreshOrchestratorCampaigns(): Promise<{ campaigns: Array<Record<string, any>> }>,
 *   orchestratorCampaign(id: string, opts?: { diff?: boolean }): Promise<Record<string, any>>,
 *   controlOrchestratorCampaign(id: string, body: { expectedRevision: number, verb: string, addSecs?: number }): Promise<Record<string, any>>,
 *   steerOrchestratorCampaign(id: string, body: { expectedRevision: number, text: string }): Promise<Record<string, any>>,
 *   verifyOrchestratorCampaign(id: string): Promise<Record<string, any>>,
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
 *   enrol(kind: DeviceKind, address: string): Promise<Enrolment>,
 *   removeDevice(id: string): Promise<void>,
 *   tailnetDevices(): Promise<TailnetDevice[]>,
 *   sendCertificate(to: string): Promise<void>,
 *   sendSignIn(to: string): Promise<void>,
 *   renewCertificate(): Promise<void>,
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
 *   terminalCwd(id: string): Promise<string>,
 * }} DaemonClient
 */

/** Injectable for tests. @typedef {{ fetch: (path: string, init?: RequestInit) => Promise<Response>, EventSource: typeof EventSource, setTimeout: typeof setTimeout }} ClientEnv */

/** @param {Partial<ClientEnv>} [env] @param {{ scoped?: boolean }} [options] @returns {DaemonClient} */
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
  let replayedTo = 0;
  let replayLeft = 0;
  let connections = 0;
  /** @type {Set<() => void>} */
  const replayWaiters = new Set();
  function replayDone() {
    const waiting = [...replayWaiters];
    replayWaiters.clear();
    for (const fn of waiting) fn();
  }
  function replayArrived() {
    if (replayLeft > 0 && --replayLeft === 0) replayDone();
  }
  /** @type {Map<string, SessionEvent[]>} */
  const buffers = new Map();
  /** @type {Map<string, SessionMeta>} */
  const metas = new Map();
  /** @type {Map<string, Set<(event: SessionEvent) => void>>} */
  const subscribers = new Map();
  /** @type {Map<string, number>} */
  const cursors = new Map();
  /** @type {EventSource | null} */
  let source = null;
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
  /** @type {readonly Workspace[] | null} */
  let workspaces = null;
  /** @type {Set<() => void>} */
  const workspacesListeners = new Set();
  /** @param {readonly Workspace[]} all */
  const setWorkspaces = (all) => {
    workspaces = all;
    for (const fn of workspacesListeners) fn();
  };
  /** @type {Origins} */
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
  /** @type {Recaps} */
  let recaps = {};
  /** @type {Set<() => void>} */
  const recapsListeners = new Set();
  /** @param {Recaps} next */
  const setRecaps = (next) => {
    recaps = next;
    for (const fn of recapsListeners) fn();
  };
  /** @type {AskState | null} */
  let asked = null;
  /** @type {Set<() => void>} */
  const askListeners = new Set();
  /** @param {AskState | null} next */
  const setAsked = (next) => {
    asked = next;
    for (const fn of askListeners) fn();
  };
  /** @type {Set<() => void>} */
  const ratesListeners = new Set();
  /** @param {ModelRateBook} next */
  const setRates = (next) => {
    setModelRates(next);
    for (const fn of ratesListeners) fn();
  };
  /** @type {DaemonSettings | null} */
  let settings = null;
  /** @type {Set<() => void>} */
  const settingsListeners = new Set();
  /** @param {DaemonSettings} next */
  const setSettings = (next) => {
    settings = next;
    setPullHosts(next.pullHosts ?? []);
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
  /** @type {Set<() => void>} */
  const connectorListeners = new Set();
  /** @type {Set<() => void>} */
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
  /** @type {MirrorChoices} */
  let mirror = {};
  /** @type {Set<() => void>} */
  const mirrorListeners = new Set();
  /** @type {OrchestratorView | null} */
  let orchestrator = null;
  /** @type {Set<() => void>} */
  const orchestratorListeners = new Set();
  /** @param {OrchestratorView | null} next */
  const setOrchestrator = (next) => {
    orchestrator = next;
    for (const fn of orchestratorListeners) fn();
  };
  /** @param {MirrorChoices} next */
  const setMirror = (next) => {
    mirror = next;
    for (const fn of mirrorListeners) fn();
  };
  /** @type {AllAccountPicks} */
  let accountPicks = {};
  /** @type {Set<() => void>} */
  const accountPicksListeners = new Set();
  /** @param {AllAccountPicks} next */
  const setAccountPicks = (next) => {
    accountPicks = next;
    for (const fn of accountPicksListeners) fn();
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
  /** @type {Map<string, Reviews>} */
  const decisions = new Map();
  /** @type {Set<string>} */
  const askingDecisions = new Set();
  /** @type {Set<() => void>} */
  const decisionsListeners = new Set();
  const decisionsChanged = () => {
    for (const fn of decisionsListeners) fn();
  };
  /** @type {Map<string, Aside[]>} */
  const asides = new Map();
  /** @type {Set<string>} */
  const askingAsides = new Set();
  /** @type {Set<() => void>} */
  const asidesListeners = new Set();
  const asidesChanged = () => {
    for (const fn of asidesListeners) fn();
  };
  /** @type {Map<string, Plan | null>} */
  const plans = new Map();
  /** @type {Set<string>} */
  const askingPlans = new Set();
  /** @type {Set<() => void>} */
  const plansListeners = new Set();
  const plansChanged = () => {
    for (const fn of plansListeners) fn();
  };
  /** @type {Map<string, Annotation[]>} */
  const annotations = new Map();
  /** @type {Set<string>} */
  const askingAnnotations = new Set();
  /** @type {Set<() => void>} */
  const annotationsListeners = new Set();
  const annotationsChanged = () => {
    for (const fn of annotationsListeners) fn();
  };
  /** @type {Set<(outdated: boolean) => void>} */
  const uiListeners = new Set();
  /** @type {string | null} */
  let loadedUi = null;
  /** @type {string | null} */
  let servedUi = null;
  /** @type {Promise<DaemonConfig> | null} */
  let config = null;
  /** @type {Map<string, SessionActivity>} */
  let activities = new Map();
  /** @type {Set<() => void>} */
  const activityListeners = new Set();
  const activityChanged = () => {
    for (const fn of activityListeners) fn();
  };
  /** @type {RemoteState | null} */
  let remote = null;
  /** @type {Set<() => void>} */
  const remoteListeners = new Set();
  /** @param {RemoteState} next */
  const setRemote = (next) => {
    remote = next;
    for (const fn of remoteListeners) fn();
  };
  /** @type {UpdateState | null} */
  let update = null;
  /** @type {Set<() => void>} */
  const updateListeners = new Set();
  /** @param {UpdateState | null} next */
  const setUpdate = (next) => {
    update = next;
    for (const fn of updateListeners) fn();
  };
  /** @type {readonly RiskNotice[]} */
  let risks = [];
  /** @type {Set<() => void>} */
  const riskListeners = new Set();
  /** @param {readonly RiskNotice[]} next */
  const setRisks = (next) => {
    risks = next;
    for (const fn of riskListeners) fn();
  };
  /** @type {ImprovementsView} */
  let improvements = { hints: [], catalog: [] };
  /** @type {Set<() => void>} */
  const improvementListeners = new Set();
  /** @param {ImprovementsView} next */
  const setImprovements = (next) => {
    improvements = next;
    for (const fn of improvementListeners) fn();
  };
  /** @type {readonly TerminalInfo[]} */
  let terminals = [];
  /** @type {Set<() => void>} */
  const terminalsListeners = new Set();
  /** @param {readonly TerminalInfo[]} next */
  const setTerminals = (next) => {
    terminals = next;
    for (const fn of terminalsListeners) fn();
  };
  /** @type {string | null} */
  let streamId = null;
  /** @type {Map<string, Set<(event: TerminalEvent) => void>>} */
  const terminalViewers = new Map();
  /** @type {Map<string, Array<{ data: string, binary: boolean }>>} */
  const typing = new Map();
  const terminalPath = (/** @type {string} */ id) => `/api/terminals/${encodeURIComponent(id)}`;
  /** @type {Map<string, Set<() => void>>} */
  const subagentViewers = new Map();
  const subagentWatchers = (/** @type {string} */ file) => `/api/subagent/watchers/${streamId}?file=${encodeURIComponent(file)}`;
  /** @param {string} file */
  function watchSubagentOn(file) {
    if (streamId) request(subagentWatchers(file), { method: 'PUT' }).catch(() => {});
  }
  /** @param {string} id */
  function watchOn(id) {
    if (streamId) request(`${terminalPath(id)}/watchers/${streamId}`, { method: 'PUT' }).catch(() => {});
  }
  /** @param {string} id @param {Array<{ data: string, binary: boolean }>} queue */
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
      for (const id of cursors.keys()) cursors.set(id, 0);
      for (const fn of resetListeners) fn();
    }
    bootId = hello.bootId;
    replayedTo = hello.seq;
    replayLeft = hello.replay > 0 ? hello.replay : 0;
    if (replayLeft === 0) replayDone();
    for (const meta of hello.sessions) metas.set(meta.id, meta);
    noteUi(hello.ui);
    streamId = hello.stream;
    setTerminals(hello.terminals);
    setStatus('open');
    sessionsChanged();
    setUnread(hello.unread, hello.unreadFrom ?? hello.unread);
    setPins(hello.pinned);
    if (hello.workspaces) setWorkspaces(hello.workspaces);
    setOrigins(hello.origins ?? {});
    setForks(hello.forks);
    setRecaps(hello.recaps ?? {});
    setAsked(hello.ask ?? null);
    setRates(hello.modelRates ?? {});
    setSettings(hello.settings);
    setWatches(hello.bugbot);
    setScheduled(hello.schedule);
    setProblems(hello.problems);
    setTelegram(hello.telegram);
    setMirror(hello.mirror);
    setOrchestrator(hello.orchestrator ?? null);
    setAccountPicks(hello.accountPicks ?? {});
    setLogin(hello.login);
    activities = new Map(Object.entries(hello.activity));
    activityChanged();
    setRemote(hello.remote);
    setUpdate(hello.update ?? null);
    setRisks(hello.risks ?? []);
    setImprovements(hello.improvements ?? { hints: [], catalog: [] });
    decisions.clear();
    decisionsChanged();
    asides.clear();
    asidesChanged();
    plans.clear();
    plansChanged();
    annotations.clear();
    annotationsChanged();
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
    if (event.kind === 'ask') return setAsked(event.state);
    if (event.kind === 'model-rates') return setRates(event.rates);
    if (event.kind === 'settings') return setSettings(event.settings);
    if (event.kind === 'bugbot') return setWatches(event.watches);
    if (event.kind === 'schedule') return setScheduled({ tasks: event.tasks, mainChat: event.mainChat, runCounts: event.runCounts });
    if (event.kind === 'problems') return setProblems(event.reports);
    if (event.kind === 'telegram') {
      const { kind, ...view } = event;
      return setTelegram(view);
    }
    if (event.kind === 'mirror') return setMirror(event.mirror);
    if (event.kind === 'account-picks') return setAccountPicks(event.picks);
    if (event.kind === 'connectors') return connectorListeners.forEach((fn) => fn());
    if (event.kind === 'accounts') return accountListeners.forEach((fn) => fn());
    if (event.kind === 'login') return setLogin(event.login);
    if (event.kind === 'remote') return setRemote({ state: event.state, error: event.error, devices: event.devices });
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
    if (event.kind === 'orchestrator') return setOrchestrator(event.orchestrator);
    if (event.kind === 'large' || behind.has(event.session)) return hold(event);
    replayArrived();
    deliver(event);
  }

  /** @type {Map<string, Promise<void>>} */
  const behind = new Map();

  /** @param {LargeEvent | SessionEvent} event */
  function hold(event) {
    const { session } = event;
    const boot = bootId;
    const connection = connections;
    /** @type {Promise<SessionEvent | null>} */
    const read = event.kind === 'large' ? request(`/api/events/${event.seq}`).catch(() => null) : Promise.resolve(event);
    const done = (behind.get(session) ?? Promise.resolve()).then(async () => {
      const got = await read;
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
    if (cursor !== undefined) {
      if (event.seq <= cursor) return;
      cursors.set(event.session, event.seq);
    }
    if (event.kind === 'session') {
      metas.set(event.session, event.meta);
      sessionsChanged();
    }
    if (scoped && cursor === undefined) return;
    let buffer = buffers.get(event.session);
    if (!buffer) buffers.set(event.session, (buffer = []));
    buffer.push(event);
    buffers.set(event.session, withoutSpent(buffer, event));
    for (const fn of subscribers.get(event.session) ?? []) fn(event);
  }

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
        setStatus('down');
      }
    };
  }

  /** @param {string} session */
  function addFollowed(session) {
    if (cursors.has(session)) return;
    cursors.set(session, 0);
    if (reopening) return;
    reopening = true;
    queueMicrotask(() => {
      reopening = false;
      if (!source) return;
      source.close();
      open();
    });
  }

  async function connect() {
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

  /** @param {Response} res @returns {Promise<any>} */
  const readJson = (res) => res.json().catch(() => null);

  /** @param {Response} res @param {any} body */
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

  /** @param {string} path @param {Blob} file @param {string} name @returns {Promise<string>} */
  async function upload(path, file, name) {
    const res = await doFetch(path, {
      method: 'POST',
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(name) },
      body: file,
    });
    return check(res, await readJson(res)).path;
  }

  /**
   * @param {string} path
   * @param {unknown} payload
   * @param {boolean} keepalive
   * @returns {Promise<{ answer: any } | { conflict: any }>}
   */
  async function save(path, payload, keepalive) {
    const body = JSON.stringify(payload);
    const res = await doFetch(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body,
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

  /** @param {string} session @param {string} id @returns {Promise<RpcResponse>} */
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
      if (done) stop();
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
    unreadSince: (ompId) => (ompId !== null && Object.hasOwn(unread, ompId) ? unread[ompId] : null),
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
    isPinned: (ompId) => ompId !== null && pinned.has(ompId),
    onPins(fn) {
      pinsListeners.add(fn);
      return () => pinsListeners.delete(fn);
    },
    async pin(ompId, on) {
      await request(`/api/pins/${encodeURIComponent(ompId)}`, { method: on ? 'PUT' : 'DELETE' });
    },
    forks: () => forks,
    onForks(fn) {
      forksListeners.add(fn);
      return () => forksListeners.delete(fn);
    },
    recap: (ompId) => (ompId !== null && Object.hasOwn(recaps, ompId) ? recaps[ompId] : null),
    onRecaps(fn) {
      recapsListeners.add(fn);
      return () => recapsListeners.delete(fn);
    },
    async requestRecap(ompId, file) {
      await request(`/api/recaps/${encodeURIComponent(ompId)}`, { method: 'POST', body: JSON.stringify({ file }) });
    },
    onModelRates(fn) {
      ratesListeners.add(fn);
      return () => ratesListeners.delete(fn);
    },
    decisions(ompId) {
      if (ompId === null) return null;
      const known = decisions.get(ompId);
      if (known || askingDecisions.has(ompId) || status !== 'open') return known ?? null;
      askingDecisions.add(ompId);
      request(`/api/decisions/${encodeURIComponent(ompId)}`)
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
    asides(ompId) {
      if (ompId === null) return null;
      const known = asides.get(ompId);
      if (known || askingAsides.has(ompId) || status !== 'open') return known ?? null;
      askingAsides.add(ompId);
      request(`/api/asides/${encodeURIComponent(ompId)}`)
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
    plan(ompId) {
      if (ompId === null) return null;
      if (plans.has(ompId)) return plans.get(ompId);
      if (askingPlans.has(ompId) || status !== 'open') return undefined;
      askingPlans.add(ompId);
      request(`/api/plans/${encodeURIComponent(ompId)}`)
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
    annotations(ompId) {
      if (ompId === null) return null;
      const known = annotations.get(ompId);
      if (known || askingAnnotations.has(ompId) || status !== 'open') return known ?? null;
      askingAnnotations.add(ompId);
      request(annotationsPath(ompId))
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
    ask: () => asked,
    onAsk(fn) {
      askListeners.add(fn);
      return () => askListeners.delete(fn);
    },
    startAsk: (question) => request('/api/ask', { method: 'POST', body: JSON.stringify({ question }) }),
    async dismissAsk() {
      await request('/api/ask', { method: 'DELETE' });
    },
    async askSeen() {
      await request('/api/ask/seen', { method: 'POST' });
    },
    async suggestReply(prompts, reply) {
      const body = await request('/api/reply-suggestion', { method: 'POST', body: JSON.stringify({ prompts, reply }) });
      return body.text;
    },
    async optimizePrompt(text, signal, tried) {
      const res = await doFetch('/api/optimize-prompt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal });
      if (!res.ok || !res.body) return check(res, await readJson(res));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) throw new Error('the daemon stopped before Optimize finished');
        const lines = (rest + value).split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) {
          const said = JSON.parse(line);
          if (typeof said.candidate === 'string') tried(said.candidate);
          else if (said.result) return said.result;
          else throw new Error(said.error ?? 'the daemon answered Optimize with nothing readable');
        }
      }
    },
    conversation: (file) => request(`/api/conversation?file=${encodeURIComponent(file)}`),
    subagent: (file, from) => request(`/api/subagent?file=${encodeURIComponent(file)}&from=${from}`),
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
    async findNotes(query) {
      return (await request(`/api/scratchpads?q=${encodeURIComponent(query)}`)).pads;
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
    uiVersion: () => loadedUi,
    onUiChange(fn) {
      uiListeners.add(fn);
      return () => uiListeners.delete(fn);
    },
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
    async dismissRisks() {
      await request('/api/risks/dismissed', { method: 'POST' });
    },
    improvements: () => improvements,
    onImprovements(fn) {
      improvementListeners.add(fn);
      return () => improvementListeners.delete(fn);
    },
    async answerImprovement(id, action) {
      await request(`/api/improvements/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action }) });
    },
    async checkUpdate() {
      const body = await request('/api/update').catch(() => null);
      if (body && 'update' in body) setUpdate(body.update);
    },
    async applyUpdate() {
      await request('/api/update', { method: 'POST' });
    },
    /** @param {boolean} on */
    async scheduleUpdate(on) {
      const body = await request('/api/update/scheduled', { method: on ? 'PUT' : 'DELETE' });
      if (body && 'update' in body) setUpdate(body.update);
    },
    config() {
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
    accountPicks: () => accountPicks,
    onAccountPicks(fn) {
      accountPicksListeners.add(fn);
      return () => accountPicksListeners.delete(fn);
    },
    async pickAccount(ompId, provider, key) {
      await request(`/api/account-picks/${encodeURIComponent(ompId)}`, { method: 'PUT', body: JSON.stringify({ provider, key }) });
    },
    async createSession({ cwd, resume, fork, prompt, workspace, harness, accounts }) {
      const body = await request('/api/sessions', { method: 'POST', body: JSON.stringify({ cwd, resume, fork, prompt, workspace, harness, accounts }) });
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
    prompt: (session, message, behavior = null, mirror) => request(`${sessionPath(session)}/prompt`, { method: 'POST', body: JSON.stringify({ message, behavior, mirror }) }),
    stop: (session) => request(`${sessionPath(session)}/stop`, { method: 'POST' }),
    setOption: (session, configId, value) => request(`${sessionPath(session)}/option`, { method: 'POST', body: JSON.stringify({ configId, value }) }),
    async rpc(session, command) {
      const { id } = await request(`${sessionPath(session)}/rpc`, { method: 'POST', body: JSON.stringify(command) });
      return streamedResponse(session, id);
    },
    async respondUi(session, response) {
      await request(`${sessionPath(session)}/ui`, { method: 'POST', body: JSON.stringify(response) });
    },
    listFiles: (dir) => request(`/api/files?dir=${encodeURIComponent(dir)}`),
    textFile: (path) => request(`/api/text?path=${encodeURIComponent(path)}`),
    async fetchText(url) {
      const res = await doFetch(url);
      if (!res.ok) throw new DaemonError(res.status, `the daemon answered ${res.status}`);
      return res.text();
    },
    async fetchBlob(url) {
      const res = await doFetch(url);
      if (!res.ok) throw new DaemonError(res.status, `the daemon answered ${res.status}`);
      return res.blob();
    },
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
    mirror: () => mirror,
    onMirror(fn) {
      mirrorListeners.add(fn);
      return () => mirrorListeners.delete(fn);
    },
    async setMirror(ompId, on) {
      await request(`/api/mirror/${encodeURIComponent(ompId)}`, { method: 'PUT', body: JSON.stringify({ on }) });
    },
    mirrorModels: async () => (await request('/api/mirror/models')).models,
    orchestrator: () => orchestrator,
    onOrchestrator(fn) {
      orchestratorListeners.add(fn);
      return () => orchestratorListeners.delete(fn);
    },
    orchestratorInfo: () => request('/api/orchestrator/info'),
    startOrchestratorWorkflow: (body) => request('/api/orchestrator/workflows', { method: 'POST', body: JSON.stringify(body) }),
    readOrchestratorWorkflow: (runId) => request(`/api/orchestrator/workflows/${encodeURIComponent(runId)}`),
    signalOrchestratorWorkflow: (runId, wait, value) =>
      request(`/api/orchestrator/workflows/${encodeURIComponent(runId)}/signal`, { method: 'POST', body: JSON.stringify({ wait, value }) }),
    cancelOrchestratorWorkflow: (runId, reason) =>
      request(`/api/orchestrator/workflows/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
    resumeOrchestratorWorkflow: (runId) => request(`/api/orchestrator/workflows/${encodeURIComponent(runId)}/resume`, { method: 'POST' }),
    refreshOrchestratorCampaigns: () => request('/api/orchestrator/campaigns'),
    orchestratorCampaign(id, opts) {
      const suffix = opts?.diff ? '?diff=1' : '';
      return request(`/api/orchestrator/campaigns/${encodeURIComponent(id)}${suffix}`);
    },
    controlOrchestratorCampaign: (id, body) => request(`/api/orchestrator/campaigns/${encodeURIComponent(id)}/control`, { method: 'POST', body: JSON.stringify(body) }),
    steerOrchestratorCampaign: (id, body) => request(`/api/orchestrator/campaigns/${encodeURIComponent(id)}/steer`, { method: 'POST', body: JSON.stringify(body) }),
    verifyOrchestratorCampaign: (id) => request(`/api/orchestrator/campaigns/${encodeURIComponent(id)}/verify`),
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
    async startLogin(provider) {
      await request('/api/setup/login', { method: 'POST', body: JSON.stringify(provider ? { provider } : {}) });
    },
    async answerLogin(line) {
      await request('/api/setup/login/input', { method: 'POST', body: JSON.stringify({ line }) });
    },
    async cancelLogin() {
      await request('/api/setup/login', { method: 'DELETE' });
    },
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
    remoteInfo: () => request('/api/remote'),
    enrol: (kind, address) => request('/api/remote/enrol', { method: 'POST', body: JSON.stringify({ kind, address }) }),
    async removeDevice(id) {
      await request(`/api/remote/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    tailnetDevices: async () => (await request('/api/remote/tailnet')).devices,
    async sendCertificate(to) {
      await request('/api/remote/certificate', { method: 'POST', body: JSON.stringify({ to }) });
    },
    async sendSignIn(to) {
      await request('/api/remote/sign-in', { method: 'POST', body: JSON.stringify({ to }) });
    },
    async renewCertificate() {
      await request('/api/remote/certificate/renew', { method: 'POST' });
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
      const last = queue.length > 1 ? queue[queue.length - 1] : undefined;
      if (last && last.binary === binary) last.data += data;
      else queue.push({ data, binary });
      if (queue.length === 1) void sendTyping(id, queue);
    },
    async resizeTerminal(id, cols, rows) {
      await request(`${terminalPath(id)}/size`, { method: 'POST', body: JSON.stringify({ cols, rows }) });
    },
    async terminalCwd(id) {
      return (await request(`${terminalPath(id)}/cwd`)).cwd;
    },
  };
}

/** @type {DaemonClient | null} */
let shared = null;

export const getDaemon = () => (shared ??= createDaemonClient());

/** A page that must unlock first opens its connection with the locked `fetch`; the phone's follows only what it shows. @param {Partial<ClientEnv>} env @param {{ scoped?: boolean }} [options] */
export function useDaemon(env, options) {
  if (shared) throw new Error('the page’s daemon connection is already open');
  shared = createDaemonClient(env, options);
}
