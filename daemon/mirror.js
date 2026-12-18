/** Read-only background prompt mirroring to a locally configured runner (`pi` or `omp`), kept private in `mirror.json`. */
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadStateFile } from './state-file.js';
import { OMP_ID } from './unread.js';
import { Refused } from './refused.js';
import { isCommand } from '../src/omp/message.js';
/** @import { SessionEvent, SessionMeta } from './wire.js' */

const VERSION = 1;
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_TIMEOUT_SEC = 180;
const STALE_SESSION_MS = 24 * 60 * 60 * 1000;

const SHADOW_SYSTEM_PROMPT =
  'Read-only exploration and planning mode. You only have read-only codebase inspection tools; ' +
  'do not ask for shell or edit tools. Thoroughly inspect the relevant code with your ' +
  'read-only tools and write a complete technical analysis or proposed patch. ' +
  'Never read .env files, private keys, or credential files.';

/** @typedef {'pi' | 'omp'} MirrorRunner */

/**
 * Local mirror target configuration kept in `~/.cockpit/mirror.json`.
 * Never included in Cockpit backups.
 * @typedef {{
 *   enabled: boolean,
 *   defaultOn: boolean,
 *   label: string,
 *   shortLabel: string,
 *   runner: MirrorRunner,
 *   binary: string | null,
 *   provider: string,
 *   model: string,
 *   maxConcurrent: number,
 *   timeoutSec: number,
 *   env: Record<string, string>,
 * }} MirrorConfig
 */

/**
 * What the browser sees of mirroring (null when unconfigured): no secrets, env map, or binary path.
 * @typedef {{
 *   enabled: boolean,
 *   defaultOn: boolean,
 *   label: string,
 *   shortLabel: string,
 *   provider: string,
 *   conversations: Readonly<Record<string, boolean>>,
 * }} MirrorView
 */

/** @param {any} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** @param {unknown} value @param {number} max */
const cleanLabel = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);
};

/** @param {unknown} value @param {number} fallback @param {number} max */
const positiveInt = (value, fallback, max) => (Number.isInteger(value) && /** @type {number} */ (value) >= 1 && /** @type {number} */ (value) <= max ? /** @type {number} */ (value) : fallback);

/** @param {any} data @returns {MirrorConfig | null} */
export function parseMirrorConfig(data) {
  if (!isRecord(data)) return null;
  if (data.version !== undefined && data.version !== VERSION) return null;
  const runner = data.runner === 'omp' ? 'omp' : data.runner === 'pi' ? 'pi' : null;
  const provider = cleanLabel(data.provider, 80);
  const model = cleanLabel(data.model, 160);
  if (!runner || !provider || !model) return null;
  const label = cleanLabel(data.label, 40) || provider;
  const shortLabel = cleanLabel(data.shortLabel, 16) || label.slice(0, 12);
  const binary = typeof data.binary === 'string' && data.binary.trim() ? data.binary.trim() : null;
  /** @type {Record<string, string>} */
  const env = {};
  if (isRecord(data.env)) {
    for (const [k, v] of Object.entries(data.env)) {
      if (typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) env[k] = v;
    }
  }
  return {
    enabled: data.enabled !== false,
    defaultOn: data.defaultOn !== false,
    label,
    shortLabel,
    runner,
    binary,
    provider,
    model,
    maxConcurrent: positiveInt(data.maxConcurrent, DEFAULT_MAX_CONCURRENT, 16),
    timeoutSec: positiveInt(data.timeoutSec, DEFAULT_TIMEOUT_SEC, 600),
    env,
  };
}

/** @param {any} data @returns {Record<string, boolean> | null} */
function readConversations(data) {
  if (data?.version !== VERSION || !isRecord(data.conversations)) return null;
  if (!Object.entries(data.conversations).every(([id, on]) => OMP_ID.test(id) && typeof on === 'boolean')) return null;
  return /** @type {Record<string, boolean>} */ (data.conversations);
}

