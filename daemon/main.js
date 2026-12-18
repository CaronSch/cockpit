#!/usr/bin/env bun
/** Daemon entry point (`bun start`): serves the workbench on loopback and tailnet, and runs omp processes and shells. */
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createHistory } from './history.js';
import { Refused } from './refused.js';
import { loadBugbot, BUGBOT_POLL_MS } from './bugbot.js';
import { loadSchedule, scheduleTools } from './schedule.js';
import { loadProblems, problemTools } from './problems.js';
import { loadTelegram, telegramTools } from './telegram.js';
import { loadMirror } from './mirror.js';
import { connectBot } from './telegram-bot.js';
import { resumeUser, startUserLogin } from './telegram-user.js';
import { askReviewer, createDecisionReviews, isReviewsFile } from './decisions.js';
import { loadImprovements } from './improvements.js';
import { createPlans, isPlanFile, planTools, withPlans } from './plans.js';
import { createAnnotations, isAnnotationsFile } from './annotations.js';
import { createAsides, isAsidesFile } from './asides.js';
import { askRecap, loadRecaps } from './recaps.js';
import { askAgent, createAsks } from './ask.js';
import { createDelivery } from './deliver.js';
import { createGithub } from './github.js';
import { createHub } from './hub.js';
import { withAdhdRules } from './adhd.js';
import { browserEnv } from './browser.js';
import { APPEND_SYSTEM_PROMPT, MEMORY, NO_HOST_TOOLS, allHostTools } from './omp-session.js';
import { WORKER_INSTRUCTIONS } from '../src/agents/protocol.js';
import { loadAgentsStore } from './agents-store.js';
import { createAgents } from './agents.js';
import { askAcpBtw } from './btw.js';
import { createHandoff } from './handoff.js';
import { createMcpServer } from './mcp.js';
import { IDLE_COMPACT_AFTER_MS, IDLE_COMPACT_MIN_TOKENS, IDLE_COMPACT_TOKENS_FLOOR } from './idle-compaction.js';
import { createAttachments } from './attachments.js';
import { createScratchpads } from './scratchpad.js';
import { createDaemon, serveLoopback } from './server.js';
import { createRemoteAccess } from './remote.js';
import { loadWorkspaces } from './workspace.js';
import { loadToken } from './token.js';
import { loadUnread } from './unread.js';
import { loadOrigins } from './origins.js';
import { loadPins } from './pins.js';
import { createForker, loadForks } from './forks.js';
import { inherited } from '../src/omp/fork-family.js';
import { nameFork } from './fork-title.js';
import { suggestReply } from './reply-suggestion.js';
import { loadPhoneLock } from './phone-lock.js';
import { loadPhoneTls } from './phone-tls.js';
import { loadPush } from './push.js';
import { isSettingsPatch, loadSettings } from './settings.js';
import { loadHarnesses } from './harnesses.js';
import { createSetup, ompTooOld, ompVersion } from './setup.js';
import { createTerminals } from './terminals.js';
import { RESTART_AFTER_MS, noteInterrupted, startSuccessor, wakeInterrupted } from './restart.js';
import { createUpdates } from './updates.js';
import { loadRisks } from './risks.js';
import { loadStats } from './stats.js';
import { createModelHelper } from './model-helper.js';
import { loadModelRates } from './model-rates.js';
import { noticeUnpriced, onUnpricedModel, setModelRates } from '../src/omp/spend.js';
import { connectorTools, loadConnectors } from './connectors.js';
import { loadAccounts } from './accounts.js';
import { cockpitVersion } from './version.js';
import { createBackups } from './backup.js';
import { BackupRefused } from './backup-files.js';
import { recover } from './backup-restore.js';
import { trackStateFiles } from './state-file.js';

const ROOT = resolve(import.meta.dir, '..');

