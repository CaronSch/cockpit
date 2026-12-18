/** Tests for Slice 4: Cockpit local MCP server, security guard, secret redaction, `ask`, ACP leads, and paired deferred model-menu switching. */
import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createAgents } from '../daemon/agents.js';
import { loadAgentsStore } from '../daemon/agents-store.js';
import { envWithLoopbackNoProxy, redactSecret } from '../daemon/acp-session.js';
import { createDelivery } from '../daemon/deliver.js';
import { checkMcpRequest } from '../daemon/guard.js';
import { createHandoff } from '../daemon/handoff.js';
import { loadHarnesses } from '../daemon/harnesses.js';
import { createHistory } from '../daemon/history.js';
import { createHub } from '../daemon/hub.js';
import { createMcpServer } from '../daemon/mcp.js';
import { allHostTools } from '../daemon/omp-session.js';
import { createPlans, planTools } from '../daemon/plans.js';
import { loadProblems, problemTools } from '../daemon/problems.js';
import { loadRecaps } from '../daemon/recaps.js';
import { loadSchedule, scheduleTools } from '../daemon/schedule.js';
import { loadSettings } from '../daemon/settings.js';
import { loadUnread } from '../daemon/unread.js';
import { stripDeferredContext } from '../src/agents/protocol.js';

const ROOT = resolve(import.meta.dir, '..');
const FAKE_OMP = join(ROOT, 'tests/fixtures/fake-omp.js');
const FAKE_AGY = join(ROOT, 'tests/fixtures/fake-agy.js');

/** @param {() => boolean} check @param {number} [timeoutMs] */
async function waitFor(check, timeoutMs = 8000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (check()) return;
    await Bun.sleep(20);
  }
  throw new Error('timed out waiting for condition');
}

/** @param {string} root @param {{ askTimeoutMs?: number }} [opts] */
async function makeStack(root, { askTimeoutMs = 45_000 } = {}) {
  const cwd = join(root, 'work');
  const ompDir = join(root, 'omp-sessions');
  const agyDir = join(root, 'agy-sessions');
  const acpDir = join(root, 'acp-sessions');
  const archiveDir = join(root, 'archive');
  await mkdir(cwd, { recursive: true });
  await mkdir(ompDir, { recursive: true });
  const unread = await loadUnread({ file: join(root, 'unread.json') });
  const settings = await loadSettings({ file: join(root, 'settings.json') });
  const harnesses = await loadHarnesses({ file: join(root, 'harnesses.json'), agyPath: FAKE_AGY, agyRoot: agyDir, acpRoot: acpDir });
  const store = await loadAgentsStore({ file: join(root, 'agents.json') });
  const history = createHistory({
    places: [
      { root: ompDir, archive: join(archiveDir, 'omp') },
      { root: agyDir, archive: join(archiveDir, 'agy') },
      { root: acpDir, archive: join(archiveDir, 'acp') },
    ],
  });
  const recaps = await loadRecaps({ file: join(root, 'recaps.json'), ask: async () => ({ goal: 'Goal', approach: 'Approach', now: 'Now' }) });
  const plans = createPlans({ dir: join(root, 'plans') });
  const problems = await loadProblems({ file: join(root, 'problems.json') });

  /** @type {ReturnType<typeof createAgents> | null} */
  let agents = null;
  /** @type {ReturnType<typeof createMcpServer> | null} */
  let mcp = null;
  const hub = createHub({
    ompPath: FAKE_OMP,
    harnesses,
    unread,
    agentHooks: () => agents?.hubHooks ?? null,
    launchWith: () => ({
      appendSystemPrompt: '',
      env: { COCKPIT_FAKE_SESSION_DIR: ompDir },
      hostTools: { tools: [], call: async () => ({ text: '', isError: true }) },
      extensions: [],
      overlays: [],
      thinking: null,
      model: null,
    }),
  });
  const delivery = createDelivery({ hub, isArchived: (f) => history.isArchived(f) });
  const schedule = await loadSchedule({
    file: join(root, 'schedule.json'),
    deliver: (t, msg) => delivery.deliver(t, msg, 'schedule'),
    archivedFrom: (f) => history.archivedFrom(f),
  });
  agents = createAgents({ store, hub: () => hub, delivery: () => delivery, harnesses, settings, history, unread, mcp: () => mcp });
  agents.attachHub();
  mcp = createMcpServer({
    hub: () => hub,
    settings,
    port: () => 4777,
    askTimeoutMs,
    instructionsFor: (meta) => agents?.mcpInstructions(meta) ?? null,
    toolsFor: () => {
      const { plans: planning, agents: agentsOn } = settings.all();
      return allHostTools(
        scheduleTools(() => schedule),
        problemTools(problems),
        ...(planning ? [planTools(() => plans)] : []),
        ...(agentsOn && agents ? [agents.hostTools] : []),
      );
    },
  });
  const handoff = createHandoff({ hub, store, harnesses, recaps });
  return { cwd, hub, store, settings, harnesses, history, plans, problems, schedule, agents, mcp, handoff };
}

