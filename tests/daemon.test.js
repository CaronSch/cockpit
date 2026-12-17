import { test, describe, beforeAll, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { appendFile, chmod, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { connect } from 'node:tls';
import { createHistory } from '../daemon/history.js';
import { createHub } from '../daemon/hub.js';
import { createAttachments } from '../daemon/attachments.js';
import { createScratchpads } from '../daemon/scratchpad.js';
import { loadWorkspaces } from '../daemon/workspace.js';
import { createDaemon, serveLoopback } from '../daemon/server.js';
import { createBackups } from '../daemon/backup.js';
import { createRemoteAccess } from '../daemon/remote.js';
import { fingerprint, loadPhoneTls } from '../daemon/phone-tls.js';
import { loadPush } from '../daemon/push.js';
import { loadToken } from '../daemon/token.js';
import { loadUnread } from '../daemon/unread.js';
import { loadSettings } from '../daemon/settings.js';
import { loadHarnesses } from '../daemon/harnesses.js';
import { loadPins } from '../daemon/pins.js';
import { loadOrigins } from '../daemon/origins.js';
import { createForker, loadForks } from '../daemon/forks.js';
import { nameFork } from '../daemon/fork-title.js';
import { createGithub } from '../daemon/github.js';
import { createDelivery } from '../daemon/deliver.js';
import { loadBugbot } from '../daemon/bugbot.js';
import { loadSchedule, scheduleTools } from '../daemon/schedule.js';
import { loadProblems } from '../daemon/problems.js';
import { loadTelegram } from '../daemon/telegram.js';
import { askReviewer, createDecisionReviews } from '../daemon/decisions.js';
import { createPlans } from '../daemon/plans.js';
import { createAnnotations } from '../daemon/annotations.js';
import { createAsides } from '../daemon/asides.js';
import { askRecap, loadRecaps } from '../daemon/recaps.js';
import { loadModelRates } from '../daemon/model-rates.js';
import { askAgent } from '../daemon/ask.js';
import { suggestReply } from '../daemon/reply-suggestion.js';
import { createSetup } from '../daemon/setup.js';
import { APPEND_SYSTEM_PROMPT } from '../daemon/omp-session.js';
import { createTerminals } from '../daemon/terminals.js';
import { createUpdates } from '../daemon/updates.js';
import { loadRisks } from '../daemon/risks.js';
import { loadImprovements } from '../daemon/improvements.js';
import { loadStats } from '../daemon/stats.js';
import { createModelHelper } from '../daemon/model-helper.js';
import { loadConnectors } from '../daemon/connectors.js';
import { loadAccounts } from '../daemon/accounts.js';
import { loadPhoneLock } from '../daemon/phone-lock.js';
import { PASSKEY_HEADER, UNLOCK, writePurpose } from '../src/passkey.js';
import { fakePasskey } from './fixtures/fake-passkey.js';
/** @import { RemoteState, RpcResponse, StreamEvent, SessionEvent, SessionMeta } from '../daemon/wire.js' */
/** @import { DaemonOptions } from '../daemon/server.js' */
/** @import { RemoteAccess } from '../daemon/remote.js' */

const ROOT = resolve(import.meta.dir, '..');
const FAKE_OMP = join(ROOT, 'tests/fixtures/fake-omp.js');
const FAKE_AGY = join(ROOT, 'tests/fixtures/fake-agy.js');
const FAKE_GH = join(ROOT, 'tests/fixtures/fake-gh.js');
const FAKE_TAILSCALE = join(ROOT, 'tests/fixtures/fake-tailscale.js');
/** The fake behind a shell script that starts it as its child, as the Mac app's `tailscale` starts the real CLI. */
const WRAPPED_TAILSCALE = join(ROOT, 'tests/fixtures/wrapped-tailscale.sh');
const TOKEN = 'a'.repeat(64);
/** The fake Tailscale's `status --json` while it runs: this Mac at 127.0.0.1, owned by owner@example.com. */
const RUNNING_TAILSCALE = {
  BackendState: 'Running',
  Self: { TailscaleIPs: ['127.0.0.1', 'fd7a::1'], DNSName: 'mac.example.ts.net.', UserID: 1 },
  CurrentTailnet: { MagicDNSEnabled: true },
  User: { 1: { LoginName: 'owner@example.com', DisplayName: 'Owner' } },
};

/** @type {ReturnType<typeof serveLoopback>} */
let server;
/** @type {ReturnType<typeof createHub>} */
let hub;
/** @type {import('../daemon/unread.js').UnreadStore} */
let unread;
/** @type {import('../daemon/settings.js').SettingsStore} */
let settings;
/** @type {import('../daemon/pins.js').PinsStore} */
let pins;
/** @type {import('../daemon/forks.js').ForksStore} */
let forks;
/** @type {import('../daemon/forks.js').Forker} */
let forker;
/** @type {import('../daemon/github.js').Github} */
let github;
/** @type {import('../daemon/deliver.js').Delivery} */
let delivery;
/** @type {import('../daemon/bugbot.js').BugbotStore} */
let bugbot;
/** @type {import('../daemon/schedule.js').Schedule} */
let schedule;
/** @type {import('../daemon/decisions.js').DecisionReviews} */
let decisions;
/** @type {import('../daemon/recaps.js').RecapsStore} */
let recaps;
/** @type {import('../daemon/setup.js').Setup} */
let setup;
/** Phone access of the suite's daemon, on the fake Tailscale. @type {RemoteAccess} */
let remote;
/** The passkeys that unlock the suite's phone page. @type {import('../daemon/phone-lock.js').PhoneLock} */
let phoneLock;
/** The suite's terminals: plain `sh`, whatever the user's shell. @type {import('../daemon/terminals.js').Terminals} */
let terminals;
/** How many times the suite's daemon was asked to restart (`POST /api/restart`). */
let restarts = 0;
/** What the suite's daemon is made of, for other daemons on the same sessions. @type {DaemonOptions} */
let daemonOptions;
/** The file the fake Tailscale's `status --json` prints. */
let tailscaleStatus = '';
let port = 0;
let cwd = '';

/**
 * A request to the suite's daemon, or to the listener on port `daemon`, named `name` (its Host,
 * and its Origin when one is sent) as a page there names it. `secure`: that listener is the
 * tailnet one, over HTTPS. Bun's TLS client cannot check the phone CA's IP name constraint
 * (UNSUPPORTED_CONSTRAINT_TYPE), so it does not check the certificate here: phone-tls.test.js
 * does, with openssl.
 * @param {{ method?: string, path: string, headers?: Record<string, string>, body?: unknown, raw?: string, auth?: boolean, origin?: boolean, daemon?: number, name?: string, secure?: boolean }} options
 * @returns {Promise<{ status: number, headers: Headers, text: string, json: any }>}
 */
async function call({ method = 'GET', path, headers = {}, body, raw, auth = true, origin = method !== 'GET', daemon = port, name = '127.0.0.1', secure = false }) {
  const scheme = secure ? 'https' : 'http';
  const res = await fetch(`${scheme}://127.0.0.1:${daemon}${path}`, {
    ...(secure ? { tls: { rejectUnauthorized: false } } : {}),
    method,
    redirect: 'manual',
    headers: {
      host: `${name}:${daemon}`,
      ...(auth ? { cookie: `ac_token=${TOKEN}` } : {}),
      ...(origin ? { origin: `${scheme}://${name}:${daemon}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, json };
}

/**
 * Connects to the event stream as a page does (resuming after `lastEventId`, if given). Once
 * it resolves, the daemon sends this connection everything new, so whatever happens next is
 * on it; `until` reads until `done` holds. `daemon` is the port of a daemon other than the
 * suite's (`secure`: the tailnet listener, as `call` reaches it, `unlock` the phone page's unlock);
 * `query` is the stream's (`?follow=…`).
 * @param {{ lastEventId?: string, daemon?: number, secure?: boolean, unlock?: string, query?: string }} [options]
 */
async function openStream({ lastEventId, daemon = port, secure = false, unlock, query = '' } = {}) {
  /** @type {StreamEvent[]} */
  const events = [];
  /** @type {string[]} */
  const ids = [];
  const headers = { cookie: `ac_token=${TOKEN}${unlock ? `; ac_unlock=${unlock}` : ''}`, ...(lastEventId ? { 'last-event-id': lastEventId } : {}) };
  const connection = new AbortController();
  const res = await fetch(`${secure ? 'https' : 'http'}://127.0.0.1:${daemon}/api/stream${query}`, { headers, signal: connection.signal, ...(secure ? { tls: { rejectUnauthorized: false } } : {}) });
  assert.equal(res.status, 200);
  return {
    /** @param {(events: StreamEvent[], ids: string[]) => boolean} done @returns {Promise<{ events: StreamEvent[], ids: string[] }>} */
    async until(done) {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for await (const bytes of /** @type {ReadableStream<Uint8Array>} */ (res.body)) {
          buffer += decoder.decode(bytes, { stream: true });
          let end;
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            for (const l of block.split('\n')) {
              if (l.startsWith('id: ')) ids.push(l.slice(4));
              if (l.startsWith('data: ')) events.push(JSON.parse(l.slice(6)));
            }
          }
          if (done(events, ids)) return { events, ids };
        }
      } finally {
        connection.abort();
      }
      throw new Error('the event stream ended');
    },
  };
}

/**
 * Reads the event stream until `done` holds.
 * @param {{ lastEventId?: string, done: (events: StreamEvent[], ids: string[]) => boolean }} options
 */
const readStream = async ({ lastEventId, done }) => (await openStream({ lastEventId })).until(done);

/** The session's meta once it has reached `status`. @param {string} id @param {SessionMeta['status']} status @returns {Promise<SessionMeta>} */
async function waitForStatus(id, status) {
  const event = await logged((e) => e.session === id && e.kind === 'session' && e.meta.status === status);
  return /** @type {SessionMeta} */ (event.kind === 'session' && event.meta);
}

/**
 * The first event in the daemon's log, already there or still to come, that `match` accepts.
 * @param {(event: SessionEvent) => boolean} match @returns {Promise<SessionEvent>}
 */
function logged(match) {
  const found = hub.since(0).find(match);
  if (found) return Promise.resolve(found);
  return new Promise((resolve) => {
    const stop = hub.subscribe((event) => {
      if (!match(event)) return;
      stop();
      resolve(event);
    });
  });
}

/**
 * Sends `command` to session `id`: the daemon accepts it at once (202, with the id it gave
 * the command), and omp's response arrives on the log.
 * @param {string} id @param {Record<string, unknown>} command @returns {Promise<RpcResponse>}
 */
async function rpc(id, command) {
  const res = await call({ method: 'POST', path: `/api/sessions/${id}/rpc`, body: command });
  assert.equal(res.status, 202);
  const answer = await logged((e) => e.session === id && e.kind === 'frame' && e.frame.type === 'response' && e.frame.id === res.json.id);
  return /** @type {RpcResponse} */ (answer.kind === 'frame' && answer.frame);
}

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'ac-daemon-test-'));
  unread = await loadUnread({ file: join(cwd, 'state', 'unread.json') });
  settings = await loadSettings({ file: join(cwd, 'state', 'settings.json') });
  pins = await loadPins({ file: join(cwd, 'state', 'pins.json') });
  forks = await loadForks({ file: join(cwd, 'state', 'forks.json') });
  const stats = await loadStats({ file: join(cwd, 'state', 'stats.json'), roots: [join(cwd, 'omp-sessions')], stateDir: join(cwd, 'state') });
  const runHelper = createModelHelper(FAKE_OMP, stats.recordHelperUsage);
  decisions = createDecisionReviews({
    dir: join(cwd, 'state', 'decisions'),
    on: () => settings.all().decisionReview,
    ask: (turn) => askReviewer(turn, { runHelper }),
  });
  recaps = await loadRecaps({ file: join(cwd, 'state', 'recaps.json'), ask: (input) => askRecap(input, { runHelper }) });
  const agyPlace = { root: join(cwd, 'state', 'agy', 'sessions'), archive: join(cwd, 'state', 'archive', 'agy') };
  const acpPlace = { root: join(cwd, 'state', 'acp', 'sessions'), archive: join(cwd, 'state', 'archive', 'acp') };
  const harnesses = await loadHarnesses({ file: join(cwd, 'state', 'harnesses.json'), agyPath: FAKE_AGY, agyRoot: agyPlace.root, acpRoot: acpPlace.root });
  hub = createHub({
    ompPath: FAKE_OMP,
    harnesses,
    unread,
    onRewoundId: (from, to) => void forks.moved(from, to),
    onTurnEnded: (transcript) => {
      decisions.turnEnded(transcript);
      recaps.turnEnded(transcript);
    },
    launchWith: () => ({ appendSystemPrompt: APPEND_SYSTEM_PROMPT, env: {}, hostTools: scheduleTools(() => schedule), extensions: [], overlays: [], thinking: null, model: settings.all().model }),
  });
  forker = createForker({ hub, forks, scratchDir: join(cwd, 'state', 'fork-sources'), nameFork: (prompt, title) => nameFork(prompt, title, { runHelper }) });
  const history = createHistory({ places: [{ root: join(cwd, 'omp-sessions'), archive: join(cwd, 'state', 'archive', 'sessions') }, agyPlace, acpPlace] });
  github = createGithub({ ghPath: FAKE_GH });
  delivery = createDelivery({ hub, isArchived: (file) => history.isArchived(file) });
  bugbot = await loadBugbot({ file: join(cwd, 'state', 'bugbot.json'), github, delivery, pollMs: 100 });
  schedule = await loadSchedule({ file: join(cwd, 'state', 'schedule.json'), deliver: delivery.deliver, archivedFrom: (file) => history.archivedFrom(file) });
  const problems = await loadProblems({ file: join(cwd, 'state', 'problems.json') });
  // Telegram through a stand-in bot: nothing reaches Telegram.
  /** @type {import('../daemon/telegram.js').TelegramTransport} */
  const bot = { me: { id: 1, name: 'Test bot', username: 'test_bot' }, listen() {}, topicOf: async () => null, send: async (chat) => ({ id: 1, chatId: Number(chat) }), history: async () => [], stop: async () => {}, forget: async () => {} };
  const telegram = await loadTelegram({
    file: join(cwd, 'state', 'telegram.json'),
    dir: join(cwd, 'state', 'telegram'),
    delivery,
    transports: { bot: async () => bot, startUser: () => Promise.reject(new Error('no accounts here')), resumeUser: () => Promise.reject(new Error('no accounts here')) },
  });
  // Setup's fake omp keeps who is signed in in a file of the suite's own, with nobody to start with.
  setup = createSetup({ ompPath: FAKE_OMP, ghPath: FAKE_GH, tailscalePath: FAKE_TAILSCALE, env: { ...process.env, FAKE_OMP_AUTH: join(cwd, 'fake-omp-auth') } });
  tailscaleStatus = join(cwd, 'tailscale-status.json');
  await writeFile(tailscaleStatus, JSON.stringify(RUNNING_TAILSCALE));
  phoneLock = await loadPhoneLock({ file: join(cwd, 'state', 'phone-passkeys.json'), settings });
  remote = createRemoteAccess({
    tailscale: FAKE_TAILSCALE,
    port: 0,
    token: TOKEN,
    settings,
    phoneTls: await loadPhoneTls({ file: join(cwd, 'state', 'phone-tls.json') }),
    lock: phoneLock,
    serve: (listener) => daemon.serve(listener),
    env: { ...process.env, FAKE_TAILSCALE_STATUS_FILE: tailscaleStatus, FAKE_TAILSCALE_FILES: join(cwd, 'taildrop') },
    checkEveryMs: 100,
  });
  terminals = createTerminals({ shell: '/bin/sh' });
  daemonOptions = {
    backups: await createBackups({
      roots: { home: cwd, state: join(cwd, 'state'), agent: join(cwd, 'agent'), claude: join(cwd, 'claude'), sessions: join(cwd, 'omp-sessions') },
      version: 'test', validate() {}, async quiesce() { throw new Error('No restores in the shared test daemon'); }, restart() {},
    }),
    hub,
    unread,
    pins,
    forks,
    forker,
    decisions,
    plans: createPlans({ dir: join(cwd, 'state', 'plans') }),
    annotations: createAnnotations({ dir: join(cwd, 'state', 'annotations') }),
    asides: createAsides({ dir: join(cwd, 'state', 'asides') }),
    recaps,
    modelRates: await loadModelRates({ file: join(cwd, 'state', 'model-rates.json'), runHelper }),
    settings,
    harnesses,
    history,
    github,
    delivery,
    bugbot,
    schedule,
    problems,
    telegram,
    setup,
    remote,
    phoneLock,
    push: await loadPush({ file: join(cwd, 'state', 'push.json'), hub, unread, settings }),
    terminals,
    ask: (question) => askAgent(question, { runHelper, history }),
    suggestReply: (prompts, reply) => suggestReply(prompts, reply, { runHelper }),
    restart: () => restarts++,
    // A temporary directory is no git checkout: never an update to offer.
    updates: createUpdates({ root: cwd, restart: () => restarts++ }),
    // Never started: nothing measured, nothing crossed.
    risks: await loadRisks(
      { risks: join(cwd, 'RISKS.md'), ompPath: FAKE_OMP, ghPath: 'gh', tailscalePath: 'tailscale', agyPath: 'agy', stateDir: join(cwd, 'state'), sessionRoots: [join(cwd, 'omp-sessions')] },
      { file: join(cwd, 'state', 'risks-seen.json') },
    ),
    // Never started: no run, so the shipped catalog and no hints.
    improvements: await loadImprovements({ file: join(cwd, 'state', 'improvements.json'), stats, history, settings, runHelper, instructions: [], skills: async () => [] }),
    stats,
    connectors: await loadConnectors({ file: join(cwd, 'state', 'connectors.json'), dir: join(cwd, 'state', 'connectors'), ompPath: FAKE_OMP, agentDir: join(cwd, 'omp-agent'), history, stats, runHelper }),
    accounts: await loadAccounts({ file: join(cwd, 'state', 'accounts.json'), dir: join(cwd, 'state', 'accounts'), ompPath: FAKE_OMP, agentDir: join(cwd, 'omp-agent') }),
    scratchpads: createScratchpads({ dir: join(cwd, 'state', 'scratchpads') }),
    attachments: createAttachments({ dir: join(cwd, 'state', 'attachments') }),
    workspaces: await loadWorkspaces({ file: join(cwd, 'state', 'workspaces.json'), legacyDir: join(cwd, 'state', 'workspaces') }),
    origins: await loadOrigins({ file: join(cwd, 'state', 'origins.json') }),
    token: TOKEN,
    root: ROOT,
    config: { defaultCwd: cwd, home: cwd, scratchpadDir: join(cwd, 'state', 'scratchpads'), idleCompactAfterMs: 60_000, version: '0.0.0', agy: false },
  };
  const daemon = createDaemon(daemonOptions);
  server = serveLoopback(daemon, 0);
  port = server.port;
});

afterAll(async () => {
  await remote.stop();
  await terminals.closeAll();
  bugbot.stop();
  schedule.stop();
  await hub.closeAll();
  await daemonOptions.stats.close();
  await server.stop(true);
});

describe('loopback guard', () => {
  test('API requests without the token cookie are refused', async () => {
    const res = await call({ path: '/api/config', auth: false });
    assert.equal(res.status, 401);
  });

  test('a page on another origin cannot act, even if the browser attached the cookie', async () => {
    const res = await call({ method: 'POST', path: '/api/sessions', body: { cwd }, headers: { origin: 'http://evil.example' } });
    assert.equal(res.status, 403);
    assert.equal(hub.list().length, 0);
  });

  test('state-changing requests must name their Origin', async () => {
    const res = await call({ method: 'POST', path: '/api/sessions', body: { cwd }, origin: false });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'missing Origin header');
  });

  test('a DNS-rebinding Host is refused for API and static files alike', async () => {
    for (const path of ['/api/config', '/']) {
      const res = await call({ path, headers: { host: `evil.example:${port}` } });
      assert.equal(res.status, 403, path);
    }
  });

  test('the workbench answers at cockpit.localhost, pages and API alike', async () => {
    const name = `cockpit.localhost:${port}`;
    const headers = { host: name, origin: `http://${name}` };
    assert.equal((await call({ path: '/', headers })).status, 200);
    assert.equal((await call({ path: '/api/config', headers })).status, 200);
    const created = await call({ method: 'POST', path: '/api/sessions', body: { cwd }, headers });
    assert.equal(created.status, 201);
    await call({ method: 'DELETE', path: `/api/sessions/${created.json.session.id}`, headers });
  });

  test('loopback is ::1 as well as 127.0.0.1: the workbench answers on both, and does not start while either is taken', async () => {
    // Browsers take cockpit.localhost to ::1 first: a ::1 left free hands its listener the cookie.
    const res = await fetch(`http://[::1]:${port}/api/config`, { headers: { host: `cockpit.localhost:${port}`, cookie: `ac_token=${TOKEN}` } });
    assert.equal(res.status, 200);
    const squatter = Bun.serve({ hostname: '::1', port: 0, fetch: () => new Response('not the daemon') });
    try {
      const taken = Number(squatter.port);
      assert.throws(() => serveLoopback(createDaemon(daemonOptions), taken), /in use/);
      const free = Bun.serve({ hostname: '127.0.0.1', port: taken, fetch: () => new Response('') });
      await free.stop(true); // the daemon that did not start left 127.0.0.1 free too
    } finally {
      await squatter.stop(true);
    }
  });

  test('look-alikes of cockpit.localhost are refused as Host and as Origin', async () => {
    const sessionsBefore = hub.list().length;
    const lookAlikes = [`evil.localhost:${port}`, `cockpit.localhost.evil.com:${port}`, `cockpit.localhost:${port + 1}`];
    for (const name of lookAlikes) {
      for (const path of ['/api/config', '/']) {
        assert.equal((await call({ path, headers: { host: name } })).status, 403, `Host ${name} ${path}`);
      }
      const res = await call({ method: 'POST', path: '/api/sessions', body: { cwd }, headers: { origin: `http://${name}` } });
      assert.equal(res.status, 403, `Origin ${name}`);
    }
    assert.equal(hub.list().length, sessionsBefore);
  });

  test('the daemon restarts, ending every agent, only with the token cookie and the page’s own Origin', async () => {
    assert.equal((await call({ method: 'POST', path: '/api/restart', auth: false })).status, 401);
    assert.equal((await call({ method: 'POST', path: '/api/restart', headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await call({ method: 'POST', path: '/api/restart', origin: false })).status, 403);
    assert.equal(restarts, 0);
    assert.equal((await call({ method: 'POST', path: '/api/restart' })).status, 202);
    assert.equal(restarts, 1);
  });

  test('a shell starts, and is typed into, only with the token cookie and the page’s own Origin', async () => {
    const body = { cwd, cols: 80, rows: 24 };
    assert.equal((await call({ method: 'POST', path: '/api/terminals', body, auth: false })).status, 401);
    assert.equal((await call({ method: 'POST', path: '/api/terminals', body, headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await call({ method: 'POST', path: '/api/terminals', body, origin: false })).status, 403);
    assert.equal(terminals.list().length, 0);
    const started = await call({ method: 'POST', path: '/api/terminals', body });
    assert.equal(started.status, 201);
    const input = `/api/terminals/${started.json.terminal.id}/input`;
    assert.equal((await call({ method: 'POST', path: input, body: { data: 'id\r' }, headers: { origin: 'http://evil.example' } })).status, 403);
    assert.equal((await call({ method: 'POST', path: input, body: { data: 'id\r' }, auth: false })).status, 401);
    assert.equal((await call({ method: 'DELETE', path: `/api/terminals/${started.json.terminal.id}` })).status, 204);
    assert.equal(terminals.list().length, 0);
  });

  test('the token link sets an HttpOnly, SameSite=Strict cookie and drops only the token from the URL', async () => {
    const res = await call({ path: `/?token=${TOKEN}&workspace=side`, auth: false });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/?workspace=side');
    const cookie = String(res.headers.get('set-cookie'));
    assert.match(cookie, new RegExp(`^ac_token=${TOKEN};`));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.equal((await call({ path: '/?token=wrong', auth: false })).status, 403);
  });

  test('the token file and the state directory end up owner-only, even when they were readable by others', async () => {
    const stateDir = join(cwd, 'token-state');
    await mkdir(stateDir, { mode: 0o755 });
    const file = join(stateDir, 'token');
    await writeFile(file, 'not a token\n');
    await chmod(file, 0o644);
    const token = await loadToken(stateDir);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal((await Bun.file(file).text()).trim(), token);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
    await chmod(file, 0o644);
    await chmod(stateDir, 0o755);
    assert.equal(await loadToken(stateDir), token, 'a valid token is kept');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(stateDir)).mode & 0o777, 0o700);
  });

  test('static serving stays inside the UI directories, and of node_modules serves only the listed vendor files', async () => {
    assert.equal((await call({ path: '/src/main.js', auth: false })).status, 200);
    const vendor = await call({ path: '/vendor/temml.mjs', auth: false });
    assert.equal(vendor.status, 200);
    assert.match(vendor.headers.get('content-type') ?? '', /^text\/javascript/);
    const outside = [
      '/src/../daemon/token.js',
      '/src/%2e%2e/daemon/token.js',
      '/src/..%2fdaemon/token.js',
      '/src/..%2f..%2findex.html',
      '/daemon/token.js',
      '/package.json',
      '/node_modules/temml/dist/temml.mjs',
      '/vendor/temml.js',
      '/vendor/..%2fpackage.json',
      '/__proto__',
      '/constructor',
    ];
    for (const path of outside) {
      assert.equal((await call({ path, auth: false })).status, 404, path);
    }
  });

  test('a service worker script asked for at any other address is one that unregisters itself; the phone app’s is its own', async () => {
    // Another user of the Mac holding the daemon's name while it was down could have registered one.
    const worker = { 'service-worker': 'script' };
    for (const path of ['/impostor.js', '/src/sw.js', '/api/sw.js']) {
      const res = await call({ path, auth: false, headers: worker });
      assert.equal(res.status, 200, path);
      assert.match(res.headers.get('content-type') ?? '', /^text\/javascript/, path);
      assert.match(res.text, /registration\.unregister\(\)/, path);
      assert.equal(res.headers.get('service-worker-allowed'), '/', `${path}: it may replace a worker registered for the whole origin`);
    }
    const own = await call({ path: '/app/sw.js', auth: false, headers: worker });
    assert.match(own.text, /showNotification/, 'the phone app’s own worker');
    // Allowed the whole origin, so it replaces an impostor's worker registered at its own address (and then unregisters itself).
    assert.equal(own.headers.get('service-worker-allowed'), '/');
  });
});

describe('Phone access', () => {
  let phoneRoot = '';
  beforeAll(async () => {
    phoneRoot = await mkdtemp(join(cwd, 'phone-root-'));
    await writeFile(join(phoneRoot, 'index.html'), '<!doctype html><title>Workbench</title>');
    await writeFile(join(phoneRoot, 'phone.html'), '<!doctype html><title>Phone</title>');
  });

  /** Resolves once `access` is in state `want`. @param {RemoteAccess} access @param {RemoteState['state']} want */
  const reaches = (access, want) =>
    new Promise((resolve) => {
      const off = access.subscribe((state) => {
        if (state.state !== want) return;
        off();
        resolve(undefined);
      });
      if (access.state().state === want) {
        off();
        resolve(undefined);
      }
    });
  /** The port `access` listens on now. @param {RemoteAccess} [access] */
  const remotePort = (access = remote) => Number(new URL(String(access.info().url)).port);
  /** The certificate a TLS listener on `port` shows. @param {number} port @returns {Promise<X509Certificate>} */
  const servedCertificate = (port) =>
    new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
        resolve(new X509Certificate(socket.getPeerCertificate().raw));
        socket.end();
      });
      socket.on('error', reject);
    });
  /** Switches the suite's Phone access from the Mac, and waits for it to come up or go. @param {boolean} on */
  async function switchRemote(on) {
    assert.equal((await call({ method: 'PUT', path: '/api/settings', body: { remote: on } })).status, 200);
    await remote.settled();
  }
  /**
   * Unlocks the phone's page on the suite's tailnet listener as the phone does: its passkey made
   * with the QR code's ticket, then asked. Writes need no passkey of their own for `minutes`.
   * @param {{ minutes?: number }} [options]
   */
  async function unlockPhone({ minutes = 5 } = {}) {
    await settings.set({ phoneUnlockMinutes: minutes });
    const rp = remotePort();
    const passkey = fakePasskey({ rpId: 'mac.example.ts.net', origin: `https://mac.example.ts.net:${rp}` });
    const at = { daemon: rp, name: 'mac.example.ts.net', secure: true };
    const challenge = async () => /** @type {string} */ ((await call({ ...at, path: '/api/phone/challenge' })).json.challenge);
    assert.equal((await call({ ...at, method: 'POST', path: '/api/phone/passkey', body: passkey.register(phoneLock.ticket()) })).status, 201);
    const res = await call({ ...at, method: 'POST', path: '/api/phone/unlock', body: await passkey.answer(await challenge(), UNLOCK) });
    assert.equal(res.status, 200);
    const unlock = /** @type {string} */ (res.headers.get('set-cookie')?.match(/^ac_unlock=([^;]+); HttpOnly; Secure; SameSite=Strict; Path=\/$/)?.[1]);
    assert.ok(unlock, 'the unlock is an HttpOnly, Secure, strict cookie');
    return { unlock, cookie: { cookie: `ac_token=${TOKEN}; ac_unlock=${unlock}` }, passkey, challenge };
  }
  /**
   * Another daemon on the suite's sessions with Phone access on (its own settings), serving
   * `phoneRoot`, whose fake Tailscale (or `tailscale`, run in its place) runs with `env` added.
   * @param {{ env?: Record<string, string>, whoisTimeoutMs?: number, tailscale?: string }} [options]
   */
  async function phoneDaemon({ env = {}, whoisTimeoutMs, tailscale = FAKE_TAILSCALE } = {}) {
    const stateDir = await mkdtemp(join(cwd, 'phone-state-'));
    const own = await loadSettings({ file: join(stateDir, 'settings.json') });
    await own.set({ remote: true });
    const ownLock = await loadPhoneLock({ file: join(stateDir, 'phone-passkeys.json'), settings: own });
    const access = createRemoteAccess({
      tailscale,
      port: 0,
      token: TOKEN,
      settings: own,
      phoneTls: await loadPhoneTls({ file: join(stateDir, 'phone-tls.json') }),
      lock: ownLock,
      serve: (listener) => app.serve(listener),
      env: { ...process.env, ...env },
      ...(whoisTimeoutMs ? { whoisTimeoutMs } : {}),
    });
    const app = createDaemon({ ...daemonOptions, settings: own, remote: access, phoneLock: ownLock, root: phoneRoot });
    await access.settled();
    assert.equal(access.state().state, 'on');
    return { access, app, port: remotePort(access) };
  }

  test('off by default: Config hears it is off, with no address', async () => {
    assert.deepEqual((await call({ path: '/api/remote' })).json, { state: 'off', error: null, url: null, login: null, qr: null, fingerprint: null, passkeys: 0 });
    const { events } = await readStream({ done: (events) => events.some((e) => e.kind === 'hello') });
    const hello = events.find((e) => e.kind === 'hello');
    assert.deepEqual(hello?.kind === 'hello' && hello.remote, { state: 'off', error: null });
  });

  test('switched on from the Mac, the tailnet listener comes up over HTTPS; Config gets its URL, owner and sign-in QR code', async () => {
    const stream = await openStream();
    await switchRemote(true);
    try {
      const info = (await call({ path: '/api/remote' })).json;
      assert.equal(info.state, 'on');
      assert.equal(info.error, null);
      assert.match(info.url, /^https:\/\/mac\.example\.ts\.net:\d+\/phone$/, 'at the Mac’s MagicDNS name, which its passkey needs');
      assert.equal(info.login, 'owner@example.com');
      assert.match(info.qr, /^<svg/);
      const { events } = await stream.until((events) => events.some((e) => e.kind === 'remote' && e.state === 'on'));
      const told = events.flatMap((e) => (e.kind === 'remote' ? [e] : []));
      assert.deepEqual(told, [{ kind: 'remote', state: 'starting', error: null }, { kind: 'remote', state: 'on', error: null }], 'no address, no token');
      assert.equal((await call({ daemon: remotePort(), name: 'mac.example.ts.net', secure: true, path: '/api/phone/challenge' })).status, 200);
    } finally {
      await switchRemote(false);
    }
  });

  test('Config sends the owner’s online phone, over Taildrop, the CA that signed what the tailnet listener serves; the fingerprint it shows is that file’s', async () => {
    const taildrop = join(cwd, 'taildrop');
    /** @param {string} to @param {{ daemon?: number, name?: string, secure?: boolean, headers?: Record<string, string> }} [at] */
    const send = (to, at = {}) => call({ ...at, method: 'POST', path: '/api/remote/certificate', body: { to } });
    assert.equal((await send('100.64.0.2')).status, 409, 'not while Phone access is off');
    await switchRemote(true);
    try {
      const { devices } = (await call({ path: '/api/remote/devices' })).json;
      assert.deepEqual(devices, [
        { address: '100.64.0.2', name: 'phone', online: true },
        { address: '100.64.0.3', name: 'tablet', online: false },
      ]);
      for (const to of ['100.64.0.3', '100.64.0.9']) assert.equal((await send(to)).status, 400, `${to}: offline, or not the owner’s`);
      // Even unlocked, with writes needing no passkey of their own.
      const tailnet = { daemon: remotePort(), name: 'mac', secure: true, headers: (await unlockPhone()).cookie };
      assert.equal((await call({ ...tailnet, path: '/api/remote/devices' })).status, 404, 'the Mac sends it; the tailnet cannot ask');
      const inventory = { method: 'POST', path: '/api/backup/inventory', body: { browser: {} } };
      assert.equal((await call({ ...inventory, ...tailnet })).status, 404, 'even an unlocked phone cannot access backups');
      assert.equal((await call({ ...inventory, auth: false })).status, 401);
      assert.equal((await call(inventory)).status, 200);
      assert.equal((await send('100.64.0.2', tailnet)).status, 404);
      assert.deepEqual(await readdir(taildrop).catch(() => []), [], 'nothing sent yet');
      assert.equal((await send('100.64.0.2')).status, 204);
      assert.deepEqual(await readdir(taildrop), ['100.64.0.2']);
      const ca = new X509Certificate(await readFile(join(taildrop, '100.64.0.2', 'cockpit-phone.crt')));
      assert.ok(ca.ca);
      assert.equal((await call({ path: '/api/remote' })).json.fingerprint, ca.fingerprint256, 'the fingerprint to compare on the phone is the sent certificate’s');
      assert.equal(fingerprint(ca.toString()), ca.fingerprint256);
      const served = await servedCertificate(remotePort());
      assert.ok(served.checkIssued(ca) && served.verify(ca.publicKey), 'the HTTPS listener’s certificate is signed by the CA the phone installs');
      assert.ok(served.checkIP('127.0.0.1'), 'for the Mac’s tailnet address');
      assert.ok(served.checkHost('mac.example.ts.net'), 'and its MagicDNS name');
      const renew = (/** @type {{ daemon?: number, name?: string, secure?: boolean, headers?: Record<string, string> }} */ at = {}) => call({ ...at, method: 'POST', path: '/api/remote/certificate/renew' });
      assert.equal((await renew(tailnet)).status, 404, 'the phone cannot change what it trusts');
      assert.equal((await renew()).status, 204);
      const renewed = (await call({ path: '/api/remote' })).json.fingerprint;
      assert.notEqual(renewed, ca.fingerprint256, 'a new CA');
      const now = await servedCertificate(remotePort());
      assert.ok(!now.checkIssued(ca), 'the old CA no longer vouches for the listener');
      assert.equal((await send('100.64.0.2')).status, 204);
      const sent = new X509Certificate(await readFile(join(taildrop, '100.64.0.2', 'cockpit-phone.crt')));
      assert.equal(sent.fingerprint256, renewed, 'the new one is what is sent, and what the Mac shows');
      assert.ok(now.checkIssued(sent) && now.verify(sent.publicKey), 'and it signs what the listener serves now');
    } finally {
      await switchRemote(false);
    }
  });

  test('Telegram is connected, disconnected and opened to anyone in a chat from the Mac only, and no page gets its token', async () => {
    const token = `123456:${'T'.repeat(35)}`;
    await switchRemote(true);
    try {
      const tailnet = { daemon: remotePort(), name: 'mac', secure: true, headers: (await unlockPhone()).cookie };
      const connect = { method: 'POST', path: '/api/telegram/bot', body: { token } };
      assert.equal((await call({ ...connect, ...tailnet })).status, 404, 'even an unlocked phone cannot connect it');
      assert.equal((await call({ ...tailnet, method: 'POST', path: '/api/telegram/account', body: { apiId: 1, apiHash: 'a'.repeat(32), phone: '+447700900123' } })).status, 404);
      assert.equal((await call({ ...tailnet, method: 'PATCH', path: '/api/telegram/links/x', body: { anyone: true } })).status, 404, 'nor let anyone in a chat prompt agents');
      assert.equal((await call(connect)).status, 204);
      assert.equal((await call({ ...tailnet, method: 'DELETE', path: '/api/telegram/connections/bot' })).status, 404);
      assert.equal((await call({ ...tailnet, method: 'PATCH', path: '/api/telegram/account', body: { readOnly: false } })).status, 404, 'nor let agents send as the user');
      const { events } = await readStream({ done: (events) => events.some((e) => e.kind === 'hello') });
      const hello = events.find((e) => e.kind === 'hello');
      assert.equal(hello?.kind === 'hello' && Boolean(hello.telegram?.bot), true);
      assert.ok(!JSON.stringify(events).includes(token), 'the token stays with the daemon');
    } finally {
      assert.equal((await call({ method: 'DELETE', path: '/api/telegram/connections/bot' })).status, 204);
      await switchRemote(false);
    }
  });

  test('the tailnet listener answers to the Mac’s tailnet names only, and wants the token and Origin as loopback does', async () => {
    await switchRemote(true);
    try {
      const rp = remotePort();
      const tailnet = { daemon: rp, secure: true };
      const pin = { method: 'PUT', path: '/api/pins/phone-names' };
      const { unlock, cookie: headers } = await unlockPhone();
      for (const name of ['mac.example.ts.net', 'mac', '127.0.0.1']) {
        assert.equal((await call({ ...tailnet, name, path: '/api/config', headers })).status, 200, name);
        assert.equal((await call({ ...tailnet, name, path: '/api/config', headers: { cookie: `ac_unlock=${unlock}` } })).status, 401, `${name}: the unlock without the token`);
        assert.equal((await call({ ...tailnet, name, ...pin, headers })).status, 204, name);
        assert.equal((await call({ ...tailnet, name, ...pin, headers, origin: false })).status, 403, name);
      }
      for (const name of ['localhost', 'cockpit.localhost', 'evil.example', 'mac.example.ts.net.evil.example']) {
        for (const path of ['/api/config', '/phone']) assert.equal((await call({ ...tailnet, name, path })).status, 403, `${name} ${path}`);
      }
      for (const origin of [`http://localhost:${rp}`, `http://mac:${rp}`]) {
        const foreign = await call({ ...tailnet, name: 'mac', ...pin, headers: { origin } });
        assert.equal(foreign.status, 403, origin);
      }
      // Loopback, for its part, does not answer to the tailnet's names.
      for (const name of ['mac.example.ts.net', 'mac']) {
        for (const path of ['/api/config', '/']) assert.equal((await call({ name, path })).status, 403, `loopback ${name} ${path}`);
      }
      const tailnetOrigin = await call({ ...pin, headers: { origin: `http://mac.example.ts.net:${port}` } });
      assert.equal(tailnetOrigin.status, 403);
      assert.equal((await call({ method: 'DELETE', path: pin.path })).status, 204);
    } finally {
      await switchRemote(false);
    }
  });

  test('on the tailnet, Phone access, its lock and the daemon’s settings are neither told nor set, and / is the phone’s page', async () => {
    await switchRemote(true);
    try {
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true };
      const headers = (await unlockPhone()).cookie;
      assert.equal((await call({ ...at, path: '/api/remote', headers })).status, 404);
      assert.equal((await call({ ...at, method: 'DELETE', path: '/api/remote/passkeys', headers })).status, 404);
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/settings', body: { remote: false }, headers })).status, 404);
      assert.equal(settings.all().remote, true);
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/settings', body: { phoneUnlockMinutes: 60 }, headers })).status, 404, 'the phone cannot lengthen what its passkey unlocks');
      assert.equal(settings.all().phoneUnlockMinutes, 5);
      const home = await call({ ...at, path: '/', auth: false });
      assert.equal(home.status, 302);
      assert.equal(home.headers.get('location'), '/phone');
      const signIn = await call({ ...at, path: `/phone?token=${TOKEN}`, auth: false });
      assert.equal(signIn.status, 302);
      assert.equal(signIn.headers.get('location'), '/phone', 'the QR code’s link lands on the phone’s page, without the token');
      assert.match(String(signIn.headers.get('set-cookie')), new RegExp(`^ac_token=${TOKEN};.*SameSite=Strict.*; Secure$`));
      assert.equal((await call({ path: '/api/remote' })).json.state, 'on', 'the Mac still tells');
    } finally {
      await switchRemote(false);
    }
  });

  test('/phone is the phone’s page, on both listeners', async () => {
    const phone = await phoneDaemon();
    const loopback = serveLoopback(phone.app, 0);
    try {
      for (const [daemon, name, secure] of /** @type {const} */ ([[phone.port, 'mac.example.ts.net', true], [loopback.port, '127.0.0.1', false]])) {
        const page = await call({ daemon, name, secure, path: '/phone', auth: false });
        assert.equal(page.status, 200, name);
        assert.match(page.headers.get('content-type') ?? '', /^text\/html/);
        assert.match(page.text, /<title>Phone<\/title>/);
      }
      assert.match((await call({ daemon: loopback.port, path: '/', auth: false })).text, /<title>Workbench<\/title>/, 'loopback keeps the workbench at /');
    } finally {
      await loopback.stop(true);
      await phone.access.stop();
    }
  });

  test('the tailnet listener serves the phone’s page and what it asks for, and not found is all the rest gets, even unlocked', async () => {
    const picture = join(cwd, 'phone-picture.png');
    const data = join(cwd, 'phone-data.json');
    await writeFile(picture, 'not really a png');
    await writeFile(data, '{"secret":true}');
    await switchRemote(true);
    try {
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true, headers: (await unlockPhone()).cookie };
      for (const path of ['/phone', '/src/phone.js', '/styles/phone.css', '/app/phone.webmanifest', '/vendor/temml.mjs']) {
        assert.equal((await call({ ...at, path })).status, 200, path);
      }
      assert.equal((await call({ ...at, path: '/index.html' })).status, 404, 'the workbench’s page, not the phone’s');
      assert.equal((await call({ path: '/index.html' })).status, 200, 'on loopback');
      // The message box's `@` file suggestions list folders on the phone too: names, not contents.
      for (const path of ['/api/history', '/api/config', `/api/file?path=${encodeURIComponent(picture)}`, `/api/files?dir=${encodeURIComponent(cwd)}`]) {
        assert.equal((await call({ ...at, path })).status, 200, path);
      }
      /** @type {Array<{ method?: string, path: string, body?: unknown }>} */
      const desktopOnly = [
        { path: `/api/file?path=${encodeURIComponent(data)}` },
        { path: `/api/text?path=${encodeURIComponent(data)}` },
        { path: '/api/stats' },
        { path: `/api/subagent?file=${encodeURIComponent(data)}` },
        { path: '/api/connectors' },
        { path: '/api/github/pull?repo=owner/name&number=1' },
        { path: '/api/scratchpads' },
        { path: '/api/workspaces' },
        { method: 'POST', path: '/api/terminals', body: { cwd } },
        { method: 'POST', path: '/api/deliver', body: { target: { sessionFile: data, session: null, cwd }, message: 'hi' } },
        { method: 'DELETE', path: '/api/telegram/links/x' },
      ];
      for (const { method = 'GET', path, body } of desktopOnly) {
        assert.equal((await call({ ...at, method, path, body })).status, 404, `${method} ${path}`);
      }
      assert.equal((await call({ path: `/api/file?path=${encodeURIComponent(data)}` })).status, 200, 'loopback draws charts from data files');
    } finally {
      await switchRemote(false);
    }
  });

  test('the phone’s stream carries no Notes, terminals, omp sign-in or Telegram', async () => {
    await switchRemote(true);
    try {
      const { unlock } = await unlockPhone();
      const shell = (await call({ method: 'POST', path: '/api/terminals', body: { cwd, cols: 80, rows: 24 } })).json.terminal;
      const phone = await openStream({ daemon: remotePort(), secure: true, unlock });
      const pad = '/api/scratchpads/phone-stream';
      const { rev } = (await call({ path: pad })).json;
      assert.equal((await call({ method: 'PUT', path: pad, body: { text: 'a note the phone must not get', base: rev } })).status, 200);
      // The Notes edit and Telegram connecting come before the pin: once the phone has the pin, they had their chance.
      assert.equal((await call({ method: 'POST', path: '/api/telegram/bot', body: { token: `123456:${'T'.repeat(35)}` } })).status, 204);
      assert.equal((await call({ method: 'PUT', path: '/api/pins/phone-stream' })).status, 204);
      const { events } = await phone.until((events) => events.some((e) => e.kind === 'pins'));
      const hello = events.find((e) => e.kind === 'hello');
      assert.ok(hello?.kind === 'hello' && hello.login === null && hello.terminals.length === 0 && hello.telegram === null);
      assert.ok(!events.some((e) => e.kind === 'scratchpad' || e.kind === 'login' || e.kind === 'terminals' || e.kind === 'telegram'));
      assert.ok(!JSON.stringify(events).includes('a note the phone must not get'));
      assert.equal((await call({ method: 'DELETE', path: '/api/pins/phone-stream' })).status, 204);
      assert.equal((await call({ method: 'DELETE', path: pad })).status, 204);
      assert.equal((await call({ method: 'DELETE', path: `/api/terminals/${shell.id}` })).status, 204);
      assert.equal((await call({ method: 'DELETE', path: '/api/telegram/connections/bot' })).status, 204);
    } finally {
      await switchRemote(false);
    }
  });

  test('on the tailnet, the API is locked until the phone’s passkey unlocks the page, and each write asks it again', async () => {
    await switchRemote(true);
    try {
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true };
      assert.equal((await call({ ...at, path: '/api/sessions' })).json.locked, true, 'not before the passkey');
      const { unlock, cookie: headers, passkey, challenge } = await unlockPhone({ minutes: 0 });
      assert.equal((await call({ ...at, path: '/api/sessions', headers })).status, 200, 'reading, once unlocked');
      assert.equal((await call({ path: '/api/sessions' })).status, 200, 'loopback has no lock');
      const pin = '/api/pins/phone-lock';
      const unconfirmed = await call({ ...at, method: 'PUT', path: pin, headers });
      assert.equal(unconfirmed.status, 401);
      assert.equal(unconfirmed.json.confirm, true);
      const signed = await passkey.answer(await challenge(), writePurpose('PUT', pin), { body: new Uint8Array() });
      const confirmed = { ...headers, [PASSKEY_HEADER]: JSON.stringify(signed) };
      assert.equal((await call({ ...at, method: 'PUT', path: pin, headers: confirmed })).status, 204);
      assert.equal((await call({ ...at, method: 'PUT', path: pin, headers: confirmed })).status, 401, 'that answer, again');
      assert.equal((await call({ method: 'DELETE', path: pin })).status, 204);
      assert.notEqual((await call({ ...at, method: 'POST', path: '/api/sessions/none/seen', headers })).status, 401, 'what was seen needs no passkey');
      assert.notEqual((await call({ ...at, method: 'POST', path: '/api/sessions/none/rpc', body: { type: 'get_available_models' }, headers })).status, 401, 'reading omp’s models needs none');
      assert.equal((await call({ ...at, method: 'POST', path: '/api/sessions/none/rpc', body: { type: 'get_messages' }, headers })).json.confirm, true, 'a read no window sends asks');
      assert.equal((await call({ ...at, method: 'POST', path: '/api/sessions/none/prompt', body: { message: 'hi' }, headers })).json.confirm, true, 'a prompt does');
      assert.equal((await call({ ...at, method: 'POST', path: '/api/sessions/none/stop', headers })).json.confirm, true, 'so does stopping a turn');
      const journal = join(cwd, 'omp-sessions', 'proj-phone-wake', 'phone-wake.jsonl');
      await mkdir(dirname(journal), { recursive: true });
      await writeFile(journal, `${JSON.stringify({ type: 'session', version: 3, id: 'phone-wake', timestamp: '2026-12-02T10:00:00.000Z', cwd })}\n`);
      assert.notEqual((await call({ ...at, method: 'POST', path: '/api/sessions', body: { cwd, resume: journal }, headers })).status, 401, 'waking a conversation needs none');
      const notJournal = await call({ ...at, method: 'POST', path: '/api/sessions', body: { cwd, resume: tailscaleStatus }, headers });
      assert.equal(notJournal.json.confirm, true, 'resuming a file that is no conversation’s does');
      assert.equal((await call({ ...at, method: 'POST', path: '/api/sessions', body: { cwd }, headers })).json.confirm, true, 'and so does starting one');
      const subscription = { endpoint: 'https://push.example/phone', p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/push', body: subscription, headers })).json.confirm, true, 'a new push subscription asks: it outlives the unlock');
      assert.equal((await call({ method: 'PUT', path: '/api/push', body: subscription })).status, 204);
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/push', body: subscription, headers })).status, 204, 'handing one kept over again does not');
      // A page open on the phone holds its stream: forgetting the passkeys on the Mac cuts it.
      const stream = await openStream({ daemon: at.daemon, secure: true, unlock });
      const ended = assert.rejects(stream.until(() => false));
      assert.equal((await call({ method: 'DELETE', path: '/api/remote/passkeys' })).status, 204);
      await ended;
      const after = { ...at, daemon: remotePort() };
      assert.equal((await call({ ...after, path: '/api/sessions', headers })).json.locked, true, 'forgotten on the Mac, the phone is locked out');
      assert.deepEqual((await call({ ...after, path: '/api/phone/challenge' })).json.passkeys, []);
    } finally {
      await switchRemote(false);
    }
  });

  test('the phone’s page can be installed: its manifest and the icons it names are served without the token', async () => {
    // Chrome fetches a manifest and its icons without cookies: behind the token, the page is not installable.
    const page = await call({ path: '/phone', auth: false });
    const href = page.text.match(/<link rel="manifest" href="([^"]+)"/)?.[1];
    assert.ok(href, 'phone.html links its manifest');
    const at = new URL(href, `http://127.0.0.1:${port}/phone`);
    const manifest = await call({ path: at.pathname, auth: false });
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type') ?? '', /^application\/manifest\+json/);
    assert.match((await call({ path: new URL(manifest.json.start_url, at).pathname, auth: false })).text, /src\/phone\.js/, 'the app starts on the phone’s page');
    for (const icon of manifest.json.icons) {
      const res = await fetch(new URL(icon.src, at));
      assert.equal(res.status, 200, icon.src);
      assert.equal(res.headers.get('content-type'), icon.type, icon.src);
      const png = new DataView(await res.arrayBuffer());
      assert.equal(`${png.getUint32(16)}x${png.getUint32(20)}`, icon.sizes, `${icon.src} is the size it says`);
    }
  });

  test('the whois gate: nothing at all for any device but the owner’s own untagged ones', async () => {
    /** @type {Array<[string, Record<string, string>, number?]>} */
    const strangers = [
      ['another login', { FAKE_TAILSCALE_PEERS: JSON.stringify({ '127.0.0.1': { login: 'other@example.com' } }) }],
      ['a tagged node', { FAKE_TAILSCALE_PEERS: JSON.stringify({ '127.0.0.1': { login: 'owner@example.com', tags: ['tag:server'] } }) }],
      ['an address whois does not know', { FAKE_TAILSCALE_PEERS: '{}' }],
      ['a whois that does not answer in time', { FAKE_TAILSCALE_WHOIS_DELAY_MS: '3000' }, 500],
    ];
    for (const [who, env, whoisTimeoutMs] of strangers) {
      const phone = await phoneDaemon({ env, whoisTimeoutMs });
      try {
        for (const path of ['/phone', `/phone?token=${TOKEN}`, '/', '/api/config', '/api/stream', '/api/sessions', '/api/phone/challenge']) {
          const res = await call({ daemon: phone.port, name: 'mac.example.ts.net', secure: true, path });
          assert.equal(res.status, 403, `${who}: ${path}`);
          assert.match(res.headers.get('content-type') ?? '', /^text\/plain/, `${who}: ${path}`);
          assert.equal(res.headers.get('set-cookie'), null, `${who}: ${path}`);
        }
      } finally {
        await phone.access.stop();
      }
    }
    const owner = await phoneDaemon();
    try {
      assert.equal((await call({ daemon: owner.port, name: 'mac.example.ts.net', secure: true, path: '/phone', auth: false })).status, 200);
      assert.equal((await call({ daemon: owner.port, name: 'mac.example.ts.net', secure: true, path: '/api/phone/challenge' })).status, 200);
    } finally {
      await owner.access.stop();
    }
  }, 30_000);

  test('a whois hung behind a script, as the Mac app’s `tailscale` is, still refuses at its timeout', async () => {
    // The script starts the CLI as its child: a timeout that killed only the script left the CLI
    // holding the output open, and the request waited out the whole hang.
    const phone = await phoneDaemon({ tailscale: WRAPPED_TAILSCALE, env: { FAKE_TAILSCALE_WHOIS_DELAY_MS: '20000' }, whoisTimeoutMs: 500 });
    try {
      const asked = Date.now();
      assert.equal((await call({ daemon: phone.port, name: 'mac.example.ts.net', secure: true, path: '/phone' })).status, 403);
      const took = Date.now() - asked;
      assert.ok(took < 5_000, `refused after ${took} ms, not at its 500 ms timeout`);
    } finally {
      await phone.access.stop();
    }
  }, 30_000);

  test('a verdict is kept a minute per address, and one lookup serves every request waiting on it', async () => {
    const log = join(cwd, 'tailscale-calls.log');
    const phone = await phoneDaemon({ env: { FAKE_TAILSCALE_LOG: log } });
    try {
      const at = { daemon: phone.port, name: 'mac.example.ts.net', secure: true, path: '/api/phone/challenge' };
      const together = await Promise.all(Array.from({ length: 5 }, () => call(at)));
      assert.deepEqual(together.map((res) => res.status), [200, 200, 200, 200, 200]);
      for (let i = 0; i < 3; i++) assert.equal((await call(at)).status, 200);
      const lookups = (await Bun.file(log).text()).split('\n').filter((line) => line.startsWith('whois'));
      assert.deepEqual(lookups, ['whois --json 127.0.0.1']);
    } finally {
      await phone.access.stop();
    }
  });

  test('switched off, the tailnet listener ends its open streams and stops accepting', async () => {
    await switchRemote(true);
    const rp = remotePort();
    const stream = await openStream({ daemon: rp, secure: true, unlock: (await unlockPhone()).unlock });
    const ended = assert.rejects(stream.until(() => false));
    await switchRemote(false);
    await ended;
    await assert.rejects(fetch(`https://127.0.0.1:${rp}/phone`, { tls: { rejectUnauthorized: false } }));
    assert.deepEqual((await call({ path: '/api/remote' })).json, { state: 'off', error: null, url: null, login: null, qr: null, fingerprint: null, passkeys: 0 });
  });

  test('Tailscale stopping takes the listener down, with the reason; running again brings it back', async () => {
    await switchRemote(true);
    try {
      const before = remotePort();
      await writeFile(tailscaleStatus, JSON.stringify({ ...RUNNING_TAILSCALE, BackendState: 'Stopped' }));
      await reaches(remote, 'error');
      assert.equal(remote.state().error, 'Tailscale is not connected (Stopped)');
      assert.deepEqual((await call({ path: '/api/remote' })).json, {
        state: 'error',
        error: 'Tailscale is not connected (Stopped)',
        url: null,
        login: null,
        qr: null,
        fingerprint: null,
        passkeys: 0,
      });
      await assert.rejects(fetch(`https://127.0.0.1:${before}/phone`, { tls: { rejectUnauthorized: false } }));
      await writeFile(tailscaleStatus, JSON.stringify(RUNNING_TAILSCALE));
      await reaches(remote, 'on');
      assert.equal((await call({ daemon: remotePort(), name: 'mac', secure: true, path: '/api/phone/challenge' })).status, 200);
    } finally {
      await writeFile(tailscaleStatus, JSON.stringify(RUNNING_TAILSCALE));
      await switchRemote(false);
    }
  });
});

