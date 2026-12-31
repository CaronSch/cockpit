import { test, describe, beforeAll, afterAll } from 'bun:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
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
import { fingerprint, loadRemoteTls } from '../daemon/remote-tls.js';
import { loadPush } from '../daemon/push.js';
import { loadToken } from '../daemon/token.js';
import { loadUnread } from '../daemon/unread.js';
import { loadSettings } from '../daemon/settings.js';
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
import { loadMirror } from '../daemon/mirror.js';
import { loadAccountPicks } from '../daemon/account-picks.js';
import { askReviewer, createDecisionReviews } from '../daemon/decisions.js';
import { createPlans } from '../daemon/plans.js';
import { createAnnotations } from '../daemon/annotations.js';
import { createAsides } from '../daemon/asides.js';
import { askRecap, loadRecaps } from '../daemon/recaps.js';
import { loadModelRates } from '../daemon/model-rates.js';
import { askAgent, createAsks } from '../daemon/ask.js';
import { suggestReply } from '../daemon/reply-suggestion.js';
import { createPromptOptimizer } from '../daemon/prompt-optimizer.js';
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
import { loadDeviceLock } from '../daemon/device-lock.js';
import { PASSKEY_HEADER, UNLOCK, writePurpose } from '../src/passkey.js';
import { fakePasskey } from './fixtures/fake-passkey.js';
/** @import { RemoteState, StreamEvent } from '../daemon/wire.js' */
/** @import { DaemonOptions } from '../daemon/server.js' */
/** @import { RemoteAccess } from '../daemon/remote.js' */

