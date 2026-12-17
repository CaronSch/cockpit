/**
 * Forks: conversations the workbench started from a copy of another (omp's `--fork`), which one each came from, and their own titles.
 * Parentage is kept here, not read from journals, because omp's `parentSession` header is also set by rewinds, which are not forks.
 */
import { randomUUID } from 'node:crypto';
import { cp, mkdir, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { currentPath } from './conversation.js';
import { fallbackForkTitle } from './fork-title.js';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { isContinueDirective } from '../src/omp/message.js';
import { contentText } from '../src/omp/transcript.js';
/** @import { Hub } from './hub.js' */
/** @import { PromptResult, SessionMeta } from './wire.js' */

const VERSION = 1;

/** @typedef {{ parent: string, title: string | null }} ForkLink */
/** @typedef {Readonly<Record<string, ForkLink>>} Forks */
/** @typedef {ForkLink & { named: boolean }} StoredLink */
/** @typedef {Readonly<Record<string, StoredLink>>} ForkLinks */

/** @param {any} link @returns {boolean} */
const isLink = (link) => typeof link?.parent === 'string' && OMP_ID.test(link.parent) && typeof link.named === 'boolean' && (link.title === null || typeof link.title === 'string');

/** @param {any} data @returns {data is { version: 1, forks: Record<string, StoredLink> }} */
const isForksFile = (data) =>
  data?.version === VERSION &&
  data.forks !== null &&
  typeof data.forks === 'object' &&
  !Array.isArray(data.forks) &&
  Object.entries(data.forks).every(([id, link]) => OMP_ID.test(id) && isLink(link));

/**
 * @param {{ file: string }} options
 */
export async function loadForks({ file }) {
  const store = await loadStateFile({
    file,
    what: 'a forks file',
    initial: /** @type {ForkLinks} */ ({}),
    read: (data) => (isForksFile(data) ? data.forks : null),
    write: (forks) => ({ version: VERSION, forks }),
  });
  /** @param {ForkLinks} links @returns {Forks} */
  const wire = (links) => Object.fromEntries(Object.entries(links).map(([id, { parent, title }]) => [id, { parent, title }]));
  /** @param {string} id @param {Partial<StoredLink>} change */
  const change = (id, change) => {
    const link = store.get()[id];
    if (!link || Object.entries(change).every(([key, value]) => link[/** @type {keyof StoredLink} */ (key)] === value)) return Promise.resolve();
    return store.set({ ...store.get(), [id]: { ...link, ...change } });
  };
  return {
    /** @returns {Forks} */
    all: () => wire(store.get()),
    /** @param {string} id @param {string} parent @param {string | null} title */
    add(id, parent, title) {
      if (id === parent || store.get()[id]) return Promise.resolve();
      return store.set({ ...store.get(), [id]: { parent, named: false, title } });
    },
    /** @param {string} id */
    unnamed: (id) => store.get()[id]?.named === false,
    /** @param {string} id */
    named: (id) => change(id, { named: true }),
    /** @param {string} id @param {string} title */
    titled: (id, title) => change(id, { title }),
    /**
     * A rewind moved conversation `from` onto `to`: its link and its forks' links follow.
     * @param {string} from @param {string} to
     */
    moved(from, to) {
      const links = store.get();
      if (from === to || !Object.entries(links).some(([id, link]) => id === from || link.parent === from)) return Promise.resolve();
      /** @type {Record<string, StoredLink>} */
      const next = {};
      for (const [id, link] of Object.entries(links)) next[id === from ? to : id] = link.parent === from ? { ...link, parent: to } : link;
      return store.set(next);
    },
    /** @param {(forks: Forks) => void} fn */
    subscribe: (fn) => store.subscribe((links) => fn(wire(links))),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadForks>>} ForksStore */

const SETTLED = new Set(['stop', 'length']);

/**
 * Journal `text` cut after its last completed response (dropping the turn under way); null if nothing to cut or nothing to keep.
 * @param {string} text
 * @returns {string | null}
 */
function settledJournal(text) {
  const lines = text.split('\n');
  /** @type {Map<Record<string, any>, number>} */
  const lineOf = new Map();
  lines.forEach((line, i) => {
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object' && entry.type !== 'title' && entry.type !== 'session') lineOf.set(entry, i);
    } catch {}
  });
  const path = currentPath([...lineOf.keys()]);
  const settled = path.findLast((e) => e.type === 'message' && e.message?.role === 'assistant' && SETTLED.has(e.message.stopReason));
  if (!settled || settled === path.at(-1)) return null;
  return `${lines.slice(0, /** @type {number} */ (lineOf.get(settled)) + 1).join('\n')}\n`;
}

/** @param {string} text */
function journalHead(text) {
  /** @type {{ id: string | null, title: string | null }} */
  const head = { id: null, title: null };
  for (const line of text.split('\n', 8)) {
    try {
      const entry = JSON.parse(line);
      if (entry?.type === 'title' && typeof entry.title === 'string') head.title = entry.title.replace(/\p{Co}/gu, '').trim() || null;
      if (entry?.type === 'session' && typeof entry.id === 'string') head.id = entry.id;
    } catch {}
  }
  return head;
}

/** @param {string} file */
const artifactsOf = (file) => (file.endsWith('.jsonl') ? file.slice(0, -'.jsonl'.length) : null);

/**
 * @param {{
 *   hub: Pick<Hub, 'create' | 'get' | 'writing' | 'working' | 'subscribe'>, forks: ForksStore, scratchDir: string,
 *   nameFork: (prompt: string, sourceTitle: string | null) => Promise<string>,
 * }} options
 */
export function createForker({ hub, forks, scratchDir, nameFork }) {
  /**
   * @type {Map<string, { parent: string | null, prompt: string | null, cut: { file: string, source: string } | null, recorded: boolean }>}
   */
  const starting = new Map();
  /** @type {Map<string, string | null>} */
  const titles = new Map();

  /** @param {string} id session @param {SessionMeta} meta */
  async function settle(id, meta) {
    const fork = starting.get(id);
    if (!fork) return;
    starting.delete(id);
    if (fork.cut) {
      // omp copies the artifacts beside the journal it forks: the cut copy has none.
      const from = artifactsOf(fork.cut.source);
      const to = meta.sessionFile && artifactsOf(meta.sessionFile);
      if (from && to && meta.status === 'ready' && (await stat(from).catch(() => null))?.isDirectory()) {
        await mkdir(to, { recursive: true }).catch(() => {});
        await cp(from, to, { recursive: true, force: false, errorOnExist: false }).catch((err) => console.error(`[daemon] could not copy a fork's artifacts (${from}):`, err));
      }
      await unlink(fork.cut.file).catch(() => {});
    }
    const session = hub.get(id);
    if (fork.prompt && meta.status === 'ready' && session) {
      /** @type {PromptResult} */
      const res = await session.prompt(fork.prompt).catch((err) => ({ ok: false, error: String(err) }));
      if (!res.ok) console.error(`[daemon] a fork did not take its prompt: ${res.error}`);
    }
  }

  /**
   * Names fork `ompId` from its first prompt, then by the model's title.
   * @param {string} id @param {string} ompId @param {string} prompt
   */
  async function name(id, ompId, prompt) {
    await forks.named(ompId);
    if (forks.all()[ompId]?.title === null) await forks.titled(ompId, fallbackForkTitle(prompt));
    const title = await nameFork(prompt, titles.get(id) ?? null);
    await forks.titled(ompId, title);
    const session = hub.get(id);
    // Asleep meanwhile: listed by its title, its journal keeps its source's.
    if (!session || !('command' in session) || session.meta().status !== 'ready' || session.meta().ompId !== ompId) return;
    await session.command({ type: 'prompt', message: `/rename ${title}` }).response.catch(() => {});
  }

  hub.subscribe((event) => {
    if (event.kind === 'frame') {
      const frame = /** @type {Record<string, any>} */ (event.frame);
      if (frame.type === 'response' && frame.command === 'get_state' && frame.success) titles.set(event.session, typeof frame.data?.sessionName === 'string' ? frame.data.sessionName : null);
      const ompId = hub.get(event.session)?.meta().ompId;
      // A bare continue (`.`) says nothing to name the fork by: the next prompt names it.
      if (frame.type === 'message_end' && frame.message?.role === 'user') {
        const prompt = contentText(frame.message.content).trim();
        if (ompId && prompt && forks.unnamed(ompId) && !isContinueDirective(prompt)) void name(event.session, ompId, prompt);
      }
      if (frame.type === 'session_info_update' && typeof frame.title === 'string' && frame.title.trim() && ompId && forks.all()[ompId]) void forks.titled(ompId, frame.title.trim());
      return;
    }
    if (event.kind !== 'session') return;
    const { meta } = event;
    const fork = starting.get(event.session);
    if (fork && !fork.recorded && fork.parent && meta.ompId) {
      fork.recorded = true;
      void forks.add(meta.ompId, fork.parent, fork.prompt ? fallbackForkTitle(fork.prompt) : null);
    }
    if (meta.status === 'exited' || meta.status === 'failed') titles.delete(event.session);
    if (fork && meta.status !== 'starting') void settle(event.session, meta);
  });

  return {
    /**
     * Starts a fork of journal `file`; mid-turn, as of its last completed response.
     * @param {{ cwd: string, file: string, prompt: string | null }} options
     * @returns {Promise<SessionMeta>}
     */
    async fork({ cwd, file, prompt }) {
      const text = await Bun.file(file).text();
      const head = journalHead(text);
      const holder = hub.writing(file);
      const settled = holder && hub.working(holder.id) ? settledJournal(text) : null;
      /** @type {{ file: string, source: string } | null} */
      let cut = null;
      if (settled !== null) {
        await mkdir(scratchDir, { recursive: true, mode: 0o700 });
        cut = { file: join(scratchDir, `${randomUUID()}.jsonl`), source: file };
        await Bun.write(cut.file, settled);
      }
      const meta = hub.create({ cwd, resume: null, fork: cut?.file ?? file });
      starting.set(meta.id, { parent: head.id && OMP_ID.test(head.id) ? head.id : null, prompt: prompt?.trim() || null, cut, recorded: false });
      return meta;
    },
  };
}

/** @typedef {ReturnType<typeof createForker>} Forker */
