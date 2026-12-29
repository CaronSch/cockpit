/** Wire contract between the daemon and the browser: session metadata, stream events and HTTP payloads. */
/** @import { GridNode } from '../src/layout/grid-model.js' */
/** @import { Unread } from './unread.js' */
/** @import { Pinned } from './pins.js' */
/** @import { Origins } from './origins.js' */
/** @import { Forks } from './forks.js' */
/** @import { DaemonSettings } from './settings.js' */
/** @import { LoginState } from './setup.js' */
/** @import { Reviews } from '../src/omp/decisions.js' */
/** @import { Aside } from './asides.js' */
/** @import { RecapState, Recaps } from './recaps.js' */
/** @import { Device } from './device-lock.js' */
/** @import { AskState } from './ask.js' */
/** @import { ModelRateBook } from './model-rates.js' */
/** @import { Plan } from './plans.js' */
/** @import { Annotation } from './annotations.js' */
/** @import { TelegramView } from './telegram.js' */
/** @import { MirrorChoices } from './mirror.js' */
/** @import { AllAccountPicks } from './account-picks.js' */
/** @import { Earlier } from '../src/omp/transcript.js' */

/** @typedef {'starting' | 'ready' | 'exited' | 'failed'} SessionStatus */

/** @typedef {'omp' | 'agy'} Harness */

/**
 * @typedef {{
 *   id: string,
 *   cwd: string,
 *   resume: string | null,
 *   fork: string | null,
 *   sessionFile: string | null,
 *   status: SessionStatus,
 *   pid: number | null,
 *   exitCode: number | null,
 *   error: string | null,
 *   startedAt: number,
 *   ompId: string | null,
 *   harness: Harness,
 * }} SessionMeta
 */

/**
 * @typedef {{
 *   file: string,
 *   id: string,
 *   title: string | null,
 *   cwd: string | null,
 *   createdAt: number | null,
 *   modifiedAt: number,
 *   prompts: number,
 *   firstPrompt: string | null,
 *   match?: { snippet: string, terms: string[] },
 * }} PastSession
 */

/**
 * agy conversations carry `entries` and empty `messages`. `earlier`: `messages` are one page (`src/omp/latest.js`), with more before it.
 * @typedef {{
 *   file: string,
 *   id: string,
 *   cwd: string | null,
 *   title: string | null,
 *   model: string | null,
 *   thinkingLevel: string | null,
 *   messages: Record<string, any>[],
 *   archived?: boolean,
 *   harness?: Harness,
 *   entries?: AcpEntry[],
 *   earlier?: Earlier | null,
 * }} Conversation
 */

/**
 * A step a phone was sent only the start of (`src/omp/event-log.js` `briefEvent`): a tool call by its id, or a thought by
 * `<message time>:<place in the message>`; and the whole of it, from GET /api/conversation/step.
 * @typedef {{ call: string } | { thought: string }} StepPart
 * @typedef {{ args: unknown, text: string }} WholeStep
 */

/** @typedef {{ type: 'acp', at: number, dir: 'in' | 'out', message: Record<string, any>, answers?: string }} AcpEntry */

/**
 * @typedef {{
 *   id: string,
 *   agent: string | null,
 *   status: 'running' | 'done' | 'stopped',
 *   startedAt: number | null,
 *   endedAt: number | null,
 *   tools: number,
 *   tokens: number,
 *   running: Array<{ toolCallId: string, toolName: string, intent: string | null, startedAt: number | null }>,
 * }} SubagentState
 */
/** @typedef {{ subagent: SubagentState, root: string, from: number, count: number, conversation: Conversation }} SubagentView */

