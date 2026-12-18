/**
 * Persisted link registry and envelope log (`<state>/agents.json`): which conversations are
 * linked (workers, peers, handoffs, compares), persisted agent envelopes so routed answers survive
 * restarts, rewind id aliases so `start`'s id lasts across rewinds, and omp-worker `cockpit`
 * events so sleeping omp workers read like ACP ones.
 *
 * Ships whether Config's *Agents* switch is on or off (slice 3 handoff and compare use it).
 */
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
/** @import { CockpitEntry } from './wire.js' */

const VERSION = 1;
const MAX_SETTLED_ENVELOPES = 500;

/** @typedef {'worker' | 'peer' | 'handoff' | 'compare'} AgentRole */
/** @typedef {'agent' | 'user'} LinkStarter */
/** @typedef {'lead' | 'user' | 'default'} ModeSetter */
/** @typedef {'queued' | 'sent' | 'failed' | 'cancelled' | 'superseded'} EnvelopeState */

/**
 * One linked conversation. `parent` is null for peerless top-level groups (slice 3 compare).
 * @typedef {{
 *   child: string,
 *   parent: string | null,
 *   group: string | null,
 *   role: AgentRole,
 *   startedBy: LinkStarter,
 *   at: number,
 *   title: string | null,
 *   harness: string,
 *   cwd: string,
 *   sessionFile: string | null,
 *   mode: string | null,
 *   modeBy: ModeSetter,
 * }} AgentLink
 */

/**
 * One persisted agent-to-agent envelope.
 * @typedef {{
 *   id: string,
 *   to: string,
 *   from: string,
 *   replyTo: string,
 *   coordinator: string,
 *   group: string | null,
 *   hops: number,
 *   text: string,
 *   mode: string | null,
 *   state: EnvelopeState,
 *   at: number,
 *   settledAt: number | null,
 *   disposition: { you: 'notify' | 'quiet', lead: 'shown' | 'folded', line: string | null } | null,
 *   error: string | null,
 * }} AgentEnvelope
 */

/**
 * Wire view of linked conversations: `links` by current conversation id, `aliases` mapping
 * pre-rewind ids to current ids, and `events` holding omp `cockpit` events by conversation id.
 * @typedef {{
 *   links: Readonly<Record<string, AgentLink>>,
 *   aliases: Readonly<Record<string, string>>,
 *   events: Readonly<Record<string, CockpitEntry[]>>,
 * }} AgentsView
 */

/**
 * One paired cross-harness conversation group (from model-menu switching), tracking deferred
 * context transfer cursors so switching back and forth reuses existing journals without re-sending
 * already-transferred turns.
 * @typedef {{
 *   members: Record<string, { id: string, file: string | null }>,
 *   pending: { from: string, to: string } | null,
 *   cursor: Record<string, number>,
 * }} HarnessPair
 */

/**
 * Full persisted snapshot in `<state>/agents.json`.
 * @typedef {{
 *   links: Record<string, AgentLink>,
 *   aliases: Record<string, string>,
 *   envelopes: AgentEnvelope[],
 *   events: Record<string, CockpitEntry[]>,
 *   pairs: HarnessPair[],
 * }} AgentsData
 */

const ROLES = new Set(['worker', 'peer', 'handoff', 'compare']);
const STARTERS = new Set(['agent', 'user']);
const MODE_SETTERS = new Set(['lead', 'user', 'default']);
const STATES = new Set(['queued', 'sent', 'failed', 'cancelled', 'superseded']);

/** @param {any} link */
const isLink = (link) =>
  link !== null &&
  typeof link === 'object' &&
  typeof link.child === 'string' &&
  OMP_ID.test(link.child) &&
  (link.parent === null || (typeof link.parent === 'string' && OMP_ID.test(link.parent))) &&
  (link.group === null || typeof link.group === 'string') &&
  ROLES.has(link.role) &&
  STARTERS.has(link.startedBy) &&
  typeof link.at === 'number' &&
  (link.title === null || typeof link.title === 'string') &&
  typeof link.harness === 'string' &&
  link.harness.length > 0 &&
  typeof link.cwd === 'string' &&
  (link.sessionFile === null || typeof link.sessionFile === 'string') &&
  (link.mode === null || typeof link.mode === 'string') &&
  MODE_SETTERS.has(link.modeBy);

/** @param {any} env */
const isEnvelope = (env) =>
  env !== null &&
  typeof env === 'object' &&
  typeof env.id === 'string' &&
  typeof env.to === 'string' &&
  typeof env.from === 'string' &&
  typeof env.replyTo === 'string' &&
  typeof env.coordinator === 'string' &&
  (env.group === null || typeof env.group === 'string') &&
  typeof env.hops === 'number' &&
  typeof env.text === 'string' &&
  (env.mode === null || typeof env.mode === 'string') &&
  STATES.has(env.state) &&
  typeof env.at === 'number' &&
  (env.settledAt === null || typeof env.settledAt === 'number') &&
  (env.error === null || typeof env.error === 'string');

