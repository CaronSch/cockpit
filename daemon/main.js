#!/usr/bin/env bun
/**
 * Daemon entry point (`bun start`): serves the workbench on loopback (and, with Phone access on,
 * to the owner's tailnet devices: remote.js) and runs the omp processes and shells it shows.
 *
 *   bun daemon/main.js [--port 4777] [--omp <path to omp>] [--gh <path to gh>] [--cwd <dir>]
 *                      [--tailscale <path to tailscale>] [--remote-port <n>]
 *
 * omp defaults to the `omp` on PATH, else ~/.local/bin/omp, where omp's installer (https://omp.sh,
 * run by install.sh) puts it without adding it to PATH; the GitHub CLI defaults to the
 * `gh` on PATH (https://cli.github.com; without it, pull requests are not offered). Google's
 * Antigravity CLI is the `agy` on PATH, else `~/.local/bin/agy` where its installer puts it,
 * unless `--agy` says otherwise (without it, agent windows offer only omp). `--cwd` is the
 * directory a new agent window suggests, the home directory unless given. Phone access runs the
 * `tailscale` on PATH unless `--tailscale` says otherwise, and listens on the Mac's Tailscale
 * address at `--remote-port`, the daemon's port unless given.
 * Environment: COCKPIT_PORT, COCKPIT_OMP, COCKPIT_GH, COCKPIT_AGY, COCKPIT_CWD, COCKPIT_TAILSCALE, COCKPIT_REMOTE_PORT, COCKPIT_STATE_DIR (default ~/.cockpit; holds the
 * access token, unread.json (which conversations have news not read yet), pins.json (which are pinned), forks.json
 * (which conversation each fork came from), settings.json, risks-seen.json (the risk notices dismissed), improvements.json (the user's improvement catalog and the hints offered), bugbot.json (the Bugbot reviews watched for), schedule.json
 * (the prompts agents scheduled, and their runs), problems.json (the problems agents reported), push.json (the phones' notification subscriptions and the daemon's key for them), decisions/
 * (each conversation's decision reviews), plans/ (each conversation's plan), asides/ (each conversation's `/btw` side questions), recaps.json (each conversation's latest recap), model-rates.json (the token prices looked up for models omp records at no cost), origins.json (the workspace each conversation was started in), fork-sources/ (journals forked mid-turn, cut to their last response, while
 * their fork starts), scratchpads/, attachments/, memory/ (each project's memory, by key, while memory is Cockpit's own), workspaces.json (workspaces/ the screens it was migrated from), stats.json (what Stats counted) and stats-journals.json (what it read of the journals), connectors.json (the connector choices) and connectors/ (their omp overlays), accounts.json (each provider's account mode and order, and the accounts' nicknames) and accounts/ (its omp overlay), agy/sessions/ (the journals of Antigravity's conversations), archive/sessions/, the archived omp sessions, and archive/agy/, the archived Antigravity ones), COCKPIT_OMP_SESSIONS (omp's session journals; default
 * `$PI_CODING_AGENT_DIR/sessions`, i.e. ~/.omp/agent/sessions), COCKPIT_SLEEP_AFTER_MS (how long
 * an idle, unused session stays awake; default 30 minutes, shorter for tests),
 * COCKPIT_IDLE_COMPACT_MIN_TOKENS (from what size idle compaction applies, see
 * idle-compaction.js; default 200000, at least 100000),
 * COCKPIT_IDLE_COMPACT_AFTER_MS (how long after its last request; default 54 minutes, shorter
 * for tests) and COCKPIT_BUGBOT_POLL_MS (how often a Bugbot review is looked for; default 30 seconds).
 */
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { JournalRefused, createHistory } from './history.js';
import { loadBugbot, BUGBOT_POLL_MS } from './bugbot.js';
import { loadSchedule, scheduleTools } from './schedule.js';
import { loadProblems, problemTools } from './problems.js';
import { loadTelegram, telegramTools } from './telegram.js';
import { connectBot } from './telegram-bot.js';
import { resumeUser, startUserLogin } from './telegram-user.js';
import { askReviewer, createDecisionReviews, isReviewsFile } from './decisions.js';
import { loadImprovements } from './improvements.js';
import { createPlans, isPlanFile, planTools, withPlans } from './plans.js';
import { createAnnotations, isAnnotationsFile } from './annotations.js';
import { createAsides, isAsidesFile } from './asides.js';
import { askRecap, loadRecaps } from './recaps.js';
import { askAgent } from './ask.js';
import { createDelivery } from './deliver.js';
import { createGithub } from './github.js';
import { createHub } from './hub.js';
import { withAdhdRules } from './adhd.js';
import { browserEnv } from './browser.js';
import { APPEND_SYSTEM_PROMPT, MEMORY, allHostTools } from './omp-session.js';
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
// omp's installer puts omp in ~/.local/bin and only says how to add that to PATH: a daemon started
// from a shell that never did still finds it.
const ompOption = values.omp ?? process.env.COCKPIT_OMP ?? (Bun.which('omp') ? 'omp' : join(homedir(), '.local', 'bin', 'omp'));
// A path (not a bare command name) must not depend on each session's cwd.
const ompPath = ompOption.includes('/') ? resolve(ompOption) : ompOption;
const ghOption = values.gh ?? process.env.COCKPIT_GH ?? 'gh';
// gh runs in the directory of the repository asked about: a path must not depend on it.
const ghPath = ghOption.includes('/') ? resolve(ghOption) : ghOption;
// Google's installer puts agy where omp's puts omp, and leaves PATH to the user's shell profile.
const agyOption = values.agy ?? process.env.COCKPIT_AGY ?? (Bun.which('agy') ? 'agy' : join(homedir(), '.local', 'bin', 'agy'));
// A bare command name is looked up on PATH; without agy, agent windows offer only omp.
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