/**
 * `frame` is after protocol-v2 chunk reassembly; `garbled` is undecodable stdout (truncated to 64 KiB).
 * `earlier` is on the event a page's latest turns start with, when the stream left out what came before (`src/omp/latest.js`).
 * @typedef {(
 *   | { kind: 'session', meta: SessionMeta }
 *   | { kind: 'frame', frame: Record<string, any> }
 *   | { kind: 'sent', command: Record<string, any> }
 *   | { kind: 'stderr', line: string }
 *   | { kind: 'garbled', line: string, error: string }
 *   | { kind: 'acp', dir: 'in' | 'out', message: Record<string, any>, answers?: string }
 *   | { kind: 'acp-history', entries: AcpEntry[] }
 * ) & { seq: number, at: number, session: string, earlier?: Earlier }} SessionEvent
 */

/**
 * @typedef {{ kind: 'hello', bootId: string, seq: number, replay: number, sessions: SessionMeta[], unread: Unread, unreadFrom: Unread, readTo: Unread, pinned: Pinned, forks: Forks, settings: DaemonSettings, bugbot: BugbotWatch[], schedule: ScheduleView, problems: ProblemReport[], telegram: TelegramView | null, mirror: MirrorChoices, accountPicks: AllAccountPicks, login: LoginState | null, ui: string, activity: Record<string, SessionActivity>, remote: RemoteState, update: UpdateState | null, risks: RiskNotice[], improvements: ImprovementsView, terminals: TerminalInfo[], workspaces: Workspace[], origins: Origins, recaps: Recaps, modelRates: ModelRateBook, ask: AskState | null, stream: string }} HelloEvent
 */

/** @typedef {{ working: boolean, asking: boolean, work: number, subagents: Array<{ key: string, label: string, startedAt: number | null }>, name: string | null }} SessionActivity */
/** @typedef {{ kind: 'activity', session: string, activity: SessionActivity | null }} ActivityEvent */

/** `devices` counts the kept passkeys, so a page hears one added or removed. @typedef {{ state: 'off' | 'starting' | 'on' | 'error', error: string | null, devices: number }} RemoteState */
/** @typedef {{ kind: 'remote' } & RemoteState} RemoteEvent */
/**
 * `url` is the listener's origin; `list` the kept devices, told even while the listener is down.
 * @typedef {RemoteState & { url: string | null, login: string | null, fingerprint: string | null, list: Device[] }} RemoteInfo
 */
/** A link with the token and a one-time enrolment ticket, its QR code, and when the ticket runs out (ISO). @typedef {{ link: string, qr: string, until: string }} SignIn */
/** What Add a device shows for the device picked: `signIn` is null while the listener is not up. @typedef {RemoteInfo & { signIn: SignIn | null }} Enrolment */
/** One of the owner's other devices as `tailscale status` lists it; `os` is Tailscale's name for it (iOS, android, macOS, windows, linux…). @typedef {{ address: string, name: string, os: string, online: boolean }} TailnetDevice */

/**
 * @typedef {{ behind: number, blocked: string | null, updating: boolean, error: string | null, busy: boolean, scheduled: boolean }} UpdateState
 */
/** @typedef {{ kind: 'update', update: UpdateState | null }} UpdateEvent */

/** @typedef {{ name: string, line: string, file: string, at: number }} RiskNotice */
/** @typedef {{ kind: 'risks', risks: RiskNotice[] }} RisksEvent */

/**
 * @typedef {{ hints: Array<{ id: string, title: string, goal: string, why: string }>, catalog: Array<{ id: string, title: string, goal: string, setup: string }> }} ImprovementsView
 */
/** @typedef {{ kind: 'improvements' } & ImprovementsView} ImprovementsEvent */

/** @typedef {{ text: string, rev: string }} Scratchpad */
/** `text`: the pad's words without its asset links, cut short, for the Notes picker to match. @typedef {{ id: string, title: string, modifiedAt: number, size: number, text: string }} ScratchpadSummary */
/** @typedef {{ id: string, title: string, modifiedAt: number, match: { snippet: string, terms: string[] } }} FoundNote */
/** @typedef {{ kind: 'scratchpad', id: string } & Scratchpad} ScratchpadEvent */

/** @typedef {{ kind: 'history' }} HistoryEvent */

/** @typedef {{ kind: 'unread', unread: Unread, from: Unread, readTo: Unread }} UnreadEvent */

