/**
 * Multi-agent `agents` tool, routing, freedom ceiling, and parent approvals.
 *
 * Only user-started conversations hold `agents` (depth 1) while Config's *Agents* switch is on.
 * Actions are scoped to the caller's links; routed text is defused and never takes attachments.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { askingModeOf, modeWithinPolicy, policyAllowsKind, policyFromMode } from '../src/acp/profile.js';
import {
  WORKER_INSTRUCTIONS,
  agentAnswerText,
  agentPermissionText,
  agentPromptText,
  hasCockpitShow,
  parseDisposition,
  readFoldedAnswer,
} from '../src/agents/protocol.js';
import { permissionQuestion } from '../src/acp/transcript.js';
import { runAnswer, runFailed } from '../src/omp/scheduled-runs.js';
import { applyEvent, conversationName, createTranscript } from '../src/omp/transcript.js';
import { daemonNow } from './clock.js';
import { conversationOf } from './conversation.js';
import { memoryBlock, memoryDir } from './memory/shared.js';
import { projectOfSync } from './projects.js';
/** @import { AcpProfile, Harnesses } from './harnesses.js' */
/** @import { FreedomPolicy } from '../src/acp/profile.js' */
/** @import { AgentsStore, AgentEnvelope, AgentLink } from './agents-store.js' */
/** @import { Delivery } from './deliver.js' */
/** @typedef {ReturnType<typeof import('./history.js').createHistory>} History */
/** @import { AgentHubHooks, Hub } from './hub.js' */
/** @import { HostTools } from './omp-session.js' */
/** @import { McpServer } from './mcp.js' */
/** @import { ModelPick, SettingsStore } from './settings.js' */
/** @import { UnreadStore } from './unread.js' */
/** @import { ConversationTarget, SessionMeta } from './wire.js' */
/** @import { Item, Transcript } from '../src/omp/transcript.js' */

/** Default max characters returned by `agents` `read`. */
const MAX_READ_CHARS = 32_000;
/** Timeout waiting for a child session to finish startup (`get_state` / `session/new`). */
const START_TIMEOUT_MS = 60_000;

/** Resolves `targetPath` through symlinks, falling back to the nearest existing parent for paths not yet created. @param {string} targetPath @returns {string | null} */
export function resolveSafeRealpath(targetPath) {
  let cur = resolve(targetPath);
  /** @type {string[]} */
  const missing = [];
  for (let i = 0; i < 64; i++) {
    if (existsSync(cur)) {
      try {
        const real = realpathSync(cur);
        return missing.length ? join(real, ...missing) : real;
      } catch {
        return null;
      }
    }
    const parent = dirname(cur);
    if (parent === cur) return null;
    missing.unshift(cur.slice(parent.length).replace(/^\/+/, ''));
    cur = parent;
  }
  return null;
}

/** Whether `path` lies inside `rootDir` after resolving symlinks (or nearest existing parent). @param {string} path @param {string} rootDir */
export function isInsideDir(path, rootDir) {
  const realRoot = resolveSafeRealpath(rootDir);
  const realTarget = resolveSafeRealpath(path);
  if (!realRoot || !realTarget) return false;
  const rel = relative(realRoot, realTarget);
  return rel === '' || (!rel.startsWith('..') && rel !== '..' && !rel.startsWith(sep) && !rel.includes(`..${sep}`));
}

/**
 * Whether `childCwd` is permitted for a parent running in `parentCwd`: resolved symlinks inside
 * `parentCwd` or inside a git worktree of the same repository (`projectOfSync`).
 * @param {string} childCwd @param {string} parentCwd
 */
export function isAllowedChildCwd(childCwd, parentCwd) {
  const realChild = resolveSafeRealpath(childCwd);
  const realParent = resolveSafeRealpath(parentCwd);
  if (!realChild || !realParent) return false;
  if (!existsSync(realChild)) return false;
  if (isInsideDir(realChild, realParent)) return true;
  return projectOfSync(realParent) === projectOfSync(realChild);
}

/**
 * Checks whether all ACP `toolCall.locations` on a file request lie inside `childCwd` after
 * resolving symlinks. Missing/empty locations or any location outside `childCwd` returns false.
 * @param {unknown} locations @param {string} childCwd
 */
export function locationsInsideCwd(locations, childCwd) {
  if (!Array.isArray(locations) || locations.length === 0) return false;
  for (const loc of locations) {
    const p = typeof loc === 'string' ? loc : typeof loc?.path === 'string' ? loc.path : null;
    if (!p) return false;
    if (!isInsideDir(p, childCwd)) return false;
  }
  return true;
}

/** Parses an omp model string (`provider/modelId` or `{ provider, modelId }`). @param {unknown} raw @returns {ModelPick | null} */
function parseOmpModel(raw) {
  if (raw && typeof raw === 'object' && typeof /** @type {any} */ (raw).provider === 'string' && typeof /** @type {any} */ (raw).modelId === 'string') {
    return { provider: /** @type {any} */ (raw).provider, modelId: /** @type {any} */ (raw).modelId };
  }
  if (typeof raw !== 'string') return null;
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1) return null;
  return { provider: raw.slice(0, slash), modelId: raw.slice(slash + 1) };
}

/**
 * Extracts text from a transcript's latest turn (`items`), plus whether it ended failed/stopped/asked.
 * @param {readonly Item[]} items
 */
function turnSummary(items) {
  const answer = runAnswer(items) ?? '';
  const failed = runFailed(items);
  const stopped = items.some((i) => i.kind === 'user' && !i.byAgent && i.outcome?.stopped === true);
  const asked = items.some((i) => i.kind === 'user' && !i.byAgent && i.outcome?.asked === true);
  return { answer, failed, stopped, asked };
}

/**
 * Builds the `agents` orchestration controller and its hub hooks + host tool provider.
 * @param {{
 *   store: AgentsStore,
 *   hub: () => Hub,
 *   delivery: () => Delivery,
 *   harnesses: Harnesses,
 *   settings: SettingsStore,
 *   history: History,
 *   unread: Pick<UnreadStore, 'awaited'>,
 *   mcp?: () => McpServer | null,
 *   now?: () => number,
 * }} deps
 */