// No token yet: no daemon ran here before, so this is a new install (settings.js `firstRun`).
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
const settings = await loadSettings({ file: join(stateDir, 'settings.json'), firstRun }).catch(unreadable);
const phoneTls = await loadPhoneTls({ file: join(stateDir, 'phone-tls.json') }).catch(unreadable);
const phoneLock = await loadPhoneLock({ file: join(stateDir, 'phone-passkeys.json'), settings }).catch(unreadable);
const archivedSessions = join(stateDir, 'archive', 'sessions');
const agyPlace = { root: join(roots.state, 'agy', 'sessions'), archive: join(roots.state, 'archive', 'agy') };
const acpPlace = { root: join(roots.state, 'acp', 'sessions'), archive: join(roots.state, 'archive', 'acp') };
const harnesses = await loadHarnesses({ file: join(stateDir, 'harnesses.json'), agyPath, agyRoot: agyPlace.root, acpRoot: acpPlace.root }).catch(unreadable);
const history = createHistory({ places: [{ root: ompSessions, archive: archivedSessions }, agyPlace, acpPlace] });
const stats = await loadStats({ file: join(stateDir, 'stats.json'), roots: [ompSessions, archivedSessions], stateDir }).catch(unreadable);
const accounts = await loadAccounts({ file: join(stateDir, 'accounts.json'), dir: join(stateDir, 'accounts'), ompPath, agentDir: ompAgentDir }).catch(unreadable);
// Helpers spend from the same accounts, in the same order, as the agents.
const runHelper = createModelHelper(ompPath, stats.recordHelperUsage, () => accountsOverlay()?.file ?? null);
// Spend is estimated as if every model were billed by the token: the rates of a model omp records at
// no cost are looked up as the daemon first meets it spending tokens, here or in Stats' journals.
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
const connectors = await loadConnectors({ file: join(stateDir, 'connectors.json'), dir: join(stateDir, 'connectors'), ompPath, agentDir: ompAgentDir, history, stats, runHelper }).catch(unreadable);
const plans = createPlans({ dir: join(stateDir, 'plans') });
const annotations = createAnnotations({ dir: join(stateDir, 'annotations') });
const asides = createAsides({ dir: join(stateDir, 'asides') });
const recaps = await loadRecaps({ file: join(stateDir, 'recaps.json'), ask: (input) => askRecap(input, { runHelper }) }).catch(unreadable);
const hub = createHub({
  ompPath,
  harnesses,
  unread,
  ...(sleepAfter > 0 ? { sleepAfterMs: sleepAfter } : {}),
  idleCompaction: {
    on: () => settings.all().idleCompaction,
    afterMs: idleCompactAfterMs,
    minTokens: compactFrom > 0 ? Math.max(IDLE_COMPACT_TOKENS_FLOOR, compactFrom) : IDLE_COMPACT_MIN_TOKENS,
  },
  // The journal a rewind left keeps what was set aside: archived, out of the list, restorable.
  // One outside omp's sessions (400) is not listed, so there is nothing to put away. What is
  // scheduled for the conversation goes on with it.
  onRewound: (file, next) => {
    if (next) {
      void schedule.moved(file, next);
      void telegram.moved(file, next).catch((err) => console.error(`[daemon] could not move the Telegram links of ${file}:`, err));
    }
    void history.archive(file).catch((err) => {
      if (!(err instanceof JournalRefused && err.status === 400)) console.error(`[daemon] could not archive the journal a rewind left (${file}):`, err);
    });
  },
  // A rewound conversation goes on under a new id: its forks are still its forks, its plan its plan, its annotations, side questions and reported problems its own.
  onRewoundId: (from, to) => {
    void forks.moved(from, to);
    void plans.moved(from, to).catch((err) => console.error(`[daemon] could not move the plan of conversation ${from}:`, err));
    void annotations.moved(from, to).catch((err) => console.error(`[daemon] could not move the annotations of conversation ${from}:`, err));
    void asides.moved(from, to).catch((err) => console.error(`[daemon] could not move the side questions of conversation ${from}:`, err));
    void recaps.moved(from, to).catch((err) => console.error(`[daemon] could not move the recap of conversation ${from}:`, err));
    void problems.moved(from, to).catch((err) => console.error(`[daemon] could not move the reported problems of conversation ${from}:`, err));
    void origins.moved(from, to);
  },
  // Each turn handed back is reviewed for decisions (when on) and the conversation recapped, but
  // for one of quiet scheduled runs alone, which is not for its user to read; the scheduled runs
  // in it keep their answers.
  onTurnEnded: (transcript, turn, quiet) => {
    if (!quiet) {
      decisions.turnEnded(transcript);
      recaps.turnEnded(transcript);
    }
    void schedule.turnEnded(turn).catch((err) => console.error('[daemon] could not keep the answer of a scheduled run:', err));
  },
  onTodo: (ompId, phases) => void plans.todo(ompId, phases).catch((err) => console.error(`[daemon] could not follow the todo list of conversation ${ompId}:`, err)),
  // Plans ask every agent to keep one and give it the tool, while on; "I have ADHD" adds its rules
  // to every agent's system prompt; memory, its extension package and store; the browser choice, its environment. An agent's shell also
  // knows which daemon it runs under, so `bun run restart` reaches it. Every agent may schedule
  // prompts for its own conversation, report problems to its user and turn on a connector its
  // user agrees to, and while Telegram is connected read and send there; it loads the account
  // order and its project's connector choices. A new conversation starts with the model and effort last picked.
  launchWith: (cwd) => {
    const { plans: planning, adhd, memory, browser, thinkingLevel, model } = settings.all();
    return {
      appendSystemPrompt: withAdhdRules(withPlans(APPEND_SYSTEM_PROMPT, planning), adhd),
      // Memory's extension reads which store from its environment (memory/project-memory.js).
      env: { ...browserEnv(browser), COCKPIT_PORT: String(port), COCKPIT_STATE_DIR: roots.state, ...(memory === 'off' ? {} : { COCKPIT_MEMORY: memory }) },
      hostTools: allHostTools(
        scheduleTools(() => schedule),
        problemTools(problems),
        connectorTools(connectors, (meta) => hub.activity()[meta.id]?.name ?? null),
        ...(planning ? [planTools(() => plans)] : []),
        ...(telegram.connected() ? [telegramTools(telegram)] : []),
      ),
      extensions: memory === 'off' ? [] : [MEMORY],
      overlays: [accountsOverlay(), connectorsOverlay(cwd)].filter((o) => o !== null),
      thinking: thinkingLevel,
      model,
    };
  },
  // New MCP servers and skills are noticed as an omp starts in a directory.
  onLaunch: (cwd) => void connectors.notice(cwd).catch((err) => console.error(`[daemon] could not look at the connectors in ${cwd}:`, err)),
});
// The effort a user picks in an agent window is the one the next new conversation starts at.
hub.subscribe((event) => {
  if (event.kind !== 'sent' || event.command.type !== 'set_thinking_level') return;
  const thinkingLevel = event.command.level;
  if (isSettingsPatch({ thinkingLevel })) void settings.set({ thinkingLevel });
});
// A model in use without a cost gets its rates looked up as its reply ends.
hub.subscribe((event) => {
  if (event.kind === 'frame' && event.frame.type === 'message_end' && event.frame.message?.role === 'assistant') noticeUnpriced(event.frame.message);
});
// Switched, a setting reaches a conversation as it next wakes: idle ones go to sleep now. So does
// a connector choice, and an account order.
settings.subscribe(() => hub.launchChanged());
harnesses.subscribe(() => hub.launchChanged());
connectors.subscribe(() => hub.launchChanged());
accounts.subscribe(() => hub.launchChanged());
const stopWatchingConnectors = connectors.watch();
// The first look also tells improvement hints which skills the user has (improvements.js).
const firstLook = connectors.notice(tmpdir()).catch((err) => console.error('[daemon] could not look at the connectors:', err));

