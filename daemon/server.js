/**
 * HTTP face of the daemon: the workbench's static files, the JSON API and the event stream
 * (routes in `wire.js`), on each listener: loopback (127.0.0.1 and ::1), and the remote one Phone
 * access opens on the tailnet (remote.js), whose whois gate runs before anything else and which
 * serves only the phone's page and the routes it uses (`PHONE_ROUTES`); then the guard of the
 * listener's names (guard.js) on all of them.
 */
import { homedir } from 'node:os';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { LOOPBACK_HOSTS, TOKEN_COOKIE, checkApiRequest, isAllowedHost, tokensMatch } from './guard.js';
import { JournalRefused, readConversation } from './history.js';
import { READ_COMMANDS, SessionNotRunning } from './omp-session.js';
import { OMP_ID } from './unread.js';
import { isSettingsPatch } from './settings.js';
import { HarnessRefused } from './harnesses.js';
import { OMP_CAPABILITIES } from '../src/acp/profile.js';
import { TextFileRefused, listDirectory, readTextFile, resolvePath, writeTextFile } from './files.js';
import { findWikiTarget } from './vaults.js';
import { DeliveryRefused } from './deliver.js';
import { ScheduleRefused } from './schedule.js';
import { ProblemRefused } from './problems.js';
import { TelegramRefused } from './telegram.js';
import { AnnotationRefused } from './annotations.js';
import { GithubError } from './github.js';
import { LoginRefused } from './setup.js';
import { AccountsRefused } from './accounts.js';
import { RemoteRefused } from './remote.js';
import { UNLOCK_COOKIE } from './phone-lock.js';
import { isSubscription } from './push.js';
import { TerminalRefused } from './terminals.js';
import { createSubagents } from './subagents.js';
import { UpdateRefused } from './updates.js';
import { BackupRefused } from './backup-files.js';
import { commandKind, promptKind } from './stats.js';
import { REPO } from '../src/github/pr-refs.js';
import { IMAGE_TYPES } from '../src/scratchpad/blocks.js';
import { PAD_ID } from '../src/scratchpad/blocks.js';
import { WORKSPACE_ID, workspaceName } from '../src/workspace/model.js';
import { isValidTree, listLeaves } from '../src/layout/grid-model.js';
import { CONTENT_TYPES, PAGE_FILES, STATIC_DIRS, VENDOR_FILES, createUiVersion } from './ui-files.js';
/** @import { BunRequest, Server } from 'bun' */
/** @import { BugbotWatch, ConversationTarget, DaemonConfig, LargeEvent, PastSession, ProblemReport, ImprovementsView, RemoteState, RiskNotice, ScheduleView, Scratchpad, SessionActivity, SessionEvent, SubagentEvent, TerminalEvent, TerminalInfo, UpdateState } from './wire.js' */
/** @import { Hub } from './hub.js' */
/** @import { RemoteAccess } from './remote.js' */
/** @import { PhoneLock } from './phone-lock.js' */
/** @import { PushStore } from './push.js' */
/** @import { Updates } from './updates.js' */
/** @import { Risks } from './risks.js' */
/** @import { Improvements } from './improvements.js' */
/** @typedef {ReturnType<typeof import('./history.js').createHistory>} History */
/** Asks an agent a question about the conversations (ask.js `askAgent`). @typedef {(question: string) => Promise<{ answer: string, sessions: PastSession[] }>} Ask */
/** Suggests the message the user may send next (reply-suggestion.js `suggestReply`). @typedef {(prompts: string[], reply: string) => Promise<string | null>} SuggestReply */
/** @typedef {ReturnType<typeof import('./scratchpad.js').createScratchpads>} Scratchpads */
/** @typedef {ReturnType<typeof import('./attachments.js').createAttachments>} Attachments */
/** @import { Workspaces } from './workspace.js' */
/** @import { Workspace } from './wire.js' */
/** @import { Leaf } from '../src/layout/grid-model.js' */
/** @import { UnreadStore } from './unread.js' */
/** @import { Pinned, PinsStore } from './pins.js' */
/** @import { Origins, OriginsStore } from './origins.js' */
/** @import { Forker, Forks, ForksStore } from './forks.js' */
/** @import { DaemonSettings, SettingsStore } from './settings.js' */
/** @import { HarnessInfo, Harnesses } from './harnesses.js' */
/** @import { Github } from './github.js' */
/** @import { Delivery } from './deliver.js' */
/** @import { BugbotStore } from './bugbot.js' */
/** @import { Schedule } from './schedule.js' */
/** @import { Problems } from './problems.js' */
/** @import { Telegram, TelegramView } from './telegram.js' */
/** @import { DecisionReviews } from './decisions.js' */
/** @import { Plan, Plans } from './plans.js' */
/** @import { Annotation, Annotations } from './annotations.js' */
/** @import { Aside, Asides } from './asides.js' */
/** @import { RecapState, RecapsStore } from './recaps.js' */
/** @import { ModelRateBook, ModelRates } from './model-rates.js' */
/** @import { LoginState, Setup } from './setup.js' */
/** @import { Terminals } from './terminals.js' */
/** @import { Stats } from './stats.js' */
/** @import { Connectors } from './connectors.js' */
/** @import { Accounts } from './accounts.js' */
/** @import { ConnectorChange } from './wire.js' */
/** @import { Reviews } from '../src/omp/decisions.js' */
/** @typedef {(req: BunRequest, server: Server<undefined>) => Response | Promise<Response>} Handler */
/**
 * Where the daemon listens and for whom: `hosts` are the names it answers to (with the port it
 * is bound to, see guard.js); `admit`, when set, decides first whether the peer may be served at
 * all (remote.js's whois gate); `remote` is the tailnet listener, which serves the phone's page
 * (`/` sends it there) and the routes it uses only (`PHONE_ROUTES`); `tls`, when set, is the certificate (PEM) and
 * key it serves HTTPS with, and its sign-in cookie is then `Secure`.
 * @typedef {{ hostname: string, port: number, hosts: readonly string[], admit: ((req: Request, server: Server<undefined>) => Promise<boolean>) | null, remote: boolean, tls: { cert: string, key: string } | null }} Listener
 */
/**
 * What a route needs on the phone listener (`api`, phone-lock.js): an unlocked page and a passkey
 * for a write, an unlocked page only, or nothing.
 * @typedef {'unlocked' | 'view' | 'open'} PhoneNeeds
 */

/** Bun refuses (413) any request body larger than this; uploads are the largest. */
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const HEARTBEAT_MS = 15_000;
/**
 * A session event this large or larger (its JSON, in characters) goes on the stream as a stub
 * (`large`), its whole read from GET /api/events/:seq: a long conversation's history is tens of
 * megabytes, and written on a stream that stays open, the browser was measured getting the end
 * of it only with the stream's next writes (its heartbeats), 30 s later.
 */
const STREAM_EVENT_MAX_CHARS = 64 * 1024;
/** The phone has no welcome card to offer improvements on, nor the route that answers them. @type {ImprovementsView} */
const NO_IMPROVEMENTS = Object.freeze({ hints: [], catalog: [] });
/** JSON answers this large or larger are gzipped for a client that accepts it. */
const GZIP_FROM_BYTES = 64 * 1024;
/** How much of a body is handed to the compressor at a time, so a large one never holds up the daemon. */
const GZIP_CHUNK_BYTES = 64 * 1024;
const COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
const BASE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  // No other site may load what the daemon serves, even as an image or a script: a page could
  // tell Cockpit runs, or more.
  'cross-origin-resource-policy': 'same-origin',
};
/**
 * Uploaded files are served from the workbench's own origin, so they must never run: no
 * sniffing, a sandbox for anything opened as a page, and only raster images shown inline.
 * Their names are unique, so they can be cached for good.
 */
const ASSET_HEADERS = {
  ...BASE_HEADERS,
  'cache-control': 'private, max-age=31536000, immutable',
  'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; frame-ancestors 'none'",
};

/** What a reply may show from this machine: images, and the data files a chart reads. */
const LOCAL_FILE_TYPES = /** @type {Record<string, string>} */ ({
  ...IMAGE_TYPES,
  '.json': 'application/json',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
});

/** A file an agent's reply showed: never run as a page, and read fresh (it may be redrawn). */
const FILE_HEADERS = { ...BASE_HEADERS, 'content-security-policy': ASSET_HEADERS['content-security-policy'] };

/** A page's inline scripts (its import map): the body of each `<script>` without a `src`. */
const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;

/**
 * What a page (`PAGE_FILES`) may load, and nothing else: its own scripts and the vendor files,
 * Vega's compiled expressions (`'unsafe-eval'`: Vega compiles them with `Function`), its inline
 * scripts by their hashes, taken from the page as served so an edit to its import map is allowed
 * with it; its own styles and inline ones (Mermaid's, xterm's) and Google's fonts; images from the
 * daemon or made in the page; the daemon alone to talk to. Nothing a reply, a chart or a diagram
 * names can be fetched from anywhere else.
 * @param {string} html the page as served
 */
function pagePolicy(html) {
  const inline = [...html.matchAll(INLINE_SCRIPT)].map(([, body]) => `'sha256-${new Bun.CryptoHasher('sha256').update(body).digest('base64')}'`);
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-eval' ${inline.join(' ')}`.trimEnd(),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** The one service worker the daemon serves (the phone app's, app/sw.js). */
const PHONE_WORKER = '/app/sw.js';
/**
 * Answered for any other service worker script the browser asks for: a worker that unregisters
 * itself. A server that once held the daemon's name at its port (another user of the Mac, while
 * the daemon was down) could have registered a worker of its own on the daemon's origin; the
 * browser, checking that worker for an update, installs this in its place, and it goes.
 */
const EVICTING_WORKER = "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister()));\n";
/**
 * The headers `EVICTING_WORKER` goes with: allowed the whole origin, so it replaces a worker
 * registered for `/` from a script in a folder.
 */