/** Stable lowercase UUID derived from a conversation id for `--session-id`. @param {string} id */
export function mirrorSessionId(id) {
  const hex = createHash('sha256').update(`cockpit-mirror:${id}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** @param {string} prompt */
export const isMirrorablePrompt = (prompt) => prompt.trim().length > 0 && !isCommand(prompt);

/** @param {MirrorRunner} runner @param {string | null} configured @param {string} ompPath */
async function resolveBinary(runner, configured, ompPath) {
  if (configured) {
    const expanded = configured.startsWith('~/') ? join(homedir(), configured.slice(2)) : configured;
    if (expanded.includes('/')) {
      const full = resolve(expanded);
      return (await Bun.file(full).exists()) ? full : null;
    }
    return Bun.which(expanded);
  }
  if (runner === 'omp') {
    return ompPath.includes('/') ? ((await Bun.file(resolve(ompPath)).exists()) ? resolve(ompPath) : null) : Bun.which(ompPath);
  }
  const onPath = Bun.which('pi');
  if (onPath) return onPath;
  const local = join(homedir(), '.local', 'bin', 'pi');
  return (await Bun.file(local).exists()) ? local : null;
}

/**
 * Builds the read-only command arguments for one shadow turn (prompt always piped via stdin).
 * @param {{ runner: MirrorRunner, provider: string, model: string, sessionDir: string, sessionId: string }} opts
 * @returns {string[]}
 */
export function buildMirrorArgs({ runner, provider, model, sessionDir, sessionId }) {
  if (runner === 'omp') {
    // `--no-tools` strips MCP, extensions, memory and optional write-capable tools (e.g. Auto-Learn's manage_skill),
    // leaving only the built-in read-only tools named in `--tools`.
    return [
      '-p',
      '--model', `${provider}/${model}`,
      '--no-tools',
      '--tools', 'read,grep,glob',
      '--no-extensions',
      '--no-skills',
      '--no-rules',
      '--no-lsp',
      '--no-title',
      '--offline',
      '--auto-approve',
      '--session-dir', sessionDir,
      '--session-id', sessionId,
      '--append-system-prompt', SHADOW_SYSTEM_PROMPT,
    ];
  }
  return [
    '-p',
    '--provider', provider,
    '--model', model,
    '--tools', 'read,grep,find,ls',
    '--no-mcp',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-themes',
    '--offline',
    '--session-dir', sessionDir,
    '--session-id', sessionId,
    '--append-system-prompt', SHADOW_SYSTEM_PROMPT,
  ];
}

/**
 * Loads the optional private mirror config (`configFile`) and per-conversation state (`stateFile`).
 * @param {{
 *   configFile: string,
 *   stateFile: string,
 *   ompPath: string,
 *   sessionsRoot?: string,
 * }} options
 */
export async function loadMirror({ configFile, stateFile, ompPath, sessionsRoot = join(dirname(stateFile), 'mirror-sessions') }) {
  const configStore = await loadStateFile({
    file: configFile,
    what: 'a mirror config file',
    initial: /** @type {MirrorConfig | null} */ (null),
    read: (data) => parseMirrorConfig(data),
    write: (cfg) => ({ version: VERSION, ...(cfg ?? {}) }),
  });
  const stateStore = await loadStateFile({
    file: stateFile,
    what: 'a mirror conversations file',
    initial: /** @type {Record<string, boolean>} */ ({}),
    read: readConversations,
    write: (conversations) => ({ version: VERSION, conversations }),
  });

  /** Session id -> mirror boolean before omp/agy assigns a stable conversation id. @type {Map<string, boolean>} */
  const pending = new Map();
  /** Running shadow workers, keyed by conversation id (at most one per conversation). @type {Map<string, import('bun').Subprocess | null>} */
  const active = new Map();
  let stopped = false;

  /** @returns {MirrorView | null} */
  function view() {
    const cfg = configStore.get();
    if (!cfg) return null;
    return {
      enabled: cfg.enabled,
      defaultOn: cfg.defaultOn,
      label: cfg.label,
      shortLabel: cfg.shortLabel,
      provider: cfg.provider,
      conversations: stateStore.get(),
    };
  }

  /** @param {string} id @param {boolean} on */
  async function setConversation(id, on) {
    if (!OMP_ID.test(id)) throw new Refused(400, 'invalid conversation id');
    const current = stateStore.get();
    if (current[id] === on) return;
    await stateStore.set({ ...current, [id]: on });
  }

  /** @param {{ defaultOn?: boolean, enabled?: boolean }} patch */
  async function setConfig(patch) {
    const cfg = configStore.get();
    if (!cfg) throw new Refused(404, 'prompt mirroring is not configured');
    const next = { ...cfg };
    if (patch.defaultOn !== undefined) next.defaultOn = patch.defaultOn;
    if (patch.enabled !== undefined) next.enabled = patch.enabled;
    await configStore.set(next);
  }

  /** @param {string} sessionId @param {boolean | null | undefined} explicit @param {{ isNew: boolean, parentId?: string | null }} context */
  function expect(sessionId, explicit, { isNew, parentId = null }) {
    const cfg = configStore.get();
    if (!cfg) return;
    if (typeof explicit === 'boolean') {
      pending.set(sessionId, explicit);
      return;
    }
    if (parentId) {
      pending.set(sessionId, cfg.enabled && stateStore.get()[parentId] === true);
      return;
    }
    if (isNew && cfg.enabled) pending.set(sessionId, cfg.defaultOn);
  }

  /** @param {SessionEvent} event */
  function heard(event) {
    if (event.kind !== 'session') return;
    const wanted = pending.get(event.session);
    if (wanted === undefined) return;
    if (event.meta.status === 'exited' || event.meta.status === 'failed') pending.delete(event.session);
    if (!event.meta.ompId) return;
    pending.delete(event.session);
    void setConversation(event.meta.ompId, wanted).catch(() => {});
  }

  /** A rewound conversation moves to a new id. @param {string} from @param {string} to */
  function moved(from, to) {
    const current = stateStore.get();
    if (!Object.hasOwn(current, from) || from === to) return Promise.resolve();
    const { [from]: value, ...rest } = current;
    return stateStore.set({ ...rest, [to]: value });
  }

  /** Whether mirroring is active for this session right now. @param {SessionMeta} meta */
  function enabledFor(meta) {
    const cfg = configStore.get();
    if (!cfg || !cfg.enabled) return false;
    if (meta.ompId && Object.hasOwn(stateStore.get(), meta.ompId)) return stateStore.get()[meta.ompId] === true;
    if (pending.has(meta.id)) return pending.get(meta.id) === true;
    return false;
  }

  async function pruneStale() {
    const cutoff = Date.now() - STALE_SESSION_MS;
    const entries = await readdir(sessionsRoot).catch(() => []);
    for (const name of entries) {
      const full = join(sessionsRoot, name);
      const info = await lstat(full).catch(() => null);
      if (info && !info.isSymbolicLink() && info.mtimeMs < cutoff) await rm(full, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * Fires a detached, best-effort read-only mirror turn. Never throws, never blocks the caller.
   * @param {{ meta: SessionMeta, prompt: string, provider?: string | null }} request
   */
  function trigger({ meta, prompt, provider = null }) {
    if (stopped) return false;
    if (process.env.COCKPIT_MIRROR_OFF === '1') return false;
    const cfg = configStore.get();
    if (!cfg || !cfg.enabled) return false;
    if (!isMirrorablePrompt(prompt)) return false;
    if (provider && provider === cfg.provider) return false;
    if (!enabledFor(meta)) return false;
    const convKey = meta.ompId ?? meta.id;
    if (active.size >= cfg.maxConcurrent || active.has(convKey)) return false;
    active.set(convKey, null);

    void (async () => {
      /** @type {import('bun').Subprocess | null} */
      let proc = null;
      try {
        const binary = await resolveBinary(cfg.runner, cfg.binary, ompPath);
        if (!binary || stopped) return;

        await mkdir(sessionsRoot, { recursive: true, mode: 0o700 });
        const rootInfo = await lstat(sessionsRoot);
        if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return;
        await chmod(sessionsRoot, 0o700).catch(() => {});
        await pruneStale();
        if (stopped) return;

        const sessionId = mirrorSessionId(convKey);
        const args = buildMirrorArgs({
          runner: cfg.runner,
          provider: cfg.provider,
          model: cfg.model,
          sessionDir: sessionsRoot,
          sessionId,
        });

        const niceBin = Bun.which('nice');
        const ioniceBin = process.platform === 'linux' ? Bun.which('ionice') : null;
        let cmd = [binary, ...args];
        if (niceBin) cmd = [niceBin, '-n', '19', ...cmd];
        if (ioniceBin) cmd = [ioniceBin, '-c3', ...cmd];

        const binDir = dirname(binary);
        const pathEntries = [binDir, ...(process.env.PATH ? [process.env.PATH] : [])].filter(Boolean);
        const childEnv = {
          ...process.env,
          ...cfg.env,
          PATH: pathEntries.join(process.platform === 'win32' ? ';' : ':'),
          COCKPIT_MIRROR_ACTIVE: '1',
          PI_OFFLINE: '1',
        };

        proc = Bun.spawn(cmd, {
          cwd: meta.cwd,
          env: childEnv,
          stdin: 'pipe',
          stdout: 'ignore',
          stderr: 'ignore',
        });
        active.set(convKey, proc);
        const spawned = proc;
        const timer = setTimeout(() => {
          try { spawned.kill('SIGTERM'); } catch {}
          setTimeout(() => {
            try { spawned.kill('SIGKILL'); } catch {}
          }, 1000).unref();
        }, cfg.timeoutSec * 1000);
        timer.unref();
        try {
          if (spawned.stdin && typeof spawned.stdin !== 'number') {
            spawned.stdin.write(prompt);
            spawned.stdin.end();
          }
          await spawned.exited;
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Silent by design: background mirroring must never interrupt the user.
      } finally {
        if (active.get(convKey) === proc) active.delete(convKey);
      }
    })();
    return true;
  }

  async function stop() {
    stopped = true;
    const procs = [...active.values()].filter((p) => p !== null);
    active.clear();
    for (const proc of procs) {
      try { proc.kill('SIGTERM'); } catch {}
    }
    await Promise.all(procs.map((p) => p.exited.catch(() => {})));
  }

  return {
    view,
    setConversation,
    setConfig,
    expect,
    heard,
    moved,
    enabledFor,
    trigger,
    stop,
    activeCount: () => active.size,
    /** @param {(view: MirrorView | null) => void} fn */
    subscribe(fn) {
      const forward = () => fn(view());
      const offConfig = configStore.subscribe(forward);
      const offState = stateStore.subscribe(forward);
      return () => {
        offConfig();
        offState();
      };
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadMirror>>} MirrorStore */