/** @param {any} pair */
const isPair = (pair) =>
  pair !== null &&
  typeof pair === 'object' &&
  pair.members &&
  typeof pair.members === 'object' &&
  !Array.isArray(pair.members) &&
  Object.values(pair.members).every((/** @type {any} */ m) => m && typeof m === 'object' && typeof m.id === 'string' && OMP_ID.test(m.id) && (m.file === null || typeof m.file === 'string')) &&
  (pair.pending === null || (pair.pending && typeof pair.pending.from === 'string' && typeof pair.pending.to === 'string')) &&
  pair.cursor &&
  typeof pair.cursor === 'object' &&
  !Array.isArray(pair.cursor);

/** @param {any} data parsed untrusted JSON @returns {data is ({ version: 1 } & Omit<AgentsData, 'pairs'> & { pairs?: HarnessPair[] })} */
export function isAgentsFile(data) {
  if (data?.version !== VERSION) return false;
  if (!data.links || typeof data.links !== 'object' || Array.isArray(data.links)) return false;
  if (!Object.entries(data.links).every(([id, link]) => OMP_ID.test(id) && isLink(link))) return false;
  if (!data.aliases || typeof data.aliases !== 'object' || Array.isArray(data.aliases)) return false;
  if (!Object.entries(data.aliases).every(([k, v]) => OMP_ID.test(k) && typeof v === 'string' && OMP_ID.test(v))) return false;
  if (!Array.isArray(data.envelopes) || !data.envelopes.every(isEnvelope)) return false;
  if (!data.events || typeof data.events !== 'object' || Array.isArray(data.events)) return false;
  if (!Object.entries(data.events).every(([id, list]) => OMP_ID.test(id) && Array.isArray(list))) return false;
  if (data.pairs !== undefined && (!Array.isArray(data.pairs) || !data.pairs.every(isPair))) return false;
  return true;
}

/** Keeps all queued/in-flight envelopes and at most `MAX_SETTLED_ENVELOPES` settled ones. @param {AgentEnvelope[]} envelopes */
function trimEnvelopes(envelopes) {
  const settled = envelopes.filter((e) => e.state !== 'queued');
  if (settled.length <= MAX_SETTLED_ENVELOPES) return envelopes;
  const drop = new Set(settled.slice(0, settled.length - MAX_SETTLED_ENVELOPES).map((e) => e.id));
  return envelopes.filter((e) => !drop.has(e.id));
}

/**
 * Loads `<state>/agents.json` (empty if absent).
 * @param {{ file: string }} options
 */