const ROOT = resolve(import.meta.dir, '..');
const FAKE_OMP = join(ROOT, 'tests/fixtures/fake-omp.js');
const FAKE_GH = join(ROOT, 'tests/fixtures/fake-gh.js');
const FAKE_TAILSCALE = join(ROOT, 'tests/fixtures/fake-tailscale.js');
const WRAPPED_TAILSCALE = join(ROOT, 'tests/fixtures/wrapped-tailscale.sh');
const TOKEN = 'a'.repeat(64);
const RUNNING_TAILSCALE = {
  BackendState: 'Running',
  Self: { TailscaleIPs: ['127.0.0.1', 'fd7a::1'], DNSName: 'mac.example.ts.net.', UserID: 1 },
  CurrentTailnet: { MagicDNSEnabled: true },
  User: { 1: { LoginName: 'owner@example.com', DisplayName: 'Owner' } },
  Peer: {
    phone: { TailscaleIPs: ['100.64.0.2', 'fd7a::2'], DNSName: 'phone.example.ts.net.', HostName: 'localhost', OS: 'iOS', Online: true, UserID: 1 },
    tablet: { TailscaleIPs: ['100.64.0.3'], DNSName: 'tablet.example.ts.net.', HostName: 'Tablet', OS: 'android', Online: false, UserID: 1 },
  },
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
/** @type {RemoteAccess} */
let remote;
/** @type {import('../daemon/device-lock.js').DeviceLock} */
let deviceLock;
/** @type {import('../daemon/terminals.js').Terminals} */
let terminals;
let restarts = 0;
/** @type {DaemonOptions} */
let daemonOptions;
let tailscaleStatus = '';
/** The device lock's clock runs ahead by this much, so a test can let enrolment tickets run out. */
const lockClock = { ahead: 0 };
let port = 0;
let cwd = '';

/**
 * Bun's TLS client cannot check the phone CA's IP name constraint, so certificates go unchecked here.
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

/** @param {{ lastEventId?: string, daemon?: number, secure?: boolean, unlock?: string, query?: string }} [options] */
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

/** @param {{ lastEventId?: string, done: (events: StreamEvent[], ids: string[]) => boolean }} options */
const readStream = async ({ lastEventId, done }) => (await openStream({ lastEventId })).until(done);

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
  hub = createHub({
    ompPath: FAKE_OMP,
    unread,
    onRewoundId: (from, to) => void forks.moved(from, to),
    onTurnEnded: (transcript) => {
      decisions.turnEnded(transcript);
      recaps.turnEnded(transcript);
    },
    launchWith: () => ({ appendSystemPrompt: APPEND_SYSTEM_PROMPT, env: {}, hostTools: scheduleTools(() => schedule), extensions: [], overlays: [], thinking: null, model: settings.all().model }),
  });
  forker = createForker({ hub, forks, scratchDir: join(cwd, 'state', 'fork-sources'), nameFork: (prompt, title) => nameFork(prompt, title, { runHelper }) });
  const history = createHistory({ places: [{ root: join(cwd, 'omp-sessions'), archive: join(cwd, 'state', 'archive', 'sessions') }] });
  github = createGithub({ ghPath: FAKE_GH });
  delivery = createDelivery({ hub, isArchived: (file) => history.isArchived(file) });
  bugbot = await loadBugbot({ file: join(cwd, 'state', 'bugbot.json'), github, delivery, pollMs: 100 });
  schedule = await loadSchedule({ file: join(cwd, 'state', 'schedule.json'), deliver: delivery.deliver, archivedFrom: (file) => history.archivedFrom(file) });
  const problems = await loadProblems({ file: join(cwd, 'state', 'problems.json') });
  /** @type {import('../daemon/telegram.js').TelegramTransport} */
  const bot = { me: { id: 1, name: 'Test bot', username: 'test_bot' }, listen() {}, topicOf: async () => null, send: async (chat) => ({ id: 1, chatId: Number(chat) }), history: async () => [], stop: async () => {}, forget: async () => {} };
  const telegram = await loadTelegram({
    file: join(cwd, 'state', 'telegram.json'),
    dir: join(cwd, 'state', 'telegram'),
    delivery,
    transports: { bot: async () => bot, startUser: () => Promise.reject(new Error('no accounts here')), resumeUser: () => Promise.reject(new Error('no accounts here')) },
  });
  setup = createSetup({ ompPath: FAKE_OMP, ghPath: FAKE_GH, tailscalePath: FAKE_TAILSCALE, env: { ...process.env, FAKE_OMP_AUTH: join(cwd, 'fake-omp-auth') } });
  tailscaleStatus = join(cwd, 'tailscale-status.json');
  await writeFile(tailscaleStatus, JSON.stringify(RUNNING_TAILSCALE));
  deviceLock = await loadDeviceLock({ file: join(cwd, 'state', 'passkeys.json'), settings, now: () => Date.now() + lockClock.ahead });
  remote = createRemoteAccess({
    tailscale: FAKE_TAILSCALE,
    port: 0,
    token: TOKEN,
    remoteTls: await loadRemoteTls({ file: join(cwd, 'state', 'remote-tls.json') }),
    lock: deviceLock,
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
    history,
    github,
    delivery,
    bugbot,
    schedule,
    problems,
    telegram,
    mirror: await loadMirror({ stateFile: join(cwd, 'state', 'mirror-conversations.json'), ompPath: FAKE_OMP, settings }),
    accountPicks: await loadAccountPicks({ file: join(cwd, 'state', 'account-picks.json') }),
    setup,
    remote,
    deviceLock,
    push: await loadPush({ file: join(cwd, 'state', 'push.json'), hub, unread }),
    terminals,
    asks: createAsks((question, { onStep, signal }) => askAgent(question, { runHelper, history, onStep, signal })),
    suggestReply: (prompts, reply) => suggestReply(prompts, reply, { runHelper }),
    optimizePrompt: createPromptOptimizer({ runHelper, uvPath: null }),
    restart: () => restarts++,
    updates: createUpdates({ root: cwd, restart: () => restarts++ }),
    risks: await loadRisks(
      { risks: join(cwd, 'RISKS.md'), ompPath: FAKE_OMP, ghPath: 'gh', tailscalePath: 'tailscale', agyPath: 'agy', stateDir: join(cwd, 'state'), sessionRoots: [join(cwd, 'omp-sessions')] },
      { file: join(cwd, 'state', 'risks-seen.json') },
    ),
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
    config: { defaultCwd: cwd, home: cwd, scratchpadDir: join(cwd, 'state', 'scratchpads'), version: '0.0.0', agy: false },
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
      await free.stop(true);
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

  test('a UI file is never served stale: it revalidates, and a changed one answers in full', async () => {
    const root = await mkdtemp(join(cwd, 'ui-root-'));
    const file = join(root, 'src', 'a.js');
    await mkdir(dirname(file));
    await writeFile(file, `export const a = '${'one '.repeat(100)}';\n`);
    const ui = serveLoopback(createDaemon({ ...daemonOptions, root }), 0);
    try {
      const gzip = { 'accept-encoding': 'gzip' };
      const first = await call({ daemon: ui.port, path: '/src/a.js', auth: false, headers: gzip });
      assert.equal(first.headers.get('content-encoding'), 'gzip');
      assert.equal(first.text, await Bun.file(file).text());
      const etag = first.headers.get('etag') ?? '';
      assert.equal((await call({ daemon: ui.port, path: '/src/a.js', auth: false, headers: { ...gzip, 'if-none-match': etag } })).status, 304);
      await writeFile(file, "export const a = 'two';\n");
      const changed = await call({ daemon: ui.port, path: '/src/a.js', auth: false, headers: { ...gzip, 'if-none-match': etag } });
      assert.equal(changed.status, 200);
      assert.equal(changed.text, "export const a = 'two';\n");
    } finally {
      await ui.stop(true);
    }
  });

  test('a page names its files under the UI’s version: kept for good under that one, never under another, and nothing outside the UI is reached that way', async () => {
    const root = await mkdtemp(join(cwd, 'ui-root-'));
    const file = join(root, 'src', 'a.js');
    await mkdir(dirname(file));
    await writeFile(file, 'export const a = 1;\n');
    await writeFile(join(root, 'phone.html'), '<script type="module" src="src/a.js"></script>');
    const ui = serveLoopback(createDaemon({ ...daemonOptions, root }), 0);
    try {
      const named = async () => /src="([^"]+)"/.exec((await call({ daemon: ui.port, path: '/phone' })).text)?.[1] ?? '';
      const cached = async (/** @type {string} */ path) => (await call({ daemon: ui.port, path, auth: false })).headers.get('cache-control') ?? '';
      const first = await named();
      assert.match(first, /^\/ui\/[0-9a-f]+\/src\/a\.js$/);
      assert.match(await cached(first), /immutable/);
      await writeFile(file, 'export const a = 22;\n');
      const second = await named();
      assert.notEqual(second, first);
      assert.match(await cached(first), /no-cache/);
      const prefix = second.slice(0, -'/src/a.js'.length);
      for (const path of ['/daemon/token.js', '/src/..%2fpackage.json', '/src/../package.json']) assert.equal((await call({ daemon: ui.port, path: prefix + path, auth: false })).status, 404, path);
    } finally {
      await ui.stop(true);
    }
  });

  test('a service worker script asked for at any other address is one that unregisters itself; the phone app’s is its own', async () => {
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
    assert.equal(own.headers.get('service-worker-allowed'), '/');
  });
});