/** @typedef {{ kind: 'pins', pinned: Pinned }} PinsEvent */
/** @typedef {{ kind: 'workspaces', workspaces: Workspace[] }} WorkspacesEvent */
/** @typedef {{ kind: 'origins', origins: Origins }} OriginsEvent */

/** @typedef {{ kind: 'forks', forks: Forks }} ForksEvent */

/** @typedef {{ kind: 'decisions', ompId: string, reviews: Reviews }} DecisionsEvent */
/** @typedef {{ kind: 'asides', ompId: string, asides: Aside[] }} AsidesEvent */
/** @typedef {{ kind: 'recap', ompId: string, state: RecapState }} RecapEvent */
/** @typedef {{ kind: 'ask', state: AskState | null }} AskEvent */
/** @typedef {{ kind: 'model-rates', rates: ModelRateBook }} ModelRatesEvent */

/** @typedef {{ kind: 'plan', ompId: string, plan: Plan | null }} PlanEvent */

/** @typedef {{ kind: 'annotations', ompId: string, annotations: Annotation[] }} AnnotationsEvent */

/** @typedef {{ kind: 'settings', settings: DaemonSettings }} SettingsEvent */

/** @typedef {{ kind: 'bugbot', watches: BugbotWatch[] }} BugbotEvent */

/** @typedef {{ kind: 'schedule' } & ScheduleView} ScheduleEvent */

/** @typedef {{ kind: 'problems', reports: ProblemReport[] }} ProblemsEvent */
/** @typedef {{ kind: 'telegram' } & TelegramView} TelegramEvent */
/** @typedef {{ kind: 'mirror', mirror: MirrorChoices }} MirrorEvent */
/** @typedef {{ kind: 'account-picks', picks: AllAccountPicks }} AccountPicksEvent */
/** @typedef {{ kind: 'connectors' }} ConnectorsEvent */
/** @typedef {{ kind: 'accounts' }} AccountsEvent */

/** @typedef {{ kind: 'login', login: LoginState | null }} LoginEvent */

/** @typedef {{ id: string, cwd: string }} TerminalInfo */
/** @typedef {{ kind: 'terminals', terminals: TerminalInfo[] }} TerminalsEvent */
/** @typedef {{ cols: number, rows: number, data: string }} ScrollbackPart */
/**
 * @typedef {{ kind: 'terminal', id: string } & ({ replay: ScrollbackPart[] } | { data: string })} TerminalEvent
 */
/** @typedef {{ kind: 'subagent', file: string }} SubagentEvent */
/** Too large for the stream; read via GET /api/events/:seq (`?brief` for a phone; `from=` with `earlier.from`). @typedef {{ kind: 'large', session: string, seq: number, earlier?: Earlier }} LargeEvent */

/** @typedef {HelloEvent | ScratchpadEvent | HistoryEvent | UnreadEvent | PinsEvent | WorkspacesEvent | OriginsEvent | ForksEvent | DecisionsEvent | AsidesEvent | RecapEvent | AskEvent | ModelRatesEvent | PlanEvent | AnnotationsEvent | SettingsEvent | BugbotEvent | ScheduleEvent | ProblemsEvent | TelegramEvent | MirrorEvent | AccountPicksEvent | ConnectorsEvent | AccountsEvent | LoginEvent | ActivityEvent | RemoteEvent | UpdateEvent | RisksEvent | ImprovementsEvent | TerminalsEvent | TerminalEvent | SubagentEvent | LargeEvent | SessionEvent} StreamEvent */

/**
 * @typedef {{ defaultCwd: string, home: string, scratchpadDir: string, version: string, agy: boolean }} DaemonConfig
 */

/**
 * `editable`: read whole and plain UTF-8, so a save changes no byte that was not edited.
 * @typedef {{ path: string, text: string, size: number, truncated: boolean, editable: boolean, modifiedAt: number, rev: string }} TextFile
 */

/** @typedef {{ dir: string, entries: Array<{ name: string, isDir: boolean }>, truncated: boolean }} DirListing */

