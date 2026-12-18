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
/** @import { AskState } from './ask.js' */
/** @import { ModelRateBook } from './model-rates.js' */
/** @import { Plan } from './plans.js' */
/** @import { Annotation } from './annotations.js' */
/** @import { TelegramView } from './telegram.js' */
/** @import { AcpProfileHint, Capability } from '../src/acp/profile.js' */
/** @import { HarnessInfo } from './harnesses.js' */
/** @import { MirrorChoices } from './mirror.js' */
/** @import { AgentsView } from './agents-store.js' */

/** @typedef {'starting' | 'ready' | 'exited' | 'failed'} SessionStatus */

/** The harness profile running a conversation (`omp`, `agy`, or a user ACP profile id). @typedef {string} Harness */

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
 *   capabilities: readonly Capability[],
 *   acp?: AcpProfileHint,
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
 * ACP conversations carry `entries` and empty `messages`; `unsupportedVersion` flags unknown formats.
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
 *   capabilities?: readonly Capability[],
 *   acp?: AcpProfileHint,
 *   entries?: AcpJournalEntry[],
 *   unsupportedVersion?: number,
 * }} Conversation
 */

/** @typedef {{ type: 'acp', at: number, dir: 'in' | 'out', message: Record<string, any>, answers?: string, more?: true, step?: string }} AcpEntry */

/** One block of a reply step as the daemon journals it whole: its text, or its thinking. @typedef {{ kind: 'text', text: string } | { kind: 'thinking', text: string, redacted: boolean }} StepBlock */

/**
 * One event emitted by the daemon itself in a conversation: an assembled reply step (`step`),
 * live queue state (`queue`), a mode change (`mode`), a permission answer (`permission`), an
 * escalated approval (`escalation`), a worker's recorded disposition (`disposition`), a lead
 * unfolding a folded turn (`show`), a local shell line (`shell`), or a daemon notice (`notice`).
 * @typedef {(
 *   | { event: 'step', step: string, messageId: string | null, blocks: StepBlock[] }
 *   | { event: 'queue', queue: Array<{ id: string, from: string, text: string }> }
 *   | { event: 'mode', modeId: string, userSet: boolean }
 *   | { event: 'permission', requestId: string, by: 'user' | 'agent', agentId?: string, agentTitle?: string | null, option: string }
 *   | { event: 'escalation', requestId: string, question: string, reason: string }
 *   | { event: 'disposition', envelopeId: string, you: 'notify' | 'quiet', lead: 'shown' | 'folded', line: string | null }
 *   | { event: 'show', line: string }
 *   | { event: 'shell', id: string, command: string, exclude: boolean, status: 'running' | 'ok' | 'error' | 'cancelled', output?: string, exitCode?: number | null, truncated?: boolean, error?: string | null }
 *   | { event: 'ask', id: string, questions: Array<{ id: string, question: string, multi?: boolean, options: Array<{ label: string }> }> }
 *   | { event: 'ask-answered', id: string, answers?: Array<{ id: string, selectedOptions: string[], customInput?: string }>, cancelled?: boolean }
 *   | { event: 'notice', level: 'info' | 'warning' | 'error' | 'muted', text: string }
 * )} CockpitEventBody
 */

/** A `cockpit` event as an ACP journal keeps it in order with `acp` entries. @typedef {({ type: 'cockpit', at: number } & CockpitEventBody)} CockpitEntry */

/** One entry in an ACP journal (known `acp` / `cockpit`, or an unknown record shown as unrecognised). @typedef {AcpEntry | CockpitEntry | ({ type: string, at?: number } & Record<string, any>)} AcpJournalEntry */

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
 * @typedef {(
 *   | { kind: 'session', meta: SessionMeta }
 *   | { kind: 'frame', frame: Record<string, any> }
 *   | { kind: 'sent', command: Record<string, any> }
 *   | { kind: 'stderr', line: string }
 *   | { kind: 'garbled', line: string, error: string }
 *   | { kind: 'acp', dir: 'in' | 'out', message: Record<string, any>, answers?: string, more?: true, step?: string }
 *   | { kind: 'acp-history', entries: AcpJournalEntry[] }
 *   | ({ kind: 'cockpit' } & CockpitEventBody)
 * ) & { seq: number, at: number, session: string }} SessionEvent
 */