export async function loadAgentsStore({ file }) {
  const store = await loadStateFile({
    file,
    what: 'an agents file',
    initial: /** @type {AgentsData} */ ({ links: {}, aliases: {}, envelopes: [], events: {}, pairs: [] }),
    read: (data) => (isAgentsFile(data) ? { links: data.links, aliases: data.aliases, envelopes: data.envelopes, events: data.events, pairs: data.pairs ?? [] } : null),
    write: (data) => ({ version: VERSION, ...data }),
  });

  /** Resolves a lasting or pre-rewind conversation id to its current id. @param {string} id */
  function resolveId(id) {
    const aliases = store.get().aliases;
    let cur = id;
    const seen = new Set();
    while (aliases[cur] && !seen.has(cur)) {
      seen.add(cur);
      cur = aliases[cur];
    }
    return cur;
  }

  /** Wire view sent to browsers (`hello` and `agents` events). @returns {AgentsView} */
  const view = () => {
    const { links, aliases, events } = store.get();
    return { links, aliases, events };
  };

  /** @type {Set<(v: AgentsView) => void>} */
  const listeners = new Set();
  store.subscribe(() => {
    const v = view();
    for (const fn of listeners) fn(v);
  });

  return {
    view,
    resolveId,
    /** Link for conversation `id` (accepts pre-rewind ids), or null. @param {string} id @returns {AgentLink | null} */
    linkOf(id) {
      return store.get().links[resolveId(id)] ?? null;
    },
    /** Link whose `sessionFile` matches `file`, or null. @param {string | null | undefined} file @returns {AgentLink | null} */
    linkByFile(file) {
      if (!file) return null;
      return Object.values(store.get().links).find((l) => l.sessionFile === file) ?? null;
    },
    /** Every link whose parent is `parentId` (accepts pre-rewind ids). @param {string} parentId @returns {AgentLink[]} */
    childrenOf(parentId) {
      const resolved = resolveId(parentId);
      return Object.values(store.get().links).filter((l) => l.parent === resolved);
    },
    /** Every link in `group`. @param {string} group @returns {AgentLink[]} */
    inGroup(group) {
      return Object.values(store.get().links).filter((l) => l.group === group);
    },
    /** Every link in the store. @returns {AgentLink[]} */
    allLinks: () => Object.values(store.get().links),
    /** Adds or replaces a link. @param {AgentLink} link */
    setLink(link) {
      const cur = store.get();
      return store.set({ ...cur, links: { ...cur.links, [link.child]: link } });
    },
    /** Patches an existing link by id (accepts pre-rewind ids). @param {string} id @param {Partial<AgentLink>} patch */
    patchLink(id, patch) {
      const resolved = resolveId(id);
      const cur = store.get();
      const existing = cur.links[resolved];
      if (!existing) return Promise.resolve();
      const updated = { ...existing, ...patch };
      if (Object.entries(patch).every(([k, v]) => existing[/** @type {keyof AgentLink} */ (k)] === v)) return Promise.resolve();
      return store.set({ ...cur, links: { ...cur.links, [resolved]: updated } });
    },
    /** Persists a new envelope before `send` returns. @param {AgentEnvelope} envelope */
    addEnvelope(envelope) {
      const cur = store.get();
      return store.set({ ...cur, envelopes: trimEnvelopes([...cur.envelopes, envelope]) });
    },
    /** Updates an envelope by id. @param {string} id @param {Partial<AgentEnvelope>} patch */
    updateEnvelope(id, patch) {
      const cur = store.get();
      const idx = cur.envelopes.findIndex((e) => e.id === id);
      if (idx === -1) return Promise.resolve();
      const next = cur.envelopes.slice();
      next[idx] = { ...next[idx], ...patch };
      return store.set({ ...cur, envelopes: trimEnvelopes(next) });
    },
    /** All envelopes, oldest first. @returns {readonly AgentEnvelope[]} */
    envelopes: () => store.get().envelopes,
    /** Envelope by id, or null. @param {string} id @returns {AgentEnvelope | null} */
    envelope: (id) => store.get().envelopes.find((e) => e.id === id) ?? null,
    /** Appends a `cockpit` event kept beside an omp conversation so asleep views match live ones. @param {string} id @param {CockpitEntry} entry */
    appendEvent(id, entry) {
      const resolved = resolveId(id);
      const cur = store.get();
      const prev = cur.events[resolved] ?? [];
      return store.set({ ...cur, events: { ...cur.events, [resolved]: [...prev, entry] } });
    },
    /** Events recorded beside conversation `id`. @param {string} id @returns {readonly CockpitEntry[]} */
    eventsOf(id) {
      return store.get().events[resolveId(id)] ?? [];
    },
    /** Finds a paired conversation for `convId` on `targetHarness`, or null. @param {string} convId @param {string} targetHarness */
    findPair(convId, targetHarness) {
      const resolved = resolveId(convId);
      const pair = store.get().pairs.find((p) => Object.values(p.members).some((m) => resolveId(m.id) === resolved));
      if (!pair) return null;
      const member = pair.members[targetHarness];
      return member ? { id: resolveId(member.id), file: member.file } : null;
    },
    /** Links `fromId` (`fromHarness`) and `toId` (`toHarness`) in one pair and marks `toId` as awaiting deferred context from `fromId`. @param {{ fromId: string, fromHarness: string, fromFile: string | null, toId: string, toHarness: string, toFile: string | null }} info */
    setPairPending({ fromId, fromHarness, fromFile, toId, toHarness, toFile }) {
      const rFrom = resolveId(fromId);
      const rTo = resolveId(toId);
      const cur = store.get();
      const idx = cur.pairs.findIndex((p) => Object.values(p.members).some((m) => resolveId(m.id) === rFrom || resolveId(m.id) === rTo));
      const existing = idx >= 0 ? cur.pairs[idx] : { members: {}, pending: null, cursor: {} };
      /** @type {HarnessPair} */
      const updated = {
        members: {
          ...existing.members,
          [fromHarness]: { id: rFrom, file: fromFile ?? existing.members[fromHarness]?.file ?? null },
          [toHarness]: { id: rTo, file: toFile ?? existing.members[toHarness]?.file ?? null },
        },
        pending: { from: rFrom, to: rTo },
        cursor: { ...existing.cursor },
      };
      const pairs = idx >= 0 ? cur.pairs.map((p, i) => (i === idx ? updated : p)) : [...cur.pairs, updated];
      return store.set({ ...cur, pairs });
    },
    /** Returns pending deferred context info if `destId` is awaiting context from its partner. @param {string} destId */
    getPendingTransfer(destId) {
      const resolved = resolveId(destId);
      const pair = store.get().pairs.find((p) => p.pending && resolveId(p.pending.to) === resolved);
      if (!pair?.pending) return null;
      const fromId = resolveId(pair.pending.from);
      const fromMember = Object.values(pair.members).find((m) => resolveId(m.id) === fromId);
      return { fromId, fromFile: fromMember?.file ?? null, cursor: pair.cursor[`${fromId}->${resolved}`] ?? 0 };
    },
    /** Marks a pending deferred transfer into `destId` complete and advances the exchange cursor. @param {string} destId @param {string} fromId @param {number} count */
    markTransferred(destId, fromId, count) {
      const rDest = resolveId(destId);
      const rFrom = resolveId(fromId);
      const cur = store.get();
      let changed = false;
      const pairs = cur.pairs.map((p) => {
        if (!p.pending || resolveId(p.pending.to) !== rDest) return p;
        changed = true;
        return { ...p, pending: null, cursor: { ...p.cursor, [`${rFrom}->${rDest}`]: count } };
      });
      return changed ? store.set({ ...cur, pairs }) : Promise.resolve();
    },
    /**
     * Conversation `from` rewound onto `to`: moves links, parent refs, envelopes and events, and
     * records `from -> to` in `aliases` so the lasting id from `start` keeps working.
     * @param {string} from @param {string} to
     */
    moved(from, to) {
      if (from === to) return Promise.resolve();
      const cur = store.get();
      const hasAny =
        Object.hasOwn(cur.links, from) ||
        Object.values(cur.links).some((l) => l.parent === from) ||
        Object.hasOwn(cur.events, from) ||
        cur.envelopes.some((e) => e.to === from || e.from === from || e.replyTo === from || e.coordinator === from) ||
        cur.pairs.some((p) => Object.values(p.members).some((m) => m.id === from) || p.pending?.from === from || p.pending?.to === from) ||
        Object.values(cur.aliases).includes(from);
      if (!hasAny) return Promise.resolve();
      /** @type {Record<string, AgentLink>} */
      const links = {};
      for (const [id, link] of Object.entries(cur.links)) {
        const nextId = id === from ? to : id;
        links[nextId] = {
          ...link,
          child: nextId,
          parent: link.parent === from ? to : link.parent,
        };
      }
      /** @type {Record<string, string>} */
      const aliases = { ...cur.aliases, [from]: to };
      for (const [k, v] of Object.entries(aliases)) if (v === from) aliases[k] = to;
      const envelopes = cur.envelopes.map((e) =>
        e.to === from || e.from === from || e.replyTo === from || e.coordinator === from
          ? {
              ...e,
              to: e.to === from ? to : e.to,
              from: e.from === from ? to : e.from,
              replyTo: e.replyTo === from ? to : e.replyTo,
              coordinator: e.coordinator === from ? to : e.coordinator,
            }
          : e,
      );
      /** @type {Record<string, CockpitEntry[]>} */
      const events = {};
      for (const [id, list] of Object.entries(cur.events)) {
        const nextId = id === from ? to : id;
        events[nextId] = events[nextId] ? [...events[nextId], ...list] : list;
      }
      const pairs = cur.pairs.map((p) => ({
        members: Object.fromEntries(Object.entries(p.members).map(([h, m]) => [h, m.id === from ? { ...m, id: to } : m])),
        pending: p.pending ? { from: p.pending.from === from ? to : p.pending.from, to: p.pending.to === from ? to : p.pending.to } : null,
        cursor: Object.fromEntries(
          Object.entries(p.cursor).map(([k, v]) => {
            const [a, b] = k.split('->');
            return [`${a === from ? to : a}->${b === from ? to : b}`, v];
          }),
        ),
      }));
      return store.set({ links, aliases, envelopes, events, pairs });
    },
    /** Updates `sessionFile` on any link or pair whose journal moved (rewind). @param {string} oldFile @param {string} newFile */
    movedFile(oldFile, newFile) {
      const cur = store.get();
      let changed = false;
      /** @type {Record<string, AgentLink>} */
      const links = {};
      for (const [id, link] of Object.entries(cur.links)) {
        if (link.sessionFile === oldFile) {
          links[id] = { ...link, sessionFile: newFile };
          changed = true;
        } else {
          links[id] = link;
        }
      }
      const pairs = cur.pairs.map((p) => {
        let pChanged = false;
        const members = Object.fromEntries(
          Object.entries(p.members).map(([h, m]) => {
            if (m.file === oldFile) {
              pChanged = true;
              changed = true;
              return [h, { ...m, file: newFile }];
            }
            return [h, m];
          }),
        );
        return pChanged ? { ...p, members } : p;
      });
      return changed ? store.set({ ...cur, links, pairs }) : Promise.resolve();
    },
    /** Hears every change, with the wire view. @param {(v: AgentsView) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadAgentsStore>>} AgentsStore */
