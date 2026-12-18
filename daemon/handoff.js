/** Handoff (*Continue in…*) and parallel fan-out (*Compare in…*) across harnesses. */
import { randomBytes } from 'node:crypto';
import { deferredHandoffMessage, handoffContextText } from '../src/agents/protocol.js';
import { applyEvent, conversationName, createTranscript, seedConversation } from '../src/omp/transcript.js';
import { conversationOf } from './conversation.js';
import { Refused } from './refused.js';
/** @import { AgentsStore } from './agents-store.js' */
/** @import { Harnesses } from './harnesses.js' */
/** @import { Hub } from './hub.js' */
/** @import { RecapsStore } from './recaps.js' */
/** @import { ModelPick } from './settings.js' */
/** @import { SessionMeta } from './wire.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

const START_TIMEOUT_MS = 60_000;
const MAX_EXCHANGES = 6;
const MAX_EXCHANGE_CHARS = 8_000;
const MAX_COMPARE_TARGETS = 8;

/** Parses an omp model string (`provider/modelId`). @param {unknown} raw @returns {ModelPick | null} */
function parseOmpModel(raw) {
  if (raw && typeof raw === 'object' && typeof /** @type {any} */ (raw).provider === 'string' && typeof /** @type {any} */ (raw).modelId === 'string') {
    return { provider: /** @type {any} */ (raw).provider, modelId: /** @type {any} */ (raw).modelId };
  }
  if (typeof raw !== 'string') return null;
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1) return null;
  return { provider: raw.slice(0, slash), modelId: raw.slice(slash + 1) };
}

/** Extracts all completed exchanges from `transcript`. @param {Transcript} transcript */
export function allExchanges(transcript) {
  /** @type {Array<{ role: 'user' | 'assistant', text: string }>} */
  const all = [];
  for (const item of transcript.items) {
    if (item.kind === 'user' && !item.continues && item.text.trim()) {
      all.push({ role: 'user', text: item.text.trim() });
    } else if (item.kind === 'assistant' && item.ended) {
      const text = item.blocks
        .flatMap((b) => (b.kind === 'text' ? [b.text] : []))
        .join('\n\n')
        .trim();
      if (text) all.push({ role: 'assistant', text });
    }
  }
  return all;
}

/** Bounds an exchange list to the latest `MAX_EXCHANGES` items and `MAX_EXCHANGE_CHARS` characters. @param {ReadonlyArray<{ role: 'user' | 'assistant', text: string }>} list */
function boundExchanges(list) {
  const tail = list.slice(-MAX_EXCHANGES);
  /** @type {Array<{ role: 'user' | 'assistant', text: string }>} */
  const bounded = [];
  let chars = 0;
  for (let i = tail.length - 1; i >= 0; i--) {
    const entry = tail[i];
    if (chars + entry.text.length > MAX_EXCHANGE_CHARS) {
      if (!bounded.length) bounded.unshift({ role: entry.role, text: entry.text.slice(-MAX_EXCHANGE_CHARS) });
      break;
    }
    bounded.unshift(entry);
    chars += entry.text.length;
  }
  return bounded;
}

/** Extracts the last bounded completed exchanges from `transcript`. @param {Transcript} transcript */
export function recentExchanges(transcript) {
  return boundExchanges(allExchanges(transcript));
}

/**
 * Creates the handoff & compare coordinator.
 * @param {{ hub: Hub, store: AgentsStore, harnesses: Harnesses, recaps: RecapsStore, now?: () => number }} deps
 */