describe('Slice 4 Cockpit MCP & model-menu switching', () => {
  test('checkMcpRequest enforces Host, refuses Origin and browser Sec-Fetch-Site, and verifies Bearer', () => {
    const names = ['127.0.0.1:4777', 'localhost:4777'];
    const verify = (/** @type {string} */ t) => (t === 'secret-ok' ? 's_1' : null);

    // Bad host -> 403
    assert.equal(
      checkMcpRequest({ headers: new Headers({ host: 'evil.example:4777', authorization: 'Bearer secret-ok' }), names, verifyBearer: verify }).ok,
      false,
    );
    // Any Origin header -> 403
    const withOrigin = checkMcpRequest({ headers: new Headers({ host: '127.0.0.1:4777', origin: 'http://127.0.0.1:4777', authorization: 'Bearer secret-ok' }), names, verifyBearer: verify });
    assert.equal(withOrigin.ok, false);
    assert.equal(withOrigin.status, 403);
    // Browser Sec-Fetch-Site -> 403
    const withFetchSite = checkMcpRequest({ headers: new Headers({ host: '127.0.0.1:4777', 'sec-fetch-site': 'same-origin', authorization: 'Bearer secret-ok' }), names, verifyBearer: verify });
    assert.equal(withFetchSite.ok, false);
    assert.equal(withFetchSite.status, 403);
    // Missing or wrong bearer -> 401
    const noAuth = checkMcpRequest({ headers: new Headers({ host: '127.0.0.1:4777' }), names, verifyBearer: verify });
    assert.equal(noAuth.ok, false);
    assert.equal(noAuth.status, 401);
    const badAuth = checkMcpRequest({ headers: new Headers({ host: '127.0.0.1:4777', authorization: 'Bearer wrong' }), names, verifyBearer: verify });
    assert.equal(badAuth.ok, false);
    assert.equal(badAuth.status, 401);
    // Valid loopback request -> ok
    const good = checkMcpRequest({ headers: new Headers({ host: '127.0.0.1:4777', 'sec-fetch-site': 'none', authorization: 'Bearer secret-ok' }), names, verifyBearer: verify });
    assert.deepEqual(good, { ok: true, sessionId: 's_1' });
  });

  test('envWithLoopbackNoProxy preserves existing entries and merges loopback hosts', () => {
    const merged = envWithLoopbackNoProxy({ NO_PROXY: 'internal.corp,localhost', FOO: 'bar' });
    assert.equal(merged.FOO, 'bar');
    assert.equal(merged.NO_PROXY, 'internal.corp,localhost,127.0.0.1,::1');
    assert.equal(merged.no_proxy, merged.NO_PROXY);
  });

  test('redactSecret strips bearer tokens from nested objects and strings', () => {
    const secret = 'deadbeef123456';
    const out = redactSecret({ headers: [{ value: `Bearer ${secret}` }], text: `leaked ${secret}` }, secret);
    assert.equal(out.headers[0].value, 'Bearer [REDACTED]');
    assert.equal(out.text, 'leaked [REDACTED]');
  });

  test('ACP lead with May lead gets MCP config, NO_PROXY, redacted journal/stream, and token revocation on exit/toggle; workers get none', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s4-lead-'));
    const stack = await makeStack(root);
    try {
      await stack.settings.set({ agents: true, harnessMayLead: { agy: true } });

      // 1. User-started ACP session gets MCP server config and NO_PROXY, with secret redacted everywhere.
      const lead = stack.hub.create({ cwd: stack.cwd, resume: null, fork: null, harness: 'agy', worker: false });
      await waitFor(() => stack.hub.get(lead.id)?.meta().status === 'ready');
      assert.equal(stack.mcp.activeTokenCount(), 1);

      await stack.hub.get(lead.id)?.prompt('show-mcp show-noproxy');
      await waitFor(() => {
        const t = stack.hub.transcriptOf(lead.id);
        return Boolean(t && !t.streaming && t.items.some((i) => i.kind === 'assistant' && i.ended));
      });
      const reply = stack.hub
        .transcriptOf(lead.id)
        ?.items.filter((i) => i.kind === 'assistant')
        .flatMap((i) => i.blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])))
        .join('\n') ?? '';
      assert.ok(reply.includes('http://127.0.0.1:4777/mcp'), 'expected MCP URL passed to agy');
      assert.ok(reply.includes('Bearer [REDACTED]'), 'secret echoed by agy must be redacted from stream');
      assert.ok(reply.includes('127.0.0.1'), 'NO_PROXY must include loopback');

      // Journal must also contain zero raw bearer secret.
      const journalPath = stack.hub.get(lead.id)?.meta().sessionFile;
      assert.ok(journalPath);
      const journalText = await readFile(journalPath, 'utf8');
      assert.ok(journalText.includes('[REDACTED]'), 'journal must record redacted placeholder');
      assert.ok(!/Bearer [0-9a-f]{64}/.test(journalText), 'raw 64-hex bearer secret must never appear in journal');

      // 2. Worker session gets NO MCP config even when May lead is on.
      const worker = stack.hub.create({ cwd: stack.cwd, resume: null, fork: null, harness: 'agy', worker: true });
      await waitFor(() => stack.hub.get(worker.id)?.meta().status === 'ready');
      assert.equal(stack.mcp.activeTokenCount(), 1, 'workers must never be issued MCP tokens');
      await stack.hub.get(worker.id)?.prompt('show-mcp');
      await waitFor(() => {
        const t = stack.hub.transcriptOf(worker.id);
        return Boolean(t && !t.streaming && t.items.some((i) => i.kind === 'assistant' && i.ended));
      });
      const workerReply = stack.hub
        .transcriptOf(worker.id)
        ?.items.filter((i) => i.kind === 'assistant')
        .flatMap((i) => i.blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])))
        .join('\n') ?? '';
      assert.ok(workerReply.includes('(mcp:none)'));

      // 3. Turning May lead off revokes active tokens immediately.
      await stack.settings.set({ harnessMayLead: { agy: false } });
      assert.equal(stack.mcp.activeTokenCount(), 0);
    } finally {
      stack.schedule.stop();
      stack.agents.stop();
      await stack.hub.closeAll();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('MCP Streamable HTTP handshake, tools/list, tools/call (report_problem, agents), and structured ask (answer + timeout + cancel)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s4-mcp-'));
    const stack = await makeStack(root, { askTimeoutMs: 120 });
    try {
      await stack.settings.set({ agents: true, plans: true, harnessMayLead: { agy: true } });
      const lead = stack.hub.create({ cwd: stack.cwd, resume: null, fork: null, harness: 'agy', worker: false });
      await waitFor(() => stack.hub.get(lead.id)?.meta().status === 'ready');

      // Mint a known token for direct HTTP handler testing (replaces the launch token).
      const issued = stack.mcp.issue(lead.id, 'agy');
      const names = ['127.0.0.1:4777'];
      const post = (/** @type {unknown} */ body) =>
        stack.mcp.handleRequest(
          new Request('http://127.0.0.1:4777/mcp', {
            method: 'POST',
            headers: { host: '127.0.0.1:4777', authorization: `Bearer ${issued.secret}`, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }),
          names,
        );

      // GET -> 405, DELETE -> 204
      const getRes = await stack.mcp.handleRequest(new Request('http://127.0.0.1:4777/mcp', { method: 'GET', headers: { host: '127.0.0.1:4777', authorization: `Bearer ${issued.secret}` } }), names);
      assert.equal(getRes.status, 405);
      const delRes = await stack.mcp.handleRequest(new Request('http://127.0.0.1:4777/mcp', { method: 'DELETE', headers: { host: '127.0.0.1:4777', authorization: `Bearer ${issued.secret}` } }), names);
      assert.equal(delRes.status, 204);

      // initialize -> result + Mcp-Session-Id
      const initRes = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'agy', version: '1.6.0' } } });
      assert.equal(initRes.status, 200);
      assert.ok(initRes.headers.get('mcp-session-id'));
      const initJson = await initRes.json();
      assert.equal(initJson.result.serverInfo.name, 'cockpit');

      // notifications/initialized -> 202
      const notifRes = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      assert.equal(notifRes.status, 202);

      // tools/list -> bare names, includes ask, agents, schedule, plan, report_problem, excludes connectors
      const listJson = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
      const toolNames = listJson.result.tools.map((/** @type {any} */ t) => t.name);
      assert.ok(toolNames.includes('ask'));
      assert.ok(toolNames.includes('agents'));
      assert.ok(toolNames.includes('schedule'));
      assert.ok(toolNames.includes('plan'));
      assert.ok(toolNames.includes('report_problem'));
      assert.ok(!toolNames.includes('connectors'), 'connectors is omp-only');

      // tools/call report_problem -> records problem under ACP lead's conversation id
      const probJson = await (
        await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'report_problem', arguments: { op: 'report', problem: 'MCP test issue' } } })
      ).json();
      assert.equal(probJson.result.isError, undefined);
      assert.equal(stack.problems.all().length, 1);
      assert.equal(stack.problems.all()[0].text, 'MCP test issue');

      // tools/call agents list -> works for ACP lead
      const agentsJson = await (
        await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'agents', arguments: { action: 'list' } } })
      ).json();
      assert.equal(agentsJson.result.isError, undefined);
      assert.ok(agentsJson.result.content[0].text.includes('"profiles"'));

      // Structured `ask` answered before timeout: resolves directly with user's choice.
      const askPromise = post({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'ask', arguments: { questions: [{ id: 'q1', text: 'Pick color', options: ['Red', 'Blue'] }] } },
      });
      await waitFor(() => (stack.hub.transcriptOf(lead.id)?.dialogs.length ?? 0) > 0);
      const dialogId = stack.hub.transcriptOf(lead.id)?.dialogs[0].id;
      assert.ok(dialogId);
      stack.hub.get(lead.id)?.respondUi({ id: dialogId, answers: [{ id: 'q1', selectedOptions: ['Blue'] }] });
      const askJson = await (await askPromise).json();
      assert.ok(askJson.result.content[0].text.includes('Blue'));
      assert.equal(stack.hub.transcriptOf(lead.id)?.dialogs.length, 0);

      // Structured `ask` timing out returns fallback text and delivers user's late answer as next prompt.
      const slowAskJson = await (
        await post({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'ask', arguments: { questions: [{ id: 'q2', text: 'Continue?' }] } },
        })
      ).json();
      assert.equal(slowAskJson.result.content[0].text, 'asked: the reply comes as your next message');
      const lateDialogId = stack.hub.transcriptOf(lead.id)?.dialogs[0]?.id;
      assert.ok(lateDialogId);
      stack.hub.get(lead.id)?.respondUi({ id: lateDialogId, answers: [{ id: 'q2', selectedOptions: [], customInput: 'Yes proceed' }] });
      await waitFor(() =>
        Boolean(stack.hub.transcriptOf(lead.id)?.items.some((i) => i.kind === 'user' && i.text.includes('Yes proceed'))),
      );
    } finally {
      stack.schedule.stop();
      stack.agents.stop();
      await stack.hub.closeAll();
      await rm(root, { recursive: true, force: true });
    }
  });

  test('model-menu harness switch reuses paired journal, confirms model, transfers deferred context once, and strips it from firstPrompt', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cockpit-s4-switch-'));
    const stack = await makeStack(root);
    try {
      // Start in omp, send one turn so source has completed history.
      const ompMeta = stack.hub.create({ cwd: stack.cwd, resume: null, fork: null, harness: 'omp' });
      await waitFor(() => stack.hub.get(ompMeta.id)?.meta().status === 'ready');
      await stack.hub.get(ompMeta.id)?.prompt('Initial omp question about caching');
      await waitFor(() => {
        const t = stack.hub.transcriptOf(ompMeta.id);
        return Boolean(t && !t.streaming && t.items.some((i) => i.kind === 'assistant' && i.ended));
      });

      // Switch to agy with a specific model: confirms model took, sends NO immediate prompt.
      const sw1 = await stack.handoff.switchHarness({ fromSession: ompMeta.id, cwd: stack.cwd, harness: 'agy', model: 'gemini-3-flash' });
      assert.equal(sw1.reused, false);
      assert.equal(sw1.session.harness, 'agy');
      const agySess = stack.hub.get(sw1.session.id);
      assert.ok(agySess && 'modelInfo' in agySess);
      assert.equal(agySess.modelInfo().currentModel, 'gemini-3-flash');
      assert.equal(stack.hub.transcriptOf(sw1.session.id)?.items.filter((i) => i.kind === 'user').length, 0, 'no prompt sent on switch');

      // Switch back to omp BEFORE sending anything in agy, then back to agy: reuses existing pair (no 3rd journal!).
      const swBack = await stack.handoff.switchHarness({ fromSession: sw1.session.id, cwd: stack.cwd, harness: 'omp' });
      assert.equal(swBack.reused, true);
      assert.equal(swBack.session.ompId, stack.hub.get(ompMeta.id)?.meta().ompId);

      const swAgain = await stack.handoff.switchHarness({ fromSession: swBack.session.id, cwd: stack.cwd, harness: 'agy', model: 'gemini-4-neon' });
      assert.equal(swAgain.reused, true);
      assert.equal(swAgain.session.ompId, sw1.session.ompId);
      assert.equal(agySess.modelInfo().currentModel, 'gemini-4-neon');

      // First user message in agy gets the deferred context block prepended; second does not.
      const wrapped = await stack.handoff.applyDeferredContext(swAgain.session, 'Now optimize the cache');
      assert.ok(wrapped.startsWith('[Cockpit · handoff from '));
      assert.ok(wrapped.includes('Initial omp question about caching'));
      assert.ok(wrapped.endsWith('Now optimize the cache'));
      assert.equal(stripDeferredContext(wrapped), 'Now optimize the cache');

      const second = await stack.handoff.applyDeferredContext(swAgain.session, 'Second message');
      assert.equal(second, 'Second message');
    } finally {
      stack.schedule.stop();
      stack.agents.stop();
      await stack.hub.closeAll();
      await rm(root, { recursive: true, force: true });
    }
  });
});