const { values } = parseArgs({
  options: { port: { type: 'string' }, omp: { type: 'string' }, gh: { type: 'string' }, agy: { type: 'string' }, cwd: { type: 'string' }, tailscale: { type: 'string' }, 'remote-port': { type: 'string' } },
});
const port = Number(values.port ?? process.env.COCKPIT_PORT ?? 4777);
// omp's installer puts omp in ~/.local/bin without adding it to PATH.
const ompOption = values.omp ?? process.env.COCKPIT_OMP ?? (Bun.which('omp') ? 'omp' : join(homedir(), '.local', 'bin', 'omp'));
const ompPath = ompOption.includes('/') ? resolve(ompOption) : ompOption;
const ghOption = values.gh ?? process.env.COCKPIT_GH ?? 'gh';
// gh runs in the repository's directory: a path must not depend on it.
const ghPath = ghOption.includes('/') ? resolve(ghOption) : ghOption;
const agyOption = values.agy ?? process.env.COCKPIT_AGY ?? (Bun.which('agy') ? 'agy' : join(homedir(), '.local', 'bin', 'agy'));
const agyPath = agyOption.includes('/') ? ((await Bun.file(resolve(agyOption)).exists()) ? resolve(agyOption) : null) : Bun.which(agyOption);
const tailscaleOption = values.tailscale ?? process.env.COCKPIT_TAILSCALE ?? 'tailscale';
const tailscalePath = tailscaleOption.includes('/') ? resolve(tailscaleOption) : tailscaleOption;
const remotePort = Number(values['remote-port'] ?? process.env.COCKPIT_REMOTE_PORT ?? port);
const defaultCwd = resolve(values.cwd ?? process.env.COCKPIT_CWD ?? homedir());
const stateDir = process.env.COCKPIT_STATE_DIR ?? join(homedir(), '.cockpit');
const ompAgentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.omp', 'agent');
const ompSessions = process.env.COCKPIT_OMP_SESSIONS ?? join(ompAgentDir, 'sessions');
const roots = {
  state: resolve(stateDir), agent: resolve(ompAgentDir), sessions: resolve(ompSessions), home: homedir(),
  claude: resolve(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')),
};
const stores = trackStateFiles(stateDir, { annotations: isAnnotationsFile, asides: isAsidesFile, decisions: isReviewsFile, plans: isPlanFile });
await recover(roots);
const version = await cockpitVersion(ROOT);

const firstRun = !(await Bun.file(join(stateDir, 'token')).exists());
const token = await loadToken(stateDir);
/** @param {unknown} err @returns {never} */
const unreadable = (err) => {
  console.error(`[daemon] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
};
const origins = await loadOrigins({ file: join(stateDir, 'origins.json') }).catch(unreadable);
const unread = await loadUnread({ file: join(stateDir, 'unread.json') }).catch(unreadable);
const pins = await loadPins({ file: join(stateDir, 'pins.json') }).catch(unreadable);
const workspaces = await loadWorkspaces({ file: join(stateDir, 'workspaces.json'), legacyDir: join(stateDir, 'workspaces') }).catch(unreadable);
const forks = await loadForks({ file: join(stateDir, 'forks.json') }).catch(unreadable);
const agentsStore = await loadAgentsStore({ file: join(stateDir, 'agents.json') }).catch(unreadable);
const settings = await loadSettings({ file: join(stateDir, 'settings.json'), firstRun }).catch(unreadable);
const phoneTls = await loadPhoneTls({ file: join(stateDir, 'phone-tls.json') }).catch(unreadable);
const phoneLock = await loadPhoneLock({ file: join(stateDir, 'phone-passkeys.json'), settings }).catch(unreadable);
const archivedSessions = join(stateDir, 'archive', 'sessions');
const agyPlace = { root: join(roots.state, 'agy', 'sessions'), archive: join(roots.state, 'archive', 'agy') };
const acpPlace = { root: join(roots.state, 'acp', 'sessions'), archive: join(roots.state, 'archive', 'acp') };
const harnesses = await loadHarnesses({ file: join(stateDir, 'harnesses.json'), agyPath, agyRoot: agyPlace.root, acpRoot: acpPlace.root }).catch(unreadable);
const history = createHistory({ places: [{ root: ompSessions, archive: archivedSessions }, agyPlace, acpPlace] });
const stats = await loadStats({ file: join(stateDir, 'stats.json'), roots: [ompSessions, archivedSessions, agyPlace.root, agyPlace.archive, acpPlace.root, acpPlace.archive], stateDir }).catch(unreadable);
const accounts = await loadAccounts({ file: join(stateDir, 'accounts.json'), dir: join(stateDir, 'accounts'), ompPath, agentDir: ompAgentDir }).catch(unreadable);
const runHelper = createModelHelper(ompPath, stats.recordHelperUsage, () => accountsOverlay()?.file ?? null);
const modelRates = await loadModelRates({ file: join(stateDir, 'model-rates.json'), runHelper }).catch(unreadable);
setModelRates(modelRates.all());
modelRates.subscribe(setModelRates);
onUnpricedModel(modelRates.notice);
const sleepAfter = Number(process.env.COCKPIT_SLEEP_AFTER_MS);
const compactAfter = Number(process.env.COCKPIT_IDLE_COMPACT_AFTER_MS);
const idleCompactAfterMs = compactAfter > 0 ? compactAfter : IDLE_COMPACT_AFTER_MS;
const compactFrom = Number(process.env.COCKPIT_IDLE_COMPACT_MIN_TOKENS);
const decisions = createDecisionReviews({
  dir: join(stateDir, 'decisions'),
  on: () => settings.all().decisionReview,
  ask: (turn) => askReviewer(turn, { runHelper }),
});
const problems = await loadProblems({ file: join(stateDir, 'problems.json') }).catch(unreadable);
const mirror = await loadMirror({ stateFile: join(stateDir, 'mirror-conversations.json'), ompPath, settings }).catch(unreadable);
const connectors = await loadConnectors({ file: join(stateDir, 'connectors.json'), dir: join(stateDir, 'connectors'), ompPath, agentDir: ompAgentDir, history, stats, runHelper }).catch(unreadable);
const plans = createPlans({ dir: join(stateDir, 'plans') });
const annotations = createAnnotations({ dir: join(stateDir, 'annotations') });
const asides = createAsides({ dir: join(stateDir, 'asides') });
const recaps = await loadRecaps({ file: join(stateDir, 'recaps.json'), ask: (input) => askRecap(input, { runHelper }) }).catch(unreadable);
/** @type {ReturnType<typeof createAgents> | null} */
let agents = null;
const hub = createHub({
  ompPath,
  harnesses,
  unread,
  agentDir: ompAgentDir,
  agentHooks: () => agents?.hubHooks ?? null,
  ...(sleepAfter > 0 ? { sleepAfterMs: sleepAfter } : {}),
  idleCompaction: {
    on: () => settings.all().idleCompaction,
    afterMs: idleCompactAfterMs,
    minTokens: compactFrom > 0 ? Math.max(IDLE_COMPACT_TOKENS_FLOOR, compactFrom) : IDLE_COMPACT_MIN_TOKENS,
  },
  // A rewind's journal outside omp's sessions (400) is not listed, so not archived.
  onRewound: (file, next) => {
    if (next) {
      void schedule.moved(file, next);
      void agentsStore.movedFile(file, next);
      void telegram.moved(file, next).catch((err) => console.error(`[daemon] could not move the Telegram links of ${file}:`, err));
    }
    void history.archive(file).catch((err) => {
      if (!(err instanceof Refused && err.status === 400)) console.error(`[daemon] could not archive the journal a rewind left (${file}):`, err);
    });
  },
  onRewoundId: (from, to) => {
    void forks.moved(from, to);
    void agentsStore.moved(from, to);
    void plans.moved(from, to).catch((err) => console.error(`[daemon] could not move the plan of conversation ${from}:`, err));
    void annotations.moved(from, to).catch((err) => console.error(`[daemon] could not move the annotations of conversation ${from}:`, err));
    void asides.moved(from, to).catch((err) => console.error(`[daemon] could not move the side questions of conversation ${from}:`, err));
    void recaps.moved(from, to).catch((err) => console.error(`[daemon] could not move the recap of conversation ${from}:`, err));
    void problems.moved(from, to).catch((err) => console.error(`[daemon] could not move the reported problems of conversation ${from}:`, err));
    void origins.moved(from, to);
    void mirror.moved(from, to).catch((err) => console.error(`[daemon] could not move the mirror choice of conversation ${from}:`, err));
  },
  onTurnEnded: (transcript, turn, quiet) => {
    if (!quiet) {
      decisions.turnEnded(transcript);
      recaps.turnEnded(transcript);
    }
    void schedule.turnEnded(turn).catch((err) => console.error('[daemon] could not keep the answer of a scheduled run:', err));
  },
  onTodo: (ompId, phases) => void plans.todo(ompId, phases).catch((err) => console.error(`[daemon] could not follow the todo list of conversation ${ompId}:`, err)),
  // COCKPIT_PORT lets `bun run restart` reach this daemon.
  launchWith: (cwd, context) => {
    const { plans: planning, adhd, memory, browser, thinkingLevel, model, agents: agentsOn, workerMemoryWrites } = settings.all();
    const isWorker = context?.worker === true;
    if (isWorker) {
      return {
        appendSystemPrompt: WORKER_INSTRUCTIONS,
        env: {
          ...browserEnv(browser),
          COCKPIT_PORT: String(port),
          COCKPIT_STATE_DIR: roots.state,
          ...(memory === 'off' ? {} : { COCKPIT_MEMORY: memory, ...(workerMemoryWrites ? {} : { COCKPIT_MEMORY_READONLY: '1' }) }),
        },
        hostTools: NO_HOST_TOOLS,
        extensions: memory === 'off' ? [] : [MEMORY],
        overlays: [accountsOverlay(), connectorsOverlay(cwd)].filter((o) => o !== null),
        thinking: thinkingLevel,
        model: context?.model ?? null,
      };
    }
    return {
      appendSystemPrompt: withAdhdRules(withPlans(APPEND_SYSTEM_PROMPT, planning), adhd),
      env: { ...browserEnv(browser), COCKPIT_PORT: String(port), COCKPIT_STATE_DIR: roots.state, ...(memory === 'off' ? {} : { COCKPIT_MEMORY: memory }) },
      hostTools: allHostTools(
        scheduleTools(() => schedule),
        problemTools(problems),
        connectorTools(connectors, (meta) => hub.activity()[meta.id]?.name ?? null),
        ...(planning ? [planTools(() => plans)] : []),
        ...(telegram.connected() ? [telegramTools(telegram)] : []),
        ...(agentsOn && agents ? [agents.hostTools] : []),
      ),
      extensions: memory === 'off' ? [] : [MEMORY],
      overlays: [accountsOverlay(), connectorsOverlay(cwd)].filter((o) => o !== null),
      thinking: thinkingLevel,
      model: context?.model !== undefined ? context.model : model,
    };
  },
  onLaunch: (cwd) => void connectors.notice(cwd).catch((err) => console.error(`[daemon] could not look at the connectors in ${cwd}:`, err)),
});
hub.subscribe((event) => {
  if (event.kind !== 'sent' || event.command.type !== 'set_thinking_level') return;
  const thinkingLevel = event.command.level;
  if (isSettingsPatch({ thinkingLevel })) void settings.set({ thinkingLevel });
});
hub.subscribe((event) => {
  if (event.kind === 'frame' && event.frame.type === 'message_end' && event.frame.message?.role === 'assistant') noticeUnpriced(event.frame.message);
});
// Launch changes reach a conversation as it next wakes.
settings.subscribe(() => hub.launchChanged());
harnesses.subscribe(() => hub.launchChanged());
connectors.subscribe(() => hub.launchChanged());
accounts.subscribe(() => hub.launchChanged());
const stopWatchingConnectors = connectors.watch();
// The first look also tells improvement hints which skills the user has.
const firstLook = connectors.notice(tmpdir()).catch((err) => console.error('[daemon] could not look at the connectors:', err));

/** @param {string} cwd */
function connectorsOverlay(cwd) {
  try {
    return connectors.overlay(cwd);
  } catch (err) {
    console.error(`[daemon] could not apply the connector choices in ${cwd}:`, err);
    return null;
  }
}

function accountsOverlay() {
  try {
    return accounts.overlay();
  } catch (err) {
    console.error('[daemon] could not apply the account order:', err);
    return null;
  }
}
// omp keeps a `/btw` answer only while its session runs, so each is saved as it ends.
hub.subscribe((event) => {
  origins.heard(event);
  if (event.kind !== 'frame' || /** @type {Record<string, any>} */ (event.frame).type !== 'btw_record') return;
  const ompId = hub.get(event.session)?.meta().ompId;
  if (ompId) void asides.heard(ompId, /** @type {Record<string, any>} */ (event.frame).record).catch((err) => console.error(`[daemon] could not keep a side question of conversation ${ompId}:`, err));
});
stats.follow({ hub, workspaces, unread });
const forker = createForker({
  hub,
  forks,
  scratchDir: join(stateDir, 'fork-sources'),
  nameFork: (prompt, sourceTitle) => nameFork(prompt, sourceTitle, { runHelper }),
  onForkPrompt: (meta, prompt, parent) => void mirror.prompted(meta, parent !== null && inherited(forks.all(), mirror.choices(), parent) === true && prompt, hub.providerOf(meta.id)),
});
const delivery = createDelivery({ hub, isArchived: (file) => history.isArchived(file) });
/** @type {ReturnType<typeof createMcpServer> | null} */
let mcp = null;
agents = createAgents({ store: agentsStore, hub: () => hub, delivery: () => delivery, harnesses, settings, history, unread, mcp: () => mcp });
agents.attachHub();
const handoff = createHandoff({ hub, store: agentsStore, harnesses, recaps });
const telegram = await loadTelegram({
  file: join(stateDir, 'telegram.json'),
  dir: join(stateDir, 'telegram'),
  delivery,
  transports: { bot: connectBot, startUser: startUserLogin, resumeUser },
  nameOf: (meta) => hub.activity()[meta.id]?.name ?? null,
}).catch(unreadable);
let telegramConnected = telegram.connected();
telegram.subscribe(() => {
  if (telegram.connected() === telegramConnected) return;
  telegramConnected = !telegramConnected;
  hub.launchChanged();
});
const bugbotPoll = Number(process.env.COCKPIT_BUGBOT_POLL_MS);
const github = createGithub({ ghPath });
const bugbot = await loadBugbot({
  file: join(stateDir, 'bugbot.json'),
  github,
  delivery,
  pollMs: bugbotPoll > 0 ? bugbotPoll : BUGBOT_POLL_MS,
}).catch(unreadable);
const schedule = await loadSchedule({
  file: join(stateDir, 'schedule.json'),
  deliver: (target, message) => delivery.deliver(target, message, 'schedule'),
  archivedFrom: (file) => history.archivedFrom(file),
}).catch(unreadable);
const scratchpadDir = join(stateDir, 'scratchpads');
const setup = createSetup({ ompPath, ghPath, tailscalePath });
// Accounts may have changed while the daemon was down.
/** @param {boolean} [recheck] */
const refreshAccounts = (recheck) => accounts.refresh(recheck).catch((err) => console.error('[daemon] could not read the accounts:', err));
const accountsChecked = refreshAccounts();
let loginRan = false;
setup.login.subscribe((login) => {
  if (loginRan && !login?.running) refreshAccounts();
  loginRan = login?.running ?? false;
});
hub.subscribe((event) => {
  if (event.kind === 'frame' && event.frame.type === 'response' && event.frame.command === 'login' && event.frame.success === true) void refreshAccounts();
  // A failure may come from an account signed in outside Cockpit that the order now names twice.
  else if (event.kind === 'session' && event.meta.status === 'failed') void refreshAccounts(true);
  else if (event.kind === 'frame' && event.frame.type === 'message_end' && /auth\.accountPolicies\[\d+\]/.test(event.frame.message?.errorMessage ?? '')) void refreshAccounts(true);
});
// `daemon` exists by the time Phone access is switched on.
const remote = createRemoteAccess({ tailscale: tailscalePath, port: remotePort, token, settings, phoneTls, lock: phoneLock, serve: (listener) => daemon.serve(listener) });
remote.subscribe((state) => {
  const info = remote.info();
  if (state.state === 'on') console.log(`Phone: ${info.url} (only ${info.login}'s devices)`);
  else if (state.state === 'error') console.error(`[daemon] Phone access: ${state.error}`);
});
const push = await loadPush({ file: join(stateDir, 'push.json'), hub, unread, settings }).catch(unreadable);
const terminals = createTerminals();
const agentsAtWork = () => Object.values(hub.activity()).some((a) => (a.working && !a.asking) || a.work > 0);
const updates = createUpdates({ root: ROOT, restart, busy: agentsAtWork });
hub.onActivity(() => updates.activityChanged());
const risks = await loadRisks(
  { risks: join(ROOT, 'RISKS.md'), ompPath, ghPath, tailscalePath, agyPath: agyPath ?? 'agy', stateDir, sessionRoots: [ompSessions, archivedSessions] },
  { file: join(stateDir, 'risks-seen.json') },
).catch(unreadable);
const improvements = await loadImprovements({
  file: join(stateDir, 'improvements.json'),
  stats,
  history,
  settings,
  runHelper,
  instructions: [join(ompAgentDir, 'AGENTS.md'), join(roots.claude, 'CLAUDE.md')],
  skills: async () => (await firstLook, connectors.userSkills()),
}).catch(unreadable);
const backups = await createBackups({
  roots, version, validate: stores.validate,
  async quiesce() {
    if (stopping || Object.values(hub.activity()).some(a => a.working || a.asking || a.work > 0)) {
      throw new BackupRefused('Wait for agents and their questions to finish before restoring.');
    }
    await stopWork();
    await stores.freeze();
  },
  restart: () => setTimeout(() => void shutdown(true), RESTART_AFTER_MS),
}).catch(unreadable);
/** @type {ReturnType<typeof serveLoopback> | undefined} */
let server;
mcp = createMcpServer({
  hub: () => hub,
  settings,
  port: () => server?.port ?? port,
  version,
  instructionsFor: (meta) => agents?.mcpInstructions(meta) ?? null,
  toolsFor: () => {
    const { plans: planning, agents: agentsOn } = settings.all();
    return allHostTools(
      scheduleTools(() => schedule),
      problemTools(problems),
      ...(planning ? [planTools(() => plans)] : []),
      ...(telegram.connected() ? [telegramTools(telegram)] : []),
      ...(agentsOn && agents ? [agents.hostTools] : []),
    );
  },
});
const daemon = createDaemon({
  backups,
  hub,
  history,
  origins,
  scratchpads: createScratchpads({ dir: scratchpadDir }),
  attachments: createAttachments({ dir: join(stateDir, 'attachments') }),
  workspaces,
  unread,
  pins,
  forks,
  forker,
  agents,
  handoff,
  mcp,
  askBtw: (opts) => askAcpBtw({ ...opts, hub, asides, runHelper }),
  decisions,
  plans,
  annotations,
  asides,
  recaps,
  modelRates,
  settings,
  harnesses,
  github,
  delivery,
  bugbot,
  schedule,
  problems,
  telegram,
  mirror,
  setup,
  remote,
  phoneLock,
  push,
  terminals,
  asks: createAsks((question, { onStep, signal }) => askAgent(question, { runHelper, history, onStep, signal })),
  suggestReply: (prompts, reply) => suggestReply(prompts, reply, { runHelper }),
  restart,
  updates,
  risks,
  improvements,
  stats,
  connectors,
  accounts,
  token,
  root: ROOT,
  config: {
    defaultCwd,
    home: homedir(),
    scratchpadDir,
    idleCompactAfterMs,
    version,
  },
});
try {
  server = serveLoopback(daemon, port);
} catch (err) {
  const code = /** @type {{ code?: string }} */ (err).code;
  console.error(code === 'EADDRINUSE' ? `[daemon] port ${port} is in use (on 127.0.0.1 or ::1); pass --port <n>` : `[daemon] ${err}`);
  process.exit(1);
}

console.log(`Cockpit daemon on http://127.0.0.1:${port}`);
console.log(`Open: http://cockpit.localhost:${port}/?token=${token}`);
// After the server is up: starting omp to read its version is slow.
ompVersion(ompPath).then((version) => {
  if (!version) return console.log(`omp: not found at "${ompPath}": run Cockpit's install.sh (it installs omp), then follow Setup in the workbench`);
  const tooOld = ompTooOld(version);
  console.log(tooOld ? `omp: ${tooOld}` : `omp: ${version}`);
});
void accountsChecked.then(() => wakeInterrupted(stateDir, delivery.deliver, (list) => agents?.filterRestartInterrupted(list) ?? list));
updates.start();
risks.start();
improvements.start();

let stopping = false;
async function stopWork() {
  updates.stop();
  schedule.stop();
  bugbot.stop();
  agents?.stop();
  stopWatchingConnectors();
  setup.login.cancel();
  await Promise.all([hub.closeAll(), terminals.closeAll(), telegram.stop(), mirror.stop()]);
  // Count sessions as they close, before freezing the stores.
  await stats.close();
}

async function shutdown(successor = false) {
  if (stopping) return process.exit(1); // second Ctrl+C: stop waiting
  stopping = true;
  void server?.stop(true);
  risks.stop();
  improvements.stop();
  void remote.stop();
  if (!backups.restoring()) await stopWork();
  await backups.close();
  if (successor) startSuccessor(stateDir);
  process.exit(0);
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

function restart() {
  if (stopping) return;
  setTimeout(async () => {
    const working = hub.list().flatMap((m) => (m.sessionFile && hub.working(m.id) ? [{ sessionFile: m.sessionFile, cwd: m.cwd }] : []));
    await noteInterrupted(stateDir, working).catch((err) => console.error('[daemon] could not note the agents the restart interrupts:', err));
    console.log(`Restarting; the daemon's output goes to ${join(stateDir, 'daemon.log')} from now on`);
    await shutdown(true);
  }, RESTART_AFTER_MS);
}