describe('Remote access', () => {
  let phoneRoot = '';
  beforeAll(async () => {
    phoneRoot = await mkdtemp(join(cwd, 'phone-root-'));
    await writeFile(join(phoneRoot, 'index.html'), '<!doctype html><title>Workbench</title>');
    await writeFile(join(phoneRoot, 'phone.html'), '<!doctype html><title>Phone</title>');
  });

  /** @param {RemoteAccess} access @param {RemoteState['state']} want */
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
  /** @param {RemoteAccess} [access] */
  const remotePort = (access = remote) => Number(new URL(String(access.info().url)).port);
  /** @param {number} port @returns {Promise<X509Certificate>} */
  const servedCertificate = (port) =>
    new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false }, () => {
        resolve(new X509Certificate(socket.getPeerCertificate().raw));
        socket.end();
      });
      socket.on('error', reject);
    });
  /**
   * On: a phone was picked in Add a device and, with `computers`, a computer, which brings the listener up.
   * Off: every device removed, and any ticket left to run out.
   * @param {boolean} on @param {boolean} [computers]
   */
  async function switchRemote(on, computers = false) {
    if (!on) {
      for (const { id } of (await call({ path: '/api/remote' })).json.list) assert.equal((await call({ method: 'DELETE', path: `/api/remote/devices/${id}` })).status, 204);
      lockClock.ahead += 11 * 60_000;
      await reaches(remote, 'off');
    }
    for (const kind of !on ? [] : computers ? ['phone', 'computer'] : ['phone']) {
      const res = await call({ method: 'POST', path: '/api/remote/enrol', body: { kind, address: '100.64.0.2' } });
      assert.equal(res.status, 200);
      assert.equal(res.json.state, 'on', kind);
    }
    await remote.settled();
  }
  /** Add a device asked for these kinds only. @param {...('phone' | 'computer')} kinds */
  async function adding(...kinds) {
    for (const kind of kinds) assert.equal((await call({ method: 'POST', path: '/api/remote/enrol', body: { kind, address: '100.64.0.2' } })).json.state, 'on', kind);
  }
  /** @param {{ minutes?: number, kind?: 'phone' | 'computer' }} [options] */
  async function unlockDevice({ minutes = 5, kind = 'phone' } = {}) {
    await settings.set(kind === 'phone' ? { phoneUnlockMinutes: minutes } : { computerUnlockMinutes: minutes });
    const rp = remotePort();
    const passkey = fakePasskey({ rpId: 'mac.example.ts.net', origin: `https://mac.example.ts.net:${rp}` });
    const at = { daemon: rp, name: 'mac.example.ts.net', secure: true };
    const challenge = async () => /** @type {string} */ ((await call({ ...at, path: '/api/device/challenge' })).json.challenge);
    assert.equal((await call({ ...at, method: 'POST', path: '/api/device/passkey', body: passkey.register(deviceLock.ticket(kind, '127.0.0.1', kind).value) })).status, 201);
    const res = await call({ ...at, method: 'POST', path: '/api/device/unlock', body: await passkey.answer(await challenge(), UNLOCK) });
    assert.equal(res.status, 200);
    const unlock = /** @type {string} */ (res.headers.get('set-cookie')?.match(/^ac_unlock=([^;]+); HttpOnly; Secure; SameSite=Strict; Path=\/$/)?.[1]);
    assert.ok(unlock, 'the unlock is an HttpOnly, Secure, strict cookie');
    return { unlock, cookie: { cookie: `ac_token=${TOKEN}; ac_unlock=${unlock}` }, passkey, challenge };
  }
  /** @param {{ env?: Record<string, string>, whoisTimeoutMs?: number, tailscale?: string, now?: () => number, checkEveryMs?: number }} [options] */
  async function phoneDaemon({ env = {}, whoisTimeoutMs, tailscale = FAKE_TAILSCALE, now, checkEveryMs } = {}) {
    const stateDir = await mkdtemp(join(cwd, 'phone-state-'));
    const own = await loadSettings({ file: join(stateDir, 'settings.json') });
    const ownLock = await loadDeviceLock({ file: join(stateDir, 'passkeys.json'), settings: own, ...(now ? { now } : {}) });
    ownLock.ticket('phone', '127.0.0.1', 'phone');
    const access = createRemoteAccess({
      tailscale,
      port: 0,
      token: TOKEN,
      remoteTls: await loadRemoteTls({ file: join(stateDir, 'remote-tls.json') }),
      lock: ownLock,
      serve: (listener) => app.serve(listener),
      env: { ...process.env, ...env },
      ...(whoisTimeoutMs ? { whoisTimeoutMs } : {}),
      ...(checkEveryMs ? { checkEveryMs } : {}),
    });
    const app = createDaemon({ ...daemonOptions, settings: own, remote: access, deviceLock: ownLock, root: phoneRoot });
    await access.settled();
    assert.equal(access.state().state, 'on');
    return { access, app, port: remotePort(access) };
  }

  test('off by default: Config hears it is off, with no address', async () => {
    assert.deepEqual((await call({ path: '/api/remote' })).json, { state: 'off', error: null, devices: 0, url: null, login: null, fingerprint: null, list: [] });
    const { events } = await readStream({ done: (events) => events.some((e) => e.kind === 'hello') });
    const hello = events.find((e) => e.kind === 'hello');
    assert.deepEqual(hello?.kind === 'hello' && hello.remote, { state: 'off', error: null, devices: 0 });
  });

  test('adding a device brings the tailnet listener up over HTTPS; Config gets its URL, owner and a sign-in QR code of that kind', async () => {
    const stream = await openStream();
    try {
      const info = (await call({ method: 'POST', path: '/api/remote/enrol', body: { kind: 'phone', address: '100.64.0.2' } })).json;
      assert.equal(info.state, 'on');
      assert.equal(info.error, null);
      assert.match(info.url, /^https:\/\/mac\.example\.ts\.net:\d+$/, 'at the Mac’s MagicDNS name, which its passkey needs');
      assert.equal(info.login, 'owner@example.com');
      assert.match(info.signIn.qr, /^<svg/);
      assert.equal(info.signIn.link, `${info.url}/phone?token=${TOKEN}&enrol=${deviceLock.liveTicket('phone', '100.64.0.2')?.value}`);
      assert.equal((await call({ method: 'POST', path: '/api/remote/enrol', body: { kind: 'tablet', address: '100.64.0.2' } })).status, 400);
      assert.equal((await call({ method: 'POST', path: '/api/remote/enrol', body: { kind: 'phone', address: '100.64.0.9' } })).status, 400, 'not one of the owner’s devices');
      const { events } = await stream.until((events) => events.some((e) => e.kind === 'remote' && e.state === 'on'));
      const told = events.flatMap((e) => (e.kind === 'remote' ? [e] : []));
      assert.deepEqual(told, [{ kind: 'remote', state: 'starting', error: null, devices: 0 }, { kind: 'remote', state: 'on', error: null, devices: 0 }], 'no address, no token');
      assert.equal((await call({ daemon: remotePort(), name: 'mac.example.ts.net', secure: true, path: '/api/device/challenge' })).status, 200);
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
      const { devices } = (await call({ path: '/api/remote/tailnet' })).json;
      assert.deepEqual(devices, [
        { address: '100.64.0.2', name: 'phone', os: 'iOS', online: true },
        { address: '100.64.0.3', name: 'tablet', os: 'android', online: false },
      ]);
      assert.equal((await send('100.64.0.3')).status, 409, 'offline');
      assert.equal((await send('100.64.0.9')).status, 400, 'not the owner’s');
      const tailnet = { daemon: remotePort(), name: 'mac', secure: true, headers: (await unlockDevice()).cookie };
      assert.equal((await call({ ...tailnet, path: '/api/remote/tailnet' })).status, 404, 'the Mac sends it; the tailnet cannot ask');
      const inventory = { method: 'POST', path: '/api/backup/inventory', body: { browser: {} } };
      assert.equal((await call({ ...inventory, ...tailnet })).status, 404, 'even an unlocked phone cannot access backups');
      assert.equal((await call({ ...inventory, auth: false })).status, 401);
      assert.equal((await call(inventory)).status, 200);
      assert.equal((await send('100.64.0.2', tailnet)).status, 404);
      assert.deepEqual(await readdir(taildrop).catch(() => []), [], 'nothing sent yet');
      assert.equal((await send('100.64.0.2')).status, 204);
      assert.deepEqual(await readdir(taildrop), ['100.64.0.2']);
      const ca = new X509Certificate(await readFile(join(taildrop, '100.64.0.2', 'cockpit-ca.crt')));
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
      const sent = new X509Certificate(await readFile(join(taildrop, '100.64.0.2', 'cockpit-ca.crt')));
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
      const tailnet = { daemon: remotePort(), name: 'mac', secure: true, headers: (await unlockDevice()).cookie };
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
      const { unlock, cookie: headers } = await unlockDevice();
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
      const headers = (await unlockDevice()).cookie;
      assert.equal((await call({ ...at, path: '/api/remote', headers })).status, 404);
      assert.equal((await call({ ...at, method: 'DELETE', path: '/api/remote/devices', headers })).status, 404);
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
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true, headers: (await unlockDevice()).cookie };
      for (const path of ['/phone', '/src/phone.js', '/styles/phone.css', '/app/phone.webmanifest', '/vendor/temml.mjs']) {
        assert.equal((await call({ ...at, path })).status, 200, path);
      }
      assert.equal((await call({ ...at, path: '/index.html' })).status, 404, 'the workbench’s page, not the phone’s');
      assert.equal((await call({ path: '/index.html' })).status, 200, 'on loopback');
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
        { method: 'POST', path: '/api/telegram/drafts/x', body: { approve: true } },
      ];
      for (const { method = 'GET', path, body } of desktopOnly) {
        assert.equal((await call({ ...at, method, path, body })).status, 404, `${method} ${path}`);
      }
      for (const path of [`/api/conversation?file=${encodeURIComponent(data)}`, `/api/conversation/step?call=x&file=${encodeURIComponent(data)}`]) {
        assert.equal((await call({ ...at, path })).status, 400, `only conversations' journals: ${path}`);
      }
      const journal = encodeURIComponent(join(cwd, 'omp-sessions', '-p', 'absent.jsonl'));
      assert.equal((await call({ ...at, path: `/api/conversation/step?file=${journal}&call=x` })).status, 404);
      for (const step of ['call=', 'thought=', 'thought=:0', 'thought=7']) assert.equal((await call({ ...at, path: `/api/conversation/step?file=${journal}&${step}` })).status, 400, step);
      assert.equal((await call({ path: `/api/file?path=${encodeURIComponent(data)}` })).status, 200, 'loopback draws charts from data files');
    } finally {
      await switchRemote(false);
    }
  });

  test('the phone’s stream carries no Notes, terminals, omp sign-in or Telegram', async () => {
    await switchRemote(true);
    try {
      const { unlock } = await unlockDevice();
      const shell = (await call({ method: 'POST', path: '/api/terminals', body: { cwd, cols: 80, rows: 24 } })).json.terminal;
      const phone = await openStream({ daemon: remotePort(), secure: true, unlock });
      const pad = '/api/scratchpads/phone-stream';
      const { rev } = (await call({ path: pad })).json;
      assert.equal((await call({ method: 'PUT', path: pad, body: { text: 'a note the phone must not get', base: rev } })).status, 200);
      // Notes and Telegram come before the pin: once the phone has the pin, they had their chance.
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
      const { unlock, cookie: headers, passkey, challenge } = await unlockDevice({ minutes: 0 });
      assert.equal((await call({ ...at, path: '/api/sessions', headers })).status, 200, 'reading, once unlocked');
      assert.equal((await call({ path: '/api/sessions' })).status, 200, 'loopback has no lock');
      const pin = '/api/pins/device-lock';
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
      const stream = await openStream({ daemon: at.daemon, secure: true, unlock });
      const ended = assert.rejects(stream.until(() => false));
      assert.equal((await call({ method: 'DELETE', path: `/api/remote/devices/${passkey.id}` })).status, 204);
      await ended;
      // The last device gone, the listener is down: adding one brings it back.
      await adding('computer');
      const after = { ...at, daemon: remotePort() };
      assert.equal((await call({ ...after, path: '/api/sessions', headers })).json.locked, true, 'removed on the Mac, the phone is locked out');
      assert.deepEqual((await call({ ...after, path: '/api/device/challenge' })).json.passkeys, []);
    } finally {
      await switchRemote(false);
    }
  });

  test('with computers let in, a phone’s page still reaches only the phone’s routes, and / is the workbench', async () => {
    await switchRemote(true, true);
    try {
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true, headers: (await unlockDevice()).cookie };
      for (const { method = 'GET', path, body } of [{ path: '/api/workspaces' }, { path: '/api/stats' }, { method: 'POST', path: '/api/terminals', body: { cwd } }, { method: 'PUT', path: '/api/settings', body: { plans: false } }]) {
        const res = await call({ ...at, method, path, body });
        assert.equal(res.status, 404, `${method} ${path}`);
        assert.equal(res.json.error, 'no such route', `${method} ${path}: as if it did not exist`);
      }
      assert.equal(settings.all().plans, true);
      assert.equal((await call({ ...at, path: '/api/workspaces', headers: {} })).json.locked, true, 'locked before any passkey, as an unknown route is');
      assert.match((await call({ ...at, path: '/', auth: false })).text, /src="\/ui\/[0-9a-f]+\/src\/main\.js"/);
      assert.equal((await call({ ...at, path: '/index.html', auth: false })).status, 200);
      const signIn = await call({ ...at, path: `/?token=${TOKEN}&enrol=x`, auth: false });
      assert.equal(signIn.headers.get('location'), '/?enrol=x', 'the computer’s sign-in link lands on the workbench with its ticket, without the token');
    } finally {
      await switchRemote(false);
    }
  });

  test('a computer’s page reaches the workbench’s routes, never what changes who gets in, and sets no remote access setting', async () => {
    await adding('computer');
    try {
      const { unlock, cookie: headers, passkey } = await unlockDevice({ kind: 'computer' });
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true, headers };
      const shell = await call({ ...at, method: 'POST', path: '/api/terminals', body: { cwd, cols: 80, rows: 24 } });
      assert.equal(shell.status, 201, 'a terminal: the whole workbench');
      assert.equal((await call({ ...at, path: '/api/workspaces' })).status, 200);
      const stream = await openStream({ daemon: at.daemon, secure: true, unlock });
      const { events } = await stream.until((events) => events.some((e) => e.kind === 'hello'));
      const hello = events.find((e) => e.kind === 'hello');
      assert.ok(hello?.kind === 'hello' && hello.terminals.some((t) => t.id === shell.json.terminal.id) && hello.telegram !== null, 'its stream is the workbench’s, not trimmed as a phone’s');
      /** @type {Array<{ method?: string, path: string, body?: unknown }>} */
      const localOnly = [
        { path: '/api/remote' },
        { path: '/api/remote/tailnet' }, { method: 'POST', path: '/api/remote/enrol', body: { kind: 'computer', address: '127.0.0.1' } }, { method: 'DELETE', path: '/api/remote/devices/x' },
        { method: 'POST', path: '/api/remote/certificate', body: { to: '100.64.0.2' } },
        { method: 'POST', path: '/api/remote/sign-in', body: { to: '100.64.0.2' } },
        { method: 'POST', path: '/api/remote/certificate/renew' },
        { method: 'DELETE', path: `/api/remote/devices/${passkey.id}` },
        { method: 'POST', path: '/api/backup/inventory', body: { browser: {} } },
        { path: '/api/backup/download/x' },
        { method: 'POST', path: '/api/telegram/bot', body: { token: `123456:${'T'.repeat(35)}` } },
        { method: 'PATCH', path: '/api/telegram/links/x', body: { anyone: true } },
        { method: 'POST', path: '/api/telegram/drafts/x', body: { approve: true } },
      ];
      for (const { method = 'GET', path, body } of localOnly) {
        const res = await call({ ...at, method, path, body });
        assert.equal(res.status, 404, `${method} ${path}`);
        assert.equal(res.json.error, 'no such route', `${method} ${path}`);
      }
      for (const patch of [{ phoneUnlockMinutes: 600 }, { computerUnlockMinutes: 600 }, { plans: false, computerUnlockMinutes: 600 }]) {
        assert.equal((await call({ ...at, method: 'PUT', path: '/api/settings', body: patch })).status, 403, JSON.stringify(patch));
      }
      assert.deepEqual([settings.all().computerUnlockMinutes, settings.all().plans], [5, true]);
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/settings', body: { plans: false } })).status, 200, 'other settings are the workbench’s');
      assert.equal(settings.all().plans, false);
      assert.equal((await call({ method: 'PUT', path: '/api/settings', body: { plans: true } })).status, 200);
      assert.equal((await call({ method: 'DELETE', path: `/api/terminals/${shell.json.terminal.id}` })).status, 204);
    } finally {
      await switchRemote(false);
    }
  });

  test('a sign-in ticket makes a passkey only from the tailnet device it was issued for', async () => {
    await switchRemote(true);
    try {
      const rp = remotePort();
      const passkey = fakePasskey({ rpId: 'mac.example.ts.net', origin: `https://mac.example.ts.net:${rp}` });
      const at = { daemon: rp, name: 'mac.example.ts.net', secure: true, method: 'POST', path: '/api/device/passkey' };
      const forPhone = /** @type {string} */ (deviceLock.liveTicket('phone', '100.64.0.2')?.value);
      assert.equal((await call({ ...at, body: passkey.register(forPhone) })).status, 403, 'issued for 100.64.0.2, used from 127.0.0.1');
      assert.equal((await call({ ...at, body: passkey.register(deviceLock.ticket('phone', '127.0.0.1', 'here').value) })).status, 201, 'issued for this address');
      assert.deepEqual((await call({ path: '/api/remote' })).json.list.map((/** @type {any} */ d) => d.name), ['here']);
    } finally {
      await switchRemote(false);
    }
  });

  test('removing one device locks only the pages it unlocked and drops the push subscriptions made from them; removing the last takes the listener down', async () => {
    const keys = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
    const subscriptions = async () => (await Bun.file(join(cwd, 'state', 'push.json')).json()).subscriptions.map((/** @type {{ endpoint: string }} */ s) => s.endpoint).sort();
    await switchRemote(true, true);
    try {
      const phone = await unlockDevice();
      const computer = await unlockDevice({ kind: 'computer' });
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true };
      for (const [name, headers] of /** @type {const} */ ([['phone', phone.cookie], ['computer', computer.cookie]])) {
        assert.equal((await call({ ...at, method: 'PUT', path: '/api/push', body: { endpoint: `https://push.example/${name}`, ...keys }, headers })).status, 204, name);
      }
      assert.equal((await call({ method: 'PUT', path: '/api/push', body: { endpoint: 'https://push.example/unknown', ...keys } })).status, 204);
      const { list } = (await call({ path: '/api/remote' })).json;
      assert.deepEqual(
        list.map((/** @type {any} */ d) => [d.id, d.kind, d.name, typeof d.added, typeof d.lastUsed]),
        [[phone.passkey.id, 'phone', 'phone', 'string', 'string'], [computer.passkey.id, 'computer', 'computer', 'string', 'string']],
        'named as its ticket names the device',
      );
      assert.equal((await call({ method: 'DELETE', path: `/api/remote/devices/${phone.passkey.id}` })).status, 204);
      assert.equal((await call({ method: 'DELETE', path: `/api/remote/devices/${phone.passkey.id}` })).status, 404);
      await remote.settled();
      const now = { ...at, daemon: remotePort() };
      assert.equal((await call({ ...now, path: '/api/sessions', headers: phone.cookie })).json.locked, true, 'the removed phone’s page');
      assert.equal((await call({ ...now, path: '/api/sessions', headers: computer.cookie })).status, 200, 'the computer’s page');
      assert.deepEqual(await subscriptions(), ['https://push.example/computer'], 'the phone’s subscription, and one of no known device, dropped');
      assert.deepEqual((await call({ path: '/api/remote' })).json.list.map((/** @type {any} */ d) => d.id), [computer.passkey.id]);
      assert.equal((await call({ ...now, path: '/index.html', auth: false })).status, 200, 'a computer kept: the workbench');
      assert.equal((await call({ method: 'DELETE', path: `/api/remote/devices/${computer.passkey.id}` })).status, 204);
      await remote.settled();
      assert.equal(remote.state().state, 'off', 'nobody left to serve');
      await assert.rejects(fetch(`https://127.0.0.1:${now.daemon}/phone`, { tls: { rejectUnauthorized: false } }));
    } finally {
      await switchRemote(false);
    }
  });

  test('the listener is down with no device and no ticket, and goes down again when a ticket runs out unused', async () => {
    const clock = { now: Date.now() };
    const phone = await phoneDaemon({ now: () => clock.now, checkEveryMs: 50 });
    try {
      assert.equal((await call({ daemon: phone.port, name: 'mac.example.ts.net', secure: true, path: '/phone', auth: false })).status, 200, 'up while a phone is being added');
      clock.now += 11 * 60_000;
      await reaches(phone.access, 'off');
      await assert.rejects(fetch(`https://127.0.0.1:${phone.port}/phone`, { tls: { rejectUnauthorized: false } }));
    } finally {
      await phone.access.stop();
    }
  });

  test('the workbench’s page is not served on the tailnet while no computer is kept or being added', async () => {
    await switchRemote(true);
    try {
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true, auth: false };
      assert.equal((await call({ ...at, path: '/index.html' })).status, 404);
      assert.equal((await call({ ...at, path: '/' })).headers.get('location'), '/phone');
      await adding('computer');
      assert.equal((await call({ ...at, path: '/index.html' })).status, 200, 'a computer being added signs in there');
    } finally {
      await switchRemote(false);
    }
  });

  test('a computer’s writes stay unlocked for the computers’ minutes, not the phones’', async () => {
    await adding('computer');
    try {
      const { cookie: headers } = await unlockDevice({ kind: 'computer', minutes: 0 });
      await settings.set({ phoneUnlockMinutes: 60 });
      const at = { daemon: remotePort(), name: 'mac.example.ts.net', secure: true, headers };
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/pins/computer-window' })).json.confirm, true);
      await settings.set({ computerUnlockMinutes: 60 });
      assert.equal((await call({ ...at, method: 'PUT', path: '/api/pins/computer-window' })).status, 204);
      assert.equal((await call({ method: 'DELETE', path: '/api/pins/computer-window' })).status, 204);
    } finally {
      await switchRemote(false);
    }
  });

  test('the computer’s sign-in link is shown and sent from this computer only, as a page linking to it with the token and a ticket for a computer', async () => {
    const taildrop = join(cwd, 'taildrop');
    assert.equal((await call({ method: 'POST', path: '/api/remote/sign-in', body: { to: '100.64.0.2' } })).status, 409, 'not before Add a device picked it as a computer');
    try {
      const info = (await call({ method: 'POST', path: '/api/remote/enrol', body: { kind: 'computer', address: '100.64.0.2' } })).json;
      assert.equal(info.signIn.link, `${info.url}/?token=${TOKEN}&enrol=${deviceLock.liveTicket('computer', '100.64.0.2')?.value}`);
      assert.match(info.signIn.qr, /^<svg/);
      assert.equal((await call({ method: 'POST', path: '/api/remote/sign-in', body: { to: '100.64.0.3' } })).status, 409, 'offline');
      assert.equal((await call({ method: 'POST', path: '/api/remote/sign-in', body: { to: '100.64.0.2' } })).status, 204);
      const page = await readFile(join(taildrop, '100.64.0.2', 'cockpit-sign-in.html'), 'utf8');
      const href = Bun.escapeHTML(info.signIn.link);
      assert.ok(page.includes(`content="0; url=${href}"`) && page.includes(`<a href="${href}">`), page);
    } finally {
      await switchRemote(false);
    }
    assert.equal((await call({ method: 'POST', path: '/api/remote/sign-in', body: { to: '100.64.0.2' } })).status, 409, 'nor once its ticket is gone');
  });

  test('the phone’s page can be installed: its manifest and the icons it names are served without the token', async () => {
    // Chrome fetches a manifest and its icons without cookies.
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
        for (const path of ['/phone', `/phone?token=${TOKEN}`, '/', '/api/config', '/api/stream', '/api/sessions', '/api/device/challenge']) {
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
      assert.equal((await call({ daemon: owner.port, name: 'mac.example.ts.net', secure: true, path: '/api/device/challenge' })).status, 200);
    } finally {
      await owner.access.stop();
    }
  }, 30_000);

  test('a whois hung behind a script, as the Mac app’s `tailscale` is, still refuses at its timeout', async () => {
    // The script starts the CLI as its child: killing only the script would leave the output open.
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
      const at = { daemon: phone.port, name: 'mac.example.ts.net', secure: true, path: '/api/device/challenge' };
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
    const stream = await openStream({ daemon: rp, secure: true, unlock: (await unlockDevice()).unlock });
    const ended = assert.rejects(stream.until(() => false));
    await switchRemote(false);
    await ended;
    await assert.rejects(fetch(`https://127.0.0.1:${rp}/phone`, { tls: { rejectUnauthorized: false } }));
    assert.deepEqual((await call({ path: '/api/remote' })).json, { state: 'off', error: null, devices: 0, url: null, login: null, fingerprint: null, list: [] });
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
        devices: 0,
        login: null,
        fingerprint: null,
        list: [],
      });
      await assert.rejects(fetch(`https://127.0.0.1:${before}/phone`, { tls: { rejectUnauthorized: false } }));
      await writeFile(tailscaleStatus, JSON.stringify(RUNNING_TAILSCALE));
      await reaches(remote, 'on');
      assert.equal((await call({ daemon: remotePort(), name: 'mac', secure: true, path: '/api/device/challenge' })).status, 200);
    } finally {
      await writeFile(tailscaleStatus, JSON.stringify(RUNNING_TAILSCALE));
      await switchRemote(false);
    }
  });
});