export function createHandoff({ hub, store, harnesses, recaps, now = Date.now }) {
  /** Waits for a newly created session to reach `ready` or end. @param {string} sessionId @returns {Promise<SessionMeta>} */
  function waitReady(sessionId) {
    return new Promise((resolveReady, rejectReady) => {
      let off = () => {};
      const timer = setTimeout(() => {
        off();
        rejectReady(new Error('timed out waiting for session to start'));
      }, START_TIMEOUT_MS);
      const check = () => {
        const meta = hub.get(sessionId)?.meta();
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
      off = hub.subscribe((event) => {
        if (event.session === sessionId && event.kind === 'session') check();
      });
      check();
    });
  }

  /** Starts or wakes one user-owned session on `harness`, confirming `model` took before returning. @param {{ cwd: string, harness: string, model?: string | ModelPick | null, resume?: string | null }} opts */
  async function startUserSession({ cwd, harness, model = null, resume = null }) {
    const listed = harnesses.list().find((h) => h.id === harness);
    if (!listed) throw new Refused(400, `unknown harness: ${harness}`);
    if (!listed.installed) throw new Refused(400, `${listed.name} is not installed`);
    const ompModel = harness === 'omp' && model ? parseOmpModel(model) : null;
    if (harness === 'omp' && model && !ompModel) throw new Refused(400, 'omp model must be "provider/modelId"');
    const created = resume ? hub.wake({ cwd, resume }).session : hub.create({ cwd, resume: null, fork: null, harness, worker: false, model: ompModel });
    const readyMeta = created.status === 'ready' ? created : await waitReady(created.id);
    if (readyMeta.status !== 'ready') throw new Refused(502, readyMeta.error ?? `${listed.name} failed to start`);
    const session = hub.get(created.id);
    if (!session) throw new Refused(500, 'session closed before ready');
    if (harness === 'omp' && ompModel && resume && 'command' in session) {
      const res = await session.command({ type: 'set_model', provider: ompModel.provider, modelId: ompModel.modelId }).response;
      if (!res.success) {
        throw new Refused(400, res.error ?? `omp did not switch to model "${ompModel.provider}/${ompModel.modelId}"`);
      }
    } else if (harness !== 'omp' && typeof model === 'string' && model.trim() && 'setOption' in session) {
      const opt = await session.setOption('model', model.trim());
      if (!opt.ok || session.modelInfo().currentModel !== model.trim()) {
        if (!resume) await session.close().catch(() => {});
        throw new Refused(400, opt.ok ? `${listed.name} did not switch to model "${model}"` : opt.error);
      }
    }
    return { meta: session.meta(), session };
  }

  /** Reads source conversation metadata + all completed exchanges from live session or journal file. @param {{ session?: string | null, file?: string | null, id?: string | null }} src */
  async function readSource({ session = null, file = null, id: givenId = null }) {
    let liveId = session;
    if (!liveId && givenId) {
      const r = store.resolveId(givenId);
      const found = hub.list().find((m) => (m.status === 'starting' || m.status === 'ready') && m.ompId && store.resolveId(m.ompId) === r);
      if (found) liveId = found.id;
    }
    let transcript = liveId ? hub.transcriptOf(liveId) : null;
    const meta = liveId ? hub.get(liveId)?.meta() ?? null : null;
    let id = meta?.ompId ?? givenId ?? null;
    let harness = meta?.harness ?? null;
    let title = transcript ? conversationName(transcript) : null;
    let cwd = meta?.cwd ?? null;
    const journalFile = meta?.sessionFile ?? file ?? null;
    if (!transcript && journalFile) {
      const raw = await Bun.file(journalFile).text().catch(() => null);
      if (raw !== null) {
        const conv = conversationOf(journalFile, raw);
        if (conv) {
          id ??= conv.id;
          harness ??= conv.harness ?? 'omp';
          title ??= conv.title;
          cwd ??= conv.cwd;
          transcript = createTranscript();
          if (conv.entries) applyEvent(transcript, { kind: 'acp-history', entries: conv.entries, seq: 0, at: 0, session: '' });
          else seedConversation(transcript, conv);
          title ??= conversationName(transcript);
        }
      }
    }
    const resolvedId = id ? store.resolveId(id) : null;
    const r = resolvedId ? recaps.all()[resolvedId]?.recap : null;
    const recap = r ? `Goal: ${r.goal}\nApproach: ${r.approach}\nNow: ${r.now}` : null;
    const all = transcript ? allExchanges(transcript) : [];
    return {
      id: resolvedId,
      harness: harness ?? (journalFile ? hub.harnessOf(journalFile) : 'omp'),
      title: title ?? 'Untitled conversation',
      cwd,
      journalFile,
      recap,
      allExchanges: all,
      exchanges: boundExchanges(all),
    };
  }

  return {
    readSource,
    /**
     * *Continue in…*: starts a new user-owned conversation on `harness`, links it as provenance-only
     * `role: 'handoff'`, and delivers a labelled summary of the source conversation. Source untouched.
     * @param {{ fromSession?: string | null, fromFile?: string | null, cwd: string, harness: string, model?: string | ModelPick | null }} opts
     */
    async handoff({ fromSession = null, fromFile = null, cwd, harness, model = null }) {
      const source = await readSource({ session: fromSession, file: fromFile });
      const { meta, session } = await startUserSession({ cwd: cwd || source.cwd || process.cwd(), harness, model });
      if (meta.ompId) {
        await store.setLink({
          child: meta.ompId,
          parent: source.id,
          group: null,
          role: 'handoff',
          startedBy: 'user',
          at: now(),
          title: source.title,
          harness,
          cwd: meta.cwd,
          sessionFile: meta.sessionFile,
          mode: null,
          modeBy: 'default',
        });
      }
      const prompt = handoffContextText({
        fromTitle: source.title,
        harness: source.harness,
        recap: source.recap,
        journalFile: source.journalFile,
        exchanges: source.exchanges,
      });
      const sent = await session.prompt(prompt, null, { raw: true });
      if (!sent.ok) throw new Refused(500, sent.error);
      return { session: session.meta() };
    },

    /**
     * *Compare in…*: starts N user-owned conversations across `targets`, links them with a shared
     * `group` (`role: 'compare'`, provenance only), and sends `prompt` to each.
     * @param {{ cwd: string, prompt: string, parent?: string | null, targets: ReadonlyArray<{ harness: string, model?: string | ModelPick | null }> }} opts
     */
    async compare({ cwd, prompt, parent = null, targets }) {
      const text = prompt.trim();
      if (!text) throw new Refused(400, 'prompt is required');
      if (!Array.isArray(targets) || targets.length === 0 || targets.length > MAX_COMPARE_TARGETS) {
        throw new Refused(400, `expected between 1 and ${MAX_COMPARE_TARGETS} targets`);
      }
      const group = `cmp_${randomBytes(5).toString('hex')}`;
      const resolvedParent = parent ? store.resolveId(parent) : null;
      const settled = await Promise.allSettled(targets.map((t) => startUserSession({ cwd, harness: t.harness, model: t.model ?? null })));
      const failed = settled.find((r) => r.status === 'rejected');
      if (failed && failed.status === 'rejected') {
        await Promise.all(settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value.session.close().catch(() => {})] : [])));
        throw failed.reason;
      }
      const started = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      /** @type {SessionMeta[]} */
      const sessions = [];
      for (const { meta, session } of started) {
        if (meta.ompId) {
          await store.setLink({
            child: meta.ompId,
            parent: resolvedParent,
            group,
            role: 'compare',
            startedBy: 'user',
            at: now(),
            title: null,
            harness: meta.harness,
            cwd: meta.cwd,
            sessionFile: meta.sessionFile,
            mode: null,
            modeBy: 'default',
          });
        }
        const sent = await session.prompt(text);
        if (!sent.ok) throw new Refused(500, sent.error);
        sessions.push(session.meta());
      }
      return { group, sessions };
    },

    /**
     * Model-menu cross-harness switch: reuses any paired conversation for `harness` (never creating
     * a 3rd journal on back-and-forth switches), confirms the requested `model` took, and records a
     * deferred handoff so context rides on the user's next message rather than prompting immediately.
     * @param {{ fromSession?: string | null, fromFile?: string | null, cwd: string, harness: string, model?: string | ModelPick | null }} opts
     */
    async switchHarness({ fromSession = null, fromFile = null, cwd, harness, model = null }) {
      const source = await readSource({ session: fromSession, file: fromFile });
      const existing = source.id ? store.findPair(source.id, harness) : null;
      // Check whether the existing paired journal is still alive or on disk (not archived/deleted).
      const liveExisting = existing
        ? hub.list().find((m) => (m.status === 'starting' || m.status === 'ready') && m.ompId && store.resolveId(m.ompId) === existing.id)
        : null;
      const resumeFile =
        liveExisting?.sessionFile ??
        (existing?.file && (await Bun.file(existing.file).exists()) ? existing.file : null);

      /** @type {SessionMeta} */
      let meta;
      if (liveExisting) {
        const s = hub.get(liveExisting.id);
        if (!s) throw new Refused(500, 'paired session closed');
        if (harness === 'omp' && model) {
          const ompModel = parseOmpModel(model);
          if (!ompModel) throw new Refused(400, 'omp model must be "provider/modelId"');
          if ('command' in s) {
            const res = await s.command({ type: 'set_model', provider: ompModel.provider, modelId: ompModel.modelId }).response;
            if (!res.success) throw new Refused(400, res.error ?? `omp did not switch to model "${ompModel.provider}/${ompModel.modelId}"`);
          }
        } else if (harness !== 'omp' && typeof model === 'string' && model.trim() && 'setOption' in s) {
          const opt = await s.setOption('model', model.trim());
          if (!opt.ok || s.modelInfo().currentModel !== model.trim()) {
            throw new Refused(400, opt.ok ? `${harness} did not switch to model "${model}"` : opt.error);
          }
        }
        meta = s.meta();
      } else {
        meta = (await startUserSession({ cwd: cwd || source.cwd || process.cwd(), harness, model, resume: resumeFile })).meta;
      }

      if (meta.ompId && source.id && meta.ompId !== source.id) {
        if (!store.linkOf(meta.ompId)) {
          await store.setLink({
            child: meta.ompId,
            parent: source.id,
            group: null,
            role: 'handoff',
            startedBy: 'user',
            at: now(),
            title: source.title,
            harness,
            cwd: meta.cwd,
            sessionFile: meta.sessionFile,
            mode: null,
            modeBy: 'default',
          });
        }
        await store.setPairPending({
          fromId: source.id,
          fromHarness: source.harness,
          fromFile: source.journalFile,
          toId: meta.ompId,
          toHarness: harness,
          toFile: meta.sessionFile,
        });
      }
      return { session: meta, reused: Boolean(liveExisting || resumeFile) };
    },

    /**
     * Called right before delivering a user message to `meta`: if `meta.ompId` has a pending
     * deferred context transfer from its paired harness and the partner has completed exchanges
     * past the cursor, prepends the labelled context block and advances the cursor.
     * @param {SessionMeta} meta @param {string} message
     */
    async applyDeferredContext(meta, message) {
      if (!meta.ompId) return message;
      const pending = store.getPendingTransfer(meta.ompId);
      if (!pending) return message;
      const source = await readSource({ id: pending.fromId, file: pending.fromFile });
      const total = source.allExchanges.length;
      if (total <= pending.cursor) {
        await store.markTransferred(meta.ompId, pending.fromId, total);
        return message;
      }
      const delta = boundExchanges(source.allExchanges.slice(pending.cursor));
      await store.markTransferred(meta.ompId, pending.fromId, total);
      return deferredHandoffMessage({
        fromTitle: source.title,
        harness: source.harness,
        recap: source.recap,
        journalFile: source.journalFile,
        exchanges: delta,
        message,
      });
    },
  };
}

/** @typedef {ReturnType<typeof createHandoff>} Handoff */
