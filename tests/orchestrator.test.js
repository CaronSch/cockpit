import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { campaignIdForRun, loadOrchestrator, orchestratorTools, parseOrchestratorConfig, readMcpPayloads } from '../daemon/orchestrator.js';
import { inventory, destination } from '../daemon/backup-files.js';

describe('orchestrator config and helpers', () => {
  test('parseOrchestratorConfig validates URL and sanitizes fields', () => {
    assert.equal(parseOrchestratorConfig(null), null);
    assert.equal(parseOrchestratorConfig({ version: 2, url: 'http://127.0.0.1:3773/mcp' }), null);
    assert.equal(parseOrchestratorConfig({ url: 'file:///etc/passwd' }), null);
    const parsed = parseOrchestratorConfig({
      version: 1,
      url: 'http://127.0.0.1:3773/mcp',
      label: 'Local Runner',
      token: 'secret-token',
      climbWorkflow: 'optimize-climb',
      tools: { workflow: 'wf_tool', campaign: 'camp_tool', capabilities: 'caps_tool' },
    });
    assert.ok(parsed);
    assert.equal(parsed.enabled, true);
    assert.equal(parsed.label, 'Local Runner');
    assert.equal(parsed.token, 'secret-token');
    assert.equal(parsed.climbWorkflow, 'optimize-climb');
    assert.equal(parsed.tools.workflow, 'wf_tool');
    assert.equal(parsed.tools.campaign, 'camp_tool');
    assert.equal(parsed.tools.threadList, null);
  });

  test('readMcpPayloads decodes JSON, SSE, and dispatches server requests before EOF', async () => {
    const jsonRes = new Response(JSON.stringify({ jsonrpc: '2.0', id: '1', result: { ok: true } }), {
      headers: { 'content-type': 'application/json' },
    });
    assert.deepEqual(await readMcpPayloads(jsonRes), [{ jsonrpc: '2.0', id: '1', result: { ok: true } }]);

    // Stream emits a server-initiated ping request and only emits the response once onRequest fires.
    /** @type {Array<Record<string, any>>} */
    const seenRequests = [];
    /** @type {ReadableStreamDefaultController<Uint8Array>} */
    let ctrl;
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(c) {
        ctrl = c;
        c.enqueue(enc.encode('event: message\ndata: {"jsonrpc":"2.0","id":"srv-ping","method":"ping"}\n\n'));
      },
    });
    const sseRes = new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    const payloads = await readMcpPayloads(sseRes, {
      expectedId: '2',
      onRequest: (env) => {
        seenRequests.push(env);
        ctrl.enqueue(enc.encode('event: message\ndata: {"jsonrpc":"2.0","id":"2","result":{"tools":[]}}\n\n'));
        ctrl.close();
      },
    });
    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0].method, 'ping');
    assert.deepEqual(payloads, [{ jsonrpc: '2.0', id: '2', result: { tools: [] } }]);
  });

  test('campaignIdForRun produces a deterministic slug', () => {
    assert.equal(campaignIdForRun('run-123', 'opt-'), 'opt-run-123');
    assert.match(campaignIdForRun('Run With Spaces / Extra', 'opt-'), /^opt-run-with-spaces-extra-[0-9a-f]{8}$/);
  });
});