test('new chats use the last accepted model pick; resumed chats and forks keep their model', async () => {
  const first = hub.create({ cwd, resume: null, fork: null });
  const sessions = [first.id];
  try {
    await waitForStatus(first.id, 'ready');
    assert.equal((await rpc(first.id, { type: 'set_model', provider: 'keyed', modelId: 'keyed-model' })).success, true);
    assert.equal((await rpc(first.id, { type: 'set_model', provider: 'fake', modelId: 'unavailable' })).success, false);
    const file = join(cwd, 'model-source.jsonl');
    await writeFile(file, [
      { type: 'session', version: 3, id: crypto.randomUUID(), timestamp: '2026-12-02T10:00:00.000Z', cwd },
      { type: 'model_change', model: 'fake/fake-large' },
    ].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    for (const [resume, fork, provider, modelId] of [
      [null, null, 'keyed', 'keyed-model'],
      [file, null, 'fake', 'fake-large'],
      [null, file, 'fake', 'fake-large'],
    ]) {
      const { id } = hub.create({ cwd, resume, fork });
      sessions.push(id);
      await waitForStatus(id, 'ready');
      const state = await rpc(id, { type: 'get_state' });
      assert.equal(state.data?.model?.provider, provider);
      assert.equal(state.data?.model?.id, modelId);
    }
    await settings.set({ model: { provider: 'fake', modelId: 'unavailable' } });
    const { id } = hub.create({ cwd, resume: null, fork: null });
    sessions.push(id);
    await waitForStatus(id, 'ready');
    assert.equal((await rpc(id, { type: 'get_state' })).data?.model?.id, 'fake-model');
  } finally {
    await settings.set({ model: null });
    await Promise.all(sessions.map((id) => hub.get(id)?.close()));
  }
});

describe('recaps', () => {
  /**
   * The next recap of conversation `ompId` that is written (or fails), as a page hears it.
   * @param {string} ompId @returns {Promise<import('../daemon/recaps.js').RecapState>}
   */
  const nextRecap = (ompId) =>
    new Promise((resolve) => {
      let started = false;
      const off = recaps.subscribe((id, state) => {
        if (id !== ompId) return;
        if (state.pending) started = true;
        else if (started) {
          off();
          resolve(state);
        }
      });
    });

  /** A conversation listed in omp's sessions, of `said` (the user's messages, each answered). @param {string} id @param {string[]} said */
  async function plant(id, said) {
    const file = join(cwd, 'omp-sessions', `proj-${id}`, `${id}.jsonl`);
    await mkdir(dirname(file), { recursive: true });
    const entries = [
      { type: 'session', version: 3, id, timestamp: '2026-12-02T10:00:00.000Z', cwd },
      ...said.flatMap((text, i) => [
        { type: 'message', timestamp: '2026-12-02T10:00:01.000Z', message: { role: 'user', content: text, timestamp: 1_000 + i } },
        { type: 'message', timestamp: '2026-12-02T10:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: `On it: ${text}` }], stopReason: 'stop' } },
      ]),
    ];
    await writeFile(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
    return file;
  }

  test('an agent handing its turn back has its conversation recapped from what the user asked', async () => {
    const created = await call({ method: 'POST', path: '/api/sessions', body: { cwd } });
    const id = created.json.session.id;
    await waitForStatus(id, 'ready');
    const ompId = hub.get(id)?.meta().ompId;
    assert.ok(ompId);
    const recapped = nextRecap(ompId);
    assert.deepEqual((await call({ method: 'POST', path: `/api/sessions/${id}/prompt`, body: { message: 'Make the build faster' } })).json, { ok: true });
    const state = await recapped;
    assert.equal(state.error, null);
    assert.deepEqual(state.recap && [state.recap.goal, state.recap.approach, state.recap.now], ['Make the build faster', 'echo it back.', 'done.']);
    assert.deepEqual(recaps.all()[ompId], state);
    await call({ method: 'DELETE', path: `/api/sessions/${id}` });
  });

  test('POST /api/recaps/:ompId recaps a conversation from its journal, steered by its latest message', async () => {
    const file = await plant('recap-asleep', ['Speed up the build', 'Only the test step, leave lint alone']);
    const recapped = nextRecap('recap-asleep');
    const res = await call({ method: 'POST', path: '/api/recaps/recap-asleep', body: { file } });
    assert.equal(res.status, 204);
    assert.equal((await recapped).recap?.goal, 'Only the test step, leave lint alone');
    // Another conversation's journal is refused: a recap is kept under the id it names.
    assert.equal((await call({ method: 'POST', path: '/api/recaps/someone-else', body: { file } })).status, 400);
  });

  test('a recap that fails says why and keeps the one before it', async () => {
    const file = await plant('recap-flaky', ['Tidy the docs']);
    let recapped = nextRecap('recap-flaky');
    await call({ method: 'POST', path: '/api/recaps/recap-flaky', body: { file } });
    const before = (await recapped).recap;
    assert.equal(before?.goal, 'Tidy the docs');
    await plant('recap-flaky', ['Tidy the docs', 'recap fails here']);
    recapped = nextRecap('recap-flaky');
    await call({ method: 'POST', path: '/api/recaps/recap-flaky', body: { file } });
    const after = await recapped;
    assert.match(after.error ?? '', /529 overloaded/);
    assert.deepEqual(after.recap, before);
  });
});

describe('subagents', () => {
  /** A journal's lines. @param {Record<string, unknown>[]} entries */
  const lines = (entries) => entries.map((e) => `${JSON.stringify(e)}\n`).join('');
  /** A conversation listed in omp's sessions, and the journal of its subagent `Reviewer`, done. @param {string} project */
  async function plant(project) {
    const conversation = join(cwd, 'omp-sessions', project, 'conv.jsonl');
    const file = join(cwd, 'omp-sessions', project, 'conv', 'Reviewer.jsonl');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(conversation, lines([{ type: 'session', version: 3, id: 'conv', timestamp: '2026-12-02T10:00:00.000Z', cwd }]));
    await writeFile(
      file,
      lines([
        { type: 'session', version: 3, id: 'sub', timestamp: '2026-12-02T10:00:01.000Z', cwd, parentSession: conversation },
        { type: 'message', id: 'a', parentId: null, timestamp: '2026-12-02T10:00:02.000Z', message: { role: 'user', content: 'Review X', attribution: 'agent' } },
        { type: 'message', id: 'b', parentId: 'a', timestamp: '2026-12-02T10:00:03.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'X is fine' }], stopReason: 'stop' } },
        { type: 'custom', id: 'c', parentId: 'b', timestamp: '2026-12-02T10:00:04.000Z', customType: 'session_exit', data: { recordedAt: '2026-12-02T10:00:04.000Z' } },
      ]),
    );
    return { conversation, file };
  }
  /** @param {string} file @param {string} [more] */
  const read = (file, more = '') => call({ path: `/api/subagent?file=${encodeURIComponent(file)}${more}` });

  test("GET /api/subagent reads a listed conversation's subagent from its journal, from a message on", async () => {
    const { conversation, file } = await plant('proj-subagent-read');
    const all = await read(file);
    assert.equal(all.status, 200);
    assert.equal(all.json.subagent.status, 'done');
    assert.equal(all.json.count, 2);
    assert.deepEqual(
      all.json.conversation.messages.map((/** @type {any} */ m) => m.role),
      ['user', 'assistant'],
    );
    const rest = await read(file, '&from=1');
    assert.deepEqual(
      rest.json.conversation.messages.map((/** @type {any} */ m) => m.role),
      ['assistant'],
    );
    assert.equal(rest.json.count, 2);
    // The conversation itself is no subagent; a subagent not started yet has no journal.
    assert.equal((await read(conversation)).status, 400);
    assert.equal((await read(join(dirname(file), 'Later.jsonl'))).status, 404);
    assert.equal((await read(file, '&from=-1')).status, 400);
  });

  test('PUT /api/subagent/watchers/:stream tells that stream at once, and again as the journal grows', async () => {
    const { file } = await plant('proj-subagent-watch');
    const stream = await openStream();
    let asked = false;
    let grown = false;
    const { events } = await stream.until((events) => {
      const hello = events.find((e) => e.kind === 'hello');
      if (hello?.kind === 'hello' && !asked) {
        asked = true;
        void call({ method: 'PUT', path: `/api/subagent/watchers/${hello.stream}?file=${encodeURIComponent(file)}` }).then((res) => assert.equal(res.status, 204));
      }
      const told = events.filter((e) => e.kind === 'subagent');
      if (told.length === 1 && !grown) {
        grown = true;
        void appendFile(file, lines([{ type: 'message', id: 'd', parentId: 'c', timestamp: '2026-12-02T10:00:05.000Z', message: { role: 'user', content: 'One more', attribution: 'agent' } }]));
      }
      return told.length >= 2;
    });
    assert.deepEqual(
      events.filter((e) => e.kind === 'subagent'),
      [
        { kind: 'subagent', file },
        { kind: 'subagent', file },
      ],
    );
    // Set going again by that message: it is not done; its conversation sleeps, so it is stopped.
    assert.equal((await read(file)).json.subagent.status, 'stopped');
  });
});

describe('ACP harnesses, modes, capabilities and atomic wake', () => {
  test('CRUD on /api/harnesses persists custom profiles, rejects built-in edits, and removed profiles stay readable but cannot wake', async () => {
    const created = await call({ method: 'POST', path: '/api/harnesses', body: { name: 'Custom ACP', command: [FAKE_AGY], base: 'generic' } });
    assert.equal(created.status, 201);
    const id = created.json.harness.id;
    assert.equal(id, 'custom-acp');

    // Start a session on the custom profile, send a prompt, set mode, and check capability refusals.
    const started = await call({ method: 'POST', path: '/api/sessions', body: { cwd, harness: id } });
    assert.equal(started.status, 201);
    const sid = started.json.session.id;
    for (let i = 0; i < 200 && hub.get(sid)?.meta().status === 'starting'; i++) await Bun.sleep(10);
    assert.equal(hub.get(sid)?.meta().status, 'ready');
    const file = /** @type {string} */ (hub.get(sid)?.meta().sessionFile);

    // ACP refuses steer and omp /rpc, accepts /mode and followUp.
    assert.equal((await call({ method: 'POST', path: `/api/sessions/${sid}/prompt`, body: { message: 'hi', behavior: 'steer' } })).status, 400);
    assert.equal((await call({ method: 'POST', path: `/api/sessions/${sid}/rpc`, body: { type: 'get_state' } })).status, 400);
    const modeRes = await call({ method: 'POST', path: `/api/sessions/${sid}/mode`, body: { modeId: 'auto' } });
    assert.equal(modeRes.status, 200);
    assert.deepEqual(modeRes.json, { ok: true });
    assert.equal((await call({ method: 'POST', path: `/api/sessions/${sid}/prompt`, body: { message: 'hello custom' } })).status, 200);
    for (let i = 0; i < 200 && hub.working(sid); i++) await Bun.sleep(10);

    // Put it to sleep and fire two concurrent deliveries: atomic wake starts only one session.
    await hub.get(sid)?.close();
    const [d1, d2] = await Promise.all([
      delivery.deliver({ sessionFile: file, session: null, cwd }, 'first concurrent', 'review'),
      delivery.deliver({ sessionFile: file, session: null, cwd }, 'second concurrent', 'review'),
    ]);
    assert.equal(d1, d2, 'concurrent deliveries wake only one session');
    for (let i = 0; i < 200 && hub.working(d1); i++) await Bun.sleep(10);
    await hub.get(d1)?.close();

    // Remove the custom profile: built-in removal is refused, custom removal succeeds.
    assert.equal((await call({ method: 'DELETE', path: '/api/harnesses/agy' })).status, 400);
    assert.equal((await call({ method: 'DELETE', path: `/api/harnesses/${id}` })).status, 204);

    // Its conversation stays readable, but waking it is refused.
    const conv = await call({ path: `/api/conversation?file=${encodeURIComponent(file)}` });
    assert.equal(conv.status, 200);
    assert.equal(conv.json.harness, id);
    const wake = await call({ method: 'POST', path: '/api/sessions', body: { cwd, resume: file } });
    assert.equal(wake.status, 409);
  });
});