/** @typedef {{ id: string, name: string, rev: number, tree: GridNode | null }} Workspace */

/**
 * omp's reply to one command; `success: false` is a normal answer, not a transport failure.
 * @typedef {{ type: 'response', command: string, success: boolean, data?: any, error?: string, code?: string, id?: string }} RpcResponse
 */

/**
 * @typedef {'steer' | 'followUp'} PromptBehavior
 * @typedef {{ ok: true } | { ok: false, error: string }} PromptResult
 */

/** @typedef {{ stopped: boolean, restored: string[] }} StopResult */

/** @typedef {{ sessionFile: string | null, session: string | null, cwd: string }} ConversationTarget */

/**
 * @typedef {{ number: number, title: string, state: string, isDraft: boolean, author: string, headRefName: string, url: string, updatedAt: string }} PullSummary
 */
/** @typedef {{ connected: true, pulls: PullSummary[] } | { connected: false, reason: string }} PullList */
/** @typedef {{ repo: string, description: string }} RepoSummary */
/**
 * @typedef {{ connected: true, repo: string, repos: RepoSummary[] } | { connected: false, reason: string }} RepoList
 */
/** @typedef {{ author: string, body: string, createdAt: string, url: string }} PullComment */
/** @typedef {{ id: string, author: string, state: string, body: string, submittedAt: string }} PullReview */
/**
 * `line` null when outdated.
 * @typedef {{ id: number, author: string, body: string, path: string, line: number | null, startLine: number | null, side: 'LEFT' | 'RIGHT', inReplyTo: number | null, createdAt: string, url: string }} ReviewComment
 */
/**
 * @typedef {PullSummary & { repo: string, body: string, baseRefName: string, additions: number, deletions: number, createdAt: string, comments: PullComment[], reviews: PullReview[], reviewComments: ReviewComment[], diff: string, diffTruncated: boolean }} Pull
 */

/**
 * @typedef {{ id: string, repo: string, number: number, url: string, since: string, target: ConversationTarget, status: 'watching' | 'delivered' | 'timed-out' | 'failed', error: string | null, at: number }} BugbotWatch
 */

/**
 * `paused`: imported from a backup; never sent until its user sets a new time.
 * @typedef {{ id: string, target: ConversationTarget, title: string, prompt: string, dueAt: number, createdAt: number, missedAt: number | null, error: string | null, notify: boolean, every: { ms: number, from: number } | null, paused?: boolean }} ScheduledTask
 */

/**
 * @typedef {{ id: string, taskId: string, target: ConversationTarget, title: string, prompt: string, notify: boolean, sentAt: number, endedAt: number | null, answer: string | null, failed: boolean, seen: boolean }} ScheduledRun
 */

/**
 * Runs are read via GET /api/schedule/runs so their text never rides the stream.
 * @typedef {{ tasks: ScheduledTask[], mainChat: string[], runCounts: Record<string, { runs: number, unseen: number }> }} ScheduleView
 */

/** @typedef {{ id: string, ompId: string, text: string, createdAt: number }} ProblemReport */

/** @typedef {'mcp' | 'skill' | 'setting'} ConnectorKind */
/** @typedef {{ on: boolean, by: string, at: number, rule?: true }} ConnectorChoice */
/**
 * @typedef {{
 *   kind: ConnectorKind, name: string, description: string, level: 'project' | 'user' | null, file: string | null,
 *   ompOff: boolean, all: ConnectorChoice | null, here: ConnectorChoice | null, on: boolean,
 *   from: 'omp' | 'project' | 'all' | 'default', uses: number | null, note: string | null,
 * }} ConnectorItem
 */
/**
 * @typedef {{ project: string | null, projects: string[], sessions: number | null, items: ConnectorItem[] }} ConnectorsView
 */
/** @typedef {{ kind: ConnectorKind, name: string, on: boolean | null }} ConnectorChange */
/** @typedef {{ kind: 'mcp' | 'skill', name: string, on: boolean, reason: string }} ConnectorProposal */

export {};
