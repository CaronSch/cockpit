/** A terminal: the user's login shell in a directory, shown as a terminal app shows it (xterm.js). */
import { button, el } from '../ui/dom.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { onZoom } from '../ui/zoom.js';
import { directoryForm } from '../ui/directory-form.js';
import { getDaemon } from '../daemon/client.js';
import { fileIcon, folderIcon, terminalIcon } from '../ui/icons.js';
import { SHELL_PATH, matchEntries } from '../omp/file-mention.js';
import { createSuggestions } from '../omp/suggestions.js';
/** @import { DirListing } from '../../daemon/wire.js' */
/** @import { WidgetContext } from './registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { ITheme, Terminal } from '@xterm/xterm' */
/**
 * @typedef {{ _core?: { _renderService?: { dimensions?: { css: { cell: { width: number, height: number } } } } } }} XtermInternals
 */

export default {
  type: 'terminal',
  title: 'Terminal',
  icon: terminalIcon,
  description: 'A shell in a directory',
  /** @param {LeafParams} params */
  newTab: (params) => ({ startIn: typeof params.cwd === 'string' ? params.cwd : null }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createTerminalWindow(body, ctx, getDaemon());
  },
};

const SCROLLBACK_LINES = 5000;
const FALLBACK_SIZE = Object.freeze({ cols: 80, rows: 24 });

/** @param {typeof Terminal} XTerm @param {HTMLElement} screen @returns {Promise<Terminal>} */
async function xtermIn(XTerm, screen) {
  const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-code').trim();
  const fontSize = parseFloat(getComputedStyle(screen).fontSize);
  await document.fonts.load(`${fontSize}px ${fontFamily}`).catch(() => {});
  return new XTerm({ fontFamily, fontSize, theme: appTheme(), cursorBlink: true, cursorStyle: 'bar', cursorWidth: 2, scrollback: SCROLLBACK_LINES });
}

/** @param {Terminal} t */
function fitSize(t) {
  const parent = t.element?.parentElement;
  const cell = /** @type {XtermInternals} */ (/** @type {unknown} */ (t))._core?._renderService?.dimensions?.css.cell;
  if (!t.element || !parent || !cell?.width || !cell.height) return null;
  const outer = getComputedStyle(parent);
  const inner = getComputedStyle(t.element);
  const px = (/** @type {CSSStyleDeclaration} */ style, /** @type {string} */ name) => parseInt(style.getPropertyValue(name));
  const scrollbar = t.options.scrollback === 0 ? 0 : t.options.overviewRuler?.width || 14;
  const width = Math.max(0, px(outer, 'width')) - px(inner, 'padding-left') - px(inner, 'padding-right') - scrollbar;
  const height = px(outer, 'height') - px(inner, 'padding-top') - px(inner, 'padding-bottom');
  return { cols: Math.max(2, Math.floor(width / cell.width)), rows: Math.max(1, Math.floor(height / cell.height)) };
}

/** @type {Promise<typeof Terminal> | null} */
let xterm = null;
function loadXterm() {
  xterm ??= (async () => {
    const sheet = el('link');
    sheet.rel = 'stylesheet';
    sheet.href = '/vendor/xterm.css';
    const styled = new Promise((resolve, reject) => {
      sheet.onload = resolve;
      sheet.onerror = () => reject(new Error('xterm.css did not load'));
    });
    document.head.append(sheet);
    const [{ Terminal }] = await Promise.all([import('@xterm/xterm'), styled]);
    return Terminal;
  })();
  xterm.catch(() => (xterm = null));
  return xterm;
}

