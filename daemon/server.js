/** HTTP face of the daemon: static files, JSON API and event stream, on loopback and the whois-gated tailnet listener. */
import { homedir } from 'node:os';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { LOOPBACK_HOSTS, TOKEN_COOKIE, checkApiRequest, isAllowedHost, tokensMatch } from './guard.js';
import { readConversation } from './history.js';
import { Refused } from './refused.js';
import { READ_COMMANDS, SessionNotRunning } from './omp-session.js';
import { OMP_ID } from './unread.js';
import { isAccountPicks } from './account-picks.js';
import { inherited } from '../src/omp/fork-family.js';
import { ACCESS_SETTINGS, isSettingsPatch } from './settings.js';
import { MAX_DRAFT_CHARS } from './prompt-optimizer.js';
import { TextFileRefused, listDirectory, readTextFile, resolvePath, writeTextFile } from './files.js';
import { findWikiTarget } from './vaults.js';
import { GithubError } from './github.js';
import { UNLOCK_COOKIE, isDeviceKind } from './device-lock.js';
import { isSubscription } from './push.js';
import { createSubagents } from './subagents.js';
import { BackupRefused } from './backup-files.js';
import { commandKind, promptKind } from './stats.js';
import { REPO } from '../src/github/pr-refs.js';
import { IMAGE_TYPES } from '../src/scratchpad/blocks.js';
import { PAD_ID } from '../src/scratchpad/blocks.js';
import { WORKSPACE_ID, workspaceName } from '../src/workspace/model.js';
import { isValidTree, listLeaves } from '../src/layout/grid-model.js';
import { CONTENT_TYPES, PAGE_FILES, STATIC_DIRS, VENDOR_FILES, createUiVersion } from './ui-files.js';
/** @import { BunRequest, Server } from 'bun' */
/** @import { BugbotWatch, ConversationTarget, DaemonConfig, LargeEvent, ProblemReport, ImprovementsView, RemoteState, RiskNotice, ScheduleView, Scratchpad, SessionActivity, SessionEvent, SubagentEvent, TerminalEvent, TerminalInfo, UpdateState } from './wire.js' */
/** @import { Hub } from './hub.js' */
/** @import { RemoteAccess } from './remote.js' */
/** @import { DeviceLock } from './device-lock.js' */
/** @import { PushStore } from './push.js' */
/** @import { Updates } from './updates.js' */
/** @import { Risks } from './risks.js' */
/** @import { Improvements } from './improvements.js' */
/** @typedef {ReturnType<typeof import('./history.js').createHistory>} History */
/** @import { Asks, AskState } from './ask.js' */
/** @typedef {(prompts: string[], reply: string) => Promise<string | null>} SuggestReply */
/** @import { OptimizePrompt } from './prompt-optimizer.js' */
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
/** @import { Github } from './github.js' */
/** @import { Delivery } from './deliver.js' */
/** @import { BugbotStore } from './bugbot.js' */
/** @import { Schedule } from './schedule.js' */
/** @import { Problems } from './problems.js' */
/** @import { Telegram, TelegramView } from './telegram.js' */
/** @import { MirrorChoices, MirrorStore } from './mirror.js' */
/** @import { OrchestratorStore, OrchestratorView } from './orchestrator.js' */
/** @import { AccountPicks, AccountPicksStore, AllAccountPicks } from './account-picks.js' */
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
 * `admit` is remote.js's whois gate; `remote` serves no `LOCAL_ONLY_ROUTES`, and a phone's page only `PHONE_ROUTES`.
 * @typedef {{ hostname: string, port: number, hosts: readonly string[], admit: ((req: Request, server: Server<undefined>) => Promise<boolean>) | null, remote: boolean, tls: { cert: string, key: string } | null }} Listener
 */
/** @typedef {'unlocked' | 'view' | 'open'} DeviceNeeds */

const MAX_BODY_BYTES = 25 * 1024 * 1024;
const HEARTBEAT_MS = 15_000;
/** Larger events go as a `large` stub: otherwise the browser got a huge write's end only at the next heartbeat. */
const STREAM_EVENT_MAX_CHARS = 64 * 1024;
/** @type {ImprovementsView} */
const NO_IMPROVEMENTS = Object.freeze({ hints: [], catalog: [] });
const GZIP_FROM_BYTES = 64 * 1024;
const GZIP_CHUNK_BYTES = 64 * 1024;
const COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;
const BASE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  // Other sites may not load anything, even as an image: they could detect Cockpit.
  'cross-origin-resource-policy': 'same-origin',
};
/** UI files are checked on every load, so a new version is never stale, and unchanged ones answer 304. */
const UI_CACHE = { 'cache-control': 'private, no-cache', vary: 'accept-encoding' };
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.svg', '.webmanifest']);
/** Uploads are served from the workbench's origin, so they must never run: sandboxed, no sniffing. */
const ASSET_HEADERS = {
  ...BASE_HEADERS,
  'cache-control': 'private, max-age=31536000, immutable',
  'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; frame-ancestors 'none'",
};

const LOCAL_FILE_TYPES = /** @type {Record<string, string>} */ ({
  ...IMAGE_TYPES,
  '.json': 'application/json',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
});

const FILE_HEADERS = { ...BASE_HEADERS, 'content-security-policy': ASSET_HEADERS['content-security-policy'] };

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g;

/**
 * `'unsafe-eval'` is for Vega's `Function`; inline scripts allowed by hash.
 * @param {string} html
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

const PHONE_WORKER = '/app/sw.js';
/** Unregisters a worker an impostor may have registered on the daemon's origin while it was down. */
const EVICTING_WORKER = "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', (event) => event.waitUntil(self.registration.unregister()));\n";
/** Allowed the whole origin, so it replaces a worker registered for `/`. */
const EVICTING_HEADERS = { ...BASE_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'service-worker-allowed': '/' };

/** Only what the phone page uses, so an unlocked phone reaches no more of this computer. */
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
  '/api/mirror/:id',
  '/api/recaps/:id',
  '/api/decisions/:id',
  '/api/asides/:id',
  '/api/plans/:id',
  '/api/annotations/:id',
  '/api/annotations/:id/:annotation',
  '/api/reply-suggestion',
  '/api/optimize-prompt',
  '/api/attachments',
  '/api/sessions',
  '/api/sessions/:id',
  '/api/sessions/:id/seen',
  '/api/sessions/:id/prompt',
  '/api/sessions/:id/stop',
  '/api/sessions/:id/rpc',
  '/api/sessions/:id/ui',
  '/api/sessions/:id/option',
  '/api/schedule/main-chat',
  '/api/schedule/:id',
  // `@`/`#` suggestions: names only, never contents.
  '/api/files',
  '/api/github/repos',
  '/api/github/pulls',
  '/api/file',
  '/api/device/challenge',
  '/api/device/passkey',
  '/api/device/unlock',
  '/api/push',
  '/api/*',
]);

/** What changes who gets in, or how: never served on the tailnet, even to a computer's page. */
const LOCAL_ONLY_ROUTES = Object.freeze(['/api/remote', '/api/backup', '/api/telegram']);
/** @param {string} path */
const isLocalOnly = (path) => LOCAL_ONLY_ROUTES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));

/** @type {WeakSet<Response>} */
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

/** @param {Request} req @returns {Promise<any>} */
const readJson = (req) =>
  req.json().catch(() => {
    throw new Refused(400, 'request body is not JSON');
  });

/** @param {any} c @returns {c is ConnectorChange} */
const isConnectorChange = (c) =>
  ['mcp', 'skill', 'setting'].includes(c?.kind) && typeof c.name === 'string' && c.name.length > 0 && (c.on === null || typeof c.on === 'boolean');