const EVICTING_HEADERS = { ...BASE_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'service-worker-allowed': '/' };

/**
 * The routes the phone listener serves: what the phone's page (src/phone.js, with the Sessions
 * and Agent widgets it shows) asks for, and nothing else, so an unlocked phone, or a page typed
 * into its address bar, reaches no more of the Mac than that page shows: no file's contents but
 * images, no shells, settings, backups, Telegram, GitHub beyond the names of pull requests, or
 * Phone access's own controls. Any other route is
 * not found there (`/api/*`).
 */
const PHONE_ROUTES = new Set([
  '/api/stream',
  '/api/events/:seq',
  '/api/config',
  '/api/history',
  '/api/history/archive',
  '/api/history/restore',
  '/api/conversation',
  '/api/unread/:id',
  '/api/unread/:id/read',
  '/api/pins/:id',
  '/api/recaps/:id',
  '/api/decisions/:id',
  '/api/asides/:id',
  '/api/plans/:id',
  '/api/annotations/:id',
  '/api/annotations/:id/:annotation',
  '/api/reply-suggestion',
  '/api/attachments',
  '/api/sessions',
  '/api/sessions/:id',
  '/api/sessions/:id/seen',
  '/api/sessions/:id/prompt',
  '/api/sessions/:id/stop',
  '/api/sessions/:id/rpc',
  '/api/sessions/:id/ui',
  '/api/sessions/:id/option',
  '/api/sessions/:id/mode',
  '/api/schedule/main-chat',
  '/api/schedule/:id',
  // What the message box's `@` file and `#` pull request suggestions list: names, never a file's contents.
  '/api/files',
  '/api/github/repos',
  '/api/github/pulls',
  '/api/file',
  '/api/phone/challenge',
  '/api/phone/passkey',
  '/api/phone/unlock',
  '/api/push',
  '/api/*',
]);

class HttpError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The answers `json` built: bodies already in memory, the only ones `compressed` gzips. @type {WeakSet<Response>} */
const builtJson = new WeakSet();
/** @param {unknown} body @param {number} [status] */
const json = (body, status = 200) => {
  const res = Response.json(body, { status, headers: BASE_HEADERS });
  builtJson.add(res);
  return res;
};
/** @param {string} text @param {number} status */
const text = (text, status) => new Response(text, { status, headers: { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8' } });
const noContent = () => new Response(null, { status: 204, headers: BASE_HEADERS });

/** @param {Request} req @returns {Promise<any>} parsed untrusted JSON */
const readJson = (req) =>
  req.json().catch(() => {
    throw new HttpError(400, 'request body is not JSON');
  });

/** @param {any} c parsed untrusted JSON @returns {c is ConnectorChange} */
const isConnectorChange = (c) =>
  ['mcp', 'skill', 'setting'].includes(c?.kind) && typeof c.name === 'string' && c.name.length > 0 && (c.on === null || typeof c.on === 'boolean');

/** @param {Request} req */
const fileName = (req) => decodeURIComponent(req.headers.get('x-file-name') ?? 'file');

/**
 * The existing directory or file `input` names, relative to home unless it is absolute, as the
 * Directory field's suggestions read it (`listing` with home as `base`).
 * @param {unknown} input @param {'directory' | 'file'} kind @param {string} field
 */
async function existingPath(input, kind, field) {
  if (typeof input !== 'string' || !input.trim()) throw new HttpError(400, `${field} is required`);
  const path = resolvePath(input.trim(), homedir());
  const info = await Bun.file(path).stat().catch(() => null);
  const ok = kind === 'directory' ? info?.isDirectory() : info?.isFile();
  if (!ok) throw new HttpError(400, `${field} is not an existing ${kind}: ${path}`);
  return path;
}

/**
 * The folder the request's `?dir=` names, relative to `base`, listed.
 * @param {Request} req @param {string} base
 */
async function listing(req, base) {
  const dir = resolvePath(new URL(req.url).searchParams.get('dir') ?? '', base);
  const found = await listDirectory(dir).catch(() => {
    throw new HttpError(404, `not a folder that can be read: ${dir}`);
  });
  return json({ dir, ...found });
}

/** @param {any} body */
function asCommand(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.type !== 'string') {
    throw new HttpError(400, 'expected an omp command object with a string `type`');
  }
  return /** @type {Record<string, unknown>} */ (body);
}

/**
 * The conversation a request names to send to (untrusted JSON), checked for shape.
 * @param {any} target @returns {ConversationTarget}
 */
function asTarget(target) {
  const optional = (/** @type {unknown} */ v) => v === null || v === undefined || typeof v === 'string';
  if (!target || typeof target !== 'object' || !optional(target.sessionFile) || !optional(target.session) || typeof target.cwd !== 'string') {
    throw new HttpError(400, 'expected a target { sessionFile, session, cwd }');
  }
  if (!target.sessionFile && !target.session) throw new HttpError(400, 'the target names no conversation');
  return { sessionFile: target.sessionFile ? resolve(target.sessionFile) : null, session: target.session || null, cwd: resolvePath(target.cwd, homedir()) };
}

/** A repository named `owner/name` (untrusted): never a flag or a path `gh` would read otherwise. @param {unknown} value */
function repoName(value) {
  if (typeof value !== 'string' || !REPO.test(value)) throw new HttpError(400, 'expected a repository as owner/name');
  return value;
}

/** Where the request's pull requests are: its `repo`, else the repository its `cwd` is in. @param {URLSearchParams} params */
async function pullAt(params) {
  const repo = params.get('repo');
  return repo !== null ? { repo: repoName(repo) } : { cwd: await existingPath(params.get('cwd'), 'directory', 'cwd') };
}

/** A pull request number (untrusted). @param {unknown} value */
function pullNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new HttpError(400, 'expected a pull request number');
  return number;
}

/**
 * @param {string | null} header @param {string} bootId
 * @returns {number} the last sequence number this client saw in the current boot, else 0
 */
function lastSeenSeq(header, bootId) {
  const [boot, seq] = (header ?? '').split(':');
  const n = Number(seq);
  return boot === bootId && Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * The sessions a scoped stream follows (`?follow=<id>:<seq>,…`), each with the seq it has seen
 * up to; null for a stream that follows every session (no `follow`).
 * @param {URLSearchParams} params @returns {Map<string, number> | null}
 */
function followed(params) {
  const value = params.get('follow');
  if (value === null) return null;
  /** @type {Map<string, number>} */
  const cursors = new Map();
  for (const part of value ? value.split(',') : []) {
    const match = /^([\w-]+):(\d+)$/.exec(part);
    if (!match) throw new HttpError(400, 'expected follow=<session>:<seq>,…');
    cursors.set(match[1], Number(match[2]));
  }
  return cursors;
}

/**
 * `res` gzipped when the daemon built it as JSON (`json`), it holds `GZIP_FROM_BYTES` or more and
 * the request accepts gzip. Never a file served as it is read (`/api/file` streams a `.json` as
 * `application/json`): reading that whole first would let one huge file hold the daemon's memory.
 * The body goes to the compressor a chunk at a time, so a large one never holds up the daemon.
 * @param {Request} req @param {Response} res @returns {Promise<Response>}
 */
async function compressed(req, res) {
  if (!builtJson.has(res) || !/\bgzip\b/.test(req.headers.get('accept-encoding') ?? '')) return res;
  const bytes = await res.bytes();
  const headers = new Headers(res.headers);
  if (bytes.length < GZIP_FROM_BYTES) return new Response(bytes, { status: res.status, headers });
  headers.set('content-encoding', 'gzip');
  headers.delete('content-length');
  let offset = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, (offset += GZIP_CHUNK_BYTES)));
    },
  });
  return new Response(body.pipeThrough(new CompressionStream('gzip')), { status: res.status, headers });
}

/** @param {unknown} err */
function errorResponse(err) {
  const status =
    err instanceof HttpError || err instanceof BackupRefused || err instanceof JournalRefused || err instanceof DeliveryRefused || err instanceof LoginRefused || err instanceof AccountsRefused || err instanceof ScheduleRefused || err instanceof ProblemRefused || err instanceof TelegramRefused || err instanceof TerminalRefused || err instanceof AnnotationRefused || err instanceof UpdateRefused || err instanceof RemoteRefused || err instanceof HarnessRefused
      ? err.status
      : err instanceof SessionNotRunning
        ? 409
        : err instanceof GithubError
          ? 502
          : 500;
  if (status === 500) console.error('[daemon]', err);
  return json({ error: err instanceof Error ? err.message : String(err) }, status);
}

/** A loopback listener on `hostname` and `port` (0 picks a free one). @param {string} hostname @param {number} port @returns {Listener} */
const loopbackListener = (hostname, port) => ({ hostname, port, hosts: LOOPBACK_HOSTS, admit: null, remote: false, tls: null });

/** @import { Backups } from './backup.js' */
/**
 * @typedef {{ hub: Hub, history: History, scratchpads: Scratchpads, attachments: Attachments, workspaces: Workspaces, origins: OriginsStore, unread: UnreadStore, pins: PinsStore, forks: ForksStore, forker: Forker, decisions: DecisionReviews, plans: Plans, annotations: Annotations, asides: Asides, recaps: RecapsStore, modelRates: ModelRates, settings: SettingsStore, harnesses?: Harnesses, github: Github, delivery: Delivery, bugbot: BugbotStore, schedule: Schedule, problems: Problems, telegram: Telegram, setup: Setup, remote: RemoteAccess, phoneLock: PhoneLock, push: PushStore, terminals: Terminals, ask: Ask, suggestReply: SuggestReply, restart: () => void, updates: Updates, risks: Risks, improvements: Improvements, stats: Stats, connectors: Connectors, accounts: Accounts, backups: Backups, token: string, root: string, config: DaemonConfig }} DaemonOptions
 */