/** @param {CanvasRenderingContext2D} ctx @param {string} css */
function hexColor(ctx, css) {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  return `#${[...ctx.getImageData(0, 0, 1, 1).data].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

/** @returns {ITheme} */
function appTheme() {
  const canvas = el('canvas');
  canvas.width = canvas.height = 1;
  const paint = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  const style = getComputedStyle(document.documentElement);
  const token = (/** @type {string} */ name) => hexColor(paint, style.getPropertyValue(name).trim());
  const ansi = {
    black: token('--color-surface-raised'),
    red: token('--color-danger'),
    green: token('--color-ok'),
    yellow: token('--color-warn'),
    blue: token('--color-accent'),
    magenta: token('--color-family-3'),
    cyan: token('--color-family-2'),
    white: token('--color-text-dim'),
  };
  return {
    background: token('--color-surface'),
    foreground: token('--color-text'),
    cursor: token('--color-accent'),
    cursorAccent: token('--color-surface'),
    selectionBackground: token('--color-selection'),
    ...ansi,
    brightBlack: token('--color-text-faint'),
    brightRed: ansi.red,
    brightGreen: ansi.green,
    brightYellow: ansi.yellow,
    brightBlue: ansi.blue,
    brightMagenta: ansi.magenta,
    brightCyan: ansi.cyan,
    brightWhite: token('--color-text'),
  };
}

const MAX_ROWS = 50;

/**
 * The agent pane's path dropdown under a shell's cursor while the word typed there looks like a path.
 * @param {Terminal} t @param {HTMLElement} box @param {string} id @param {DaemonClient} daemon
 */
function pathSuggestions(t, box, id, daemon) {
  const list = createSuggestions();
  list.root.classList.add('term-suggest');
  box.append(list.root);
  let typed = false;
  let asked = 0;
  /** @type {Promise<string> | null} Asked once per dropdown: the shell only moves when a command runs. */
  let cwd = null;
  /** @type {Map<string, Promise<DirListing>>} */
  const listings = new Map();

  function close() {
    asked++;
    typed = false;
    cwd = null;
    listings.clear();
    list.hide();
  }

  /** @param {string} dir */
  async function listDir(dir) {
    if (dir.startsWith('/') || dir.startsWith('~/')) return daemon.listFiles(dir);
    cwd ??= daemon.terminalCwd(id);
    return daemon.listFiles(`${(await cwd).replace(/\/$/, '')}/${dir}`);
  }

  /** The command line left of the cursor, its wrapped rows joined; null in a full-screen app or inside a word. */
  function typedLine() {
    const buffer = t.buffer.active;
    let row = buffer.baseY + buffer.cursorY;
    const here = buffer.getLine(row);
    if (buffer.type === 'alternate' || !here || here.translateToString(true, buffer.cursorX).match(/^\S/)) return null;
    let line = here.translateToString(false, 0, buffer.cursorX);
    while (buffer.getLine(row)?.isWrapped) line = (buffer.getLine(--row)?.translateToString(false) ?? '') + line;
    return line;
  }

  async function update() {
    const line = typedLine();
    const q = line == null ? null : SHELL_PATH.at(line, line.length);
    if (!line || !q) return close();
    const ask = ++asked;
    let listing = listings.get(q.dir);
    if (!listing) listings.set(q.dir, (listing = listDir(q.dir)));
    const found = await listing.catch(() => null);
    if (ask !== asked) return;
    const matches = found ? matchEntries(found.entries, q.segment).slice(0, MAX_ROWS) : [];
    const now = line.slice(q.start);
    list.show(
      matches.map((entry) => ({
        cells: [
          entry.isDir ? folderIcon() : fileIcon(),
          el('span', `omp-suggestion-path${entry.isDir ? ' is-dir' : ''}`, entry.isDir ? `${entry.name}/` : entry.name),
        ],
        pick() {
          const done = SHELL_PATH.complete(q, entry);
          let same = 0;
          while (same < now.length && now[same] === done[same]) same++;
          typed = true;
          asked++;
          list.hide();
          daemon.typeInto(id, '\x7f'.repeat(now.length - same) + done.slice(same));
        },
      })),
      { enter: 'moved' },
    );
    place();
  }

  function place() {
    const cell = /** @type {XtermInternals} */ (/** @type {unknown} */ (t))._core?._renderService?.dimensions?.css.cell;
    const screen = t.element?.querySelector('.xterm-screen');
    if (!cell || !screen) return;
    const at = screen.getBoundingClientRect();
    const outer = box.getBoundingClientRect();
    const y = t.buffer.active.cursorY;
    const left = at.left - outer.left + t.buffer.active.cursorX * cell.width;
    list.root.style.left = `${Math.max(0, Math.min(left, outer.width - list.root.offsetWidth))}px`;
    const below = at.top - outer.top + (y + 1) * cell.height;
    const above = outer.height - (at.top - outer.top + y * cell.height);
    const roomBelow = below + list.root.offsetHeight <= outer.height;
    list.root.style.top = roomBelow ? `${below}px` : '';
    list.root.style.bottom = roomBelow ? '' : `${above}px`;
  }

  t.attachCustomKeyEventHandler((e) => {
    if (!list.open || e.type !== 'keydown') return true;
    if (e.key === 'Escape') {
      close();
      return false;
    }
    if (list.key(e)) return false;
    if (e.key === 'Enter') close();
    return true;
  });
  const subs = [
    t.onData((data) => {
      if (data.includes('\r') || data.includes('\x03')) return close();
      typed = true;
      // Until the shell echoes this, the rows show the old word: Tab then would complete that.
      asked++;
      list.hide();
    }),
    t.onWriteParsed(() => {
      if (typed || list.open) void update();
    }),
  ];
  const blur = () => close();
  t.textarea?.addEventListener('blur', blur);
  return () => {
    close();
    for (const sub of subs) sub.dispose();
    t.textarea?.removeEventListener('blur', blur);
    list.root.remove();
  };
}

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createTerminalWindow(body, ctx, daemon) {
  const params = () => ({
    terminal: typeof ctx.params.terminal === 'string' && ctx.params.terminal ? ctx.params.terminal : null,
    cwd: typeof ctx.params.cwd === 'string' && ctx.params.cwd ? ctx.params.cwd : null,
    startIn: typeof ctx.params.startIn === 'string' && ctx.params.startIn ? ctx.params.startIn : null,
  });
  const root = el('div', 'term');
  body.append(root);
  /** @type {{ key: string, destroy: () => void, shown: () => void } | null} */
  let view = null;
  let focusNext = false;
  /** @type {string | null} */
  let failed = null;
  /** @type {string | null} */
  let home = null;
  daemon
    .config()
    .then((c) => {
      home = c.home;
      render();
    })
    .catch(() => {});

  /**
   * @param {string} key
   * @param {() => { root: HTMLElement, destroy?: () => void, shown?: () => void }} build
   */
  function show(key, build) {
    if (view?.key === key) return;
    view?.destroy();
    const next = build();
    view = { key, destroy: next.destroy ?? (() => {}), shown: next.shown ?? (() => {}) };
    root.replaceChildren(next.root);
  }

  /** @param {string} dir */
  async function start(dir) {
    const { cols, rows } = await measure().catch(() => FALLBACK_SIZE);
    const terminal = await daemon.startTerminal({ cwd: dir, cols, rows });
    focusNext = true;
    ctx.setParams({ terminal: terminal.id, cwd: terminal.cwd, startIn: null });
  }

  async function measure() {
    const Terminal = await loadXterm();
    const probe = el('div', 'term-view term-probe');
    const screen = el('div', 'term-screen');
    probe.append(screen);
    root.append(probe);
    try {
      const t = await xtermIn(Terminal, screen);
      t.open(screen);
      const size = fitSize(t);
      t.dispose();
      return size ?? FALLBACK_SIZE;
    } finally {
      probe.remove();
    }
  }

  function render() {
    const p = params();
    ctx.setLabel(p.terminal && p.cwd ? tildeHome(p.cwd, home) : null);
    if (p.terminal) return show(`terminal:${p.terminal}`, () => terminalView(p.terminal ?? ''));
    const status = daemon.status();
    if (status !== 'open') return show(`status:${status}`, () => statusView(status));
    if (p.startIn) {
      const dir = p.startIn;
      return show(`start:${dir}`, () => {
        start(dir).catch((err) => {
          failed = errorMessage(err);
          ctx.setParams({ startIn: null, cwd: dir });
        });
        return { root: el('p', 'term-note', `Starting a shell in ${tildeHome(dir, home)}…`) };
      });
    }
    show('setup', setupView);
  }

  /** @param {string} status */
  function statusView(status) {
    if (status === 'connecting') {
      const waiting = el('p', 'term-note omp-waiting');
      waiting.append(el('span', 'omp-spin'), 'Connecting…');
      return { root: waiting };
    }
    const text =
      status === 'unauthorized'
        ? 'This browser is not signed in to the daemon: open the URL printed by `bun start`.'
        : 'Daemon not reachable; this window reconnects by itself.';
    return { root: el('p', 'term-note omp-error', text) };
  }

  function setupView() {
    const form = directoryForm({
      daemon,
      title: 'Where should the shell run?',
      recentLabel: (dir) => `Start a shell in ${dir}`,
      cwd: params().cwd,
      start,
      failed,
    });
    failed = null;
    const box = el('div', 'term-setup');
    box.append(form);
    return { root: box };
  }

  /** @param {string} id */
  function terminalView(id) {
    const box = el('div', 'term-view');
    const screen = el('div', 'term-screen');
    const ended = el('div', 'term-ended');
    ended.hidden = true;
    ended.append(
      el('p', 'term-note', 'This shell has ended.'),
      button('btn btn-quiet', 'New shell here', () => {
        const { cwd } = params();
        ctx.setParams({ terminal: null, startIn: cwd });
      }),
      button('btn btn-quiet', 'Another directory', () => ctx.setParams({ terminal: null, startIn: null })),
    );
    box.append(screen, ended);

    /** @type {Terminal | null} */
    let term = null;
    let destroyed = false;
    let replaying = false;
    let replays = 0;
    /** @type {string[]} */
    let held = [];
    let sent = '';
    /** @type {Array<() => void>} */
    const cleanup = [];

    const isEnded = () => daemon.status() === 'open' && !daemon.terminals().some((t) => t.id === id);
    const drawEnded = () => {
      const over = isEnded();
      ended.hidden = !over;
      if (term) term.options.disableStdin = over;
    };
    cleanup.push(daemon.onTerminals(drawEnded), daemon.onStatus(drawEnded));
    drawEnded();

    function fitToWindow() {
      if (!ctx.shown || !term || replaying || !screen.clientWidth || !screen.clientHeight) return;
      const size = fitSize(term);
      if (!size || !(size.cols > 0) || !(size.rows > 0)) return;
      if (size.cols !== term.cols || size.rows !== term.rows) term.resize(size.cols, size.rows);
      const now = `${term.cols}x${term.rows}`;
      if (now === sent || isEnded()) return;
      sent = now;
      daemon.resizeTerminal(id, term.cols, term.rows).catch(() => (sent = ''));
    }
    let fitting = 0;
    const scheduleFit = () => {
      cancelAnimationFrame(fitting);
      fitting = requestAnimationFrame(fitToWindow);
    };

    loadXterm()
      .then(async (Terminal) => {
        if (destroyed) return;
        const fontSize = () => parseFloat(getComputedStyle(screen).fontSize);
        const t = await xtermIn(Terminal, screen);
        if (destroyed) return t.dispose();
        term = t;
        t.open(screen);
        cleanup.push(pathSuggestions(t, box, id, daemon));
        t.onData((data) => replaying || daemon.typeInto(id, data));
        t.onBinary((data) => replaying || daemon.typeInto(id, data, true));
        const write = (/** @type {string} */ data) => new Promise((resolve) => t.write(data, () => resolve(undefined)));
        cleanup.push(
          daemon.watchTerminal(id, async (event) => {
            if ('data' in event) {
              if (replaying) held.push(event.data);
              else t.write(event.data);
              return;
            }
            const replay = ++replays;
            replaying = true;
            held = [];
            t.reset();
            for (const part of event.replay) {
              if (part.cols !== t.cols || part.rows !== t.rows) t.resize(part.cols, part.rows);
              await write(part.data);
              if (replay !== replays || destroyed) return;
            }
            replaying = false;
            for (const data of held) t.write(data);
            held = [];
            sent = '';
            fitToWindow();
          }),
          onZoom(() => {
            t.options.fontSize = fontSize();
            scheduleFit();
          }),
          () => t.dispose(),
        );
        const resizes = new ResizeObserver(scheduleFit);
        resizes.observe(screen);
        cleanup.push(() => resizes.disconnect());
        drawEnded();
        fitToWindow();
        if (focusNext) {
          focusNext = false;
          t.focus();
        }
      })
      .catch((err) => {
        if (!destroyed) screen.replaceChildren(el('p', 'term-note omp-error', `The terminal could not load: ${errorMessage(err)}`));
      });

    screen.addEventListener('keydown', (e) => {
      if (!e.metaKey) e.stopPropagation();
    });
    box.addEventListener('click', (e) => {
      if (!(e.target instanceof Element && e.target.closest('button'))) term?.focus();
    });

    return {
      root: box,
      shown: scheduleFit,
      destroy() {
        destroyed = true;
        cancelAnimationFrame(fitting);
        for (const fn of cleanup) fn();
      },
    };
  }

  const offStatus = daemon.onStatus(render);
  render();
  return {
    paramsChanged: render,
    shownChanged: () => view?.shown(),
    closed() {
      const id = ctx.params.terminal;
      if (typeof id !== 'string' || !id) return;
      const showing = ctx.screen.get().windows.filter((w) => w.widget === 'terminal' && w.params?.terminal === id);
      if (showing.length <= 1) daemon.endTerminal(id).catch(() => {});
    },
    destroy() {
      offStatus();
      view?.destroy();
    },
  };
}