/** @param {Request} req */
const fileName = (req) => decodeURIComponent(req.headers.get('x-file-name') ?? 'file');

/** @param {unknown} input @param {'directory' | 'file'} kind @param {string} field */
async function existingPath(input, kind, field) {
  if (typeof input !== 'string' || !input.trim()) throw new Refused(400, `${field} is required`);
  const path = resolvePath(input.trim(), homedir());
  const info = await Bun.file(path).stat().catch(() => null);
  const ok = kind === 'directory' ? info?.isDirectory() : info?.isFile();
  if (!ok) throw new Refused(400, `${field} is not an existing ${kind}: ${path}`);
  return path;
}

/** @param {Request} req @param {string} base */
async function listing(req, base) {
  const dir = resolvePath(new URL(req.url).searchParams.get('dir') ?? '', base);
  const found = await listDirectory(dir).catch(() => {
    throw new Refused(404, `not a folder that can be read: ${dir}`);
  });
  return json({ dir, ...found });
}

/** @param {any} body */
function asCommand(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.type !== 'string') {
    throw new Refused(400, 'expected an omp command object with a string `type`');
  }
  return /** @type {Record<string, unknown>} */ (body);
}

/** @param {any} target @returns {ConversationTarget} */
function asTarget(target) {
  const optional = (/** @type {unknown} */ v) => v === null || v === undefined || typeof v === 'string';
  if (!target || typeof target !== 'object' || !optional(target.sessionFile) || !optional(target.session) || typeof target.cwd !== 'string') {
    throw new Refused(400, 'expected a target { sessionFile, session, cwd }');
  }
  if (!target.sessionFile && !target.session) throw new Refused(400, 'the target names no conversation');
  return { sessionFile: target.sessionFile ? resolve(target.sessionFile) : null, session: target.session || null, cwd: resolvePath(target.cwd, homedir()) };
}

/** Never a flag or path `gh` would read otherwise. @param {unknown} value */
function repoName(value) {
  if (typeof value !== 'string' || !REPO.test(value)) throw new Refused(400, 'expected a repository as owner/name');
  return value;
}

/** @param {URLSearchParams} params */
async function pullAt(params) {
  const repo = params.get('repo');
  return repo !== null ? { repo: repoName(repo) } : { cwd: await existingPath(params.get('cwd'), 'directory', 'cwd') };
}

/** @param {unknown} value */
function pullNumber(value) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Refused(400, 'expected a pull request number');
  return number;
}

/** @param {string | null} header @param {string} bootId @returns {number} */
function lastSeenSeq(header, bootId) {
  const [boot, seq] = (header ?? '').split(':');
  const n = Number(seq);
  return boot === bootId && Number.isInteger(n) && n > 0 ? n : 0;
}

/** `?follow=<id>:<seq>,…`; null follows every session. @param {URLSearchParams} params @returns {Map<string, number> | null} */
function followed(params) {
  const value = params.get('follow');
  if (value === null) return null;
  /** @type {Map<string, number>} */
  const cursors = new Map();
  for (const part of value ? value.split(',') : []) {
    const match = /^([\w-]+):(\d+)$/.exec(part);
    if (!match) throw new Refused(400, 'expected follow=<session>:<seq>,…');
    cursors.set(match[1], Number(match[2]));
  }
  return cursors;
}

/**
 * Gzips only `json`-built answers: buffering a streamed file whole would let a huge file hold the daemon's memory.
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
    err instanceof Refused || err instanceof BackupRefused
      ? err.status
      : err instanceof SessionNotRunning
        ? 409
        : err instanceof GithubError
          ? 502
          : 500;
  if (status === 500) console.error('[daemon]', err);
  return json({ error: err instanceof Error ? err.message : String(err) }, status);
}

/** @param {string} hostname @param {number} port @returns {Listener} */
const loopbackListener = (hostname, port) => ({ hostname, port, hosts: LOOPBACK_HOSTS, admit: null, remote: false, tls: null });

/** @import { Backups } from './backup.js' */
/**
 * @typedef {{ hub: Hub, history: History, scratchpads: Scratchpads, attachments: Attachments, workspaces: Workspaces, origins: OriginsStore, unread: UnreadStore, pins: PinsStore, forks: ForksStore, forker: Forker, decisions: DecisionReviews, plans: Plans, annotations: Annotations, asides: Asides, recaps: RecapsStore, modelRates: ModelRates, settings: SettingsStore, github: Github, delivery: Delivery, bugbot: BugbotStore, schedule: Schedule, problems: Problems, telegram: Telegram, mirror: MirrorStore, orchestrator: OrchestratorStore, accountPicks: AccountPicksStore, setup: Setup, remote: RemoteAccess, deviceLock: DeviceLock, push: PushStore, terminals: Terminals, asks: Asks, suggestReply: SuggestReply, optimizePrompt: OptimizePrompt, restart: () => void, updates: Updates, risks: Risks, improvements: Improvements, stats: Stats, connectors: Connectors, accounts: Accounts, backups: Backups, token: string, root: string, config: DaemonConfig }} DaemonOptions
 */

