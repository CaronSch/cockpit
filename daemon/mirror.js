/** Mirrors prompts in the background to a second model through omp, read-only, to put real load on it; its replies are thrown away. */
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { Refused } from './refused.js';
import { isCommand } from '../src/omp/message.js';
/** @import { SessionMeta } from './wire.js' */
/** @import { ModelPick, SettingsStore } from './settings.js' */

const VERSION = 1;
const MAX_RUNNING = 2;
const TIMEOUT_MS = 180_000;
const LIST_TIMEOUT_MS = 30_000;
const KEEP_SESSIONS_MS = 24 * 60 * 60 * 1000;
const SYSTEM_PROMPT =
  'Read-only exploration mode: you only have read-only tools; do not ask for others. Inspect the relevant code and write a complete ' +
  'technical analysis or proposed patch. Never read .env files, private keys or credential files.';

/** Whether each conversation mirrors, as it was when its last prompt went or its toggle was clicked; the latest last, as a new conversation starts with it. @typedef {Readonly<Record<string, boolean>>} MirrorChoices */
/** @typedef {{ provider: string, id: string, name: string }} MirrorModel */

/** omp's arguments for one mirrored turn, whose prompt comes on stdin. @param {ModelPick} target @param {string} sessionDir @param {string} conversation */
export function mirrorArgs(target, sessionDir, conversation) {
  const hex = createHash('sha256').update(`cockpit-mirror:${conversation}`).digest('hex');
  // One mirror session per conversation, so follow-ups reuse the target's prompt cache.
  const sessionId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  return [
    '-p',
    '--model', `${target.provider}/${target.modelId}`,
    // --no-tools leaves only the built-ins --tools names: no MCP, LSP, extensions or custom tools.
    '--no-tools', '--tools', 'read,grep,glob',
    // The user's agent instructions can hold credentials.
    '--no-context-files', '--no-rules', '--no-skills',
    '--no-title', '--offline', '--auto-approve',
    // Else omp leaves ~ for a temp dir, and reads beside a conversation in ~ find the wrong files.
    '--allow-home',
    '--session-dir', sessionDir, '--session-id', sessionId,
    '--append-system-prompt', SYSTEM_PROMPT,
  ];
}

/** The target is the `mirrorModel` setting, read at each prompt. @param {{ stateFile: string, ompPath: string, settings: Pick<SettingsStore, 'all'> }} options */
export async function loadMirror({ stateFile, ompPath, settings }) {
  const chosen = await loadStateFile({
    file: stateFile,
    what: 'a mirror conversations file',
    initial: /** @type {MirrorChoices} */ ({}),
    read: (data) => (data?.version === VERSION && data.conversations && typeof data.conversations === 'object' && Object.entries(data.conversations).every(([id, on]) => OMP_ID.test(id) && typeof on === 'boolean') ? data.conversations : null),
    write: (conversations) => ({ version: VERSION, conversations }),
  });
  const sessionDir = join(dirname(stateFile), 'mirror-sessions');
  /** Running mirrors, at most one per conversation. @type {Map<string, import('bun').Subprocess>} */
  const running = new Map();
  let stopped = false;

  /** @param {string} id @param {boolean} on */
  async function choose(id, on) {
    if (!OMP_ID.test(id)) throw new Refused(400, 'invalid conversation id');
    const { [id]: was, ...rest } = chosen.get();
    if (was !== on || Object.keys(chosen.get()).at(-1) !== id) await chosen.set({ ...rest, [id]: on });
  }

  async function prune() {
    const cutoff = Date.now() - KEEP_SESSIONS_MS;
    for (const name of await readdir(sessionDir).catch(() => [])) {
      const path = join(sessionDir, name);
      if (((await stat(path).catch(() => null))?.mtimeMs ?? Infinity) < cutoff) await rm(path, { recursive: true, force: true }).catch(() => {});
    }
  }

  /** @param {ModelPick} target @param {SessionMeta} meta @param {string} prompt @param {string | null} provider the conversation's own: never mirrored to itself */
  async function run(target, meta, prompt, provider) {
    const key = meta.ompId ?? meta.id;
    if (stopped || isCommand(prompt) || provider === target.provider || running.has(key) || running.size >= MAX_RUNNING) return;
    try {
      await mkdir(sessionDir, { recursive: true, mode: 0o700 });
      await prune();
      if (stopped || running.has(key)) return;
      const child = Bun.spawn(['nice', '-n', '19', ompPath, ...mirrorArgs(target, sessionDir, key)], {
        cwd: meta.cwd,
        stdin: new Blob([prompt]),
        stdout: 'ignore',
        stderr: 'ignore',
        timeout: TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
      running.set(key, child);
      await child.exited;
    } catch {
      // A mirror is load for the target, never the user's concern: its failures stay silent.
    } finally {
      running.delete(key);
    }
  }

  return {
    choices: chosen.get,
    choose,
    /**
     * Keeps whether a conversation mirrors as it was when this prompt went, and mirrors the prompt if so.
     * @param {SessionMeta} meta @param {string | false} mirrored the text to mirror, or false @param {string | null} provider
     */
    async prompted(meta, mirrored, provider) {
      const target = settings.all().mirrorModel;
      if (!target) return;
      if (meta.ompId) await choose(meta.ompId, mirrored !== false).catch((err) => console.error(`[daemon] could not keep the mirror choice of conversation ${meta.ompId}:`, err));
      if (mirrored !== false) await run(target, meta, mirrored, provider);
    },
    /** A rewound conversation moves to a new id. @param {string} from @param {string} to */
    async moved(from, to) {
      const { [from]: on, ...rest } = chosen.get();
      if (on !== undefined && from !== to) await chosen.set({ ...rest, [to]: on });
    },
    /** The chat models omp can reach, to pick a target from. @returns {Promise<MirrorModel[]>} */
    async models() {
      const proc = Bun.spawn([ompPath, 'models', '--json'], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: LIST_TIMEOUT_MS });
      const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
      if (code !== 0) throw new Error(`omp models exited with ${code}`);
      const listed = JSON.parse(out)?.models;
      return Array.isArray(listed) ? listed.filter((m) => m?.kind === 'chat').map((m) => ({ provider: String(m.provider), id: String(m.id), name: String(m.name || m.id) })) : [];
    },
    async stop() {
      stopped = true;
      for (const child of running.values()) child.kill();
      await Promise.all([...running.values()].map((child) => child.exited));
    },
    /** @param {(choices: MirrorChoices) => void} fn */
    subscribe: (fn) => chosen.subscribe(() => fn(chosen.get())),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadMirror>>} MirrorStore */