export function createAgents({ store, hub: getHub, delivery: getDelivery, harnesses, settings, history, unread, mcp: getMcp = () => null, now = daemonNow }) {
  /** Pending parent-delegated permission requests, keyed by opaque token `<sessionId>:<reqId>`. @type {Map<string, { token: string, sessionId: string, childId: string, parentId: string, reqId: string, question: string, timer: ReturnType<typeof setTimeout>, escalated: boolean }>} */
  const pendingPerms = new Map();
  /** Session ids currently running an agent envelope, mapped to that envelope's id. @type {Map<string, string>} */
  const runningEnvelopes = new Map();
  /** Last queued `cockpit: show` owed by an ACP lead whose queue is still draining. @type {Set<string>} */
  const owedShow = new Set();
  /** Workers whose queue is held because the lead's policy dropped and the profile has no verified asking mode. @type {Set<string>} */
  const heldWorkers = new Set();
  /** Permissions whose `asks` signal should be held on arrival because parent may answer. @type {Set<string>} */
  const parentHandledPerms = new Set();
  /** Cached models reported by ACP profiles once observed live, by profile id. @type {Map<string, Array<{ value: string, name: string }>>} */
  const knownAcpModels = new Map();
  /** Cached models last listed by omp (`get_available_models`). @type {Array<{ provider: string, id: string, name: string }>} */
  let knownOmpModels = [];
  /** Previously enabled `harnessMayLead` map so turning a profile off revokes its MCP tokens at once. @type {Record<string, boolean>} */
  let prevMayLead = { ...(settings.all().harnessMayLead ?? {}) };
  const offSettings = settings.subscribe((next) => {
    const cur = next.harnessMayLead ?? {};
    const srv = getMcp();
    if (srv) {
      for (const [id, wasOn] of Object.entries(prevMayLead)) {
        if (wasOn && !cur[id]) srv.revokeHarness(id);
      }
    }
    prevMayLead = { ...cur };
  });

  /** Resolves the live session holding conversation `conversationId`, if any. @param {string} conversationId */
  function liveSessionOf(conversationId) {
    const resolved = store.resolveId(conversationId);
    const h = getHub();
    for (const meta of h.list()) {
      if ((meta.status === 'starting' || meta.status === 'ready') && meta.ompId && store.resolveId(meta.ompId) === resolved) {
        return { meta, session: h.get(meta.id) };
      }
    }
    return null;
  }

  /** Finds a conversation target (session, journal file, cwd) for `conversationId`. @param {string} conversationId @returns {Promise<ConversationTarget | null>} */
  async function targetOf(conversationId) {
    const resolved = store.resolveId(conversationId);
    const live = liveSessionOf(resolved);
    if (live) return { session: live.meta.id, sessionFile: live.meta.sessionFile, cwd: live.meta.cwd };
    const link = store.linkOf(resolved);
    if (link?.sessionFile) return { session: null, sessionFile: link.sessionFile, cwd: link.cwd };
    const past = (await history.list()).find((/** @type {import('./wire.js').PastSession} */ p) => store.resolveId(p.id) === resolved);
    if (past) return { session: null, sessionFile: past.file, cwd: past.cwd ?? process.cwd() };
    return null;
  }

  /** Display title for conversation `conversationId`. @param {string} conversationId */
  function titleOf(conversationId) {
    const resolved = store.resolveId(conversationId);
    const live = liveSessionOf(resolved);
    const explicit = live ? getHub().transcriptOf(live.meta.id)?.session.name : null;
    if (explicit) return explicit;
    const linkTitle = store.linkOf(resolved)?.title;
    if (linkTitle) return linkTitle;
    if (live) {
      const name = getHub().activity()[live.meta.id]?.name;
      if (name) return name;
    }
    return resolved;
  }

  /** Harness id of conversation `conversationId`. @param {string} conversationId */
  function harnessIdOf(conversationId) {
    const resolved = store.resolveId(conversationId);
    const live = liveSessionOf(resolved);
    if (live) return live.meta.harness;
    return store.linkOf(resolved)?.harness ?? 'omp';
  }

  /** Current freedom policy of a live lead session (`omp` launch policy, or ACP verified mode). @param {string} sessionId @returns {FreedomPolicy} */
  function leadPolicyOfSession(sessionId) {
    const h = getHub();
    const session = h.get(sessionId);
    if (!session) return 'ask';
    const meta = session.meta();
    if (meta.harness === 'omp') return h.policyOf(sessionId);
    const profile = harnesses.acp(meta.harness);
    if (!profile || !('modeInfo' in session)) return 'ask';
    return policyFromMode(session.modeInfo().currentModeId, profile.verifiedModes);
  }

  /** Current freedom policy of conversation `conversationId` (live if awake, else `'ask'`). @param {string} conversationId @returns {FreedomPolicy} */
  function leadPolicyOfConversation(conversationId) {
    const live = liveSessionOf(conversationId);
    return live ? leadPolicyOfSession(live.meta.id) : 'ask';
  }

  /** Records a `cockpit` event on conversation `conversationId` (ACP journal via session, or link registry for omp). @param {string} conversationId @param {import('./wire.js').CockpitEventBody} body */
  function recordCockpitEvent(conversationId, body) {
    const resolved = store.resolveId(conversationId);
    const live = liveSessionOf(resolved);
    if (live?.session && 'emitCockpit' in live.session) {
      const at = live.session.emitCockpit(body, true);
      if (live.meta.harness === 'omp') {
        void store.appendEvent(resolved, /** @type {import('./wire.js').CockpitEntry} */ ({ type: 'cockpit', at, ...body }));
      }
      return;
    }
    if (harnessIdOf(resolved) === 'omp') {
      void store.appendEvent(resolved, /** @type {import('./wire.js').CockpitEntry} */ ({ type: 'cockpit', at: now(), ...body }));
    }
  }

  /** Builds the system prompt append for an ACP profile if its per-harness switch is on. @param {string} cwd @param {AcpProfile} profile @param {boolean} worker */
  function buildAcpInstructions(cwd, profile, worker) {
    const cfg = settings.all();
    if (!profile.quirks.instructionChannel) return null;
    if (!cfg.harnessInstructions?.[profile.id]) return null;
    /** @type {string[]} */
    const parts = [];
    if (worker) parts.push(WORKER_INSTRUCTIONS);
    if (cfg.memory !== 'off') {
      const storeKind = cfg.memory === 'claude' ? 'claude' : 'cockpit';
      const dir = memoryDir(projectOfSync(cwd), storeKind);
      let index = null;
      try {
        index = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
      } catch {}
      const readOnly = worker && !cfg.workerMemoryWrites;
      parts.push(memoryBlock(dir, index, { store: storeKind, readOnly }));
    }
    return parts.length ? parts.join('\n\n') : null;
  }

  /** Builds MCP `initialize.instructions` for a lead ACP profile that has no native instruction channel. @param {SessionMeta} meta */
  function mcpInstructions(meta) {
    const profile = harnesses.acp(meta.harness);
    if (!profile || profile.quirks.instructionChannel) return null;
    const cfg = settings.all();
    if (!cfg.harnessInstructions?.[profile.id]) return null;
    if (cfg.memory === 'off') return null;
    const storeKind = cfg.memory === 'claude' ? 'claude' : 'cockpit';
    const dir = memoryDir(projectOfSync(meta.cwd), storeKind);
    let index = null;
    try {
      index = readFileSync(join(dir, 'MEMORY.md'), 'utf8');
    } catch {}
    return memoryBlock(dir, index, { store: storeKind, readOnly: false });
  }

  /** Returns cached omp and ACP models for the cross-harness model menu (`GET /api/models`). */
  function modelsCatalog() {
    /** @type {Record<string, Array<{ value: string, name: string }>>} */
    const acp = {};
    for (const [id, list] of knownAcpModels) acp[id] = list;
    return { omp: knownOmpModels, acp };
  }
  /** Whether a worker conversation has been taught the `cockpit:` disposition line. @param {string} harness */
  function workerTaughtDisposition(harness) {
    if (harness === 'omp') return true;
    const profile = harnesses.acp(harness);
    return Boolean(profile?.quirks.instructionChannel && settings.all().harnessInstructions?.[harness]);
  }

  /** Counts live (starting/ready) worker conversations in total and for `parentId`. @param {string} parentId */
  function liveWorkerCounts(parentId) {
    const resolvedParent = store.resolveId(parentId);
    const h = getHub();
    const awakeIds = new Set(
      h.list()
        .filter((m) => (m.status === 'starting' || m.status === 'ready') && m.ompId)
        .map((m) => store.resolveId(/** @type {string} */ (m.ompId))),
    );
    let forParent = 0;
    let total = 0;
    for (const link of store.allLinks()) {
      if (link.role !== 'worker' && link.role !== 'peer') continue;
      if (!awakeIds.has(link.child)) continue;
      total++;
      if (link.parent === resolvedParent) forParent++;
    }
    return { forParent, total };
  }

  /** Checks whether `callerId` owns (may access) target worker conversation `targetId`. Handoff/compare links confer no authority. @param {string} callerId @param {string} targetId */
  function ownsLink(callerId, targetId) {
    const resolvedCaller = store.resolveId(callerId);
    const link = store.linkOf(targetId);
    if (!link || (link.role !== 'worker' && link.role !== 'peer')) return false;
    if (link.parent === resolvedCaller) return true;
    if (link.group) {
      return store.inGroup(link.group).some((m) => (m.role === 'worker' || m.role === 'peer') && m.parent === resolvedCaller);
    }
    return false;
  }

  /** Escalates a pending parent-delegated permission request to the user immediately. @param {string} token @param {string} reason */
  function escalatePermission(token, reason) {
    const entry = pendingPerms.get(token);
    if (!entry || entry.escalated) return;
    entry.escalated = true;
    clearTimeout(entry.timer);
    pendingPerms.delete(token);
    parentHandledPerms.delete(token);
    const session = getHub().get(entry.sessionId);
    if (!session || !('pendingPermission' in session) || !session.pendingPermission(entry.reqId)) return;
    session.emitCockpit({ event: 'escalation', requestId: entry.reqId, question: entry.question, reason }, true);
  }

  /** Checks a worker session's mode against its lead's current policy and resets or holds if above ceiling. @param {string} childId */
  async function enforceWorkerCeiling(childId) {
    const link = store.linkOf(childId);
    if (!link || !link.parent || (link.role !== 'worker' && link.role !== 'peer')) return { ok: true };
    if (link.harness === 'omp') return { ok: true };
    const live = liveSessionOf(link.child);
    if (!live || !live.session || !('modeInfo' in live.session)) return { ok: true };
    const info = live.session.modeInfo();
    // User-set mode in the worker window outranks the lead's ceiling.
    if (info.userSet || link.modeBy === 'user') {
      heldWorkers.delete(link.child);
      return { ok: true };
    }
    const profile = harnesses.acp(link.harness);
    if (!profile) return { ok: true };
    const leadPolicy = leadPolicyOfConversation(link.parent);
    const curMode = info.currentModeId;
    const modeLevel = curMode ? profile.verifiedModes[curMode] : undefined;
    const allowed = modeLevel ? modeWithinPolicy(modeLevel, leadPolicy) : leadPolicy === 'yolo';
    if (allowed) {
      heldWorkers.delete(link.child);
      return { ok: true };
    }
    const asking = askingModeOf(profile.verifiedModes);
    if (asking && info.availableModes.some((m) => m.id === asking)) {
      const res = await live.session.setMode(asking, { userSet: false }).catch((err) => ({ ok: false, error: String(err) }));
      if (res.ok) {
        await store.patchLink(link.child, { mode: asking, modeBy: 'default' });
        live.session.emitCockpit({ event: 'notice', level: 'warning', text: `Mode lowered to ${asking}: above lead policy (${leadPolicy}).` }, true);
        heldWorkers.delete(link.child);
        return { ok: true };
      }
    }
    heldWorkers.add(link.child);
    live.session.emitCockpit({
      event: 'notice',
      level: 'warning',
      text: `Worker queue held: ${profile.name} has no verified asking mode and its lead no longer allows shell commands unasked. Pick a mode in this window or change the lead's mode.`,
    }, true);
    void unread.awaited(link.child, now());
    return { ok: false, error: `worker ${link.child} held: lead policy (${leadPolicy}) no longer allows ${profile.name} without a verified asking mode` };
  }

  /**
   * Routes a settled worker envelope's result back to its `replyTo` (or coordinator on stop/fail/cap).
   * @param {string} envelopeId
   * @param {{ answer: string, stopped: boolean, failed: boolean, asked: boolean, error?: string | null, reason?: string }} outcome
   */
  async function settleAndRoute(envelopeId, outcome) {
    const env = store.envelope(envelopeId);
    if (!env || env.state !== 'queued') return;
    const childId = store.resolveId(env.to);
    const link = store.linkOf(childId);
    const childTitle = titleOf(childId);
    const childHarness = harnessIdOf(childId);
    const coordinator = store.resolveId(env.coordinator);
    const replyTo = store.resolveId(env.replyTo);
    const isPeerExchange = replyTo !== coordinator;
    const hopCap = settings.all().agentHopCap;
    const hitCap = isPeerExchange && env.hops >= hopCap;

    // Stopped or failed: one-line notice only to coordinator, never partial text, ends peer exchange.
    if (outcome.stopped || outcome.failed) {
      const errText = outcome.error || (outcome.stopped ? 'turn was stopped' : 'turn failed');
      await store.updateEnvelope(envelopeId, { state: 'failed', settledAt: now(), error: errText });
      const notice = outcome.stopped
        ? `Worker "${childTitle}" (${childHarness}, ${childId}) was stopped${outcome.reason ? `: ${outcome.reason}` : ''}.`
        : `Worker "${childTitle}" (${childHarness}, ${childId}) failed: ${errText}`;
      const coordTarget = await targetOf(coordinator);
      if (coordTarget) {
        const msg = agentAnswerText({ fromTitle: childTitle, harness: childHarness, fromId: childId, answer: notice, folded: false });
        await getDelivery().deliver(coordTarget, msg, { from: `agent:${childId}`, raw: true }).catch(() => {
          void unread.awaited(childId, now());
        });
      } else {
        void unread.awaited(childId, now());
      }
      return;
    }

    // Parse worker disposition if taught and not overridden by asked / hop cap.
    const taught = workerTaughtDisposition(childHarness);
    const parsed = taught ? parseDisposition(outcome.answer) : null;
    const you = outcome.asked || hitCap ? 'notify' : (parsed?.you ?? 'notify');
    const lead = outcome.asked || hitCap || isPeerExchange ? 'shown' : (parsed?.lead ?? 'shown');
    const cleanAnswer = parsed ? parsed.stripped : outcome.answer;
    const disposition = { you, lead, line: parsed?.line ?? null };

    if (parsed?.line) {
      recordCockpitEvent(childId, { event: 'disposition', envelopeId, you, lead, line: parsed.line });
    }

    // Decide destination: coordinator if at hop cap or direct reply, else peer (`replyTo`).
    const destId = hitCap ? coordinator : replyTo;
    const destTarget = await targetOf(destId);
    if (!destTarget) {
      await store.updateEnvelope(envelopeId, { state: 'failed', settledAt: now(), disposition, error: `destination ${destId} is unavailable` });
      void unread.awaited(childId, now());
      return;
    }

    if (isPeerExchange && !hitCap) {
      // Peer exchange continues: deliver A's answer to B as a new persisted envelope whose replyTo is A.
      const nextEnvId = `env_${randomBytes(5).toString('hex')}`;
      const nextEnv = {
        id: nextEnvId,
        to: destId,
        from: childId,
        replyTo: childId,
        coordinator,
        group: env.group ?? link?.group ?? null,
        hops: env.hops + 1,
        text: cleanAnswer,
        mode: null,
        state: /** @type {const} */ ('queued'),
        at: now(),
        settledAt: null,
        disposition: null,
        error: null,
      };
      await store.addEnvelope(nextEnv);
      await store.updateEnvelope(envelopeId, { state: 'sent', settledAt: now(), disposition });
      const msg = agentPromptText({ fromTitle: childTitle, harness: childHarness, fromId: childId, message: cleanAnswer });
      try {
        await getDelivery().deliver(destTarget, msg, { from: `agent:${childId}`, envelopeId: nextEnvId, raw: true });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        await store.updateEnvelope(nextEnvId, { state: 'failed', settledAt: now(), error: reason });
        void unread.awaited(childId, now());
        const coordTarget = await targetOf(coordinator);
        if (coordTarget) {
          const failMsg = agentAnswerText({
            fromTitle: childTitle,
            harness: childHarness,
            fromId: childId,
            answer: `Peer delivery to ${destId} failed (${reason}). Answer:\n\n${cleanAnswer}`,
            folded: false,
          });
          await getDelivery().deliver(coordTarget, failMsg, { from: `agent:${childId}`, raw: true }).catch(() => {});
        }
      }
      return;
    }

    // Delivering to coordinator (either direct or at hop cap).
    const body = hitCap ? `[Peer exchange reached hop cap (${hopCap})]\n\n${cleanAnswer}` : cleanAnswer;
    const msg = agentAnswerText({ fromTitle: childTitle, harness: childHarness, fromId: childId, answer: body, folded: lead === 'folded' });
    try {
      await getDelivery().deliver(destTarget, msg, { from: `agent:${childId}`, raw: true });
      await store.updateEnvelope(envelopeId, { state: 'sent', settledAt: now(), disposition });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await store.updateEnvelope(envelopeId, { state: 'failed', settledAt: now(), disposition, error: reason });
      // Undeliverable answer: mark worker unread regardless of `you=`.
      void unread.awaited(childId, now());
    }
  }

  /** Handles an envelope cancelled because the user stopped the worker or took over the turn. @param {string} envelopeId @param {'cancelled' | 'superseded'} state @param {string} reason */
  async function settleCancelled(envelopeId, state, reason) {
    const env = store.envelope(envelopeId);
    if (!env || env.state !== 'queued') return;
    await store.updateEnvelope(envelopeId, { state, settledAt: now(), error: reason });
    const childId = store.resolveId(env.to);
    const childTitle = titleOf(childId);
    const childHarness = harnessIdOf(childId);
    const sender = store.resolveId(env.from);
    const senderTarget = await targetOf(sender);
    if (!senderTarget) return;
    const notice =
      state === 'superseded'
        ? `Your message to "${childTitle}" (${childHarness}, ${childId}) was superseded because the user sent a message to that conversation.`
        : `Your queued message to "${childTitle}" (${childHarness}, ${childId}) was cancelled: ${reason}.`;
    const msg = agentAnswerText({ fromTitle: childTitle, harness: childHarness, fromId: childId, answer: notice, folded: false });
    await getDelivery().deliver(senderTarget, msg, { from: `agent:${childId}`, raw: true }).catch(() => {});
  }

  /** Wait for a newly created session to reach `ready` or end (`failed`/`exited`). @param {string} sessionId @returns {Promise<SessionMeta>} */
  function waitReady(sessionId) {
    return new Promise((resolveReady, rejectReady) => {
      const h = getHub();
      let off = () => {};
      const timer = setTimeout(() => {
        off();
        rejectReady(new Error('timed out waiting for agent session to start'));
      }, START_TIMEOUT_MS);
      const check = () => {
        const meta = h.get(sessionId)?.meta();
        if (!meta) {
          clearTimeout(timer);
          off();
          rejectReady(new Error('session disappeared while starting'));
          return;
        }
        if (meta.status === 'starting') return;
        clearTimeout(timer);
        off();
        resolveReady(meta);
      };
      off = h.subscribe((event) => {
        if (event.session === sessionId && event.kind === 'session') check();
      });
      check();
    });
  }

  /** Hub hooks supplied to `createHub`. @type {AgentHubHooks} */
  const hubHooks = {
    isWorkerFile(file) {
      const link = store.linkByFile(file);
      return Boolean(link && (link.role === 'worker' || link.role === 'peer'));
    },
    isWorkerConversation(ompId) {
      const link = store.linkOf(ompId);
      return Boolean(link && (link.role === 'worker' || link.role === 'peer'));
    },
    acpLaunch(cwd, profile, { worker }, sessionId) {
      const append = buildAcpInstructions(cwd, profile, worker);
      const cfg = settings.all();
      const mayLead = !worker && Boolean(cfg.harnessMayLead?.[profile.id]);
      const extra = JSON.stringify({
        worker,
        mayLead,
        inst: Boolean(cfg.harnessInstructions?.[profile.id]),
        mem: cfg.harnessInstructions?.[profile.id] ? cfg.memory : 'off',
        wmem: worker ? cfg.workerMemoryWrites : false,
      });
      const mcpSrv = mayLead && sessionId ? getMcp() : null;
      const issued = mcpSrv && sessionId ? mcpSrv.issue(sessionId, profile.id) : null;
      return {
        systemPromptAppend: append,
        launchKeyExtra: extra,
        mcpServers: issued ? [issued.serverConfig] : [],
        redact: issued?.secret ?? null,
        onCancel: mcpSrv && sessionId ? () => mcpSrv.cancelAsk(sessionId) : undefined,
        onRespondUi: mcpSrv && sessionId ? (res) => mcpSrv.answerAsk(sessionId, res) : undefined,
        restoreMode(kept, current, available) {
          if (!worker) return kept;
          if (!kept) return null;
          if (kept.userSet) return kept; // User-set mode restores uncapped.
          // Lead-set mode: verify against lead policy at resume time.
          const link = store.allLinks().find((l) => l.harness === profile.id && l.cwd === cwd && l.mode === kept.modeId);
          const leadPolicy = link?.parent ? leadPolicyOfConversation(link.parent) : 'ask';
          const level = profile.verifiedModes[kept.modeId];
          if (level && modeWithinPolicy(level, leadPolicy)) return kept;
          const asking = askingModeOf(profile.verifiedModes);
          if (asking && available.has(asking)) return { modeId: asking, userSet: false };
          return current ? { modeId: current, userSet: false } : null;
        },
      };
    },
    acpSessionHooks(sessionId) {
      return {
        async beforeEnvelope({ envelopeId, mode }) {
          const h = getHub();
          const session = h.get(sessionId);
          const meta = session?.meta();
          const childId = meta?.ompId ? store.resolveId(meta.ompId) : null;
          if (envelopeId) runningEnvelopes.set(sessionId, envelopeId);
          if (!childId || !session || !('setMode' in session)) return { ok: true };
          const link = store.linkOf(childId);
          if (!link || !link.parent) return { ok: true };
          if (heldWorkers.has(childId)) return { ok: false, error: 'worker queue is held until the user picks a mode' };

          // Check mode requested on this envelope (unless user set the worker's mode).
          const profile = harnesses.acp(link.harness);
          const leadPolicy = leadPolicyOfConversation(link.parent);
          const info = session.modeInfo();
          if (mode && !info.userSet && link.modeBy !== 'user') {
            const level = profile?.verifiedModes[mode];
            if (!level) return { ok: false, error: `mode "${mode}" is not verified for ${profile?.name ?? link.harness}` };
            if (!modeWithinPolicy(level, leadPolicy)) return { ok: false, error: `mode "${mode}" exceeds lead policy (${leadPolicy})` };
            const set = await session.setMode(mode, { userSet: false });
            if (!set.ok) return { ok: false, error: `failed to set mode "${mode}": ${set.error}` };
            if (session.modeInfo().currentModeId !== mode) {
              return { ok: false, error: `harness reported mode "${session.modeInfo().currentModeId}" instead of "${mode}"` };
            }
            await store.patchLink(childId, { mode, modeBy: 'lead' });
          } else {
            const ceiling = await enforceWorkerCeiling(childId);
            if (!ceiling.ok) return { ok: false, error: ceiling.error ?? 'exceeds lead policy' };
          }
          return { ok: true };
        },
        onPermission(reqId, params) {
          const h = getHub();
          const session = h.get(sessionId);
          const meta = session?.meta();
          if (!meta?.ompId || !session || !('pendingPermission' in session)) return;
          const childId = store.resolveId(meta.ompId);
          const link = store.linkOf(childId);
          if (!link || !link.parent || (link.role !== 'worker' && link.role !== 'peer')) return;
          const parentId = store.resolveId(link.parent);
          const options = Array.isArray(params?.options) ? params.options : [];
          // Rule 5: request must offer both allow_once and reject_once.
          const hasAllow = options.some((/** @type {any} */ o) => o?.kind === 'allow_once' && typeof o?.optionId === 'string');
          const hasReject = options.some((/** @type {any} */ o) => o?.kind === 'reject_once' && typeof o?.optionId === 'string');
          if (!hasAllow || !hasReject) return;
          // Rule 2: parent policy must allow this kind unasked.
          const parentPolicy = leadPolicyOfConversation(parentId);
          const kind = params?.toolCall?.kind;
          if (!policyAllowsKind(parentPolicy, kind)) return;
          // Rule 3: file requests require all toolCall.locations inside child's cwd after resolving symlinks.
          if (kind === 'read' || kind === 'search' || kind === 'edit') {
            if (!locationsInsideCwd(params?.toolCall?.locations, meta.cwd)) return;
          }

          const token = `${sessionId}:${reqId}`;
          const question = permissionQuestion(params);
          parentHandledPerms.add(token);
          const timeoutMs = settings.all().approvalTimeoutMinutes * 60_000;
          const timer = setTimeout(() => escalatePermission(token, `parent did not answer within ${settings.all().approvalTimeoutMinutes} min`), timeoutMs);
          timer.unref?.();
          pendingPerms.set(token, { token, sessionId, childId, parentId, reqId, question, timer, escalated: false });

          // Rule 4 & 6: forward raw call (kind, rawInput, locations) to parent, waking if asleep.
          void (async () => {
            const parentTarget = await targetOf(parentId);
            if (!parentTarget) return escalatePermission(token, 'parent conversation is unavailable');
            const text = agentPermissionText({
              requestId: token,
              fromTitle: titleOf(childId),
              harness: meta.harness,
              fromId: childId,
              kind: typeof kind === 'string' ? kind : null,
              rawInput: params?.toolCall?.rawInput ?? null,
              locations: params?.toolCall?.locations ?? null,
            });
            try {
              await getDelivery().deliver(parentTarget, text, { from: `agent:${childId}`, raw: true });
            } catch (err) {
              escalatePermission(token, `parent could not be woken: ${err instanceof Error ? err.message : err}`);
            }
          })();
        },
        onModeUpdate(modeId) {
          const h = getHub();
          const meta = h.get(sessionId)?.meta();
          if (!meta?.ompId) return;
          const childId = store.resolveId(meta.ompId);
          const link = store.linkOf(childId);
          if (link && (link.role === 'worker' || link.role === 'peer')) {
            void enforceWorkerCeiling(childId);
          } else {
            // Lead mode changed: re-check all its active workers.
            const policy = leadPolicyOfSession(sessionId);
            for (const child of store.childrenOf(childId)) {
              void enforceWorkerCeiling(child.child);
            }
            void policy;
          }
        },
        onTurnSettled({ envelopeId, stopReason, error }) {
          const activeId = envelopeId ?? runningEnvelopes.get(sessionId) ?? null;
          runningEnvelopes.delete(sessionId);
          if (!activeId) return;
          const transcript = getHub().transcriptOf(sessionId);
          const lastUserIdx = transcript ? transcript.items.findLastIndex((i) => i.kind === 'user' && !i.byAgent) : -1;
          const turnItems = transcript && lastUserIdx >= 0 ? transcript.items.slice(lastUserIdx) : [];
          const sum = turnSummary(turnItems);
          const stopped = stopReason === 'cancelled' || sum.stopped;
          const failed = Boolean(error) || (stopReason !== null && stopReason !== 'end_turn' && stopReason !== 'cancelled') || sum.failed;
          void settleAndRoute(activeId, { answer: sum.answer, stopped, failed, asked: sum.asked, error });
        },
      };
    },
    ompSessionHooks(sessionId) {
      return {
        onEnvelopeStarted({ envelopeId }) {
          runningEnvelopes.set(sessionId, envelopeId);
        },
        onEnvelopeEnded({ envelopeId, stopped, failed }) {
          runningEnvelopes.delete(sessionId);
          const transcript = getHub().transcriptOf(sessionId);
          const lastUserIdx = transcript ? transcript.items.findLastIndex((i) => i.kind === 'user' && !i.byAgent) : -1;
          const turnItems = transcript && lastUserIdx >= 0 ? transcript.items.slice(lastUserIdx) : [];
          const sum = turnSummary(turnItems);
          void settleAndRoute(envelopeId, { answer: sum.answer, stopped: stopped || sum.stopped, failed: failed || sum.failed, asked: sum.asked });
        },
        onSuperseded({ envelopeId }) {
          runningEnvelopes.delete(sessionId);
          void settleCancelled(envelopeId, 'superseded', 'user took over the conversation');
        },
      };
    },
    holdSignal(sessionId, event) {
      if (event.kind === 'acp' && event.dir === 'in' && event.message.method === 'session/request_permission') {
        const token = `${sessionId}:${String(event.message.id)}`;
        return parentHandledPerms.has(token);
      }
      return false;
    },
    onBeforeTurnEnd(sessionId, transcript, turn) {
      const meta = transcript.meta;
      const ompId = meta?.ompId ? store.resolveId(meta.ompId) : null;
      // 1. Check if a lead's folded turn ended with `cockpit: show` so we record the strip event and unfold.
      const hasFolded = turn.some((i) => i.kind === 'user' && !i.byAgent && readFoldedAnswer(i.text) !== null);
      if (hasFolded) {
        const answer = runAnswer(turn);
        if (answer && hasCockpitShow(answer)) {
          if (ompId) recordCockpitEvent(ompId, { event: 'show', line: 'cockpit: show' });
          owedShow.delete(sessionId);
          return { quietOverride: false };
        }
      }
      if (owedShow.has(sessionId)) {
        owedShow.delete(sessionId);
        return { quietOverride: false };
      }

      // 2. For a worker turn driven by an agent envelope, honour its `you=quiet` disposition synchronously.
      const envId = runningEnvelopes.get(sessionId);
      if (!envId || !meta) return;
      const env = store.envelope(envId);
      if (!env) return;
      const sum = turnSummary(turn);
      const isPeer = store.resolveId(env.replyTo) !== store.resolveId(env.coordinator);
      const hitCap = isPeer && env.hops >= settings.all().agentHopCap;
      if (sum.failed || sum.stopped || sum.asked || hitCap) return { quietOverride: false };
      if (!workerTaughtDisposition(meta.harness)) return { quietOverride: false };
      const parsed = parseDisposition(sum.answer);
      if (parsed?.you === 'quiet') return { quietOverride: true };
      return { quietOverride: false };
    },
    onPolicyChanged(sessionId) {
      const meta = getHub().get(sessionId)?.meta();
      if (!meta?.ompId) return;
      const parentId = store.resolveId(meta.ompId);
      for (const child of store.childrenOf(parentId)) void enforceWorkerCeiling(child.child);
    },
  };

  /** Attach hub subscription for session lifecycle (parent exit escalation, link metadata sync, ACP model caching). */
  function attachHub() {
    const h = getHub();
    h.subscribe((event) => {
      if (event.kind === 'frame' && event.frame.type === 'response' && event.frame.command === 'get_available_models' && event.frame.success) {
        const list = event.frame.data?.models;
        if (Array.isArray(list)) {
          knownOmpModels = list.map((/** @type {any} */ m) => ({
            provider: String(m?.provider ?? ''),
            id: String(m?.id ?? ''),
            name: String(m?.name || m?.id || '?'),
          }));
        }
      }
      if (event.kind === 'acp' && event.dir === 'out' && event.message.method === undefined) {
        // Permission answered (by user or agent): clear any pending escalation timer.
        const token = `${event.session}:${String(event.message.id)}`;
        const entry = pendingPerms.get(token);
        if (entry) {
          clearTimeout(entry.timer);
          pendingPerms.delete(token);
          parentHandledPerms.delete(token);
        }
      }
      if (event.kind === 'cockpit' && event.event === 'mode' && event.userSet) {
        const meta = h.get(event.session)?.meta();
        if (meta?.ompId) {
          const id = store.resolveId(meta.ompId);
          if (store.linkOf(id)) {
            heldWorkers.delete(id);
            void store.patchLink(id, { mode: event.modeId, modeBy: 'user' });
          }
        }
      }
      if (event.kind === 'acp' && event.dir === 'in' && event.answers === 'session/prompt' && event.more === true) {
        // Track owed `cockpit: show` when a folded turn drains into another queued prompt.
        const transcript = h.transcriptOf(event.session);
        if (transcript) {
          const lastUser = transcript.items.findLastIndex((i) => i.kind === 'user' && !i.byAgent);
          const turnItems = lastUser >= 0 ? transcript.items.slice(lastUser) : [];
          if (turnItems.some((i) => i.kind === 'user' && !i.byAgent && readFoldedAnswer(i.text) !== null)) {
            const ans = runAnswer(turnItems);
            if (ans && hasCockpitShow(ans)) {
              owedShow.add(event.session);
              const ompId = transcript.meta?.ompId;
              if (ompId) recordCockpitEvent(ompId, { event: 'show', line: 'cockpit: show' });
            }
          }
        }
      }
      if (event.kind !== 'session') return;
      const { meta } = event;
      if (meta.status === 'ready') {
        const session = h.get(meta.id);
        if (session && 'modelInfo' in session && meta.harness !== 'omp') {
          const info = /** @type {import('./acp-session.js').AcpSession} */ (session).modelInfo();
          if (info.availableModels.length) knownAcpModels.set(meta.harness, info.availableModels);
        }
        if (meta.ompId && meta.sessionFile && store.linkOf(meta.ompId)) {
          void store.patchLink(meta.ompId, { sessionFile: meta.sessionFile });
        }
      }
      if (meta.status === 'exited' || meta.status === 'failed') {
        getMcp()?.revokeSession(meta.id);
        const endedOmpId = meta.ompId ? store.resolveId(meta.ompId) : null;
        // Escalate any child permission requests whose parent exited/failed.
        if (endedOmpId) {
          for (const [token, entry] of [...pendingPerms]) {
            if (entry.parentId === endedOmpId) escalatePermission(token, `parent conversation ${meta.status}`);
          }
        }
        // Clear pending perms belonging to this exited child session.
        for (const [token, entry] of [...pendingPerms]) {
          if (entry.sessionId === meta.id) {
            clearTimeout(entry.timer);
            pendingPerms.delete(token);
            parentHandledPerms.delete(token);
          }
        }
        // If this session had an active agent envelope when it exited/failed, settle it failed so coordinator learns.
        const activeEnvId = runningEnvelopes.get(meta.id);
        runningEnvelopes.delete(meta.id);
        if (activeEnvId) {
          void settleAndRoute(activeEnvId, { answer: '', stopped: false, failed: true, asked: false, error: meta.error ?? `session ${meta.status}` });
        }
        owedShow.delete(meta.id);
      }
    });
  }

  /**
   * Called when the user clicks Stop in a conversation's window: cancels queued envelopes from
   * other agents and notifies each sender.
   * @param {string} sessionId
   */
  function userStopped(sessionId) {
    const h = getHub();
    const session = h.get(sessionId);
    if (!session || !('cancelQueued' in session)) return;
    const cancelled = session.cancelQueued((env) => Boolean(env.envelopeId));
    for (const item of cancelled) {
      if (item.envelopeId) void settleCancelled(item.envelopeId, 'cancelled', 'the user stopped the conversation');
    }
    const activeEnvId = runningEnvelopes.get(sessionId);
    if (activeEnvId) {
      runningEnvelopes.delete(sessionId);
      void settleAndRoute(activeEnvId, { answer: '', stopped: true, failed: false, asked: false, reason: 'stopped by user' });
    }
  }

  /**
   * Called at startup after a daemon restart for any interrupted worker turns: notifies each
   * worker's coordinator instead of waking the worker with `RESUME_MESSAGE`.
   * @param {Array<{ sessionFile: string, cwd: string }>} interrupted
   * @returns {Array<{ sessionFile: string, cwd: string }>} non-worker conversations to wake normally
   */
  function filterRestartInterrupted(interrupted) {
    /** @type {Array<{ sessionFile: string, cwd: string }>} */
    const normal = [];
    for (const item of interrupted) {
      const link = store.linkByFile(item.sessionFile);
      if (!link || (link.role !== 'worker' && link.role !== 'peer')) {
        normal.push(item);
        continue;
      }
      // Settle any queued envelopes on this worker as stopped and notify coordinator.
      const queued = store.envelopes().filter((e) => e.state === 'queued' && store.resolveId(e.to) === link.child);
      if (queued.length) {
        for (const env of queued) {
          void settleAndRoute(env.id, { answer: '', stopped: true, failed: false, asked: false, reason: 'Cockpit daemon restarted' });
        }
      } else if (link.parent) {
        const parentId = link.parent;
        void (async () => {
          const coordTarget = await targetOf(parentId);
          if (!coordTarget) return;
          const msg = agentAnswerText({
            fromTitle: link.title ?? link.child,
            harness: link.harness,
            fromId: link.child,
            answer: `Worker "${link.title ?? link.child}" (${link.harness}, ${link.child}) was stopped by a Cockpit daemon restart.`,
            folded: false,
          });
          await getDelivery().deliver(coordTarget, msg, { from: `agent:${link.child}`, raw: true }).catch(() => {});
        })();
      }
    }
    return normal;
  }

  /** Reads bounded plain text of conversation `id` since message index `from`. @param {string} id @param {number} from */
  async function readConversation(id, from) {
    const resolved = store.resolveId(id);
    const live = liveSessionOf(resolved);
    /** @type {Transcript | null} */
    let transcript = live ? getHub().transcriptOf(live.meta.id) : null;
    if (!transcript) {
      const target = await targetOf(resolved);
      if (!target?.sessionFile) return null;
      const text = await Bun.file(target.sessionFile).text().catch(() => null);
      if (text === null) return null;
      const conv = conversationOf(target.sessionFile, text);
      if (!conv) return null;
      transcript = createTranscript();
      if (conv.entries) {
        applyEvent(transcript, { kind: 'acp-history', entries: conv.entries, seq: 0, at: 0, session: '' });
      } else {
        applyEvent(transcript, {
          kind: 'frame',
          frame: { type: 'response', command: 'get_messages', success: true, data: { messages: conv.messages } },
          seq: 0,
          at: 0,
          session: '',
        });
      }
    }
    const entries = transcript.items.flatMap((item) => {
      if (item.kind === 'user' && !item.continues) return [{ role: 'user', text: item.text }];
      if (item.kind === 'assistant') {
        const t = item.blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])).join('\n\n').trim();
        return t ? [{ role: 'assistant', text: t }] : [];
      }
      if (item.kind === 'note' && !item.hidden) return [{ role: 'note', text: item.text }];
      return [];
    });
    const startIdx = Math.max(0, Math.min(from, entries.length));
    let out = '';
    let next = startIdx;
    let truncated = false;
    for (let i = startIdx; i < entries.length; i++) {
      const chunk = `[${i}] ${entries[i].role}:\n${entries[i].text}\n\n`;
      if (out.length + chunk.length > MAX_READ_CHARS) {
        if (!out) {
          out = chunk.slice(0, MAX_READ_CHARS);
          next = i + 1;
        }
        truncated = true;
        break;
      }
      out += chunk;
      next = i + 1;
    }
    return { total: entries.length, from: startIdx, next, truncated, text: out.trimEnd() };
  }

  // ---- Host tool implementation (`agents`) ----

  const TOOL_DESCRIPTION =
    'Start, message, read, list, stop, and answer permission requests for linked worker conversations across harnesses.\n' +
    'For work in your own harness, use your own subagents instead of this tool.\n\n' +
    'Actions:\n' +
    '- start: { action: "start", harness, prompt, cwd?, model?, mode?, title?, role?, group? } -> returns lasting conversation id once started (never waits for turn).\n' +
    '- send: { action: "send", to, message, replyTo?, mode? } -> queues a message and returns envelope id.\n' +
    '- read: { action: "read", id, from? } -> reads bounded text of a linked conversation.\n' +
    '- list: { action: "list" } -> lists your linked conversations, pending permissions, and available harnesses/models/modes.\n' +
    '- stop: { action: "stop", id } -> stops a child turn, cancels your queued envelopes for it, and ends any peer exchange.\n' +
    '- answer: { action: "answer", request, option: "allow" | "deny" } -> answers a forwarded child permission request once.\n\n' +
    'Recipes:\n' +
    '- Delegating: start a worker with harness + prompt + title; do not poll — its answer is delivered back to you automatically.\n' +
    '- Peer exchange: start two workers A and B with the same `group`, then call `send { to: A, message, replyTo: B }`. A and B alternate until the hop cap, then the final answer returns to you.\n' +
    '- Cross-review: start a worker on a different harness with the diff, plan, or PR and what to check, then act on its delivered answer.';

  const TOOL_SPEC = Object.freeze({
    name: 'agents',
    label: 'Agents',
    description: TOOL_DESCRIPTION,
    loadMode: 'essential',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'send', 'read', 'list', 'stop', 'answer'] },
        harness: { type: 'string', description: 'Harness profile id or "omp" (for start)' },
        prompt: { type: 'string', description: 'Initial prompt (for start)' },
        cwd: { type: 'string', description: 'Working directory inside parent cwd or same repo worktree (for start)' },
        model: { type: 'string', description: 'Model id (for omp: "provider/modelId"; for ACP: option value) (for start)' },
        mode: { type: 'string', description: 'Verified ACP mode id within your policy (for start or send)' },
        title: { type: 'string', description: 'Short display title for the worker (for start)' },
        role: { type: 'string', enum: ['worker', 'peer'], description: 'Link role (default "worker") (for start)' },
        group: { type: 'string', description: 'Group id for peer exchanges (for start)' },
        to: { type: 'string', description: 'Target linked conversation id (for send)' },
        message: { type: 'string', description: 'Message text (for send)' },
        replyTo: { type: 'string', description: 'Where the answer routes: defaults to you, or a peer in the same group (for send)' },
        id: { type: 'string', description: 'Linked conversation id (for read or stop)' },
        from: { type: 'number', description: 'Starting message index (for read)' },
        request: { type: 'string', description: 'Permission request token (for answer)' },
        option: { type: 'string', enum: ['allow', 'deny'], description: 'Once-only permission decision (for answer)' },
      },
      required: ['action'],
    },
  });

  /** @param {SessionMeta} callerMeta @param {Record<string, any>} args */
  async function handleStart(callerMeta, args) {
    const callerId = callerMeta.ompId ? store.resolveId(callerMeta.ompId) : null;
    if (!callerId) return { text: 'caller conversation has no id yet', isError: true };
    if (getHub().isWorker(callerMeta.id) || store.linkOf(callerId)?.role === 'worker' || store.linkOf(callerId)?.role === 'peer') {
      return { text: 'workers cannot start other agents (depth limit is 1)', isError: true };
    }
    const harness = typeof args.harness === 'string' ? args.harness.trim() : '';
    const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
    if (!harness) return { text: 'start requires harness', isError: true };
    if (!prompt) return { text: 'start requires a non-empty prompt', isError: true };

    const cfg = settings.all();
    const counts = liveWorkerCounts(callerId);
    if (counts.forParent >= cfg.maxChildrenPerParent) {
      return { text: `limit reached: at most ${cfg.maxChildrenPerParent} live children per parent`, isError: true };
    }
    if (counts.total >= cfg.maxLiveWorkers) {
      return { text: `limit reached: at most ${cfg.maxLiveWorkers} live workers in all`, isError: true };
    }

    const childCwd = typeof args.cwd === 'string' && args.cwd.trim() ? resolve(callerMeta.cwd, args.cwd.trim()) : callerMeta.cwd;
    if (!isAllowedChildCwd(childCwd, callerMeta.cwd)) {
      return { text: `cwd "${childCwd}" must lie inside the parent's directory (${callerMeta.cwd}) or a worktree of the same repository`, isError: true };
    }

    const leadPolicy = leadPolicyOfSession(callerMeta.id);
    const requestedMode = typeof args.mode === 'string' && args.mode.trim() ? args.mode.trim() : null;
    const requestedModel = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : null;
    const role = args.role === 'peer' ? 'peer' : 'worker';
    const group = typeof args.group === 'string' && args.group.trim() ? args.group.trim() : null;
    const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 80) : prompt.split('\n')[0].slice(0, 60);

    if (harness === 'omp') {
      if (requestedMode) return { text: 'omp workers take no mode: their policy is omp’s own as launched', isError: true };
      if (leadPolicy !== 'yolo') {
        return {
          text: `Cannot start an omp worker while the lead's policy (${leadPolicy}) does not allow shell commands unasked. Change the lead's mode in its window's mode menu to allow shell commands first.`,
          isError: true,
        };
      }
      const ompModel = requestedModel ? parseOmpModel(requestedModel) : null;
      if (requestedModel && !ompModel) {
        return { text: `invalid omp model "${requestedModel}": expected "provider/modelId"`, isError: true };
      }
      const meta = getHub().create({ cwd: childCwd, resume: null, fork: null, harness: 'omp', worker: true, model: ompModel });
      let readyMeta;
      try {
        readyMeta = await waitReady(meta.id);
      } catch (err) {
        await getHub().get(meta.id)?.close().catch(() => {});
        return { text: `failed to start omp worker: ${err instanceof Error ? err.message : err}`, isError: true };
      }
      if (readyMeta.status !== 'ready' || !readyMeta.ompId) {
        return { text: `omp worker did not start: ${readyMeta.error ?? readyMeta.status}`, isError: true };
      }
      const session = getHub().get(meta.id);
      if (ompModel && session && 'modelInfo' in session) {
        const info = /** @type {import('./omp-session.js').OmpSession} */ (session).modelInfo();
        const took = info.currentModel && info.currentModel.provider === ompModel.provider && info.currentModel.modelId === ompModel.modelId;
        if (!took || info.setModelError) {
          await session.close().catch(() => {});
          return { text: `model "${requestedModel}" did not take: ${info.setModelError ?? 'omp kept its default model'}`, isError: true };
        }
      }
      const childId = readyMeta.ompId;
      await store.setLink({
        child: childId,
        parent: callerId,
        group,
        role,
        startedBy: 'agent',
        at: now(),
        title,
        harness: 'omp',
        cwd: childCwd,
        sessionFile: readyMeta.sessionFile,
        mode: null,
        modeBy: 'default',
      });
      const envId = `env_${randomBytes(5).toString('hex')}`;
      await store.addEnvelope({
        id: envId,
        to: childId,
        from: callerId,
        replyTo: callerId,
        coordinator: callerId,
        group,
        hops: 0,
        text: prompt,
        mode: null,
        state: 'queued',
        at: now(),
        settledAt: null,
        disposition: null,
        error: null,
      });
      const promptMsg = agentPromptText({ fromTitle: titleOf(callerId), harness: callerMeta.harness, fromId: callerId, message: prompt });
      const sent = await session?.prompt(promptMsg, 'followUp', { from: `agent:${callerId}`, envelopeId: envId, raw: true });
      if (!sent?.ok) {
        await store.updateEnvelope(envId, { state: 'failed', settledAt: now(), error: sent?.error ?? 'prompt refused' });
        return { text: `worker started (${childId}) but refused initial prompt: ${sent?.error ?? 'unknown error'}`, isError: true };
      }
      return { text: JSON.stringify({ id: childId, harness: 'omp', title, envelopeId: envId }), details: { id: childId, harness: 'omp', envelopeId: envId } };
    }

    // ACP profile
    const profile = harnesses.acp(harness);
    if (!profile) return { text: `unknown harness profile "${harness}"`, isError: true };
    if (!profile.installed) return { text: `${profile.name} is not installed`, isError: true };
    const verifiedAsking = askingModeOf(profile.verifiedModes);
    if (requestedMode) {
      const level = profile.verifiedModes[requestedMode];
      if (!level) return { text: `mode "${requestedMode}" is not verified for ${profile.name} and cannot be granted by an agent`, isError: true };
      if (!modeWithinPolicy(level, leadPolicy)) {
        return { text: `mode "${requestedMode}" exceeds the lead's policy (${leadPolicy}); change the lead's mode in its window's mode menu first`, isError: true };
      }
    } else if (!verifiedAsking && leadPolicy !== 'yolo') {
      return {
        text: `${profile.name} has no verified asking mode, so it can only be started while the lead's policy allows shell commands unasked (now: ${leadPolicy}). Change the lead's mode in its window's mode menu first.`,
        isError: true,
      };
    }

    const meta = getHub().create({ cwd: childCwd, resume: null, fork: null, harness: profile.id, worker: true });
    let readyMeta;
    try {
      readyMeta = await waitReady(meta.id);
    } catch (err) {
      await getHub().get(meta.id)?.close().catch(() => {});
      return { text: `failed to start ${profile.name}: ${err instanceof Error ? err.message : err}`, isError: true };
    }
    if (readyMeta.status !== 'ready' || !readyMeta.ompId) {
      return { text: `${profile.name} did not start: ${readyMeta.error ?? readyMeta.status}`, isError: true };
    }
    const session = getHub().get(meta.id);
    if (!session || !('setOption' in session)) {
      return { text: `${profile.name} session unavailable after start`, isError: true };
    }
    if (requestedModel) {
      const setRes = await session.setOption('model', requestedModel);
      const actual = session.modelInfo().currentModel;
      if (!setRes.ok || actual !== requestedModel) {
        await session.close().catch(() => {});
        return { text: `model "${requestedModel}" did not take on ${profile.name}: ${setRes.ok ? `harness kept "${actual}"` : setRes.error}`, isError: true };
      }
    }
    const targetMode = requestedMode ?? verifiedAsking;
    /** @type {'lead' | 'default'} */
    const modeBy = requestedMode ? 'lead' : 'default';
    if (targetMode && session.modeInfo().currentModeId !== targetMode) {
      const modeRes = await session.setMode(targetMode, { userSet: false });
      if (!modeRes.ok || session.modeInfo().currentModeId !== targetMode) {
        await session.close().catch(() => {});
        return { text: `mode "${targetMode}" did not take on ${profile.name}: ${modeRes.ok ? `harness reported "${session.modeInfo().currentModeId}"` : modeRes.error}`, isError: true };
      }
    }
    const childId = readyMeta.ompId;
    await store.setLink({
      child: childId,
      parent: callerId,
      group,
      role,
      startedBy: 'agent',
      at: now(),
      title,
      harness: profile.id,
      cwd: childCwd,
      sessionFile: readyMeta.sessionFile,
      mode: session.modeInfo().currentModeId,
      modeBy,
    });
    const envId = `env_${randomBytes(5).toString('hex')}`;
    await store.addEnvelope({
      id: envId,
      to: childId,
      from: callerId,
      replyTo: callerId,
      coordinator: callerId,
      group,
      hops: 0,
      text: prompt,
      mode: null,
      state: 'queued',
      at: now(),
      settledAt: null,
      disposition: null,
      error: null,
    });
    const promptMsg = agentPromptText({ fromTitle: titleOf(callerId), harness: callerMeta.harness, fromId: callerId, message: prompt });
    const sent = await session.prompt(promptMsg, 'followUp', { from: `agent:${callerId}`, envelopeId: envId, raw: true });
    if (!sent.ok) {
      await store.updateEnvelope(envId, { state: 'failed', settledAt: now(), error: sent.error });
      return { text: `worker started (${childId}) but refused initial prompt: ${sent.error}`, isError: true };
    }
    return { text: JSON.stringify({ id: childId, harness: profile.id, title, envelopeId: envId }), details: { id: childId, harness: profile.id, envelopeId: envId } };
  }

  /** @param {SessionMeta} callerMeta @param {Record<string, any>} args */
  async function handleSend(callerMeta, args) {
    const callerId = callerMeta.ompId ? store.resolveId(callerMeta.ompId) : null;
    if (!callerId) return { text: 'caller conversation has no id yet', isError: true };
    const toRaw = typeof args.to === 'string' ? args.to.trim() : '';
    const message = typeof args.message === 'string' ? args.message.trim() : '';
    if (!toRaw || !message) return { text: 'send requires to and a non-empty message', isError: true };
    const to = store.resolveId(toRaw);
    if (!ownsLink(callerId, to)) return { text: `refused: conversation "${toRaw}" is not one of your linked workers`, isError: true };
    const toLink = store.linkOf(to);
    if (!toLink) return { text: `unknown linked conversation "${toRaw}"`, isError: true };

    const replyTo = typeof args.replyTo === 'string' && args.replyTo.trim() ? store.resolveId(args.replyTo.trim()) : callerId;
    if (replyTo !== callerId) {
      if (!ownsLink(callerId, replyTo)) return { text: `refused: replyTo "${args.replyTo}" is not in your links`, isError: true };
      const replyLink = store.linkOf(replyTo);
      if (!toLink.group || !replyLink?.group || toLink.group !== replyLink.group) {
        return { text: 'peer exchange requires `to` and `replyTo` to be workers in the same group', isError: true };
      }
      if (replyTo === to) return { text: 'replyTo cannot be the same conversation as to', isError: true };
    }

    const requestedMode = typeof args.mode === 'string' && args.mode.trim() ? args.mode.trim() : null;
    let note = '';
    if (requestedMode) {
      if (toLink.harness === 'omp') return { text: 'omp workers take no mode', isError: true };
      const profile = harnesses.acp(toLink.harness);
      if (!profile) return { text: `profile "${toLink.harness}" was removed`, isError: true };
      const level = profile.verifiedModes[requestedMode];
      const leadPolicy = leadPolicyOfSession(callerMeta.id);
      if (!level) return { text: `mode "${requestedMode}" is not verified for ${profile.name}`, isError: true };
      if (!modeWithinPolicy(level, leadPolicy)) return { text: `mode "${requestedMode}" exceeds your policy (${leadPolicy})`, isError: true };
      if (toLink.modeBy === 'user') note = ' (note: the user set this worker’s mode in its window, so their mode stands)';
    }

    const target = await targetOf(to);
    if (!target) return { text: `cannot reach conversation "${to}"`, isError: true };

    const envId = `env_${randomBytes(5).toString('hex')}`;
    const env = {
      id: envId,
      to,
      from: callerId,
      replyTo,
      coordinator: callerId,
      group: toLink.group,
      hops: replyTo === callerId ? 0 : 1,
      text: message,
      mode: toLink.modeBy === 'user' ? null : requestedMode,
      state: /** @type {const} */ ('queued'),
      at: now(),
      settledAt: null,
      disposition: null,
      error: null,
    };
    // Persist before returning.
    await store.addEnvelope(env);
    const promptMsg = agentPromptText({ fromTitle: titleOf(callerId), harness: callerMeta.harness, fromId: callerId, message });
    try {
      await getDelivery().deliver(target, promptMsg, { from: `agent:${callerId}`, envelopeId: envId, raw: true, mode: env.mode });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await store.updateEnvelope(envId, { state: 'failed', settledAt: now(), error: reason });
      return { text: `delivery to ${to} failed: ${reason}`, isError: true };
    }
    return { text: `Queued envelope ${envId} for ${to}${note}`, details: { envelopeId: envId, to, replyTo } };
  }

  /** @param {SessionMeta} callerMeta @param {Record<string, any>} args */
  async function handleRead(callerMeta, args) {
    const callerId = callerMeta.ompId ? store.resolveId(callerMeta.ompId) : null;
    if (!callerId) return { text: 'caller conversation has no id yet', isError: true };
    const idRaw = typeof args.id === 'string' ? args.id.trim() : '';
    if (!idRaw) return { text: 'read requires id', isError: true };
    const id = store.resolveId(idRaw);
    if (!ownsLink(callerId, id)) return { text: `refused: conversation "${idRaw}" is not one of your linked workers`, isError: true };
    const from = typeof args.from === 'number' && Number.isFinite(args.from) ? Math.max(0, Math.floor(args.from)) : 0;
    const res = await readConversation(id, from);
    if (!res) return { text: `conversation "${id}" could not be read`, isError: true };
    return {
      text: res.text || '(no messages yet)',
      details: { id, from: res.from, next: res.next, total: res.total, truncated: res.truncated },
    };
  }

  /** @param {SessionMeta} callerMeta */
  async function handleList(callerMeta) {
    const callerId = callerMeta.ompId ? store.resolveId(callerMeta.ompId) : null;
    if (!callerId) return { text: 'caller conversation has no id yet', isError: true };
    const h = getHub();
    const act = h.activity();
    const links = store
      .childrenOf(callerId)
      .filter((link) => link.role === 'worker' || link.role === 'peer')
      .map((link) => {
      const live = liveSessionOf(link.child);
      const a = live ? act[live.meta.id] : null;
      const pending = [...pendingPerms.values()].filter((p) => p.childId === link.child && p.parentId === callerId).map((p) => ({
        request: p.token,
        question: p.question,
      }));
      return {
        id: link.child,
        title: link.title,
        harness: link.harness,
        role: link.role,
        group: link.group,
        cwd: link.cwd,
        mode: live?.session && 'modeInfo' in live.session ? live.session.modeInfo().currentModeId : link.mode,
        modeBy: link.modeBy,
        state: live ? (a?.working ? 'working' : a?.asking ? 'asking' : 'idle') : 'asleep',
        held: heldWorkers.has(link.child),
        pendingPermissions: pending,
      };
    });
    const profiles = harnesses
      .list()
      .filter((p) => p.installed)
      .map((p) => {
        const acp = p.kind === 'acp' ? harnesses.acp(p.id) : null;
        return {
          id: p.id,
          name: p.name,
          kind: p.kind,
          models: knownAcpModels.get(p.id) ?? [],
          verifiedModes: acp ? acp.verifiedModes : {},
        };
      });
    return {
      text: JSON.stringify({ leadPolicy: leadPolicyOfSession(callerMeta.id), links, profiles }, null, 2),
      details: { links, profiles },
    };
  }

  /** @param {SessionMeta} callerMeta @param {Record<string, any>} args */
  async function handleStop(callerMeta, args) {
    const callerId = callerMeta.ompId ? store.resolveId(callerMeta.ompId) : null;
    if (!callerId) return { text: 'caller conversation has no id yet', isError: true };
    const idRaw = typeof args.id === 'string' ? args.id.trim() : '';
    if (!idRaw) return { text: 'stop requires id', isError: true };
    const id = store.resolveId(idRaw);
    if (!ownsLink(callerId, id)) return { text: `refused: conversation "${idRaw}" is not one of your linked workers`, isError: true };
    const live = liveSessionOf(id);
    // Cancel queued envelopes from this caller (and any peer-exchange envelopes in this worker's group).
    const link = store.linkOf(id);
    if (live?.session && 'cancelQueued' in live.session) {
      const removed = live.session.cancelQueued((env) => Boolean(env.envelopeId));
      for (const item of removed) {
        if (item.envelopeId) await store.updateEnvelope(item.envelopeId, { state: 'cancelled', settledAt: now(), error: 'stopped by lead' });
      }
    }
    for (const env of store.envelopes()) {
      if (env.state !== 'queued') continue;
      if (store.resolveId(env.to) === id || (link?.group && env.group === link.group)) {
        await store.updateEnvelope(env.id, { state: 'cancelled', settledAt: now(), error: 'stopped by lead' });
      }
    }
    let stopped = false;
    if (live?.session) {
      const activeEnvId = runningEnvelopes.get(live.meta.id);
      if (activeEnvId) runningEnvelopes.delete(live.meta.id);
      const res = await live.session.stop().catch(() => ({ stopped: false, restored: [] }));
      stopped = res.stopped;
    }
    return { text: stopped ? `Stopped ${id} and cancelled queued envelopes.` : `Cancelled queued envelopes for ${id} (not currently running).` };
  }

  /** @param {SessionMeta} callerMeta @param {Record<string, any>} args */
  async function handleAnswer(callerMeta, args) {
    const callerId = callerMeta.ompId ? store.resolveId(callerMeta.ompId) : null;
    if (!callerId) return { text: 'caller conversation has no id yet', isError: true };
    const token = typeof args.request === 'string' ? args.request.trim() : '';
    const option = args.option === 'allow' || args.option === 'deny' ? args.option : null;
    if (!token || !option) return { text: 'answer requires request and option ("allow" or "deny")', isError: true };
    const entry = pendingPerms.get(token);
    if (!entry) return { text: `permission request "${token}" is not pending (already answered, escalated, or unknown)`, isError: true };
    if (entry.parentId !== callerId) return { text: `refused: permission request "${token}" does not belong to your child`, isError: true };
    const session = getHub().get(entry.sessionId);
    if (!session || !('answerPermission' in session)) return { text: 'child session is no longer running', isError: true };
    const req = session.pendingPermission(entry.reqId);
    if (!req) return { text: 'permission request was already answered', isError: true };
    // Re-check lead policy before taking the answer (rule 2).
    const policy = leadPolicyOfSession(callerMeta.id);
    if (!policyAllowsKind(policy, req.params?.toolCall?.kind)) {
      escalatePermission(token, `lead policy (${policy}) no longer allows ${String(req.params?.toolCall?.kind ?? 'this request')}`);
      return { text: `refused: your current policy (${policy}) no longer allows answering this request; escalated to the user`, isError: true };
    }
    const kind = option === 'allow' ? 'allow_once' : 'reject_once';
    const res = session.answerPermission(entry.reqId, kind, { agentId: callerId, agentTitle: titleOf(callerId) });
    clearTimeout(entry.timer);
    pendingPerms.delete(token);
    parentHandledPerms.delete(token);
    if (!res.ok) return { text: res.error ?? 'could not answer permission request', isError: true };
    return { text: `Answered permission request ${token} with ${option} (${res.option}).` };
  }

  /** Host tool provider given to user-started omp sessions while Config's *Agents* switch is on. @type {HostTools} */
  const hostTools = {
    tools: [TOOL_SPEC],
    async call(meta, _name, args) {
      if (!settings.all().agents) return { text: 'Agents is turned off in Config', isError: true };
      const action = typeof args.action === 'string' ? args.action : '';
      switch (action) {
        case 'start':
          return handleStart(meta, args);
        case 'send':
          return handleSend(meta, args);
        case 'read':
          return handleRead(meta, args);
        case 'list':
          return handleList(meta);
        case 'stop':
          return handleStop(meta, args);
        case 'answer':
          return handleAnswer(meta, args);
        default:
          return { text: `unknown action "${action}": expected start, send, read, list, stop, or answer`, isError: true };
      }
    },
  };

  return {
    store,
    hubHooks,
    hostTools,
    attachHub,
    userStopped,
    filterRestartInterrupted,
    mcpInstructions,
    modelsCatalog,
    /** Exposes pending parent-delegated permission count for diagnostics/tests. */
    pendingPermissions: () => [...pendingPerms.values()].map(({ token, childId, parentId, question }) => ({ token, childId, parentId, question })),
    /** Exposes whether a worker is currently held for ceiling enforcement. @param {string} id */
    isHeld: (id) => heldWorkers.has(store.resolveId(id)),
    /** Clears all approval timers on daemon shutdown. */
    stop() {
      offSettings();
      for (const entry of pendingPerms.values()) clearTimeout(entry.timer);
      pendingPerms.clear();
      parentHandledPerms.clear();
    },
  };
}

/** @typedef {ReturnType<typeof createAgents>} Agents */