/** @param {DaemonOptions} options */
export function createDaemon({ hub, history, scratchpads, attachments, workspaces, origins, unread, pins, forks, forker, decisions, plans, annotations, asides, recaps, modelRates, settings, github, delivery, bugbot, schedule, problems, telegram, mirror, orchestrator, accountPicks, setup, remote, deviceLock, push, terminals, asks, suggestReply, optimizePrompt, restart, updates, risks, improvements, stats, connectors, accounts, backups, token, root, config }) {
  const rootDir = resolve(root);
  const pageFiles = PAGE_FILES.map((page) => resolve(rootDir, page));
  const workbenchPage = resolve(rootDir, 'index.html');
  const phoneWorker = resolve(rootDir, `.${PHONE_WORKER}`);
  const staticDirs = STATIC_DIRS.map((dir) => resolve(rootDir, dir));
  const uiVersion = createUiVersion(rootDir);
  /** Compressed once per file version; all of the UI fits in memory. @type {Map<string, { etag: string, bytes: Uint8Array<ArrayBuffer> }>} */
  const packed = new Map();

  /** @type {Map<string, { write: (chunk: string) => void, watches: Map<string, () => void> }>} */
  const streams = new Map();
  /** @param {string} journal */
  const isConversation = (journal) => history.isJournal(journal) || hub.wrote(journal);
  const subagents = createSubagents({ isConversation, isAwake: (journal) => hub.writing(journal) !== null });

  /** @param {Request} req @param {Server<undefined>} srv @param {boolean} phone */
  async function stream(req, srv, phone) {
    const cursors = followed(new URL(req.url).searchParams);
    srv.timeout(req, 0); // an event stream is idle between events; Bun would close it after 10 s
    const ui = await uiVersion.current();
    const streamId = crypto.randomUUID();
    /** @param {SessionEvent} event */
    const wanted = (event) => !cursors || event.kind === 'session' || cursors.has(event.session);
    /** @type {() => void} */
    let stop = () => {};
    const body = new ReadableStream({
      start(controller) {
        const write = (/** @type {string} */ chunk) => controller.enqueue(chunk);
        write('retry: 1000\n\n');
        const lastSeen = lastSeenSeq(req.headers.get('last-event-id'), hub.bootId);
        /** @type {SessionEvent[]} */
        let replay = [];
        if (!cursors) replay = [...hub.since(lastSeen)];
        else if (cursors.size > 0) {
          // Everything up to Last-Event-ID was delivered in order: a followed session's cursor is at least that.
          for (const [id, seq] of cursors) cursors.set(id, Math.max(seq, lastSeen));
          replay = [...hub.since(Math.min(...cursors.values()))].filter((event) => event.seq > (cursors.get(event.session) ?? Infinity));
        }
        write(`data: ${JSON.stringify({ kind: 'hello', bootId: hub.bootId, seq: hub.latest(), replay: replay.length, sessions: hub.list(), unread: unread.all(), unreadFrom: unread.starts(), pinned: pins.all(), forks: forks.all(), settings: settings.all(), bugbot: bugbot.all(), schedule: schedule.view(), problems: problems.all(), telegram: phone ? null : telegram.view(), mirror: mirror.choices(), orchestrator: phone ? null : orchestrator.view(), accountPicks: phone ? {} : accountPicks.all(), login: phone ? null : setup.login.state(), ui, activity: hub.activity(), remote: remote.state(), update: updates.state(), risks: risks.state(), improvements: phone ? NO_IMPROVEMENTS : improvements.view(), terminals: phone ? [] : terminals.list(), workspaces: workspaces.all(), origins: origins.all(), recaps: recaps.all(), modelRates: modelRates.all(), ask: phone ? null : asks.current(), stream: streamId })}\n\n`);
        const send = (/** @type {SessionEvent} */ event) => {
          const data = JSON.stringify(event);
          const sent = data.length < STREAM_EVENT_MAX_CHARS ? data : JSON.stringify(/** @type {LargeEvent} */ ({ kind: 'large', session: event.session, seq: event.seq }));
          write(`id: ${hub.bootId}:${event.seq}\ndata: ${sent}\n\n`);
        };
        for (const event of replay) send(event);
        // No id: these events are not part of the replayable log (see wire.js).
        const data = (/** @type {object} */ event) => write(`data: ${JSON.stringify(event)}\n\n`);
        const offs = [
          hub.subscribe((event) => {
            if (wanted(event)) send(event);
          }),
          history.watch(() => data({ kind: 'history' })),
          unread.subscribe((marks) => data({ kind: 'unread', unread: marks, from: unread.starts() })),
          pins.subscribe((/** @type {Pinned} */ pinned) => data({ kind: 'pins', pinned })),
          origins.subscribe((/** @type {Origins} */ all) => data({ kind: 'origins', origins: all })),
          workspaces.subscribe((/** @type {readonly Workspace[]} */ all) => data({ kind: 'workspaces', workspaces: all })),
          forks.subscribe((/** @type {Forks} */ all) => data({ kind: 'forks', forks: all })),
          decisions.subscribe((/** @type {string} */ ompId, /** @type {Reviews} */ reviews) => data({ kind: 'decisions', ompId, reviews })),
          recaps.subscribe((/** @type {string} */ ompId, /** @type {RecapState} */ state) => data({ kind: 'recap', ompId, state })),
          modelRates.subscribe((/** @type {ModelRateBook} */ rates) => data({ kind: 'model-rates', rates })),
          asides.subscribe((/** @type {string} */ ompId, /** @type {Aside[]} */ all) => data({ kind: 'asides', ompId, asides: all })),
          plans.subscribe((/** @type {string} */ ompId, /** @type {Plan | null} */ plan) => data({ kind: 'plan', ompId, plan })),
          annotations.subscribe((/** @type {string} */ ompId, /** @type {Annotation[]} */ all) => data({ kind: 'annotations', ompId, annotations: all })),
          settings.subscribe((/** @type {DaemonSettings} */ all) => data({ kind: 'settings', settings: all })),
          bugbot.subscribe((/** @type {readonly BugbotWatch[]} */ watches) => data({ kind: 'bugbot', watches })),
          schedule.subscribe((/** @type {ScheduleView} */ view) => data({ kind: 'schedule', ...view })),
          problems.subscribe((/** @type {readonly ProblemReport[]} */ reports) => data({ kind: 'problems', reports })),
          mirror.subscribe((/** @type {MirrorChoices} */ choices) => data({ kind: 'mirror', mirror: choices })),
          connectors.subscribe(() => data({ kind: 'connectors' })),
          hub.onActivity((/** @type {string} */ session, /** @type {SessionActivity | null} */ activity) => data({ kind: 'activity', session, activity })),
          remote.subscribe((/** @type {RemoteState} */ state) => data({ kind: 'remote', ...state })),
          updates.subscribe((/** @type {UpdateState | null} */ update) => data({ kind: 'update', update })),
          risks.subscribe((/** @type {RiskNotice[]} */ crossed) => data({ kind: 'risks', risks: crossed })),
          ...(phone
            ? []
            : [
                scratchpads.subscribe((/** @type {string} */ id, /** @type {Scratchpad} */ pad) => data({ kind: 'scratchpad', id, ...pad })),
                telegram.subscribe((/** @type {TelegramView} */ view) => data({ kind: 'telegram', ...view })),
                orchestrator.subscribe((/** @type {OrchestratorView | null} */ view) => data({ kind: 'orchestrator', orchestrator: view })),
                accounts.subscribe(() => data({ kind: 'accounts' })),
                accountPicks.subscribe((/** @type {AllAccountPicks} */ picks) => data({ kind: 'account-picks', picks })),
                setup.login.subscribe((/** @type {LoginState | null} */ login) => data({ kind: 'login', login })),
                improvements.subscribe((/** @type {ImprovementsView} */ view) => data({ kind: 'improvements', ...view })),
                terminals.subscribe((/** @type {TerminalInfo[]} */ all) => data({ kind: 'terminals', terminals: all })),
                asks.subscribe((/** @type {AskState | null} */ state) => data({ kind: 'ask', state })),
              ]),
        ];
        /** @type {Map<string, () => void>} */
        const watches = new Map();
        streams.set(streamId, { write, watches });
        const release = deviceLock.streaming(req);
        const heartbeat = setInterval(() => write(': ping\n\n'), HEARTBEAT_MS);
        stop = () => {
          clearInterval(heartbeat);
          for (const off of offs) off();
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
    if (!session) throw new Refused(404, 'no such session');
    return session;
  }

  /** @param {BunRequest} req */
  function ompIdOf(req) {
    if (!OMP_ID.test(req.params.id)) throw new Refused(404, 'no such conversation');
    return req.params.id;
  }

  /** @param {BunRequest} req */
  function padOf(req) {
    if (!PAD_ID.test(req.params.id)) throw new Refused(404, 'no such scratchpad');
    return req.params.id;
  }

  /** @param {BunRequest} req */
  function workspaceOf(req) {
    if (!WORKSPACE_ID.test(req.params.id)) throw new Refused(404, 'no such workspace');
    return req.params.id;
  }

  /** @param {URL} url @param {boolean} secure */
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

  /** @param {Request} req @param {string} pathname @param {boolean} remote */
  async function serveStatic(req, pathname, remote) {
    const workbench = !remote || deviceLock.admitsComputers();
    let decoded;
    try {
      decoded = decodeURIComponent(pathname === '/' ? '/index.html' : pathname === '/phone' ? '/phone.html' : pathname);
    } catch {
      return text('bad path', 400);
    }
    // Check the allowlist on the resolved file, never the raw path: `/src/..%2f…` passes a prefix test.
    const vendor = Object.hasOwn(VENDOR_FILES, decoded.slice(1)) ? VENDOR_FILES[decoded.slice(1)] : undefined;
    const path = resolve(rootDir, vendor ?? `.${decoded}`);
    const page = pageFiles.includes(path);
    const allowed = (vendor !== undefined || page || staticDirs.some((dir) => path.startsWith(dir + sep))) && (workbench || path !== workbenchPage);
    const type = CONTENT_TYPES[extname(path)];
    const file = Bun.file(path);
    if (!allowed || !type || !(await file.exists())) return text('not found', 404);
    if (page) {
      const html = await file.text();
      return new Response(html, { headers: { ...BASE_HEADERS, 'content-type': type, 'content-security-policy': pagePolicy(html) } });
    }
    // The phone worker serves the phone page outside its folder and may replace an impostor's origin-wide worker.
    const scope = /** @type {Record<string, string>} */ (path === phoneWorker ? { 'service-worker-allowed': '/' } : {});
    const { size, mtimeMs } = await file.stat();
    const etag = `W/"${size.toString(36)}-${Math.trunc(mtimeMs).toString(36)}"`;
    const headers = { ...BASE_HEADERS, ...UI_CACHE, etag, 'content-type': type, ...scope };
    if (req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    if (!COMPRESSIBLE.has(extname(path)) || !/\bgzip\b/.test(req.headers.get('accept-encoding') ?? '')) return new Response(file, { headers });
    let entry = packed.get(path);
    if (entry?.etag !== etag) packed.set(path, (entry = { etag, bytes: Bun.gzipSync(await file.bytes()) }));
    return new Response(entry.bytes, { headers: { ...headers, 'content-encoding': 'gzip' } });
  }

  /** @param {Listener} listener @returns {Server<undefined>} */
  function serve(listener) {
    /** @param {Server<undefined>} srv */
    const names = (srv) => listener.hosts.map((host) => `${host}:${srv.port ?? listener.port}`);
    const scheme = listener.tls ? 'https' : 'http';

    /**
     * @param {Partial<Record<string, Handler>> | Handler} methods
     * @param {DeviceNeeds | ((req: Request) => Promise<DeviceNeeds>)} [device]
     * @returns {Handler}
     */
    const api = (methods, device = 'unlocked') => async (req, srv) => {
      const verdict = checkApiRequest({ method: req.method, headers: req.headers, names: names(srv), scheme, token });
      if (!verdict.ok) return json({ error: verdict.error }, verdict.status);
      if (backups.restoring()) return json({ error: 'Restoring backup. Reconnecting shortly.' }, 503);
      const needs = listener.remote ? (typeof device === 'function' ? await device(req) : device) : 'open';
      if (needs !== 'open') {
        const refused = await deviceLock.check(req, remote.site(), srv.requestIP(req)?.address ?? '', needs === 'view');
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
    /** @param {Partial<Record<string, Handler>>} methods */
    const viewing = (methods) => api(methods, 'view');
    /** Resuming a known conversation counts as viewing; starting or forking needs the passkey. @param {Request} req @returns {Promise<DeviceNeeds>} */
    const wakesOnly = async (req) => {
      if (req.method !== 'POST') return 'unlocked';
      const body = await req.clone().json().catch(() => null);
      if (typeof body?.resume !== 'string' || body.fork != null || body.prompt != null) return 'unlocked';
      return isConversation(resolvePath(body.resume.trim(), homedir())) ? 'view' : 'unlocked';
    };
    /** @param {Request} req @returns {Promise<DeviceNeeds>} */
    const readsOnly = async (req) => {
      const body = await req.clone().json().catch(() => null);
      return READ_COMMANDS.has(body?.type) ? 'view' : 'unlocked';
    };
    /** A new push subscription needs the passkey (it hears every conversation). @param {Request} req @returns {Promise<DeviceNeeds>} */
    const resendsOnly = async (req) => (req.method === 'PUT' && push.kept(await req.clone().json().catch(() => null)) ? 'view' : 'unlocked');
    /** Pages not known to be a computer's are trimmed as a phone's are. @param {Request} req */
    const phonePage = (req) => listener.remote && deviceLock.kindOf(req) !== 'computer';
    const deviceSite = () => {
      const site = listener.remote ? remote.site() : null;
      if (!site) throw new Refused(404, 'no such route');
      return site;
    };

    /** @template {(req: any, srv: Server<undefined>) => Response | Promise<Response>} H @param {H} handler @returns {H} */
    const gated = (handler) => {
      const admit = listener.admit;
      if (!admit) return handler;
      return /** @type {H} */ (
        async (/** @type {Request} */ req, /** @type {Server<undefined>} */ srv) =>
          (await admit(req, srv)) ? handler(req, srv) : text('Forbidden: only the owner’s own devices may connect.', 403)
      );
    };
    /** @template {(req: any, srv: Server<undefined>) => Response | Promise<Response>} H @param {H} handler @returns {H} */
    const evicting = (handler) =>
      /** @type {H} */ (
        (/** @type {Request} */ req, /** @type {Server<undefined>} */ srv) =>
          req.headers.get('service-worker') === 'script' && new URL(req.url).pathname !== PHONE_WORKER
            ? new Response(EVICTING_WORKER, { headers: EVICTING_HEADERS })
            : handler(req, srv)
      );

    /** @param {Request} req @param {string} key */
    const tally = (req, key) => {
      stats.count(key);
      if (phonePage(req)) stats.count(`phone:${key}`);
    };
    /** @param {string} path @param {Handler} handler @returns {Handler} */
    const counted = (path, handler) => async (req, srv) => {
      const res = await handler(req, srv);
      if (res.status < 400) tally(req, `${req.method} ${path}`);
      return res;
    };

    /** omp-backed account requests queue past Bun's 10 s idle cut-off. @param {Handler} handler @returns {Handler} */
    const queued = (handler) => async (req, srv) => {
      srv.timeout(req, 120);
      return handler(req, srv);
    };
    /** @param {Request} req @param {string} key */
    const field = async (req, key) => {
      const value = (await readJson(req))?.[key];
      if (typeof value !== 'string') throw new Refused(400, `expected { ${key}: string }`);
      return value.trim();
    };

    /** @param {Handler} handler */
    const transfer = (handler) => async (/** @type {Parameters<Handler>[0]} */ req, /** @type {Server<undefined>} */ srv) => {
      srv.timeout(req, 0);
      return handler(req, srv);
    };

    /** @type {Record<string, Handler>} */
    const routes = {
        '/api/stream': api({ GET: (req, srv) => stream(req, srv, phonePage(req)) }),
        '/api/events/:seq': api({
          GET: (req) => {
            const event = hub.event(Number(req.params.seq));
            if (!event) throw new Refused(404, 'no such event: the log no longer keeps it');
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
            if (project !== null && !isAbsolute(project)) throw new Refused(400, 'expected an absolute `project`');
            return json(await connectors.view(project));
          },
          PUT: async (req) => {
            const { project, changes, suggested } = (await readJson(req)) ?? {};
            if ((project !== null && !(typeof project === 'string' && isAbsolute(project))) || !Array.isArray(changes) || !changes.every(isConnectorChange)) {
              throw new Refused(400, 'expected { project: string | null, changes: ConnectorChange[] }');
            }
            await connectors.change(project, changes, suggested === true ? 'you, from a suggestion' : 'you');
            return noContent();
          },
        }),
        '/api/connectors/suggest': api({
          POST: async (req) => {
            const project = (await readJson(req))?.project;
            if (!(typeof project === 'string' && isAbsolute(project))) throw new Refused(400, 'expected { project: string }');
            return json({ proposals: await connectors.suggest(project) });
          },
        }),
        '/api/accounts': api({ GET: queued(async () => json(await accounts.view())) }),
        '/api/accounts/names': api({
          PUT: queued(async (req) => {
            const { key, name } = (await readJson(req)) ?? {};
            if (typeof key !== 'string' || typeof name !== 'string') throw new Refused(400, 'expected { key: string, name: string }');
            await accounts.rename(key, name);
            return noContent();
          }),
        }),
        '/api/accounts/:provider': api({
          PUT: queued(async (req) => {
            const { mode, order = null } = (await readJson(req)) ?? {};
            if ((mode !== 'balance' && mode !== 'fallback') || !(order === null || (Array.isArray(order) && order.every((k) => typeof k === 'string')))) {
              throw new Refused(400, "expected { mode: 'balance' | 'fallback', order?: string[] }");
            }
            await accounts.choose(req.params.provider, mode, order);
            return noContent();
          }),
        }),
        '/api/accounts/:provider/:credentialId': api({
          DELETE: queued(async (req) => {
            const credentialId = Number(req.params.credentialId);
            if (!Number.isInteger(credentialId)) throw new Refused(404, 'no such account');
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
            if (typeof question !== 'string' || !question.trim()) throw new Refused(400, 'expected { question: string }');
            return json(asks.start(question.trim()));
          },
          DELETE: () => {
            asks.dismiss();
            return noContent();
          },
        }),
        '/api/ask/seen': api({
          POST: () => {
            asks.seen();
            return noContent();
          },
        }),
        '/api/reply-suggestion': viewing({
          POST: async (req) => {
            const { prompts, reply } = (await readJson(req)) ?? {};
            if (!Array.isArray(prompts) || !prompts.every((p) => typeof p === 'string') || typeof reply !== 'string' || !reply.trim()) {
              throw new Refused(400, 'expected { prompts: string[], reply: string }');
            }
            return json({ text: await suggestReply(prompts, reply) });
          },
        }),
        '/api/optimize-prompt': viewing({
          POST: transfer(async (req) => {
            const { text } = (await readJson(req)) ?? {};
            if (typeof text !== 'string' || !text.trim() || text.length > MAX_DRAFT_CHARS) throw new Refused(400, `expected { text: string } of at most ${MAX_DRAFT_CHARS} characters`);
            if (!settings.all().promptOptimizer) throw new Refused(409, 'Optimize is off in Settings');
            // One JSON line per rewrite GEPA tries, then `result` or `error`: the window shows the search as it goes.
            const stop = new AbortController();
            const signal = AbortSignal.any([req.signal, stop.signal]);
            const body = new ReadableStream({
              start(controller) {
                const write = (/** @type {object} */ line) => signal.aborted || controller.enqueue(`${JSON.stringify(line)}\n`);
                optimizePrompt(text, signal, (candidate) => write({ candidate }))
                  .then(
                    (result) => write({ result }),
                    (err) => write({ error: err instanceof Error ? err.message : String(err) }),
                  )
                  .finally(() => signal.aborted || controller.close());
              },
              cancel: () => stop.abort(),
            });
            return new Response(body, { headers: { ...BASE_HEADERS, 'content-type': 'application/x-ndjson' } });
          }),
        }),
        '/api/history/archive': api({
          POST: async (req) => {
            const { file } = (await readJson(req)) ?? {};
            // omp must not write a journal while it moves: an idle session goes to sleep first.
            const running = typeof file === 'string' ? hub.writing(resolve(file)) : null;
            if (running && !hub.idle(running.id)) throw new Refused(409, 'the agent is working on it; archive it once it is done');
            if (running) await hub.get(running.id)?.close();
            return json({ file: await history.archive(file) });
          },
        }),
        '/api/conversation': api({
          GET: async (req) => {
            const file = new URL(req.url).searchParams.get('file') ?? '';
            // A journal this daemon's sessions wrote may be anywhere; others must be listed ones.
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
            if (!Number.isFinite(at)) throw new Refused(400, 'expected { at: a time in daemon milliseconds }');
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
        '/api/mirror/models': api({ GET: async () => json({ models: await mirror.models() }) }),
        '/api/mirror/:id': api({
          PUT: async (req) => {
            const on = (await readJson(req))?.on;
            if (typeof on !== 'boolean') throw new Refused(400, 'expected { on: boolean }');
            await mirror.choose(ompIdOf(req), on);
            return noContent();
          },
        }),
        '/api/orchestrator/info': api({
          GET: queued(async () => json(await orchestrator.info())),
        }),
        '/api/orchestrator/workflows': api({
          GET: queued(async (req) => {
            const params = new URL(req.url).searchParams;
            const status = params.get('status') ?? undefined;
            const tag = params.get('tag') ?? undefined;
            const limitRaw = params.get('limit');
            const limit = limitRaw && Number.isInteger(Number(limitRaw)) ? Number(limitRaw) : undefined;
            return json(await orchestrator.listWorkflows({ ...(status ? { status } : {}), ...(tag ? { tag } : {}), ...(limit ? { limit } : {}) }));
          }),
          POST: queued(async (req) => {
            const body = (await readJson(req)) ?? {};
            const target = body.target == null ? null : asTarget(body.target);
            return json(await orchestrator.startWorkflow(body, target), 201);
          }),
        }),
        '/api/orchestrator/workflows/:id': api({
          GET: queued(async (req) => json(await orchestrator.readWorkflow(req.params.id))),
        }),
        '/api/orchestrator/workflows/:id/signal': api({
          POST: queued(async (req) => {
            const body = (await readJson(req)) ?? {};
            if (typeof body.wait !== 'string' || !body.wait || !body.value || typeof body.value !== 'object') {
              throw new Refused(400, 'expected { wait: string, value: object }');
            }
            return json(await orchestrator.signalWorkflow(req.params.id, body.wait, body.value));
          }),
        }),
        '/api/orchestrator/workflows/:id/cancel': api({
          POST: queued(async (req) => {
            const body = (await readJson(req)) ?? {};
            return json(await orchestrator.cancelWorkflow(req.params.id, typeof body.reason === 'string' ? body.reason : undefined));
          }),
        }),
        '/api/orchestrator/workflows/:id/resume': api({
          POST: queued(async (req) => json(await orchestrator.resumeWorkflow(req.params.id))),
        }),
        '/api/orchestrator/campaigns': api({
          GET: queued(async () => json({ campaigns: await orchestrator.listCampaigns() })),
        }),
        '/api/orchestrator/campaigns/:id': api({
          GET: queued(async (req) => {
            const params = new URL(req.url).searchParams;
            return json(
              await orchestrator.getCampaign({
                campaignId: req.params.id,
                includeDiff: params.get('diff') === '1',
                includeVerify: params.get('verify') === '1',
              }),
            );
          }),
        }),
        '/api/orchestrator/campaigns/:id/control': api({
          POST: queued(async (req) => {
            const body = (await readJson(req)) ?? {};
            if (!Number.isInteger(body.expectedRevision) || typeof body.verb !== 'string') {
              throw new Refused(400, 'expected { expectedRevision: integer, verb: string }');
            }
            return json(
              await orchestrator.controlCampaign({
                campaignId: req.params.id,
                expectedRevision: body.expectedRevision,
                verb: body.verb,
                addSecs: Number.isInteger(body.addSecs) ? body.addSecs : undefined,
              }),
            );
          }),
        }),
        '/api/orchestrator/campaigns/:id/steer': api({
          POST: queued(async (req) => {
            const body = (await readJson(req)) ?? {};
            if (!Number.isInteger(body.expectedRevision) || typeof body.text !== 'string' || !body.text.trim()) {
              throw new Refused(400, 'expected { expectedRevision: integer, text: string }');
            }
            return json(await orchestrator.steerCampaign({ campaignId: req.params.id, expectedRevision: body.expectedRevision, text: body.text.trim() }));
          }),
        }),
        '/api/orchestrator/campaigns/:id/verify': api({
          GET: queued(async (req) => json(await orchestrator.verifyCampaign(req.params.id))),
        }),
        '/api/account-picks/:id': api({
          PUT: async (req) => {
            const id = ompIdOf(req);
            const { provider, key } = (await readJson(req)) ?? {};
            if (typeof provider !== 'string' || !isAccountPicks({ [provider]: key })) throw new Refused(400, 'expected { provider: string, key: string | null }');
            if (key !== null) await accounts.checkPick(provider, key);
            await accountPicks.choose(id, provider, key, inherited(forks.all(), accountPicks.all(), id) ?? {});
            return noContent();
          },
        }),
        '/api/decisions/:id': api({ GET: async (req) => json({ reviews: await decisions.reviews(ompIdOf(req)) }) }),
        '/api/asides/:id': api({ GET: async (req) => json({ asides: await asides.list(ompIdOf(req)) }) }),
        '/api/recaps/:id': api({
          POST: async (req) => {
            const id = ompIdOf(req);
            const { file } = (await readJson(req)) ?? {};
            if (typeof file !== 'string' || !file) throw new Refused(400, 'expected { file: the conversation\'s journal }');
            // As /api/conversation: unlisted journals only if this daemon wrote them.
            const conversation = hub.wrote(resolve(file)) ? await readConversation(resolve(file)) : await history.conversation(file);
            if (conversation.id !== id) throw new Refused(400, 'that journal is another conversation\'s');
            const running = hub.writing(resolve(file));
            if (!recaps.request(conversation, running !== null && hub.working(running.id))) throw new Refused(409, 'nothing to recap: the conversation has no message of yours yet');
            return noContent();
          },
        }),
        '/api/plans': api({ GET: async () => json({ plans: await plans.list() }) }),
        '/api/plans/:id': api({ GET: async (req) => json({ plan: await plans.plan(ompIdOf(req)) }) }),
        '/api/annotations/:id': api({
          GET: async (req) => json({ annotations: await annotations.list(ompIdOf(req)) }),
          POST: async (req) => {
            const annotation = await annotations.add(ompIdOf(req), await readJson(req));
            tally(req, `annotation:${annotation.kind}`);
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
            if (!isSettingsPatch(patch)) throw new Refused(400, "expected some of the daemon's settings (daemon/settings.js), each with a value it may take");
            if (listener.remote && ACCESS_SETTINGS.some((key) => key in patch)) throw new Refused(403, 'remote access is set on the screen of the computer running Cockpit only');
            await settings.set(patch);
            return json(settings.all());
          },
        }),
        '/api/remote': api({ GET: () => json(remote.info()) }),
        '/api/remote/enrol': api({
          POST: async (req) => {
            const { kind, address } = (await readJson(req)) ?? {};
            if (!isDeviceKind(kind) || typeof address !== 'string') throw new Refused(400, "expected { kind: 'phone' | 'computer', address: string }");
            return json(await remote.enrol(kind, address));
          },
        }),
        '/api/remote/tailnet': api({ GET: async () => json({ devices: await remote.devices() }) }),
        '/api/remote/certificate': api({
          POST: async (req) => {
            const to = (await readJson(req))?.to;
            if (typeof to !== 'string') throw new Refused(400, 'expected { to: string }');
            await remote.sendCertificate(to);
            return noContent();
          },
        }),
        '/api/remote/sign-in': api({
          POST: async (req) => {
            const to = (await readJson(req))?.to;
            if (typeof to !== 'string') throw new Refused(400, 'expected { to: string }');
            await remote.sendSignIn(to);
            return noContent();
          },
        }),
        '/api/remote/certificate/renew': api({
          POST: async () => {
            await remote.renewCertificate();
            return noContent();
          },
        }),
        '/api/remote/devices/:id': api({
          DELETE: async (req) => {
            const id = req.params.id;
            if (!(await deviceLock.remove(id))) throw new Refused(404, 'no such device');
            await push.forgetDevice(id);
            // A linked chat prompts agents without any passkey, and links do not say which device set them up.
            await telegram.forgetLinks();
            // An open page holds its stream: cut every connection so the removed device's finds itself locked.
            await remote.reopen();
            return noContent();
          },
        }),
        '/api/device/challenge': api(
          {
            GET: (req, srv) => {
              const site = deviceSite();
              return json({ challenge: deviceLock.challenge(), rpId: site.rpId, passkeys: deviceLock.passkeys(site.rpId, srv.requestIP(req)?.address ?? '') });
            },
          },
          'open',
        ),
        '/api/device/passkey': api(
          {
            POST: async (req, srv) => {
              if (!(await deviceLock.register(deviceSite(), await readJson(req), srv.requestIP(req)?.address ?? ''))) throw new Refused(403, 'passkey refused: open a new sign-in link from Settings → Remote access on the computer running Cockpit');
              return json({}, 201);
            },
          },
          'open',
        ),
        '/api/device/unlock': api(
          {
            POST: async (req, srv) => {
              const unlock = await deviceLock.unlock(deviceSite(), srv.requestIP(req)?.address ?? '', await readJson(req));
              if (!unlock) throw new Refused(403, 'passkey refused');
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
              if (!isSubscription(subscription)) throw new Refused(400, 'expected { endpoint: an https URL, p256dh: a P-256 public key, auth: 16 bytes }, keys in base64url');
              await push.subscribe(subscription, deviceLock.passkeyOf(req));
              return noContent();
            },
            DELETE: async (req) => {
              const endpoint = (await readJson(req))?.endpoint;
              if (typeof endpoint !== 'string') throw new Refused(400, 'expected { endpoint: string }');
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
            if (provider !== null && typeof provider !== 'string') throw new Refused(400, 'expected { provider?: string }');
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
            if (typeof body?.line !== 'string' || body.line.includes('\n')) throw new Refused(400, 'expected { line: string } (one line)');
            setup.login.input(body.line);
            return noContent();
          },
        }),
        '/api/scratchpads': api({
          GET: async (req) => {
            const query = new URL(req.url).searchParams.get('q');
            return json({ pads: query ? await scratchpads.find(query) : await scratchpads.list() });
          },
        }),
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
              throw new Refused(400, 'expected { text: string, base: string }');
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
            if (!asset || !file || !(await file.exists())) throw new Refused(404, 'no such file');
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
            if (body.name != null && name === null) throw new Refused(400, 'a workspace name is 1 to 40 characters, none of them control characters');
            return json(workspaces.create(name), 201);
          },
        }),
        '/api/workspaces/:id': api({
          PATCH: async (req) => {
            const name = workspaceName((await readJson(req))?.name);
            if (name === null) throw new Refused(400, 'a workspace name is 1 to 40 characters, none of them control characters');
            if (!workspaces.rename(workspaceOf(req), name)) throw new Refused(404, 'no such workspace');
            return noContent();
          },
          PUT: async (req) => {
            const id = workspaceOf(req);
            const { tree, base } = (await readJson(req)) ?? {};
            if (!isValidTree(tree) || !(Number.isInteger(base) && base >= 0)) {
              throw new Refused(400, 'expected { tree: a layout or null, base: the rev it was made from }');
            }
            const result = workspaces.save(id, tree, base);
            if (!result.ok) return json({ error: 'the workspace changed since this layout was loaded', current: result.current }, 409);
            return json({ rev: result.rev });
          },
          DELETE: async (req) => {
            const removed = workspaces.remove(workspaceOf(req));
            if (removed === 'missing') throw new Refused(404, 'no such workspace');
            if (removed === 'last') throw new Refused(409, 'the last workspace cannot be deleted');
            // Its terminals' shells end with it, unless another workspace shows them.
            const shown = new Set(workspaces.all().flatMap((w) => listLeaves(w.tree).map((l) => l.params?.terminal)));
            const ended = listLeaves(removed.tree).flatMap((l) => (l.widget === 'terminal' && typeof l.params?.terminal === 'string' && !shown.has(l.params.terminal) ? [l.params.terminal] : []));
            await Promise.all(ended.map((id) => terminals.end(id).catch(() => {}))); // one that has ended already
            return noContent();
          },
        }),
        '/api/workspaces/:id/windows': api({
          POST: async (req) => {
            /** @type {any} */
            const leaf = (await readJson(req))?.leaf;
            if (leaf?.kind !== 'leaf' || !isValidTree(leaf)) throw new Refused(400, 'expected { leaf: a window }');
            const added = workspaces.addWindow(workspaceOf(req), /** @type {Leaf} */ (leaf));
            if (added === 'missing') throw new Refused(404, 'no such workspace');
            if (added === 'there') throw new Refused(409, 'that window is in this workspace already');
            return noContent();
          },
        }),
        '/api/sessions': api(
          {
            GET: () => json({ sessions: hub.list() }),
            POST: async (req) => {
              const body = await readJson(req);
              const cwd = await existingPath(body?.cwd, 'directory', 'cwd');
              if (body?.resume != null && body?.fork != null) throw new Refused(400, 'resume and fork cannot be combined');
              if (body?.prompt != null && (body?.fork == null || typeof body.prompt !== 'string')) throw new Refused(400, 'a prompt goes with a fork, as a string');
              if (body?.harness != null && body.harness !== 'omp' && body.harness !== 'agy') throw new Refused(400, "harness is 'omp' or 'agy'");
              // A conversation without messages is replaced rather than resumed, so the picks shown for it come along.
              if (body?.accounts != null && (body?.resume != null || body?.fork != null || !isAccountPicks(body.accounts))) throw new Refused(400, 'accounts, { provider: key | null }, go with a new conversation only');
              /** @type {AccountPicks | null} */
              const picked = body?.accounts != null && Object.keys(body.accounts).length ? body.accounts : null;
              const resume = body?.resume == null ? null : await existingPath(body.resume, 'file', 'resume');
              const fork = body?.fork == null ? null : await existingPath(body.fork, 'file', 'fork');
              if (fork && hub.harnessOf(fork) === 'agy') throw new Refused(409, 'an Antigravity conversation cannot be forked');
              if (resume && history.isArchived(resume)) throw new Refused(409, 'the conversation is archived: restore it to carry it on');
              const running = resume && hub.writing(resume);
              if (running) return json({ session: running });
              const workspace = typeof body?.workspace === 'string' && workspaces.all().some((w) => w.id === body.workspace) ? body.workspace : null;
              const session = fork ? await forker.fork({ cwd, file: fork, prompt: body?.prompt ?? null }) : hub.create({ cwd, resume, fork: null, harness: body?.harness ?? 'omp', accounts: picked });
              if (workspace && !resume) origins.expect(session.id, workspace);
              if (picked) accountPicks.expect(session.id, picked);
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
        // Answers once the agent took the message, which may wait past Bun's 10 s idle cut-off (compaction).
        '/api/sessions/:id/prompt': api({
          POST: async (req, srv) => {
            srv.timeout(req, 0);
            const session = sessionOf(req);
            // `mirror` follows the toggle as the user saw it when sending: the text to mirror, or false. Not `message`, which can
            // carry a queued message sent while the toggle was off.
            const { message, behavior = null, mirror: mirrored = null } = (await readJson(req)) ?? {};
            if (typeof message !== 'string' || !(behavior === null || behavior === 'steer' || behavior === 'followUp') || !(mirrored === null || mirrored === false || typeof mirrored === 'string')) {
              throw new Refused(400, "expected { message: string, behavior?: 'steer' | 'followUp', mirror?: string | false }");
            }
            const result = await session.prompt(message, behavior);
            if (result.ok && mirrored !== null) void mirror.prompted(session.meta(), mirrored, hub.providerOf(session.meta().id));
            tally(req, `rpc:${promptKind(message, behavior)}`);
            return json(result);
          },
        }),
        '/api/sessions/:id/stop': api({
          POST: async (req, srv) => {
            srv.timeout(req, 0);
            const result = await sessionOf(req).stop();
            tally(req, 'rpc:abort_and_restore_queue');
            return json(result);
          },
        }),
        '/api/sessions/:id/option': api({
          POST: async (req) => {
            const session = sessionOf(req);
            if (!('setOption' in session)) throw new Refused(400, 'only an Antigravity conversation has options to set');
            const { configId, value } = (await readJson(req)) ?? {};
            if (typeof configId !== 'string' || typeof value !== 'string') throw new Refused(400, 'expected { configId: string, value: string }');
            return json(await session.setOption(configId, value));
          },
        }),
        '/api/sessions/:id/rpc': api({
          POST: async (req) => {
            const session = sessionOf(req);
            if (!('command' in session)) throw new Refused(400, 'an Antigravity conversation takes no omp commands');
            const command = asCommand(await readJson(req));
            if (command.type === 'extension_ui_response') throw new Refused(400, 'send dialog answers to /ui');
            if (command.type === 'prompt' || command.type === 'abort_and_restore_queue') throw new Refused(400, 'send messages to /prompt and stop turns with /stop');
            // omp's answer goes on the stream: some commands answer only when done, and holding requests open
            // would tie up the browser's six connections per host.
            const sent = command.type === 'btw' ? await session.sideQuestion(command) : session.command(command);
            if (!sent) throw new Refused(409, 'omp is answering another side question');
            const { id, response } = sent;
            void response.then(({ success }) => {
              if (!success || command.type !== 'set_model') return;
              const patch = { model: { provider: command.provider, modelId: command.modelId } };
              if (isSettingsPatch(patch)) return settings.set(patch);
            }, () => {});
            tally(req, `rpc:${commandKind(command)}`);
            return json({ id }, 202);
          },
        }, readsOnly),
        '/api/deliver': api({
          POST: async (req) => {
            const body = (await readJson(req)) ?? {};
            if (typeof body.message !== 'string' || !body.message.trim()) throw new Refused(400, 'expected a message to send');
            return json({ session: await delivery.deliver(asTarget(body.target), body.message) }, 202);
          },
        }),
        '/api/restart': api({
          POST: async () => {
            restart();
            return json({}, 202);
          },
        }),
        '/api/update': api({
          GET: async () => json({ update: await updates.refresh() }),
          POST: async () => json({ update: await updates.apply() }, 202),
        }),
        '/api/update/scheduled': api({
          PUT: async () => json({ update: await updates.schedule(true) }),
          DELETE: async () => json({ update: await updates.schedule(false) }),
        }),
        '/api/risks/dismissed': api({
          POST: async () => {
            await risks.dismiss();
            return noContent();
          },
        }),
        '/api/improvements/:id': api({
          POST: async (req) => {
            const action = (await readJson(req))?.action;
            if (action !== 'taken' && action !== 'later' && action !== 'never') throw new Refused(400, "expected { action: 'taken' | 'later' | 'never' }");
            if (!(await improvements.act(req.params.id, action))) throw new Refused(404, 'no such improvement');
            return noContent();
          },
        }),
        '/api/schedule/runs': api({
          GET: async (req) => json({ runs: schedule.runs(new URL(req.url).searchParams.get('sessionFile')) }),
        }),
        '/api/schedule/runs/seen': api({
          POST: async (req) => {
            const { sessionFile } = (await readJson(req)) ?? {};
            if (!(sessionFile === null || (typeof sessionFile === 'string' && isAbsolute(sessionFile)))) throw new Refused(400, 'expected { sessionFile: string | null }');
            await schedule.seen(sessionFile);
            return noContent();
          },
        }),
        '/api/schedule/main-chat': api({
          PUT: async (req) => {
            const { sessionFile, on } = (await readJson(req)) ?? {};
            if (!(typeof sessionFile === 'string' && isAbsolute(sessionFile)) || typeof on !== 'boolean') throw new Refused(400, 'expected { sessionFile: string, on: boolean }');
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
            if (typeof body.apiHash !== 'string' || typeof body.phone !== 'string') throw new Refused(400, 'expected { apiId, apiHash, phone }');
            await telegram.startAccount({ apiId: Number(body.apiId), apiHash: body.apiHash.trim(), phone: body.phone });
            return noContent();
          },
          PATCH: async (req) => {
            const { readOnly, readAllChats } = (await readJson(req)) ?? {};
            if (typeof readOnly === 'boolean') await telegram.setReadOnly(readOnly);
            else if (typeof readAllChats === 'boolean') await telegram.setReadAllChats(readAllChats);
            else throw new Refused(400, 'expected { readOnly: boolean } or { readAllChats: boolean }');
            return noContent();
          },
          DELETE: async () => {
            await telegram.cancelLogin();
            return noContent();
          },
        }),
        '/api/telegram/connections/:via': api({
          DELETE: async (req) => {
            const via = req.params.via;
            if (via !== 'bot' && via !== 'account') throw new Refused(404, 'no such connection');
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
            if (typeof password !== 'string') throw new Refused(400, 'expected { password: string }');
            await telegram.password(password);
            return noContent();
          },
        }),
        '/api/telegram/links/:id': api({
          PATCH: async (req) => {
            const anyone = (await readJson(req))?.anyone;
            if (typeof anyone !== 'boolean') throw new Refused(400, 'expected { anyone: boolean }');
            await telegram.setAnyone(req.params.id, anyone);
            return noContent();
          },
          DELETE: async (req) => {
            await telegram.unlink(req.params.id);
            return noContent();
          },
        }),
        '/api/telegram/pending/:id': api({
          POST: async (req) => {
            const allow = (await readJson(req))?.allow;
            if (typeof allow !== 'boolean') throw new Refused(400, 'expected { allow: boolean }');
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
            const type = (phonePage(req) ? IMAGE_TYPES : LOCAL_FILE_TYPES)[extname(path).toLowerCase()];
            const file = Bun.file(path);
            if (!type || !(await file.exists())) throw new Refused(404, 'no such image or data file');
            return new Response(file, { headers: { ...FILE_HEADERS, 'content-type': type } });
          },
        }),
        '/api/text': api({
          GET: async (req) => {
            const path = resolvePath(new URL(req.url).searchParams.get('path') ?? '', homedir());
            try {
              return json(await readTextFile(path));
            } catch (err) {
              throw err instanceof TextFileRefused ? new Refused(err.status, err.message) : err;
            }
          },
          PUT: async (req) => {
            const body = await readJson(req);
            if (typeof body?.path !== 'string' || typeof body?.text !== 'string' || typeof body?.base !== 'string') {
              throw new Refused(400, 'expected { path: string, text: string, base: string }');
            }
            try {
              const result = await writeTextFile(resolvePath(body.path, homedir()), body.text, body.base);
              if (!result.ok) return json({ error: 'the file changed since this edit began', current: result.current }, 409);
              return json(result.file);
            } catch (err) {
              throw err instanceof TextFileRefused ? new Refused(err.status, err.message) : err;
            }
          },
        }),
        '/api/wiki': api({
          GET: async (req) => {
            const query = new URL(req.url).searchParams;
            const target = query.get('target') ?? '';
            if (!target) throw new Refused(400, 'expected ?target=<note>&from=<dir>');
            const found = await findWikiTarget(target, resolvePath(query.get('from') ?? '', homedir()));
            if (!found.vault) throw new Refused(404, 'not in an Obsidian vault');
            if (!found.path) throw new Refused(404, `no "${target}" in ${found.vault}`);
            return json({ path: found.path });
          },
        }),
        '/api/sessions/:id/ui': api({
          POST: async (req) => {
            const session = sessionOf(req);
            const response = asCommand({ type: 'extension_ui_response', ...(await readJson(req)) });
            if (typeof response.id !== 'string') throw new Refused(400, 'a dialog answer needs the request `id`');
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
        '/api/terminals/:id/cwd': api({
          GET: async (req) => json({ cwd: await terminals.cwd(req.params.id) }),
        }),
        '/api/terminals/:id/input': api({
          POST: async (req) => {
            const body = await readJson(req);
            if (typeof body?.data !== 'string' || (body.binary != null && typeof body.binary !== 'boolean')) {
              throw new Refused(400, 'expected { data: string, binary?: boolean }');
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
            if (!page) throw new Refused(404, 'no such stream: it has closed');
            /** @param {TerminalEvent} event */
            const send = (event) => page.write(`data: ${JSON.stringify(event)}\n\n`);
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
            if (!Number.isSafeInteger(from) || from < 0) throw new Refused(400, 'from is a count of messages');
            return json(await subagents.read(params.get('file'), from));
          },
        }),
        '/api/subagent/watchers/:stream': api({
          PUT: (req) => {
            const { file } = subagents.journal(new URL(req.url).searchParams.get('file'));
            const page = streams.get(req.params.stream);
            if (!page) throw new Refused(404, 'no such stream: it has closed');
            const send = () => page.write(`data: ${JSON.stringify(/** @type {SubagentEvent} */ ({ kind: 'subagent', file }))}\n\n`);
            const key = `subagent:${file}`;
            page.watches.get(key)?.();
            page.watches.set(key, subagents.watch(file, send));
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

    const unknown = routes['/api/*'];
    /** A computer's page reaches the rest; any other gets what an unknown route gets. @param {string} path @param {Handler} handler @returns {Handler} */
    const reach = (path, handler) =>
      !listener.remote || PHONE_ROUTES.has(path) ? handler : (req, srv) => (deviceLock.kindOf(req) === 'computer' ? handler(req, srv) : unknown(req, srv));
    const served = listener.remote ? Object.entries(routes).filter(([path]) => !isLocalOnly(path)) : Object.entries(routes);
    return Bun.serve({
      hostname: listener.hostname,
      port: listener.port,
      ...(listener.tls ? { tls: listener.tls } : {}),
      maxRequestBodySize: MAX_BODY_BYTES,
      routes: Object.fromEntries(served.map(([path, handler]) => [path, gated(evicting(counted(path, reach(path, handler))))])),
      fetch: gated(
        evicting(async (req, srv) => {
          if (!isAllowedHost(req.headers.get('host'), names(srv))) return text('unexpected Host header', 403);
          if (req.method !== 'GET' && req.method !== 'HEAD') return text('method not allowed', 405);
          const url = new URL(req.url);
          if (url.searchParams.has('token')) return bootstrap(url, listener.tls !== null);
          if (listener.remote && url.pathname === '/' && !deviceLock.admitsComputers()) return new Response(null, { status: 302, headers: { ...BASE_HEADERS, location: '/phone' } });
          return serveStatic(req, url.pathname, listener.remote);
        }),
      ),
      error: errorResponse,
    });
  }

  return { serve };
}

/**
 * Binds both 127.0.0.1 and ::1: a free one would let another local user receive the token cookie.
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
