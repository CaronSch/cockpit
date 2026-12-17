/**
 * Past conversations, read from their journals: one summary per conversation, searchable
 * (search.js) by title, directory, what the user asked and what the agent answered.
 * omp rewrites the `title` line in place at the same length, so the first line is re-read each look.
 */
import { Refused } from './refused.js';
import { mkdirSync, watch } from 'node:fs';
import { link, lstat, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { conversationOf } from './conversation.js';
import { indexText, rank } from './search.js';
import { isContinueDirective } from '../src/omp/message.js';
/** @import { Conversation, PastSession } from './wire.js' */
/** @import { TextIndex } from './search.js' */

const PREVIEW_CHARS = 280;
/** omp appends to a journal after every message: changes this close together are one. */
const COALESCE_MS = 300;
const NEWLINE = 10;
/** Enough of a line for its type and role: most lines are tool output, never decoded whole. */
const HEAD_BYTES = 512;
const TITLE_BYTES = 4096;
const LINE_TYPE = /^\{"type":"(\w+)"/;
const ROLE = /"message":\{"role":"(user|assistant)"/;
const decoder = new TextDecoder();

/**
 * @typedef {{ ino: number, size: number, mtimeMs: number, offset: number, header: Record<string, any> | null, title: string | null, prompts: string[], replies: string[], index?: TextIndex }} Read
 */

/** @typedef {{ root: string, archive: string }} Place */

/** @param {unknown} content @returns {string} */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

/** @param {string} text */
const oneLine = (text) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
};

/** One journal line; a torn write is skipped. @param {Read} read @param {Uint8Array} line */
function readLine(read, line) {
  const head = decoder.decode(line.subarray(0, HEAD_BYTES));
  const type = LINE_TYPE.exec(head)?.[1];
  if (type === 'message' ? !ROLE.test(head) : type !== 'title' && type !== 'session' && type !== 'acp') return;
  /** @type {any} parsed untrusted JSON */
  let entry;
  try {
    entry = JSON.parse(decoder.decode(line));
  } catch {
    return;
  }
  // omp's auto-titles start with a nerd-font icon (a private-use character); browsers show a box.
  if (type === 'title') read.title = typeof entry.title === 'string' ? entry.title.replace(/\p{Co}/gu, '').trim() || null : read.title;
  else if (type === 'session') read.header ??= entry;
  else if (type === 'message') {
    const { message } = entry;
    const text = textOf(message?.content).trim();
    if (message?.role === 'assistant') {
      if (text) read.replies.push(text);
    } else if (message?.role === 'user' && message.attribution !== 'agent' && text && !isContinueDirective(text)) read.prompts.push(text);
  } else {
    const { message } = entry;
    const update = message?.params?.update;
    if (entry.dir === 'out' && message?.method === 'session/prompt') {
      const blocks = message.params?.prompt;
      const files = Array.isArray(blocks) ? blocks.flatMap((b) => (typeof b?.uri === 'string' ? [decodeURIComponent(b.uri).split('/').pop()] : [])) : [];
      const text = textOf(blocks).trim() || files.join(', ');
      if (text) read.prompts.push(text);
    } else if (update?.sessionUpdate === 'agent_message_chunk') {
      // ACP streams the reply in chunks: one reply per prompt.
      const text = textOf([update.content]);
      if (read.replies.length > read.prompts.length - 1 && read.replies.length) read.replies[read.replies.length - 1] += text;
      else read.replies.push(text);
    } else if (update?.sessionUpdate === 'session_info_update' && typeof update.title === 'string') {
      read.title = update.title.trim() || read.title;
    }
  }
}

/** @param {string} path @param {Read} read @param {import('node:fs').Stats} info */
async function readOn(path, read, info) {
  const file = Bun.file(path);
  if (read.offset > 0) {
    const head = await file.slice(0, TITLE_BYTES).bytes();
    const end = head.indexOf(NEWLINE);
    if (end !== -1) readLine(read, head.subarray(0, end));
  }
  const bytes = await file.slice(read.offset, info.size).bytes();
  let start = 0;
  for (let end = bytes.indexOf(NEWLINE); end !== -1; end = bytes.indexOf(NEWLINE, start)) {
    readLine(read, bytes.subarray(start, end));
    start = end + 1;
  }
  // A last line without its newline is still being written.
  read.offset += start;
  read.size = info.size;
  read.mtimeMs = info.mtimeMs;
  delete read.index;
}

/** @typedef {{ file: string, read: Read }} Shelved */

/** Every journal in one sessions directory. @param {string} root */
function createShelf(root) {
  /** @type {Map<string, Read>} */
  const cache = new Map();
  /** Serialized so no journal is read on twice from one offset. */
  let last = Promise.resolve(/** @type {Shelved[]} */ ([]));

  /** @returns {Promise<string[]>} */
  async function journals() {
    const projects = await readdir(root, { withFileTypes: true }).catch(() => []);
    const nested = await Promise.all(
      projects
        .filter((p) => p.isDirectory())
        .map(async (p) => {
          const dir = join(root, p.name);
          const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
          return entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl') && !e.name.startsWith('.')).map((e) => join(dir, e.name));
        }),
    );
    return nested.flat();
  }

  async function look() {
    const files = await journals();
    const seen = new Set(files);
    for (const file of cache.keys()) if (!seen.has(file)) cache.delete(file);
    const infos = await Promise.all(files.map((file) => stat(file).catch(() => null)));
    /** @type {Shelved[]} */
    const shelved = [];
    // Sequential: some journals are tens of megabytes.
    for (const [i, file] of files.entries()) {
      const info = infos[i];
      if (!info) continue;
      let read = cache.get(file);
      if (!read || read.ino !== info.ino || info.size < read.offset) {
        read = { ino: info.ino, size: -1, mtimeMs: 0, offset: 0, header: null, title: null, prompts: [], replies: [] };
        cache.set(file, read);
      }
      if (read.size !== info.size || read.mtimeMs !== info.mtimeMs) await readOn(file, read, info).catch(() => {});
      if (typeof read.header?.id === 'string' && read.prompts.length > 0) shelved.push({ file, read });
    }
    return shelved;
  }

  return {
    summaries: () => (last = last.then(look, look)),
  };
}

/** @param {Shelved} s @returns {Omit<PastSession, 'match'>} */
function summaryOf({ file, read }) {
  const { header, title, prompts } = read;
  const created = Date.parse(header?.timestamp);
  return {
    file,
    id: header?.id,
    title,
    cwd: typeof header?.cwd === 'string' ? header.cwd : null,
    createdAt: Number.isFinite(created) ? created : null,
    modifiedAt: read.mtimeMs,
    prompts: prompts.length,
    firstPrompt: oneLine(prompts[0]),
  };
}

/** @param {Shelved} s @returns {TextIndex} */
const indexOf = ({ read }) =>
  (read.index ??= indexText({ title: read.title ?? '', names: [typeof read.header?.cwd === 'string' ? read.header.cwd : '', read.header?.id], texts: [...read.prompts, ...read.replies] }));

/**
 * `file` as `<project>/<name>.jsonl` under `root`; refuses paths elsewhere (`..`), subagent journals deeper down, or lock files.
 * @param {string} root @param {unknown} file @returns {string}
 */
function journalUnder(root, file) {
  if (typeof file !== 'string' || !file) throw new Refused(400, 'file is required');
  const rel = relative(root, resolve(file));
  const parts = rel.split(sep);
  if (isAbsolute(rel) || parts.length !== 2 || parts[0] === '..' || !parts[1].endsWith('.jsonl') || parts[1].startsWith('.')) {
    throw new Refused(400, `not a session journal under ${root}: ${file}`);
  }
  return rel;
}

/** @param {string[]} roots @param {unknown} file @returns {[string, string]} */
function journalIn(roots, file) {
  for (const base of roots) {
    try {
      return [base, journalUnder(base, file)];
    } catch {}
  }
  return [roots[0], journalUnder(roots[0], file)];
}

/** The caller decides `path` may be read. @param {string} path @returns {Promise<Conversation>} */
export async function readConversation(path) {
  const text = await Bun.file(path)
    .text()
    .catch(() => {
      throw new Refused(404, `no such session journal: ${path}`);
    });
  const found = conversationOf(path, text);
  if (!found) throw new Refused(404, `not a session journal: ${path}`);
  return found;
}

/** @param {string} path */
const exists = (path) => lstat(path).then(() => true, () => false);

/**
 * link+unlink, not rename: `link` refuses to replace (EEXIST); across volumes it fails with EXDEV.
 * @param {string} from @param {string} to
 */
async function moveFile(from, to) {
  await link(from, to);
  await unlink(from);
}

/** Moves the journal with its folder, or nothing. @param {string} fromRoot @param {string} toRoot @param {string} rel */
async function moveSession(fromRoot, toRoot, rel) {
  const from = join(fromRoot, rel);
  const to = join(toRoot, rel);
  const folder = { from: from.slice(0, -'.jsonl'.length), to: to.slice(0, -'.jsonl'.length) };
  const info = await lstat(from).catch(() => null);
  if (!info?.isFile()) throw new Refused(404, `no such session journal: ${from}`);
  const hasFolder = (await lstat(folder.from).catch(() => null))?.isDirectory() ?? false;
  if ((await exists(to)) || (hasFolder && (await exists(folder.to)))) throw new Refused(409, `already there, not replaced: ${to}`);

  await mkdir(dirname(to), { recursive: true });
  await moveFile(from, to).catch((/** @type {NodeJS.ErrnoException} */ err) => {
    if (err.code === 'EEXIST') throw new Refused(409, `already there, not replaced: ${to}`);
    if (err.code === 'EXDEV') throw new Refused(409, `the archive must be on the same volume as the sessions it keeps: ${toRoot}`);
    throw err;
  });
  if (hasFolder) {
    try {
      // Fails on a non-empty target, so nothing is replaced.
      await rename(folder.from, folder.to);
    } catch (err) {
      await moveFile(to, from);
      throw err;
    }
  }
  return to;
}

/** @param {Place[]} places @param {'root' | 'archive'} from @param {unknown} file @returns {[Place, string]} */
function placeOf(places, from, file) {
  const [base, rel] = journalIn(places.map((p) => p[from]), file);
  return [/** @type {Place} */ (places.find((p) => p[from] === base)), rel];
}

/** @param {{ places: Place[] }} options omp's first, then Antigravity's */
export function createHistory({ places }) {
  const shelves = places.map((place) => ({ sessions: createShelf(place.root), archived: createShelf(place.archive) }));
  const archives = places.map((place) => place.archive);
  const dirs = places.flatMap((place) => [place.root, place.archive]);
  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {import('node:fs').FSWatcher[]} */
  let watchers = [];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let pending;

  /** @param {string | null} rel null when the platform cannot say */
  function changed(rel) {
    const parts = rel?.split(sep);
    if (parts && (parts.length !== 2 || !parts[1].endsWith('.jsonl'))) return;
    pending ??= setTimeout(() => {
      pending = undefined;
      for (const fn of listeners) fn();
    }, COALESCE_MS);
  }

  /** @param {string[]} roots @param {unknown} file */
  const under = (roots, file) => {
    try {
      journalIn(roots, file);
      return true;
    } catch {
      return false;
    }
  };

  return {
    /** @param {() => void} fn */
    watch(fn) {
      if (listeners.size === 0) {
        watchers = dirs.flatMap((dir) => {
          try {
            mkdirSync(dir, { recursive: true }); // a missing directory cannot be watched
            return [watch(dir, { recursive: true }, (_type, name) => changed(name ? String(name) : null))];
          } catch (err) {
            console.error(`[history] not watching ${dir}; the Sessions window refreshes only on request:`, err);
            return [];
          }
        });
      }
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
        if (listeners.size > 0) return;
        for (const w of watchers) w.close();
        watchers = [];
        clearTimeout(pending);
        pending = undefined;
      };
    },
    /**
     * @param {string} [query] @param {{ archived?: boolean }} [options] @returns {Promise<PastSession[]>}
     */
    async list(query = '', options = {}) {
      const listed = (await Promise.all(shelves.map((s) => (options.archived ? s.archived : s.sessions).summaries()))).flat();
      if (!query.trim()) return listed.map(summaryOf);
      const docs = listed.map((s) => ({ s, index: indexOf(s) }));
      return rank(docs, query).map(({ doc, snippet, terms }) => ({ ...summaryOf(doc.s), match: { snippet, terms } }));
    },
    /** @param {unknown} file untrusted @returns {Promise<Conversation>} */
    conversation: async (file) => {
      const [base, rel] = journalIn(dirs, file);
      return { ...(await readConversation(join(base, rel))), archived: archives.includes(base) };
    },
    /** @param {string} file */
    isJournal: (file) => under(dirs, file),
    /** Archived: one to read, not to carry on. @param {string} file */
    isArchived: (file) => under(archives, file),
    /** @param {string} file */
    async archivedFrom(file) {
      let found;
      try {
        found = placeOf(places, 'root', file);
      } catch {
        return false;
      }
      const [place, rel] = found;
      return !(await exists(join(place.root, rel))) && (await exists(join(place.archive, rel)));
    },
    /** @param {unknown} file untrusted */
    archive: async (file) => {
      const [place, rel] = placeOf(places, 'root', file);
      return moveSession(place.root, place.archive, rel);
    },
    /** @param {unknown} file untrusted */
    restore: async (file) => {
      const [place, rel] = placeOf(places, 'archive', file);
      return moveSession(place.archive, place.root, rel);
    },
  };
}