/**
 * @typedef {{ kind: 'hello', bootId: string, seq: number, replay: number, sessions: SessionMeta[], unread: Unread, unreadFrom: Unread, pinned: Pinned, forks: Forks, agents: AgentsView, settings: DaemonSettings, harnesses: HarnessInfo[], bugbot: BugbotWatch[], schedule: ScheduleView, problems: ProblemReport[], telegram: TelegramView | null, mirror: MirrorChoices, login: LoginState | null, ui: string, activity: Record<string, SessionActivity>, remote: RemoteState, update: UpdateState | null, risks: RiskNotice[], improvements: ImprovementsView, terminals: TerminalInfo[], workspaces: Workspace[], origins: Origins, recaps: Recaps, modelRates: ModelRateBook, ask: AskState | null, stream: string }} HelloEvent
 */

/** @typedef {{ working: boolean, asking: boolean, work: number, subagents: Array<{ key: string, label: string, startedAt: number | null }>, name: string | null }} SessionActivity */
/** @typedef {{ kind: 'activity', session: string, activity: SessionActivity | null }} ActivityEvent */

/** @typedef {{ state: 'off' | 'starting' | 'on' | 'error', error: string | null }} RemoteState */
/** @typedef {{ kind: 'remote' } & RemoteState} RemoteEvent */
/**
 * @typedef {RemoteState & { url: string | null, login: string | null, qr: string | null, fingerprint: string | null, passkeys: number }} RemoteInfo
 */
/** @typedef {{ address: string, name: string, online: boolean }} TaildropDevice */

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

/** @typedef {{ kind: 'unread', unread: Unread, from: Unread }} UnreadEvent */

/** @typedef {{ kind: 'pins', pinned: Pinned }} PinsEvent */
/** @typedef {{ kind: 'workspaces', workspaces: Workspace[] }} WorkspacesEvent */
/** @typedef {{ kind: 'origins', origins: Origins }} OriginsEvent */

/** @typedef {{ kind: 'forks', forks: Forks }} ForksEvent */
/** @typedef {{ kind: 'agents', agents: AgentsView }} AgentsEvent */

/** @typedef {{ kind: 'decisions', ompId: string, reviews: Reviews }} DecisionsEvent */
/** @typedef {{ kind: 'asides', ompId: string, asides: Aside[] }} AsidesEvent */
/** @typedef {{ kind: 'recap', ompId: string, state: RecapState }} RecapEvent */
/** @typedef {{ kind: 'ask', state: AskState | null }} AskEvent */
/** @typedef {{ kind: 'model-rates', rates: ModelRateBook }} ModelRatesEvent */

/** @typedef {{ kind: 'plan', ompId: string, plan: Plan | null }} PlanEvent */

/** @typedef {{ kind: 'annotations', ompId: string, annotations: Annotation[] }} AnnotationsEvent */

/** @typedef {{ kind: 'settings', settings: DaemonSettings }} SettingsEvent */
/** @typedef {{ kind: 'harnesses', harnesses: HarnessInfo[] }} HarnessesEvent */

/** @typedef {{ kind: 'bugbot', watches: BugbotWatch[] }} BugbotEvent */

/** @typedef {{ kind: 'schedule' } & ScheduleView} ScheduleEvent */

/** @typedef {{ kind: 'problems', reports: ProblemReport[] }} ProblemsEvent */
/** @typedef {{ kind: 'telegram' } & TelegramView} TelegramEvent */
/** @typedef {{ kind: 'mirror', mirror: MirrorChoices }} MirrorEvent */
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
/** Too large for the stream; read via GET /api/events/:seq. @typedef {{ kind: 'large', session: string, seq: number }} LargeEvent */

/** @typedef {HelloEvent | ScratchpadEvent | HistoryEvent | UnreadEvent | PinsEvent | WorkspacesEvent | OriginsEvent | ForksEvent | AgentsEvent | DecisionsEvent | AsidesEvent | RecapEvent | AskEvent | ModelRatesEvent | PlanEvent | AnnotationsEvent | SettingsEvent | HarnessesEvent | BugbotEvent | ScheduleEvent | ProblemsEvent | TelegramEvent | MirrorEvent | ConnectorsEvent | AccountsEvent | LoginEvent | ActivityEvent | RemoteEvent | UpdateEvent | RisksEvent | ImprovementsEvent | TerminalsEvent | TerminalEvent | SubagentEvent | LargeEvent | SessionEvent} StreamEvent */

/**
 * @typedef {{ defaultCwd: string, home: string, scratchpadDir: string, idleCompactAfterMs: number, version: string }} DaemonConfig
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