/**
 * The overlay of the connector choices for an omp launched in `cwd`; none, as before them, when
 * it cannot be made (omp's settings unreadable there), rather than no omp.
 * @param {string} cwd
 */
function connectorsOverlay(cwd) {
  try {
    return connectors.overlay(cwd);
  } catch (err) {
    console.error(`[daemon] could not apply the connector choices in ${cwd}:`, err);
    return null;
  }
}

/**
 * The overlay of the account order; none when it cannot be written, so omp balances the accounts
 * as it does on its own, rather than no omp.
 */
function accountsOverlay() {
  try {
    return accounts.overlay();
  } catch (err) {
    console.error('[daemon] could not apply the account order:', err);
    return null;
  }
}
// Where a new conversation was started is noted once omp names it (origins.js); omp keeps a
// `/btw` answer only while its session runs: each is saved as it ends (asides.js).
hub.subscribe((event) => {
  origins.heard(event);
  if (event.kind !== 'frame' || /** @type {Record<string, any>} */ (event.frame).type !== 'btw_record') return;
  const ompId = hub.get(event.session)?.meta().ompId;
  if (ompId) void asides.heard(ompId, /** @type {Record<string, any>} */ (event.frame).record).catch((err) => console.error(`[daemon] could not keep a side question of conversation ${ompId}:`, err));
});
stats.follow({ hub, workspaces, unread });
const forker = createForker({ hub, forks, scratchDir: join(stateDir, 'fork-sources'), nameFork: (prompt, sourceTitle) => nameFork(prompt, sourceTitle, { runHelper }) });
const delivery = createDelivery({ hub, isArchived: (file) => history.isArchived(file) });
// Telegram, through a bot, the user's own account or both: a linked chat's messages reach its conversation,
// and agents get the telegram tool while it is connected (so connecting or not changes how they launch).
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
// An account signed in, from Setup, Accounts or an agent window's own login, takes its place in
// its provider's order, and can no longer make an order ambiguous; an order kept from before is
// tried on omp as the daemon starts, as the accounts may have changed while it was not running.
/** @param {boolean} [recheck] tries the order on omp even if nothing Cockpit sees changed */
const refreshAccounts = (recheck) => accounts.refresh(recheck).catch((err) => console.error('[daemon] could not read the accounts:', err));
const accountsChecked = refreshAccounts();
let loginRan = false;
setup.login.subscribe((login) => {
  if (loginRan && !login?.running) refreshAccounts();
  loginRan = login?.running ?? false;
});
hub.subscribe((event) => {
  if (event.kind === 'frame' && event.frame.type === 'response' && event.frame.command === 'login' && event.frame.success === true) void refreshAccounts();
  // An omp that would not start, or a request omp refused over the account order, may have met an
  // account signed in outside Cockpit (a terminal's `omp login`) that the order now names twice.
  else if (event.kind === 'session' && event.meta.status === 'failed') void refreshAccounts(true);
  else if (event.kind === 'frame' && event.frame.type === 'message_end' && /auth\.accountPolicies\[\d+\]/.test(event.frame.message?.errorMessage ?? '')) void refreshAccounts(true);
});
// Phone access serves the phone page's routes on the tailnet: `daemon` is there by the time it is switched on.
const remote = createRemoteAccess({ tailscale: tailscalePath, port: remotePort, token, settings, phoneTls, lock: phoneLock, serve: (listener) => daemon.serve(listener) });
remote.subscribe((state) => {
  const info = remote.info();
  if (state.state === 'on') console.log(`Phone: ${info.url} (only ${info.login}'s devices)`);
  else if (state.state === 'error') console.error(`[daemon] Phone access: ${state.error}`);
});
// The phone's notifications: sent while Phone access is on and its owner is away from the Mac.
const push = await loadPush({ file: join(stateDir, 'push.json'), hub, unread, settings }).catch(unreadable);
const terminals = createTerminals();
// Whether this checkout is behind the newest `main`, and taking it from the top bar: at once, or
// the first time no agent is at work (on a turn not waiting on its user, or running shells or
// subagents), as the restart would cut that work short.
const agentsAtWork = () => Object.values(hub.activity()).some((a) => (a.working && !a.asking) || a.work > 0);
const updates = createUpdates({ root: ROOT, restart, busy: agentsAtWork });
hub.onActivity(() => updates.activityChanged());
// The thresholds in RISKS.md a machine can measure, as the daemon starts and every day: a crossed
// one shows in the top bar while Risk notices is on, until its user dismisses it.
const risks = await loadRisks(
  { risks: join(ROOT, 'RISKS.md'), ompPath, ghPath, tailscalePath, agyPath: agyPath ?? 'agy', stateDir, sessionRoots: [ompSessions, archivedSessions] },
  { file: join(stateDir, 'risks-seen.json') },
).catch(unreadable);
// Improvement hints, once a day while switched on: a small model reads how the user works and
// keeps their catalog of improvements fitted to it (improvements.js).
const improvements = await loadImprovements({
  file: join(stateDir, 'improvements.json'),
  stats,
  history,
  settings,
  runHelper,
  // What the user has set up already, so it is not suggested again: omp's global instructions,
  // Claude Code's (which install.sh has omp follow), and the user-level skills omp finds.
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
  setup,
  remote,
  phoneLock,
  push,
  terminals,
  ask: (question) => askAgent(question, { runHelper, history }),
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
    agy: agyPath !== null,
  },
});
/** @type {ReturnType<typeof serveLoopback>} */
let server;
try {
  server = serveLoopback(daemon, port);
} catch (err) {
  const code = /** @type {{ code?: string }} */ (err).code;
  console.error(code === 'EADDRINUSE' ? `[daemon] port ${port} is in use (on 127.0.0.1 or ::1); pass --port <n>` : `[daemon] ${err}`);
  process.exit(1);
}