/**
 * The daemon's routes, served on any listener: `serve` starts one (throws if its port is taken).
 * @param {DaemonOptions} options
 */
export function createDaemon({ hub, history, scratchpads, attachments, workspaces, origins, unread, pins, forks, forker, decisions, plans, annotations, asides, recaps, modelRates, settings, harnesses, github, delivery, bugbot, schedule, problems, telegram, setup, remote, phoneLock, push, terminals, ask, suggestReply, restart, updates, risks, improvements, stats, connectors, accounts, backups, token, root, config }) {
  /** Fallback harness list when tests construct `createDaemon` without a `harnesses` store. @returns {HarnessInfo[]} */
  const harnessList = () =>
    harnesses?.list() ?? [
      { id: 'omp', name: 'omp', builtin: true, kind: 'omp', base: null, provider: null, command: [], installed: true, capabilities: OMP_CAPABILITIES },
    ];
  const rootDir = resolve(root);
  const pageFiles = PAGE_FILES.map((page) => resolve(rootDir, page));
  const workbenchPage = resolve(rootDir, 'index.html');
  const phoneWorker = resolve(rootDir, `.${PHONE_WORKER}`);
  const staticDirs = STATIC_DIRS.map((dir) => resolve(rootDir, dir));
  const uiVersion = createUiVersion(rootDir);

  /**
   * The event streams open now, by the id their `hello` gave them, each with the terminals and
   * subagents it watches (and what stops each), so a page's windows can have a terminal's output,
   * or news of a subagent, sent on it.
   * @type {Map<string, { write: (chunk: string) => void, watches: Map<string, () => void> }>}
   */
  const streams = new Map();
  /** Whether `journal` is a conversation's: one the Sessions list lists, or one this daemon's sessions wrote. @param {string} journal */
  const isConversation = (journal) => history.isJournal(journal) || hub.wrote(journal);
  // A subagent's journal is in the folder of a conversation.
  const subagents = createSubagents({ isConversation, isAwake: (journal) => hub.writing(journal) !== null });

  /**
   * The event stream; on the phone listener (`phone`), it keeps its page unlocked while open, and
   * carries nothing only the workbench shows: no Notes, terminals, omp sign-in, accounts or
   * Telegram (its sign-in's password hint).
   * @param {Request} req @param {Server<undefined>} srv @param {boolean} phone
   */
  async function stream(req, srv, phone) {
    const cursors = followed(new URL(req.url).searchParams);
    srv.timeout(req, 0); // an event stream is idle between events; Bun would close it after 10 s
    const ui = await uiVersion.current();
    const streamId = crypto.randomUUID();
    /** Whether a scoped stream sends this session event live: every `session` event, the rest only for followed sessions. @param {SessionEvent} event */
    const wanted = (event) => !cursors || event.kind === 'session' || cursors.has(event.session);
    /** @type {() => void} */
    let stop = () => {};
    const body = new ReadableStream({
      start(controller) {
        const write = (/** @type {string} */ chunk) => controller.enqueue(chunk);
        write('retry: 1000\n\n');
        const lastSeen = lastSeenSeq(req.headers.get('last-event-id'), hub.bootId);
        /** What this connection replays: everything after Last-Event-ID; scoped, each followed session's events past its cursor. @type {SessionEvent[]} */
        let replay = [];
        if (!cursors) replay = [...hub.since(lastSeen)];
        else if (cursors.size > 0) {
          // Everything up to Last-Event-ID was delivered in order: a followed session's cursor is at least that.
          for (const [id, seq] of cursors) cursors.set(id, Math.max(seq, lastSeen));
          replay = [...hub.since(Math.min(...cursors.values()))].filter((event) => event.seq > (cursors.get(event.session) ?? Infinity));
        }
        write(`data: ${JSON.stringify({ kind: 'hello', bootId: hub.bootId, seq: hub.latest(), replay: replay.length, sessions: hub.list(), unread: unread.all(), unreadFrom: unread.starts(), pinned: pins.all(), forks: forks.all(), settings: settings.all(), harnesses: harnessList(), bugbot: bugbot.all(), schedule: schedule.view(), problems: problems.all(), telegram: phone ? null : telegram.view(), login: phone ? null : setup.login.state(), ui, activity: hub.activity(), remote: remote.state(), update: updates.state(), risks: risks.state(), improvements: phone ? NO_IMPROVEMENTS : improvements.view(), terminals: phone ? [] : terminals.list(), workspaces: workspaces.all(), origins: origins.all(), recaps: recaps.all(), modelRates: modelRates.all(), stream: streamId })}\n\n`);
        const send = (/** @type {SessionEvent} */ event) => {
          const data = JSON.stringify(event);
          const sent = data.length < STREAM_EVENT_MAX_CHARS ? data : JSON.stringify(/** @type {LargeEvent} */ ({ kind: 'large', session: event.session, seq: event.seq }));
          write(`id: ${hub.bootId}:${event.seq}\ndata: ${sent}\n\n`);
        };
        for (const event of replay) send(event);
        const unsubscribe = hub.subscribe((event) => {
          if (wanted(event)) send(event);
        });
        // No id: scratchpad, history, unread, pins, workspaces, origins, forks, decisions, plan, annotations, asides, recap, settings, bugbot, schedule, problems, telegram, connectors, accounts, login, activity, remote, update, risks, improvements and terminal events are not part of the replayable log (see wire.js).
        const nothing = () => {};
        const offScratchpad = phone
          ? nothing
          : scratchpads.subscribe((/** @type {string} */ id, /** @type {Scratchpad} */ pad) => write(`data: ${JSON.stringify({ kind: 'scratchpad', id, ...pad })}\n\n`));
        const offHistory = history.watch(() => write(`data: ${JSON.stringify({ kind: 'history' })}\n\n`));
        const offUnread = unread.subscribe((marks) => write(`data: ${JSON.stringify({ kind: 'unread', unread: marks, from: unread.starts() })}\n\n`));
        const offPins = pins.subscribe((/** @type {Pinned} */ pinned) => write(`data: ${JSON.stringify({ kind: 'pins', pinned })}\n\n`));
        const offOrigins = origins.subscribe((/** @type {Origins} */ all) => write(`data: ${JSON.stringify({ kind: 'origins', origins: all })}\n\n`));
        const offWorkspaces = workspaces.subscribe((/** @type {readonly Workspace[]} */ all) => write(`data: ${JSON.stringify({ kind: 'workspaces', workspaces: all })}\n\n`));
        const offForks = forks.subscribe((/** @type {Forks} */ all) => write(`data: ${JSON.stringify({ kind: 'forks', forks: all })}\n\n`));
        const offDecisions = decisions.subscribe((/** @type {string} */ ompId, /** @type {Reviews} */ reviews) =>
          write(`data: ${JSON.stringify({ kind: 'decisions', ompId, reviews })}\n\n`),
        );
        const offRecaps = recaps.subscribe((/** @type {string} */ ompId, /** @type {RecapState} */ state) => write(`data: ${JSON.stringify({ kind: 'recap', ompId, state })}\n\n`));
        const offModelRates = modelRates.subscribe((/** @type {ModelRateBook} */ rates) => write(`data: ${JSON.stringify({ kind: 'model-rates', rates })}\n\n`));
        const offAsides = asides.subscribe((/** @type {string} */ ompId, /** @type {Aside[]} */ all) => write(`data: ${JSON.stringify({ kind: 'asides', ompId, asides: all })}\n\n`));
        const offPlans = plans.subscribe((/** @type {string} */ ompId, /** @type {Plan | null} */ plan) => write(`data: ${JSON.stringify({ kind: 'plan', ompId, plan })}\n\n`));
        const offAnnotations = annotations.subscribe((/** @type {string} */ ompId, /** @type {Annotation[]} */ all) =>
          write(`data: ${JSON.stringify({ kind: 'annotations', ompId, annotations: all })}\n\n`),
        );
        const offSettings = settings.subscribe((/** @type {DaemonSettings} */ all) => write(`data: ${JSON.stringify({ kind: 'settings', settings: all })}\n\n`));
        const offHarnesses = harnesses ? harnesses.subscribe((/** @type {HarnessInfo[]} */ all) => write(`data: ${JSON.stringify({ kind: 'harnesses', harnesses: all })}\n\n`)) : nothing;
        const offBugbot = bugbot.subscribe((/** @type {readonly BugbotWatch[]} */ watches) => write(`data: ${JSON.stringify({ kind: 'bugbot', watches })}\n\n`));
        const offSchedule = schedule.subscribe((/** @type {ScheduleView} */ view) => write(`data: ${JSON.stringify({ kind: 'schedule', ...view })}\n\n`));
        const offProblems = problems.subscribe((/** @type {readonly ProblemReport[]} */ reports) => write(`data: ${JSON.stringify({ kind: 'problems', reports })}\n\n`));
        const offTelegram = phone ? nothing : telegram.subscribe((/** @type {TelegramView} */ view) => write(`data: ${JSON.stringify({ kind: 'telegram', ...view })}\n\n`));
        const offConnectors = connectors.subscribe(() => write(`data: ${JSON.stringify({ kind: 'connectors' })}\n\n`));
        const offAccounts = phone ? nothing : accounts.subscribe(() => write(`data: ${JSON.stringify({ kind: 'accounts' })}\n\n`));
        const offLogin = phone ? nothing : setup.login.subscribe((/** @type {LoginState | null} */ login) => write(`data: ${JSON.stringify({ kind: 'login', login })}\n\n`));
        const offActivity = hub.onActivity((/** @type {string} */ session, /** @type {SessionActivity | null} */ activity) =>
          write(`data: ${JSON.stringify({ kind: 'activity', session, activity })}\n\n`),
        );
        const offRemote = remote.subscribe((/** @type {RemoteState} */ state) => write(`data: ${JSON.stringify({ kind: 'remote', ...state })}\n\n`));
        const offUpdate = updates.subscribe((/** @type {UpdateState | null} */ update) => write(`data: ${JSON.stringify({ kind: 'update', update })}\n\n`));
        const offRisks = risks.subscribe((/** @type {RiskNotice[]} */ crossed) => write(`data: ${JSON.stringify({ kind: 'risks', risks: crossed })}\n\n`));
        const offImprovements = phone ? nothing : improvements.subscribe((/** @type {ImprovementsView} */ view) => write(`data: ${JSON.stringify({ kind: 'improvements', ...view })}\n\n`));
        const offTerminals = phone ? nothing : terminals.subscribe((/** @type {TerminalInfo[]} */ all) => write(`data: ${JSON.stringify({ kind: 'terminals', terminals: all })}\n\n`));
        /** @type {Map<string, () => void>} */
        const watches = new Map();
        streams.set(streamId, { write, watches });
        const release = phoneLock.streaming(req);
        const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
        stop = () => {
          clearInterval(heartbeat);
          unsubscribe();
          offScratchpad();
          offHistory();
          offUnread();
          offPins();
          offOrigins();
          offWorkspaces();
          offForks();
          offDecisions();
          offAsides();
          offRecaps();
          offModelRates();
          offPlans();
          offAnnotations();
          offSettings();
          offHarnesses();
          offBugbot();
          offSchedule();
          offProblems();
          offTelegram();
          offConnectors();
          offAccounts();
          offLogin();
          offActivity();
          offRemote();
          offUpdate();
          offRisks();
          offImprovements();
          offTerminals();
          streams.delete(streamId);
          release();
          for (const stopWatching of watches.values()) stopWatching();
        };
      },
      cancel: () => stop(),
    });
    return new Response(body, { headers: { ...BASE_HEADERS, 'content-type': 'text/event-stream; charset=utf-8' } });
  }

  /** @param {BunRequest} req */
  function sessionOf(req) {
    const session = hub.get(req.params.id);
    if (!session) throw new HttpError(404, 'no such session');
    return session;
  }

  /** @param {BunRequest} req */
  function ompIdOf(req) {
    if (!OMP_ID.test(req.params.id)) throw new HttpError(404, 'no such conversation');
    return req.params.id;
  }

  /** @param {BunRequest} req */
  function padOf(req) {
    if (!PAD_ID.test(req.params.id)) throw new HttpError(404, 'no such scratchpad');
    return req.params.id;
  }

  /** @param {BunRequest} req */
  function workspaceOf(req) {
    if (!WORKSPACE_ID.test(req.params.id)) throw new HttpError(404, 'no such workspace');
    return req.params.id;
  }

  /** @param {URL} url @param {boolean} secure whether the listener serves HTTPS: the cookie is then `Secure` */
  function bootstrap(url, secure) {
    if (!tokensMatch(url.searchParams.get('token') ?? undefined, token)) {
      return text('This link does not match the running daemon. Use the URL it printed.', 403);
    }
    url.searchParams.delete('token'); // only the token: `?workspace=` must survive signing in
    return new Response(null, {
      status: 302,
      headers: {
        ...BASE_HEADERS,
        'set-cookie': `${TOKEN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_MAX_AGE_S}${secure ? '; Secure' : ''}`,
        location: url.pathname + url.search,
      },
    });
  }

  /** @param {string} pathname @param {boolean} remote whether the phone listener asks: it serves no file only the workbench uses */
  async function serveStatic(pathname, remote) {
    let decoded;
    try {
      decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname === '/phone' ? '/phone.html' : pathname);
    } catch {
      return text('bad path', 400);
    }
    // Check the allowlist on the resolved file, never the raw path: `/src/..%2f…` passes a
    // prefix test and decodes to a file outside `src/`.
    const vendor = Object.hasOwn(VENDOR_FILES, decoded.slice(1)) ? VENDOR_FILES[decoded.slice(1)] : undefined;
    const path = resolve(rootDir, vendor ?? `.${decoded}`);
    const page = pageFiles.includes(path);
    const allowed = (vendor !== undefined || page || staticDirs.some((dir) => path.startsWith(dir + sep))) && !(remote && path === workbenchPage);
    const type = CONTENT_TYPES[extname(path)];
    const file = Bun.file(path);
    if (!allowed || !type || !(await file.exists())) return text('not found', 404);
    if (page) {
      const html = await file.text();
      return new Response(html, { headers: { ...BASE_HEADERS, 'content-type': type, 'content-security-policy': pagePolicy(html) } });
    }
    // The phone app's service worker may serve the phone page, outside its own folder
    // (sessions/phone-notify.js), and may replace a worker an impostor registered at its address
    // for the whole origin: it unregisters itself there (app/sw.js).
    const scope = /** @type {Record<string, string>} */ (path === phoneWorker ? { 'service-worker-allowed': '/' } : {});
    return new Response(file, { headers: { ...BASE_HEADERS, 'content-type': type, ...scope } });
  }

  /**
   * Starts serving the routes on `listener`.
   * @param {Listener} listener @returns {Server<undefined>}
   */
  function serve(listener) {
    /** The listener's `host:port` names, at the port it is bound to. @param {Server<undefined>} srv */
    const names = (srv) => listener.hosts.map((host) => `${host}:${srv.port ?? listener.port}`);
    const scheme = listener.tls ? 'https' : 'http';

    /**
     * An API route: the guard first, then on the phone listener its lock (phone-lock.js), then the
     * handler for the request's method; JSON answers compressed for a client that accepts it.
     * `phone`: what the route needs on the phone listener, or what a request to it needs: an
     * unlocked page, and a passkey for a write (`unlocked`); an unlocked page only, its writes
     * coming with viewing (`view`: recording what was seen, waking a conversation); or nothing
     * (`open`: the passkey's own routes).
     * @param {Partial<Record<string, Handler>> | Handler} methods
     * @param {PhoneNeeds | ((req: Request) => Promise<PhoneNeeds>)} [phone]
     * @returns {Handler}
     */
    const api = (methods, phone = 'unlocked') => async (req, srv) => {
      const verdict = checkApiRequest({ method: req.method, headers: req.headers, names: names(srv), scheme, token });
      if (!verdict.ok) return json({ error: verdict.error }, verdict.status);
      if (backups.restoring()) return json({ error: 'Restoring backup. Reconnecting shortly.' }, 503);
      const needs = listener.remote ? (typeof phone === 'function' ? await phone(req) : phone) : 'open';
      if (needs !== 'open') {
        const refused = await phoneLock.check(req, remote.site(), needs === 'view');
        if (refused) return json(refused, refused.status);
      }
      const handler = typeof methods === 'function' ? methods : methods[req.method];
      if (!handler) return json({ error: 'method not allowed' }, 405);
      try {
        return await compressed(req, await handler(req, srv));
      } catch (err) {
        return errorResponse(err);
      }
    };
    /** An API route whose writes come with viewing (`api`'s `view`). @param {Partial<Record<string, Handler>>} methods */
    const viewing = (methods) => api(methods, 'view');
    /**
     * Waking a conversation (a journal the Sessions list knows, resumed, nothing else) comes with
     * viewing it, as focusing its window's message box wakes it; starting or forking one does not.
     * @param {Request} req @returns {Promise<PhoneNeeds>}
     */
    const wakesOnly = async (req) => {
      if (req.method !== 'POST') return 'unlocked';
      const body = await req.clone().json().catch(() => null);
      if (typeof body?.resume !== 'string' || body.fork != null || body.prompt != null) return 'unlocked';
      return isConversation(resolvePath(body.resume.trim(), homedir())) ? 'view' : 'unlocked';
    };
    /**
     * omp's commands that only read its state (`READ_COMMANDS`: its models, thinking levels, a
     * branch's messages) come with viewing. Every other command asks.
     * @param {Request} req @returns {Promise<PhoneNeeds>}
     */
    const readsOnly = async (req) => {
      const body = await req.clone().json().catch(() => null);
      return READ_COMMANDS.has(body?.type) ? 'view' : 'unlocked';
    };
    /**
     * Handing over a push subscription the daemon keeps already, as the phone's page does each time
     * it opens, comes with viewing; a new one asks, as it is told of every conversation from then on,
     * Forget passkeys or not.
     * @param {Request} req @returns {Promise<PhoneNeeds>}
     */
    const resendsOnly = async (req) => (req.method === 'PUT' && push.kept(await req.clone().json().catch(() => null)) ? 'view' : 'unlocked');
    /** The phone's site, or a 404 off the phone listener. */
    const phoneSite = () => {
      const site = listener.remote ? remote.site() : null;
      if (!site) throw new HttpError(404, 'no such route');
      return site;
    };

    /**
     * The listener's gate, if it has one, before `handler`: anyone it does not admit gets a
     * plain 403 and nothing else.
     * @template {(req: any, srv: Server<undefined>) => Response | Promise<Response>} H
     * @param {H} handler @returns {H}
     */
    const gated = (handler) => {
      const admit = listener.admit;
      if (!admit) return handler;
      return /** @type {H} */ (
        async (/** @type {Request} */ req, /** @type {Server<undefined>} */ srv) =>
          (await admit(req, srv)) ? handler(req, srv) : text('Forbidden: only the Mac owner’s own devices may connect.', 403)
      );
    };
    /**
     * `handler`, but for a service worker script other than the phone app's: `EVICTING_WORKER`.
     * @template {(req: any, srv: Server<undefined>) => Response | Promise<Response>} H
     * @param {H} handler @returns {H}
     */
    const evicting = (handler) =>
      /** @type {H} */ (
        (/** @type {Request} */ req, /** @type {Server<undefined>} */ srv) =>
          req.headers.get('service-worker') === 'script' && new URL(req.url).pathname !== PHONE_WORKER
            ? new Response(EVICTING_WORKER, { headers: EVICTING_HEADERS })
            : handler(req, srv)
      );

    /** Counts `key` for stats.js, and again under `phone:` when the phone asked. @param {string} key */
    const tally = (key) => {
      stats.count(key);
      if (listener.remote) stats.count(`phone:${key}`);
    };
    /** `handler`, its answers counted by method and route unless they are errors. @param {string} path @param {Handler} handler @returns {Handler} */
    const counted = (path, handler) => async (req, srv) => {
      const res = await handler(req, srv);
      if (res.status < 400) tally(`${req.method} ${path}`);
      return res;
    };

    /**
     * Account requests wait their turn behind each other, each running omp a few times: longer
     * than Bun's 10 s idle cut-off at worst. @param {Handler} handler @returns {Handler}
     */
    const queued = (handler) => async (req, srv) => {
      srv.timeout(req, 120);
      return handler(req, srv);
    };
    /** The string `key` of the JSON body. @param {Request} req @param {string} key */
    const field = async (req, key) => {
      const value = (await readJson(req))?.[key];
      if (typeof value !== 'string') throw new HttpError(400, `expected { ${key}: string }`);
      return value.trim();
    };

    /** A backup's transfer takes as long as it takes: no idle timeout. @param {Handler} handler */
    const transfer = (handler) => async (/** @type {Parameters<Handler>[0]} */ req, /** @type {Server<undefined>} */ srv) => {
      srv.timeout(req, 0);
      return handler(req, srv);
    };

    /** @type {Record<string, Handler>} */
    const routes = {
        '/api/stream': api({ GET: (req, srv) => stream(req, srv, listener.remote) }),
        // A session event the stream sent as a stub (`large`): gone once the log no longer keeps it.
        '/api/events/:seq': api({
          GET: (req) => {
            const event = hub.event(Number(req.params.seq));
            if (!event) throw new HttpError(404, 'no such event: the log no longer keeps it');
            return json(event);
          },
        }),
        '/api/config': api({ GET: () => json(config) }),
        '/api/backup/:action': api({
          POST: transfer(async (req) => json(await backups.command(req.params.action, await readJson(req)))),
        }),
        '/api/backup/upload/:id': api({
          PUT: transfer(async (req) => json(await backups.upload(req.params.id, Number(new URL(req.url).searchParams.get('offset')), await req.bytes()))),
        }),
        '/api/backup/download/:id': api({
          GET: transfer((req) => {
            const { file, filename } = backups.download(req.params.id);
            return new Response(file, { headers: {
              ...BASE_HEADERS, 'content-type': 'application/octet-stream',
              'content-disposition': `attachment; filename="${filename}"`,
            } });
          }),
        }),
        '/api/stats': api({ GET: async () => json(await stats.report()) }),
        '/api/connectors': api({
          GET: async (req) => {
            const project = new URL(req.url).searchParams.get('project');
            if (project !== null && !isAbsolute(project)) throw new HttpError(400, 'expected an absolute `project`');
            return json(await connectors.view(project));
          },
          PUT: async (req) => {
            const { project, changes, suggested } = (await readJson(req)) ?? {};
            if ((project !== null && !(typeof project === 'string' && isAbsolute(project))) || !Array.isArray(changes) || !changes.every(isConnectorChange)) {
              throw new HttpError(400, 'expected { project: string | null, changes: ConnectorChange[] }');
            }
            // Every open page hears the change (`connectors` on the stream) and reads its view again.
            await connectors.change(project, changes, suggested === true ? 'you, from a suggestion' : 'you');
            return noContent();
          },
        }),
        '/api/connectors/suggest': api({
          POST: async (req) => {
            const project = (await readJson(req))?.project;
            if (!(typeof project === 'string' && isAbsolute(project))) throw new HttpError(400, 'expected { project: string }');
            return json({ proposals: await connectors.suggest(project) });
          },
        }),
        // Every open page hears a change (`accounts` on the stream) and reads its view again.
        '/api/accounts': api({ GET: queued(async () => json(await accounts.view())) }),
        '/api/accounts/names': api({
          PUT: queued(async (req) => {
            const { key, name } = (await readJson(req)) ?? {};
            if (typeof key !== 'string' || typeof name !== 'string') throw new HttpError(400, 'expected { key: string, name: string }');
            await accounts.rename(key, name);
            return noContent();
          }),
        }),
        '/api/accounts/:provider': api({
          PUT: queued(async (req) => {
            const { mode, order = null } = (await readJson(req)) ?? {};
            if ((mode !== 'balance' && mode !== 'fallback') || !(order === null || (Array.isArray(order) && order.every((k) => typeof k === 'string')))) {
              throw new HttpError(400, "expected { mode: 'balance' | 'fallback', order?: string[] }");
            }
            await accounts.choose(req.params.provider, mode, order);
            return noContent();
          }),
        }),
        '/api/accounts/:provider/:credentialId': api({
          DELETE: queued(async (req) => {
            const credentialId = Number(req.params.credentialId);
            if (!Number.isInteger(credentialId)) throw new HttpError(404, 'no such account');
            return json(await accounts.remove(req.params.provider, credentialId));
          }),
        }),
        '/api/ui': api({ GET: async () => json({ version: await uiVersion.current() }) }),
        '/api/history': api({
          GET: async (req) => {
            const params = new URL(req.url).searchParams;
            return json({ sessions: await history.list(params.get('q') ?? '', { archived: params.get('archived') === '1' }) });
          },
        }),
        '/api/ask': api({
          POST: async (req) => {
            const question = (await readJson(req))?.question;
            if (typeof question !== 'string' || !question.trim()) throw new HttpError(400, 'expected { question: string }');
            return json(await ask(question.trim()));
          },
        }),
        '/api/reply-suggestion': viewing({
          POST: async (req) => {
            const { prompts, reply } = (await readJson(req)) ?? {};
            if (!Array.isArray(prompts) || !prompts.every((p) => typeof p === 'string') || typeof reply !== 'string' || !reply.trim()) {
              throw new HttpError(400, 'expected { prompts: string[], reply: string }');
            }
            return json({ text: await suggestReply(prompts, reply) });
          },
        }),
        '/api/history/archive': api({
          POST: async (req) => {
            const { file } = (await readJson(req)) ?? {};
            // omp must not write a journal while it moves: an idle session goes to sleep first.
            const running = typeof file === 'string' ? hub.writing(resolve(file)) : null;
            if (running && !hub.idle(running.id)) throw new HttpError(409, 'the agent is working on it; archive it once it is done');
            if (running) await hub.get(running.id)?.close();
            return json({ file: await history.archive(file) });
          },
        }),
        '/api/conversation': api({
          GET: async (req) => {
            const file = new URL(req.url).searchParams.get('file') ?? '';
            // A journal this daemon's sessions wrote may be anywhere omp keeps it; others must be listed ones.
            return json(file && hub.wrote(resolve(file)) ? await readConversation(resolve(file)) : await history.conversation(file));
          },
        }),
        '/api/history/restore': api({ POST: async (req) => json({ file: await history.restore((await readJson(req))?.file) }) }),
        '/api/unread/:id': api({
          PUT: async (req) => {
            await unread.unread(ompIdOf(req));
            return noContent();
          },
        }),
        '/api/unread/:id/read': viewing({
          POST: async (req) => {
            const id = ompIdOf(req);
            const at = (await readJson(req))?.at;
            if (!Number.isFinite(at)) throw new HttpError(400, 'expected { at: a time in daemon milliseconds }');
            await unread.read(id, at);
            if (listener.remote) push.readOnPhone(id, at);
            return noContent();
          },
        }),
        '/api/pins/:id': api({
          PUT: async (req) => {
            await pins.set(ompIdOf(req), true);
            return noContent();
          },
          DELETE: async (req) => {
            await pins.set(ompIdOf(req), false);
            return noContent();
          },
        }),
        '/api/decisions/:id': api({ GET: async (req) => json({ reviews: await decisions.reviews(ompIdOf(req)) }) }),
        '/api/asides/:id': api({ GET: async (req) => json({ asides: await asides.list(ompIdOf(req)) }) }),
        '/api/recaps/:id': api({
          POST: async (req) => {
            const id = ompIdOf(req);
            const { file } = (await readJson(req)) ?? {};
            if (typeof file !== 'string' || !file) throw new HttpError(400, 'expected { file: the conversation\'s journal }');
            // A journal this daemon's sessions wrote may be anywhere omp keeps it; others must be listed ones (as /api/conversation).
            const conversation = hub.wrote(resolve(file)) ? await readConversation(resolve(file)) : await history.conversation(file);
            if (conversation.id !== id) throw new HttpError(400, 'that journal is another conversation\'s');
            const running = hub.writing(resolve(file));
            if (!recaps.request(conversation, running !== null && hub.working(running.id))) throw new HttpError(409, 'nothing to recap: the conversation has no message of yours yet');
            return noContent();
          },
        }),
        '/api/plans': api({ GET: async () => json({ plans: await plans.list() }) }),
        '/api/plans/:id': api({ GET: async (req) => json({ plan: await plans.plan(ompIdOf(req)) }) }),
        '/api/annotations/:id': api({
          GET: async (req) => json({ annotations: await annotations.list(ompIdOf(req)) }),
          POST: async (req) => {
            const annotation = await annotations.add(ompIdOf(req), await readJson(req));
            tally(`annotation:${annotation.kind}`);
            return json({ annotation }, 201);
          },
        }),
        '/api/annotations/:id/:annotation': api({
          PATCH: async (req) => json({ annotation: await annotations.update(ompIdOf(req), req.params.annotation, await readJson(req)) }),
          DELETE: async (req) => {
            await annotations.remove(ompIdOf(req), req.params.annotation);
            return noContent();
          },
        }),
        '/api/settings': api({
          PUT: async (req) => {
            const patch = await readJson(req);
            if (!isSettingsPatch(patch)) throw new HttpError(400, "expected some of the daemon's settings (daemon/settings.js), each with a value it may take");
            await settings.set(patch);
            return json(settings.all());
          },
        }),
        '/api/harnesses': api({
          GET: () => json({ harnesses: harnessList() }),
          POST: async (req) => {
            if (!harnesses) throw new HttpError(400, 'harness profiles are not configured');
            return json({ harness: await harnesses.add(await readJson(req)) }, 201);
          },
        }),
        '/api/harnesses/:id': api({
          PUT: async (req) => {
            if (!harnesses) throw new HttpError(400, 'harness profiles are not configured');
            return json({ harness: await harnesses.update(req.params.id, await readJson(req)) });
          },
          DELETE: async (req) => {
            if (!harnesses) throw new HttpError(400, 'harness profiles are not configured');
            await harnesses.remove(req.params.id);
            return noContent();
          },
        }),
        '/api/remote': api({ GET: () => json(remote.info()) }),
        '/api/remote/devices': api({ GET: async () => json({ devices: await remote.devices() }) }),
        '/api/remote/certificate': api({
          POST: async (req) => {
            const to = (await readJson(req))?.to;
            if (typeof to !== 'string') throw new HttpError(400, 'expected { to: string }');
            await remote.sendCertificate(to);
            return noContent();
          },
        }),
        '/api/remote/certificate/renew': api({
          POST: async () => {
            await remote.renewCertificate();
            return noContent();
          },
        }),
        // The lost phone's action: the phone, and every way it reached the Mac, is shut out.
        '/api/remote/passkeys': api({
          DELETE: async () => {
            await phoneLock.forget();
            // A lost phone is told of no conversation either: a phone set up again subscribes anew.
            await push.forgetAll();
            // A chat linked from Telegram on the phone prompts agents without its passkey.
            await telegram.forgetLinks();
            // A phone page open now holds its stream: cut every connection, so it finds itself locked.
            await remote.reopen();
            return noContent();
          },
        }),
        '/api/phone/challenge': api(
          {
            GET: () => {
              const site = phoneSite();
              return json({ challenge: phoneLock.challenge(), rpId: site.rpId, passkeys: phoneLock.passkeys(site.rpId) });
            },
          },
          'open',
        ),
        '/api/phone/passkey': api(
          {
            POST: async (req) => {
              if (!(await phoneLock.register(phoneSite(), await readJson(req)))) throw new HttpError(403, 'passkey refused: scan the sign-in QR code on the Mac again');
              return json({}, 201);
            },
          },
          'open',
        ),
        '/api/phone/unlock': api(
          {
            POST: async (req) => {
              const unlock = await phoneLock.unlock(phoneSite(), await readJson(req));
              if (!unlock) throw new HttpError(403, 'passkey refused');
              const res = json({});
              res.headers.append('set-cookie', `${UNLOCK_COOKIE}=${unlock}; HttpOnly; Secure; SameSite=Strict; Path=/`);
              return res;
            },
          },
          'open',
        ),
        '/api/push': api(
          {
            GET: async () => json({ key: await push.key() }),
            PUT: async (req) => {
              const { endpoint, p256dh, auth } = (await readJson(req)) ?? {};
              const subscription = { endpoint, p256dh, auth };
              if (!isSubscription(subscription)) throw new HttpError(400, 'expected { endpoint: an https URL, p256dh: a P-256 public key, auth: 16 bytes }, keys in base64url');
              await push.subscribe(subscription);
              return noContent();
            },
            DELETE: async (req) => {
              const endpoint = (await readJson(req))?.endpoint;
              if (typeof endpoint !== 'string') throw new HttpError(400, 'expected { endpoint: string }');
              await push.unsubscribe(endpoint);
              return noContent();
            },
          },
          resendsOnly,
        ),
        '/api/setup': api({ GET: async () => json(await setup.check()) }),
        '/api/setup/login': api({
          POST: async (req) => {
            const body = await readJson(req);
            const provider = body?.provider ?? null;
            if (provider !== null && typeof provider !== 'string') throw new HttpError(400, 'expected { provider?: string }');
            setup.login.start(provider);
            return json({ login: setup.login.state() }, 202);
          },
          DELETE: async () => {
            setup.login.cancel();
            return noContent();
          },
        }),
        '/api/setup/login/input': api({
          POST: async (req) => {
            const body = await readJson(req);
            if (typeof body?.line !== 'string' || body.line.includes('\n')) throw new HttpError(400, 'expected { line: string } (one line)');
            setup.login.input(body.line);
            return noContent();
          },
        }),
        '/api/scratchpads': api({ GET: async () => json({ pads: await scratchpads.list() }) }),
        '/api/scratchpads/:id': api({
          GET: async (req) => json(await scratchpads.read(padOf(req))),
          DELETE: async (req) => {
            await scratchpads.remove(padOf(req));
            return noContent();
          },
          PUT: async (req) => {
            const id = padOf(req);
            const body = await readJson(req);
            if (typeof body?.text !== 'string' || typeof body?.base !== 'string') {
              throw new HttpError(400, 'expected { text: string, base: string }');
            }
            const result = await scratchpads.write(id, body.text, body.base);
            if (!result.ok) return json({ error: 'the scratchpad changed since this edit began', current: result.current }, 409);
            return json({ rev: result.rev });
          },
        }),
        '/api/scratchpads/:id/assets': api({
          POST: async (req) => json({ path: await scratchpads.saveAsset(padOf(req), fileName(req), await req.bytes()) }, 201),
        }),
        '/api/scratchpads/:id/assets/:name': api({
          GET: async (req) => {
            const asset = scratchpads.asset(padOf(req), req.params.name);
            const file = asset && Bun.file(asset.path);
            if (!asset || !file || !(await file.exists())) throw new HttpError(404, 'no such file');
            const headers = new Headers({ ...ASSET_HEADERS, 'content-type': asset.type });
            if (!asset.inline) headers.set('content-disposition', 'attachment');
            return new Response(file, { headers });
          },
        }),
        '/api/attachments': api({
          POST: async (req) => json({ path: await attachments.save(fileName(req), await req.bytes()) }, 201),
        }),
        '/api/workspaces': api({
          GET: () => json({ workspaces: workspaces.all() }),
          POST: async (req) => {
            const body = (await readJson(req)) ?? {};
            const name = body.name == null ? null : workspaceName(body.name);
            if (body.name != null && name === null) throw new HttpError(400, 'a workspace name is 1 to 40 characters, none of them control characters');
            return json(workspaces.create(name), 201);
          },
        }),
        '/api/workspaces/:id': api({
          PATCH: async (req) => {
            const name = workspaceName((await readJson(req))?.name);
            if (name === null) throw new HttpError(400, 'a workspace name is 1 to 40 characters, none of them control characters');
            if (!workspaces.rename(workspaceOf(req), name)) throw new HttpError(404, 'no such workspace');
            return noContent();
          },
          PUT: async (req) => {
            const id = workspaceOf(req);
            const { tree, base } = (await readJson(req)) ?? {};
            if (!isValidTree(tree) || !(Number.isInteger(base) && base >= 0)) {
              throw new HttpError(400, 'expected { tree: a layout or null, base: the rev it was made from }');
            }
            const result = workspaces.save(id, tree, base);
            if (!result.ok) return json({ error: 'the workspace changed since this layout was loaded', current: result.current }, 409);
            return json({ rev: result.rev });
          },
          DELETE: async (req) => {
            const removed = workspaces.remove(workspaceOf(req));
            if (removed === 'missing') throw new HttpError(404, 'no such workspace');
            if (removed === 'last') throw new HttpError(409, 'the last workspace cannot be deleted');
            // Its windows close with it, and a terminal's shell with its window, as when its user
            // closes it (but for one another workspace shows too).
            const shown = new Set(workspaces.all().flatMap((w) => listLeaves(w.tree).map((l) => l.params?.terminal)));
            const ended = listLeaves(removed.tree).flatMap((l) => (l.widget === 'terminal' && typeof l.params?.terminal === 'string' && !shown.has(l.params.terminal) ? [l.params.terminal] : []));
            await Promise.all(ended.map((id) => terminals.end(id).catch(() => {}))); // one that has ended already
            return noContent();
          },
        }),
        '/api/workspaces/:id/windows': api({
          POST: async (req) => {
            /** @type {any} parsed untrusted JSON */
            const leaf = (await readJson(req))?.leaf;
            if (leaf?.kind !== 'leaf' || !isValidTree(leaf)) throw new HttpError(400, 'expected { leaf: a window }');
            const added = workspaces.addWindow(workspaceOf(req), /** @type {Leaf} */ (leaf));
            if (added === 'missing') throw new HttpError(404, 'no such workspace');
            if (added === 'there') throw new HttpError(409, 'that window is in this workspace already');
            return noContent();
          },
        }),
        '/api/sessions': api(
          {
            GET: () => json({ sessions: hub.list() }),
            POST: async (req) => {
              const body = await readJson(req);
              const cwd = await existingPath(body?.cwd, 'directory', 'cwd');
              if (body?.resume != null && body?.fork != null) throw new HttpError(400, 'resume and fork cannot be combined');
              if (body?.prompt != null && (body?.fork == null || typeof body.prompt !== 'string')) throw new HttpError(400, 'a prompt goes with a fork, as a string');
              if (body?.harness != null && (typeof body.harness !== 'string' || !(harnesses ? harnesses.has(body.harness) : body.harness === 'omp'))) {
                throw new HttpError(400, `unknown harness: ${String(body.harness)}`);
              }
              const resume = body?.resume == null ? null : await existingPath(body.resume, 'file', 'resume');
              const fork = body?.fork == null ? null : await existingPath(body.fork, 'file', 'fork');
              if (fork) {
                const caps = harnesses ? harnesses.capabilitiesOf(hub.harnessOf(fork)) : OMP_CAPABILITIES;
                if (!caps.includes('fork')) throw new HttpError(409, 'this conversation cannot be forked');
              }
              if (resume && history.isArchived(resume)) throw new HttpError(409, 'the conversation is archived: restore it to carry it on');
              if (resume) {
                const { session, created } = hub.wake({ cwd, resume });
                return json({ session }, created ? 201 : 200);
              }
              // Where a new conversation (or fork) is started; a resumed one keeps where it began.
              const workspace = typeof body?.workspace === 'string' && workspaces.all().some((w) => w.id === body.workspace) ? body.workspace : null;
              const session = fork ? await forker.fork({ cwd, file: fork, prompt: body?.prompt ?? null }) : hub.create({ cwd, resume: null, fork: null, harness: body?.harness ?? 'omp' });
              if (workspace) origins.expect(session.id, workspace);
              return json({ session }, 201);
            },
          },
          wakesOnly,
        ),
        '/api/sessions/:id': api({
          DELETE: async (req) => {
            await sessionOf(req).close();
            return noContent();
          },
        }),
        '/api/sessions/:id/seen': viewing({
          POST: (req) => {
            sessionOf(req);
            hub.seen(req.params.id);
            return noContent();
          },
        }),
        // What every harness's session answers, in this request (unlike omp's own commands, below):
        // once the agent took the message or stopped. Taking it may wait on what the agent does
        // first (a compaction, an image to prepare), past Bun's 10 s idle cut-off: no idle timeout.
        '/api/sessions/:id/prompt': api({
          POST: async (req, srv) => {
            srv.timeout(req, 0);
            const session = sessionOf(req);
            const { message, behavior = null } = (await readJson(req)) ?? {};
            if (typeof message !== 'string' || !(behavior === null || behavior === 'steer' || behavior === 'followUp')) {
              throw new HttpError(400, "expected { message: string, behavior?: 'steer' | 'followUp' }");
            }
            const caps = session.meta().capabilities;
            if (behavior === 'steer' && !caps.includes('steer')) throw new HttpError(400, 'this agent does not support steering');
            if (behavior === 'followUp' && !caps.includes('queue')) throw new HttpError(400, 'this agent does not support queueing');
            const result = await session.prompt(message, behavior);
            tally(`rpc:${promptKind(message, behavior)}`);
            return json(result);
          },
        }),
        '/api/sessions/:id/stop': api({
          POST: async (req, srv) => {
            srv.timeout(req, 0);
            const result = await sessionOf(req).stop();
            tally('rpc:abort_and_restore_queue');
            return json(result);
          },
        }),
        // One of an ACP conversation's settings (config options: model, thinking level).
        '/api/sessions/:id/option': api({
          POST: async (req) => {
            const session = sessionOf(req);
            if (!('setOption' in session)) throw new HttpError(400, 'only an ACP conversation has options to set');
            const { configId, value } = (await readJson(req)) ?? {};
            if (typeof configId !== 'string' || typeof value !== 'string') throw new HttpError(400, 'expected { configId: string, value: string }');
            return json(await session.setOption(configId, value));
          },
        }),
        // One of an ACP conversation's modes (`session/set_mode`).
        '/api/sessions/:id/mode': api({
          POST: async (req) => {
            const session = sessionOf(req);
            if (!('setMode' in session)) throw new HttpError(400, 'only an ACP conversation has modes to set');
            const { modeId } = (await readJson(req)) ?? {};
            if (typeof modeId !== 'string' || !modeId) throw new HttpError(400, 'expected { modeId: string }');
            return json(await session.setMode(modeId, { user: true }));
          },
        }),
        '/api/sessions/:id/rpc': api({
          POST: async (req) => {
            const session = sessionOf(req);
            if (session.meta().harness !== 'omp' || !('command' in session)) throw new HttpError(400, 'this harness takes no omp commands');
            const command = asCommand(await readJson(req));
            const caps = session.meta().capabilities;
            if (command.type === 'bash' && !caps.includes('shell')) throw new HttpError(400, 'this agent does not support shell commands');
            if ((command.type === 'btw' || command.type === 'btw_cancel') && !caps.includes('btw')) throw new HttpError(400, 'this agent does not support side questions');
            if ((command.type === 'branch' || command.type === 'get_branch_messages') && !caps.includes('rewind')) throw new HttpError(400, 'this agent does not support rewind');
            if (command.type === 'compact' && !caps.includes('compaction')) throw new HttpError(400, 'this agent does not support compaction');
            if (command.type === 'extension_ui_response') throw new HttpError(400, 'send dialog answers to /ui');
            if (command.type === 'prompt' || command.type === 'abort_and_restore_queue') throw new HttpError(400, 'send messages to /prompt and stop turns with /stop');
            // omp's answer travels on the stream, never in this request: some commands answer only
            // when they finish (`bash`, `login`, `compact`), and holding those open would tie up
            // the browser's six connections per host.
            const sent = command.type === 'btw' ? await session.sideQuestion(command) : session.command(command);
            if (!sent) throw new HttpError(409, 'omp is answering another side question');
            const { id, response } = sent;
            void response.then(({ success }) => {
              if (!success || command.type !== 'set_model') return;
              const patch = { model: { provider: command.provider, modelId: command.modelId } };
              if (isSettingsPatch(patch)) return settings.set(patch);
            }, () => {});
            tally(`rpc:${commandKind(command)}`);
            return json({ id }, 202);
          },
        }, readsOnly),
        '/api/deliver': api({
          POST: async (req) => {
            const body = (await readJson(req)) ?? {};
            if (typeof body.message !== 'string' || !body.message.trim()) throw new HttpError(400, 'expected a message to send');
            return json({ session: await delivery.deliver(asTarget(body.target), body.message, 'review') }, 202);
          },
        }),
        '/api/restart': api({
          POST: async () => {
            restart();
            return json({}, 202);
          },
        }),
        // GET looks again at what was fetched last; POST takes the update and restarts; PUT on
        // `scheduled` takes it once no agent is at work, DELETE cancels that (updates.js).
        '/api/update': api({
          GET: async () => json({ update: await updates.refresh() }),
          POST: async () => json({ update: await updates.apply() }, 202),
        }),
        '/api/update/scheduled': api({
          PUT: async () => json({ update: await updates.schedule(true) }),
          DELETE: async () => json({ update: await updates.schedule(false) }),
        }),
        // The risk notices shown now stay away until what they measured moves on (risks.js).
        '/api/risks/dismissed': api({
          POST: async () => {
            await risks.dismiss();
            return noContent();
          },
        }),
        // What the user did with an improvement hint: set it up, later, or never (improvements.js).
        '/api/improvements/:id': api({
          POST: async (req) => {
            const action = (await readJson(req))?.action;
            if (action !== 'taken' && action !== 'later' && action !== 'never') throw new HttpError(400, "expected { action: 'taken' | 'later' | 'never' }");
            if (!(await improvements.act(req.params.id, action))) throw new HttpError(404, 'no such improvement');
            return noContent();
          },
        }),
        // A conversation's scheduled runs (none given: every conversation's); its user looked at
        // them; or switched whether its scheduled runs all show in its main chat (schedule.js).
        '/api/schedule/runs': api({
          GET: async (req) => json({ runs: schedule.runs(new URL(req.url).searchParams.get('sessionFile')) }),
        }),
        '/api/schedule/runs/seen': api({
          POST: async (req) => {
            const { sessionFile } = (await readJson(req)) ?? {};
            if (!(sessionFile === null || (typeof sessionFile === 'string' && isAbsolute(sessionFile)))) throw new HttpError(400, 'expected { sessionFile: string | null }');
            await schedule.seen(sessionFile);
            return noContent();
          },
        }),
        '/api/schedule/main-chat': api({
          PUT: async (req) => {
            const { sessionFile, on } = (await readJson(req)) ?? {};
            if (!(typeof sessionFile === 'string' && isAbsolute(sessionFile)) || typeof on !== 'boolean') throw new HttpError(400, 'expected { sessionFile: string, on: boolean }');
            await schedule.setMainChat(sessionFile, on);
            return noContent();
          },
        }),
        '/api/schedule/:id': api({
          PATCH: async (req) => json(await schedule.edit(req.params.id, (await readJson(req)) ?? {})),
          DELETE: async (req) => {
            await schedule.remove(req.params.id);
            return noContent();
          },
        }),
        '/api/problems/:id': api({
          DELETE: async (req) => {
            await problems.dismiss(req.params.id);
            return noContent();
          },
        }),
        '/api/telegram/bot': api({
          POST: async (req) => {
            await telegram.connectBot(await field(req, 'token'));
            return noContent();
          },
        }),
        '/api/telegram/account': api({
          POST: async (req) => {
            const body = (await readJson(req)) ?? {};
            if (typeof body.apiHash !== 'string' || typeof body.phone !== 'string') throw new HttpError(400, 'expected { apiId, apiHash, phone }');
            await telegram.startAccount({ apiId: Number(body.apiId), apiHash: body.apiHash.trim(), phone: body.phone });
            return noContent();
          },
          // The account's switches: whether agents may send as the user, and read all their chats.
          PATCH: async (req) => {
            const { readOnly, readAllChats } = (await readJson(req)) ?? {};
            if (typeof readOnly === 'boolean') await telegram.setReadOnly(readOnly);
            else if (typeof readAllChats === 'boolean') await telegram.setReadAllChats(readAllChats);
            else throw new HttpError(400, 'expected { readOnly: boolean } or { readAllChats: boolean }');
            return noContent();
          },
          // A sign-in given up.
          DELETE: async () => {
            await telegram.cancelLogin();
            return noContent();
          },
        }),
        '/api/telegram/connections/:via': api({
          DELETE: async (req) => {
            const via = req.params.via;
            if (via !== 'bot' && via !== 'account') throw new HttpError(404, 'no such connection');
            await telegram.disconnect(via);
            return noContent();
          },
        }),
        '/api/telegram/account/code': api({
          POST: async (req) => {
            await telegram.code(await field(req, 'code'));
            return noContent();
          },
        }),
        '/api/telegram/account/password': api({
          POST: async (req) => {
            const password = (await readJson(req))?.password;
            if (typeof password !== 'string') throw new HttpError(400, 'expected { password: string }');
            await telegram.password(password);
            return noContent();
          },
        }),
        '/api/telegram/links/:id': api({
          PATCH: async (req) => {
            const anyone = (await readJson(req))?.anyone;
            if (typeof anyone !== 'boolean') throw new HttpError(400, 'expected { anyone: boolean }');
            await telegram.setAnyone(req.params.id, anyone);
            return noContent();
          },
          DELETE: async (req) => {
            await telegram.unlink(req.params.id);
            return noContent();
          },
        }),
        // A bot's pending `/link`, allowed or refused from Telegram setup.
        '/api/telegram/pending/:id': api({
          POST: async (req) => {
            const allow = (await readJson(req))?.allow;
            if (typeof allow !== 'boolean') throw new HttpError(400, 'expected { allow: boolean }');
            await telegram.decideLink(req.params.id, allow);
            return noContent();
          },
        }),
        '/api/github/pulls': api({
          GET: async (req) => json(await github.pulls(await pullAt(new URL(req.url).searchParams))),
        }),
        '/api/github/repos': api({
          GET: async (req) => json(await github.repos(await existingPath(new URL(req.url).searchParams.get('cwd'), 'directory', 'cwd'))),
        }),
        '/api/github/pull': api({
          GET: async (req) => {
            const params = new URL(req.url).searchParams;
            const at = await pullAt(params);
            return json(await github.pull(at, pullNumber(params.get('number'))));
          },
        }),
        '/api/github/bugbot': api({
          POST: async (req) => {
            const body = (await readJson(req)) ?? {};
            return json(await bugbot.start({ repo: repoName(body.repo), number: pullNumber(body.number), target: asTarget(body.target) }), 201);
          },
        }),
        '/api/files': api({ GET: (req) => listing(req, homedir()) }),
        '/api/file': api({
          GET: async (req) => {
            const path = resolvePath(new URL(req.url).searchParams.get('path') ?? '', homedir());
            // The phone reads images only: a chart that reads a file is drawn on the Mac.
            const type = (listener.remote ? IMAGE_TYPES : LOCAL_FILE_TYPES)[extname(path).toLowerCase()];
            const file = Bun.file(path);
            if (!type || !(await file.exists())) throw new HttpError(404, 'no such image or data file');
            return new Response(file, { headers: { ...FILE_HEADERS, 'content-type': type } });
          },
        }),
        '/api/text': api({
          GET: async (req) => {
            const path = resolvePath(new URL(req.url).searchParams.get('path') ?? '', homedir());
            try {
              return json(await readTextFile(path));
            } catch (err) {
              throw err instanceof TextFileRefused ? new HttpError(err.status, err.message) : err;
            }
          },
          PUT: async (req) => {
            const body = await readJson(req);
            if (typeof body?.path !== 'string' || typeof body?.text !== 'string' || typeof body?.base !== 'string') {
              throw new HttpError(400, 'expected { path: string, text: string, base: string }');
            }
            try {
              const result = await writeTextFile(resolvePath(body.path, homedir()), body.text, body.base);
              if (!result.ok) return json({ error: 'the file changed since this edit began', current: result.current }, 409);
              return json(result.file);
            } catch (err) {
              throw err instanceof TextFileRefused ? new HttpError(err.status, err.message) : err;
            }
          },
        }),
        '/api/wiki': api({
          GET: async (req) => {
            const query = new URL(req.url).searchParams;
            const target = query.get('target') ?? '';
            if (!target) throw new HttpError(400, 'expected ?target=<note>&from=<dir>');
            const found = await findWikiTarget(target, resolvePath(query.get('from') ?? '', homedir()));
            if (!found.vault) throw new HttpError(404, 'not in an Obsidian vault');
            if (!found.path) throw new HttpError(404, `no "${target}" in ${found.vault}`);
            return json({ path: found.path });
          },
        }),
        '/api/sessions/:id/ui': api({
          POST: async (req) => {
            const session = sessionOf(req);
            const response = asCommand({ type: 'extension_ui_response', ...(await readJson(req)) });
            if (typeof response.id !== 'string') throw new HttpError(400, 'a dialog answer needs the request `id`');
            session.respondUi(response);
            return noContent();
          },
        }),
        '/api/terminals': api({
          POST: async (req) => {
            const body = await readJson(req);
            const cwd = body?.cwd == null ? homedir() : await existingPath(body.cwd, 'directory', 'cwd');
            return json({ terminal: terminals.start({ cwd, cols: body?.cols, rows: body?.rows }) }, 201);
          },
        }),
        '/api/terminals/:id': api({
          DELETE: async (req) => {
            await terminals.end(req.params.id);
            return noContent();
          },
        }),
        '/api/terminals/:id/input': api({
          POST: async (req) => {
            const body = await readJson(req);
            if (typeof body?.data !== 'string' || (body.binary != null && typeof body.binary !== 'boolean')) {
              throw new HttpError(400, 'expected { data: string, binary?: boolean }');
            }
            terminals.input(req.params.id, body.data, body.binary ?? false);
            return noContent();
          },
        }),
        '/api/terminals/:id/size': api({
          POST: async (req) => {
            const body = await readJson(req);
            terminals.resize(req.params.id, body?.cols, body?.rows);
            return noContent();
          },
        }),
        '/api/terminals/:id/watchers/:stream': api({
          PUT: (req) => {
            const { id } = req.params;
            const page = streams.get(req.params.stream);
            if (!page) throw new HttpError(404, 'no such stream: it has closed');
            /** @param {TerminalEvent} event */
            const send = (event) => page.write(`data: ${JSON.stringify(event)}\n\n`);
            // Its scrollback first, then what it prints from then on: nothing is missed or sent twice.
            const { scrollback, stop } = terminals.watch(id, (data) => send({ kind: 'terminal', id, data }));
            page.watches.get(id)?.();
            page.watches.set(id, stop);
            send({ kind: 'terminal', id, replay: scrollback });
            return noContent();
          },
          DELETE: (req) => {
            const watches = streams.get(req.params.stream)?.watches;
            watches?.get(req.params.id)?.();
            watches?.delete(req.params.id);
            return noContent();
          },
        }),
        '/api/subagent': api({
          GET: async (req) => {
            const params = new URL(req.url).searchParams;
            const from = Number(params.get('from') ?? 0);
            if (!Number.isSafeInteger(from) || from < 0) throw new HttpError(400, 'from is a count of messages');
            return json(await subagents.read(params.get('file'), from));
          },
        }),
        '/api/subagent/watchers/:stream': api({
          PUT: (req) => {
            const { file } = subagents.journal(new URL(req.url).searchParams.get('file'));
            const page = streams.get(req.params.stream);
            if (!page) throw new HttpError(404, 'no such stream: it has closed');
            const send = () => page.write(`data: ${JSON.stringify(/** @type {SubagentEvent} */ ({ kind: 'subagent', file }))}\n\n`);
            const key = `subagent:${file}`;
            page.watches.get(key)?.();
            page.watches.set(key, subagents.watch(file, send));
            // Read now, as it is: what changes from here on is told.
            send();
            return noContent();
          },
          DELETE: (req) => {
            const key = `subagent:${subagents.journal(new URL(req.url).searchParams.get('file')).file}`;
            const watches = streams.get(req.params.stream)?.watches;
            watches?.get(key)?.();
            watches?.delete(key);
            return noContent();
          },
        }),
        '/api/*': api(() => json({ error: 'no such route' }, 404)),
    };

    const served = listener.remote ? Object.entries(routes).filter(([path]) => PHONE_ROUTES.has(path)) : Object.entries(routes);
    return Bun.serve({
      hostname: listener.hostname,
      port: listener.port,
      ...(listener.tls ? { tls: listener.tls } : {}),
      maxRequestBodySize: MAX_BODY_BYTES,
      routes: Object.fromEntries(served.map(([path, handler]) => [path, gated(evicting(counted(path, handler)))])),
      fetch: gated(
        evicting(async (req, srv) => {
          if (!isAllowedHost(req.headers.get('host'), names(srv))) return text('unexpected Host header', 403);
          if (req.method !== 'GET' && req.method !== 'HEAD') return text('method not allowed', 405);
          const url = new URL(req.url);
          if (url.searchParams.has('token')) return bootstrap(url, listener.tls !== null);
          // The tailnet listener is the phone's: its page is the only one there.
          if (listener.remote && url.pathname === '/') return new Response(null, { status: 302, headers: { ...BASE_HEADERS, location: '/phone' } });
          return serveStatic(url.pathname, listener.remote);
        }),
      ),
      error: errorResponse,
    });
  }

  return { serve };
}

/**
 * Serves `daemon` on loopback at `port` (0 picks a free one), on 127.0.0.1 and ::1 alike: browsers
 * take `localhost` and `cockpit.localhost` to either (Chromium to ::1 first), so an address left
 * free would let anyone on the Mac listen there and be sent the token cookie. Throws, holding
 * neither, if either is taken.
 * @param {{ serve: (listener: Listener) => Server<undefined> }} daemon @param {number} port
 * @returns {{ port: number, stop: (closeActive?: boolean) => Promise<void> }}
 */
export function serveLoopback(daemon, port) {
  const v4 = daemon.serve(loopbackListener('127.0.0.1', port));
  const bound = /** @type {number} */ (v4.port);
  let v6;
  try {
    v6 = daemon.serve(loopbackListener('::1', bound));
  } catch (err) {
    void v4.stop(true);
    throw err;
  }
  return {
    port: bound,
    async stop(closeActive = false) {
      await Promise.all([v4.stop(closeActive), v6.stop(closeActive)]);
    },
  };
}