describe('loadOrchestrator MCP lifecycle, watch delivery, and host tools', () => {
  test('unconfigured orchestrator returns null view and refuses calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cockpit-orch-unconf-'));
    try {
      const orch = await loadOrchestrator({
        configFile: join(dir, 'orchestrator.json'),
        watchFile: join(dir, 'orchestrator-watches.json'),
        delivery: { deliver: async () => 's1' },
      });
      assert.equal(orch.configured(), false);
      assert.equal(orch.view(), null);
      await assert.rejects(() => orch.info(), (/** @type {any} */ err) => err.status === 404);
      await assert.rejects(() => orch.readWorkflow('run-1'), (/** @type {any} */ err) => err.status === 404);
      await assert.rejects(() => orch.listCampaigns(), (/** @type {any} */ err) => err.status === 404);
      await assert.rejects(() => orch.callThread('list', {}), (/** @type {any} */ err) => err.status === 404);
      await orch.stop();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('connects via Streamable HTTP MCP, paginates tools, recovers from session expiry, retries failed wakeups, defuses mentions, and handles resume/CAS', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cockpit-orch-test-'));
    try {
      let currentSession = 'sess-1';
      let expireOnce = true;
      let runStatus = 'running';
      let failListCampaigns = false;
      /** @type {Array<Record<string, unknown>>} */
      let openQuestions = [];
      let campaignRev = 2;
      let lastSteer = '';
      let failDeliveries = 0;
      /** @type {Array<{ target: any, message: string }>} */
      const delivered = [];
      /** @type {string[]} */
      const seenAuth = [];

      const srv = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(req) {
          const auth = req.headers.get('authorization') ?? '';
          seenAuth.push(auth);
          if (auth !== 'Bearer test-token-123') return new Response('unauthorized', { status: 401 });
          const body = await req.json();
          if (body.method === 'initialize') {
            return new Response(
              `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } })}\n\n`,
              { headers: { 'content-type': 'text/event-stream', 'mcp-session-id': currentSession } },
            );
          }
          if (body.method === 'notifications/initialized') return new Response('', { status: 202 });
          if (req.headers.get('mcp-session-id') !== currentSession) return new Response('stale session', { status: 404 });

          if (body.method === 'tools/list') {
            if (!body.params?.cursor) {
              return Response.json({
                jsonrpc: '2.0',
                id: body.id,
                result: {
                  tools: [
                    { name: 'caps', description: 'capabilities' },
                    { name: 'projs', description: 'projects' },
                    { name: 'wf', description: 'workflows' },
                  ],
                  nextCursor: 'page-2',
                },
              });
            }
            return Response.json({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                tools: [
                  { name: 'camp', description: 'campaigns' },
                  { name: 'th_list', description: 'threads' },
                ],
              },
            });
          }

          if (body.method === 'tools/call') {
            const { name, arguments: args } = body.params;
            if (name === 'caps') {
              return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { providers: [{ id: 'p1', models: [{ id: 'm1', label: 'Model 1' }] }] } } });
            }
            if (name === 'projs') {
              return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { projects: [{ id: 'proj-1', title: 'Demo', workspaceRoot: dir }] } } });
            }
            if (name === 'th_list') {
              return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { threads: [{ id: 'th-1', title: 'Worker 1' }] } } });
            }
            if (name === 'wf') {
              if (args.action === 'start') {
                return Response.json({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: { structuredContent: { run: { runId: 'run-42', workflow: args.workflow, title: 'Optimize @src/hot.js', status: 'running' }, steps: [] } },
                });
              }
              if (args.action === 'read') {
                return Response.json({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    structuredContent: {
                      run: {
                        runId: args.runId,
                        workflow: 'opt-climb',
                        title: 'Optimize @src/hot.js',
                        status: runStatus,
                        detail: runStatus === 'completed' ? 'Verified @/etc/passwd clean' : null,
                      },
                      steps: [{ name: 'scout', kind: 'agent', status: 'done' }],
                    },
                  },
                });
              }
              if (args.action === 'questions') {
                return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { questions: openQuestions } } });
              }
              if (args.action === 'signal') {
                openQuestions = [];
                return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { delivery: 'delivered' } } });
              }
              if (args.action === 'resume') {
                runStatus = 'running';
                return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { run: { runId: args.runId, status: 'running' } } } });
              }
            }
            if (name === 'camp') {
              if (args.action === 'health') {
                return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { health: { status: 'running', active_campaigns: 1 } } } });
              }
              if (args.action === 'list') {
                if (failListCampaigns) return Response.json({ jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: 'campaign daemon offline' }] } });
                return Response.json({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    structuredContent: {
                      campaigns: [{ campaign_id: 'opt-run-42', title: 'Optimize hot loop', status: 'running', licence: 'claim', revision: campaignRev, claim_headline: '+18.4% faster', best_gain_pct: 18.4 }],
                    },
                  },
                });
              }
              if (args.action === 'get') {
                if (expireOnce) {
                  expireOnce = false;
                  currentSession = 'sess-2';
                  return new Response('session expired', { status: 404 });
                }
                return Response.json({
                  jsonrpc: '2.0',
                  id: body.id,
                  result: {
                    structuredContent: {
                      campaign: { campaign_id: args.campaign_id, revision: campaignRev, status: 'running', licence: 'export', claim_headline: '+18.4% faster', best_gain_pct: 18.4 },
                      ...(args.include_diff ? { diff: { tree_hash: 'abc123', files: ['src/hot.js'], patch_diff: 'diff --git a/src/hot.js b/src/hot.js\n' } } : {}),
                      ...(args.include_verify ? { verify: { valid: true, verified_receipts: 2, failed_receipts: 0, details: [] } } : {}),
                    },
                  },
                });
              }
              if (args.action === 'control') {
                if (args.expected_revision !== campaignRev) {
                  return Response.json({
                    jsonrpc: '2.0',
                    id: body.id,
                    result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ message: 'revision conflict: expected r1, actual r2' }) }] },
                  });
                }
                campaignRev += 1;
                return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { campaign: { campaign_id: args.campaign_id, revision: campaignRev, status: 'paused' } } } });
              }
              if (args.action === 'steer') {
                lastSteer = args.text;
                campaignRev += 1;
                return Response.json({ jsonrpc: '2.0', id: body.id, result: { structuredContent: { campaign: { campaign_id: args.campaign_id, revision: campaignRev, steering: [args.text] } } } });
              }
            }
          }
          return Response.json({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'unknown' } });
        },
      });

      try {
        await writeFile(join(dir, 'token'), 'test-token-123\n');
        await writeFile(
          join(dir, 'orchestrator.json'),
          JSON.stringify({
            version: 1,
            enabled: true,
            label: 'Test Orchestrator',
            url: `http://127.0.0.1:${srv.port}/mcp`,
            tokenFile: 'token',
            climbWorkflow: 'opt-climb',
            campaignIdPrefix: 'opt-',
            tools: { capabilities: 'caps', projects: 'projs', workflow: 'wf', campaign: 'camp', threadList: 'th_list' },
          }),
        );

        const orch = await loadOrchestrator({
          configFile: join(dir, 'orchestrator.json'),
          watchFile: join(dir, 'orchestrator-watches.json'),
          delivery: {
            deliver: async (target, message) => {
              if (failDeliveries > 0) {
                failDeliveries -= 1;
                throw new Error('session busy');
              }
              delivered.push({ target, message });
              return 's_1';
            },
          },
        });

        const info = await orch.info();
        assert.equal(info.connected, true);
        assert.equal(info.tools.length, 5); // Verified nextCursor pagination across both pages.
        assert.equal(info.features.workflows, true);
        assert.equal(info.features.campaigns, true);
        assert.equal(info.features.climb, true);
        assert.equal(info.campaignHealth.status, 'running');
        assert.ok(seenAuth.every((h) => h === 'Bearer test-token-123'));

        // Host tools start a workflow bound to the calling conversation; duplicate start preserves original owner.
        const tools = orchestratorTools(orch);
        /** @type {import('../daemon/wire.js').SessionMeta} */
        const meta = { id: 's_1', cwd: dir, resume: null, fork: null, sessionFile: '/tmp/j1.jsonl', status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 1, ompId: 'conv_1', harness: 'omp' };
        const started = await tools.call(meta, 'orchestrator_workflow', { action: 'start', input: { goal: 'speed up parser' } });
        assert.equal(started.isError, undefined);
        assert.equal(orch.view()?.watches.length, 1);
        assert.equal(orch.view()?.watches[0].campaignId, 'opt-run-42');

        await orch.startWorkflow({ input: { goal: 'duplicate' } }, { sessionFile: '/tmp/other.jsonl', session: 's_other', cwd: dir });
        assert.equal(orch.view()?.watches[0].target.sessionFile, '/tmp/j1.jsonl');

        // Rewind moves watched target journal; drain watchRun's initial background poll before mutating mock state.
        await orch.moved('/tmp/j1.jsonl', '/tmp/j2.jsonl');
        assert.equal(orch.view()?.watches[0].target.sessionFile, '/tmp/j2.jsonl');
        await orch.pollNow();

        // First delivery attempt fails -> records deliveryError and does NOT suppress retry on the next poll.
        openQuestions = [{ runId: 'run-42', name: 'approve-export', kind: 'export_approval', title: 'Approve @secrets/key.pem export', choices: ['export', 'keep_only'] }];
        failDeliveries = 1;
        await orch.pollNow();
        assert.equal(delivered.length, 0);
        assert.equal(orch.view()?.watches[0].deliveryError, 'session busy');
        await orch.pollNow();
        await orch.pollNow();
        assert.equal(delivered.length, 1);
        assert.equal(orch.view()?.watches[0].deliveryError, null);
        assert.equal(delivered[0].target.sessionFile, '/tmp/j2.jsonl');
        // External text is quoted and @-mentions are defused with U+2060.
        assert.match(delivered[0].message, /\u2060@src\/hot\.js/);
        assert.match(delivered[0].message, /\u2060@secrets\/key\.pem/);

        // Clearing the question retires its notified key so a later question with the same name wakes again.
        openQuestions = [];
        await orch.pollNow();
        openQuestions = [{ runId: 'run-42', name: 'approve-export', kind: 'export_approval', title: 'Approve revised export', choices: ['export', 'keep_only'] }];
        await orch.pollNow();
        assert.equal(delivered.length, 2);
        assert.match(delivered[1].message, /Approve revised export/);

        // Terminal status clears pendingQuestions/notifiedQuestions and delivers once; resumeWorkflow reactivates the watch.
        runStatus = 'completed';
        await orch.pollNow();
        assert.equal(delivered.length, 3);
        assert.deepEqual(orch.view()?.watches[0].pendingQuestions, []);
        assert.deepEqual(orch.view()?.watches[0].notifiedQuestions, []);
        assert.match(delivered[2].message, /> Status: completed/);
        assert.match(delivered[2].message, /\u2060@\/etc\/passwd/);

        openQuestions = [];
        await orch.resumeWorkflow('run-42');
        await orch.pollNow();
        assert.equal(orch.view()?.watches[0].deliveredTerminal, false);
        // Same approval wait name after resume still wakes the conversation.
        openQuestions = [{ runId: 'run-42', name: 'approve-export', kind: 'export_approval', title: 'Approve after resume', choices: ['export'] }];
        await orch.pollNow();
        assert.equal(delivered.length, 4);
        assert.match(delivered[3].message, /Approve after resume/);
        openQuestions = [];
        runStatus = 'completed';
        await orch.pollNow();
        assert.equal(delivered.length, 5);

        // Transient campaign-list failure records error and clears it on recovery; listCampaigns propagates errors.
        failListCampaigns = true;
        await orch.pollNow();
        assert.match(orch.view()?.error ?? '', /campaign daemon offline/);
        await assert.rejects(() => orch.listCampaigns(), /campaign daemon offline/);
        failListCampaigns = false;
        await orch.pollNow();
        assert.equal(orch.view()?.error, null);

        // Get campaign transparently recovers from expired MCP session (404 -> re-initialize).
        const camp = await orch.getCampaign({ campaignId: 'opt-run-42', includeDiff: true, includeVerify: true });
        assert.equal(camp.diff.tree_hash, 'abc123');
        assert.equal(camp.verify.valid, true);

        // CAS conflict returns 409; valid revision succeeds.
        await assert.rejects(() => orch.controlCampaign({ campaignId: 'opt-run-42', expectedRevision: 1, verb: 'pause' }), (/** @type {any} */ err) => err.status === 409);
        const paused = await orch.controlCampaign({ campaignId: 'opt-run-42', expectedRevision: 2, verb: 'pause' });
        assert.equal(paused.campaign.revision, 3);

        const steered = await orch.steerCampaign({ campaignId: 'opt-run-42', expectedRevision: 3, text: 'focus on hot loop' });
        assert.equal(lastSteer, 'focus on hot loop');
        assert.equal(steered.campaign.revision, 4);

        const threadRes = await tools.call(meta, 'orchestrator_thread', { action: 'list', params: {} });
        assert.equal(threadRes.isError, undefined);
        assert.match(threadRes.text, /Worker 1/);

        await orch.stop();
      } finally {
        srv.stop(true);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('orchestrator config and watches files are excluded from backups', async () => {
    const home = await mkdtemp(join(tmpdir(), 'cockpit-orch-backup-'));
    try {
      const roots = { home, state: join(home, 'cockpit'), agent: join(home, 'omp', 'agent'), sessions: join(home, 'journals'), claude: join(home, 'claude') };
      await Bun.write(join(roots.state, 'orchestrator.json'), '{"version":1,"url":"http://127.0.0.1:3773/mcp","token":"secret"}');
      await Bun.write(join(roots.state, 'orchestrator-watches.json'), '{"version":1,"watches":[]}');
      const { files } = await inventory(roots);
      assert.deepEqual(files, []);
      assert.throws(() => destination(roots, 'state/orchestrator.json'), /backup path/);
      assert.throws(() => destination(roots, 'state/orchestrator-watches.json'), /backup path/);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