console.log(`Cockpit daemon on http://127.0.0.1:${port}`);
console.log(`Open: http://cockpit.localhost:${port}/?token=${token}`);
// Asked after the server is up: starting omp just to read its version takes most of a second.
ompVersion(ompPath).then((version) => {
  if (!version) return console.log(`omp: not found at "${ompPath}": run Cockpit's install.sh (it installs omp), then follow Setup in the workbench`);
  const tooOld = ompTooOld(version);
  console.log(tooOld ? `omp: ${tooOld}` : `omp: ${version}`);
});
// The agents a restart (`bun run restart`) cut short carry on, once the account order is tried.
void accountsChecked.then(() => wakeInterrupted(stateDir, delivery.deliver));
// Every hour (and now): is there a newer Cockpit on GitHub?
updates.start();
risks.start();
improvements.start();

let stopping = false;
/** Stop writers before replacing data, or on ordinary shutdown. A restore does both. */
async function stopWork() {
  updates.stop();
  schedule.stop();
  bugbot.stop();
  stopWatchingConnectors();
  setup.login.cancel();
  await Promise.all([hub.closeAll(), terminals.closeAll(), telegram.stop()]);
  // Count the sessions as they close, before freezing the stores.
  await stats.close();
}

/** Stops the daemon, as Ctrl+C does; with `successor`, starts it again once stopped (restart.js). */
async function shutdown(successor = false) {
  if (stopping) return process.exit(1); // second Ctrl+C: stop waiting
  stopping = true;
  void server.stop(true);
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

/** Restarts the daemon (`POST /api/restart`), noting the agents it cuts short so they carry on after. */
function restart() {
  if (stopping) return;
  setTimeout(async () => {
    const working = hub.list().flatMap((m) => (m.sessionFile && hub.working(m.id) ? [{ sessionFile: m.sessionFile, cwd: m.cwd }] : []));
    await noteInterrupted(stateDir, working).catch((err) => console.error('[daemon] could not note the agents the restart interrupts:', err));
    console.log(`Restarting; the daemon's output goes to ${join(stateDir, 'daemon.log')} from now on`);
    await shutdown(true);
  }, RESTART_AFTER_MS);
}
