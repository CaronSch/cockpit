/** Terminals: shells the daemon runs in pseudo-terminals for the Terminal window (src/widgets/terminal.js). */
import { Refused } from './refused.js';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { readlink } from 'node:fs/promises';
/** @import { ScrollbackPart, TerminalInfo } from './wire.js' */

const SCROLLBACK_CHARS = 256 * 1024;
const SCROLLBACK_KEEP = 192 * 1024;
const FLUSH_MS = 4;
const KILL_AFTER_MS = 3000;
const MAX_CELLS = 1000;
/** @param {unknown} n */
const isCells = (n) => Number.isInteger(n) && /** @type {number} */ (n) >= 1 && /** @type {number} */ (n) <= MAX_CELLS;

/**
 * Drops variables that would tell the shell it runs in the daemon's own terminal (tmux, iTerm).
 * @param {Record<string, string | undefined>} env
 */
function shellEnv(env) {
  const { TMUX: _tmux, TMUX_PANE: _pane, TERM_PROGRAM_VERSION: _version, TERM_SESSION_ID: _session, ...rest } = env;
  return { ...rest, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'Cockpit' };
}

/**
 * @typedef {{
 *   info: TerminalInfo,
 *   proc: import('bun').Subprocess,
 *   pty: Bun.Terminal,
 *   scrollback: ScrollbackPart[],
 *   kept: number,
 *   pending: string,
 *   flush: ReturnType<typeof setTimeout> | undefined,
 *   watchers: Set<(data: string) => void>,
 * }} Running
 */

/** @param {{ shell?: string, env?: Record<string, string | undefined> }} [options] */
export function createTerminals({ shell = process.env.SHELL || '/bin/sh', env = process.env } = {}) {
  /** @type {Map<string, Running>} */
  const running = new Map();
  /** @type {Set<(terminals: TerminalInfo[]) => void>} */
  const listeners = new Set();

  const list = () => [...running.values()].map((t) => t.info);
  const changed = () => {
    const all = list();
    for (const fn of listeners) fn(all);
  };

  /** @param {string} id */
  function get(id) {
    const terminal = running.get(id);
    if (!terminal) throw new Refused(404, 'no such terminal: its shell has ended');
    return terminal;
  }

  /** @param {Running} t */
  function flush(t) {
    clearTimeout(t.flush);
    t.flush = undefined;
    const data = t.pending;
    t.pending = '';
    if (!data) return;
    t.scrollback[t.scrollback.length - 1].data += data;
    t.kept += data.length;
    if (t.kept > SCROLLBACK_CHARS) trim(t);
    for (const fn of t.watchers) fn(data);
  }

  /** @param {Running} t */
  function trim(t) {
    let excess = t.kept - SCROLLBACK_KEEP;
    while (t.scrollback.length > 1 && t.scrollback[0].data.length <= excess) {
      excess -= t.scrollback[0].data.length;
      t.scrollback.shift();
    }
    const first = t.scrollback[0];
    // Cut at a nearby line start so the replay starts on a line of its own.
    const line = first.data.indexOf('\n', excess);
    first.data = first.data.slice(line !== -1 && line - excess < 4096 ? line + 1 : excess);
    t.kept = t.scrollback.reduce((sum, part) => sum + part.data.length, 0);
  }

  /** @param {{ cwd?: string, cols: number, rows: number }} options @returns {TerminalInfo} */
  function start({ cwd = homedir(), cols, rows }) {
    if (!isCells(cols) || !isCells(rows)) throw new Refused(400, `a terminal is 1 to ${MAX_CELLS} columns and rows`);
    const id = randomBytes(8).toString('hex');
    const decoder = new TextDecoder();
    /** @type {Running | undefined} */
    let t;
    const pty = new Bun.Terminal({
      cols,
      rows,
      data(_, bytes) {
        if (!t) return;
        // Streamed, so a character split across two reads is decoded whole.
        t.pending += decoder.decode(bytes, { stream: true });
        t.flush ??= setTimeout(flush, FLUSH_MS, t);
      },
    });
    const proc = Bun.spawn([shell, '-l'], {
      cwd,
      env: shellEnv(env),
      terminal: pty,
      onExit() {
        if (!t) return;
        flush(t);
        pty.close();
        running.delete(id);
        changed();
      },
    });
    t = { info: { id, cwd }, proc, pty, scrollback: [{ cols, rows, data: '' }], kept: 0, pending: '', flush: undefined, watchers: new Set() };
    running.set(id, t);
    changed();
    return t.info;
  }

  /** @param {string} id */
  async function end(id) {
    const { proc } = get(id);
    proc.kill('SIGHUP');
    const kill = setTimeout(() => proc.kill('SIGKILL'), KILL_AFTER_MS);
    await proc.exited;
    clearTimeout(kill);
  }

  return {
    list,
    start,
    end,
    /** The shell's current folder, as the OS sees it. @param {string} id @returns {Promise<string>} */
    async cwd(id) {
      const { pid } = get(id).proc;
      if (process.platform === 'linux') return readlink(`/proc/${pid}/cwd`);
      const out = await new Response(Bun.spawn(['lsof', '-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { stderr: 'ignore' }).stdout).text();
      const line = out.split('\n').find((l) => l.startsWith('n'));
      if (!line) throw new Refused(404, "the shell's folder could not be read");
      return line.slice(1);
    },
    /** @param {string} id @param {string} data @param {boolean} [binary] */
    input(id, data, binary = false) {
      get(id).pty.write(binary ? Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff) : data);
    },
    /** @param {string} id @param {unknown} cols @param {unknown} rows */
    resize(id, cols, rows) {
      const t = get(id);
      if (!isCells(cols) || !isCells(rows)) throw new Refused(400, `a terminal is 1 to ${MAX_CELLS} columns and rows`);
      const size = { cols: /** @type {number} */ (cols), rows: /** @type {number} */ (rows) };
      flush(t);
      const last = t.scrollback[t.scrollback.length - 1];
      if (last.cols === size.cols && last.rows === size.rows) return;
      t.pty.resize(size.cols, size.rows);
      if (last.data) t.scrollback.push({ ...size, data: '' });
      else t.scrollback[t.scrollback.length - 1] = { ...size, data: '' };
    },
    /** @param {string} id @param {(data: string) => void} fn @returns {{ scrollback: ScrollbackPart[], stop: () => void }} */
    watch(id, fn) {
      const t = get(id);
      flush(t);
      t.watchers.add(fn);
      return { scrollback: t.scrollback.map((part) => ({ ...part })), stop: () => t.watchers.delete(fn) };
    },
    /** @param {(terminals: TerminalInfo[]) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async closeAll() {
      await Promise.all([...running.keys()].map(end));
    },
  };
}

/** @typedef {ReturnType<typeof createTerminals>} Terminals */
