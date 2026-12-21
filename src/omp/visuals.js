/** Diagrams and charts in agent replies. */
import { getDaemon } from '../daemon/client.js';
import { button, el } from '../ui/dom.js';
import { expandIcon } from '../ui/icons.js';
import { fillViewer, panZoom, showLive } from '../ui/image-viewer.js';
import { openContextMenu } from '../ui/context-menu.js';
import { hexColor, onScheme } from '../ui/scheme.js';
import { renderCode } from './code-copy.js';
import { safeSpec } from './chart-spec.js';
import { copyReport } from './table-copy.js';
import { interact, liveSheet, liveSpec, traceDiagram } from './visual-live.js';
/** @import { VisualLang } from './markdown.js' */
/** @import { Live } from './visual-live.js' */

/** Each library's build, as the daemon serves it (ui-files.js), and the global it sets. */
const SCRIPTS = { mermaid: '/vendor/mermaid.min.js', vega: '/vendor/vega.min.js', vegaLite: '/vendor/vega-lite.min.js' };

/** @type {Map<string, Promise<void>>} */
const loading = new Map();
/** @param {string} src */
function load(src) {
  let done = loading.get(src);
  if (!done) {
    done = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`could not load ${src}`));
      document.head.append(script);
    });
    loading.set(src, done);
  }
  return done;
}

/** @type {Map<string, Promise<string>>} */
const drawings = new Map();

const KEPT = 300;
/** @type {Promise<IDBDatabase | null> | null} */
let keeping = null;
function keptStore() {
  keeping ??= new Promise((resolve) => {
    try {
      const open = indexedDB.open('cockpit-visuals', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('drawings', { keyPath: 'key' }).createIndex('shown', 'shown');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return keeping.then((db) => {
    try {
      return db?.transaction('drawings', 'readwrite').objectStore('drawings') ?? null;
    } catch {
      return null;
    }
  });
}

/** @param {string} key @returns {Promise<string | null>} */
async function kept(key) {
  const store = await keptStore();
  return new Promise((resolve) => {
    if (!store) return resolve(null);
    const get = store.get(key);
    get.onsuccess = () => {
      const found = get.result;
      if (typeof found?.svg !== 'string') return resolve(null);
      store.put({ ...found, shown: Date.now() });
      resolve(found.svg);
    };
    get.onerror = () => resolve(null);
  });
}

/** @param {string} key @param {string} svg */
async function keep(key, svg) {
  const store = await keptStore();
  if (!store) return;
  store.put({ key, svg, shown: Date.now() });
  const count = store.count();
  count.onsuccess = () => {
    let extra = count.result - KEPT;
    if (extra <= 0) return;
    const oldest = store.index('shown').openCursor();
    oldest.onsuccess = () => {
      const cursor = oldest.result;
      if (!cursor || extra-- <= 0) return;
      cursor.delete();
      cursor.continue();
    };
  };
}

/** A chart's series colours, in the order Vega deals them: the scheme's accent first, then hues apart from it. */
const SERIES = ['--color-accent', '--color-family-2', '--color-warn', '--color-family-4', '--color-ok', '--color-family-3', '--color-family-5', '--color-danger', '--color-family-6', '--color-text-faint'];

/** @typedef {ReturnType<typeof schemeColours>} Colours */
/** The page's colour scheme as hex, which Mermaid and Vega take where CSS would not reach. */
function schemeColours() {
  /** @param {string} token @param {string} into @param {number} percent */
  const mix = (token, into, percent) => hexColor(`color-mix(in oklch, var(${token}), ${into} ${percent}%)`);
  return {
    ink: {
      text: hexColor('var(--color-text)'),
      dim: hexColor('var(--color-text-dim)'),
      faint: hexColor('var(--color-text-faint)'),
      line: mix('--color-surface', 'var(--color-text)', 12),
      grid: mix('--color-text', 'transparent', 93),
    },
    surface: {
      window: hexColor('var(--color-surface)'),
      raised: hexColor('var(--color-surface-raised)'),
      edge: mix('--color-surface', 'var(--color-text)', 22),
    },
    edge: mix('--color-text-faint', 'var(--color-accent)', 30),
    note: mix('--color-surface-raised', 'var(--color-accent)', 12),
    noteEdge: mix('--color-surface', 'var(--color-accent)', 40),
    cluster: mix('--color-text', 'transparent', 98),
    category: SERIES.map((token) => hexColor(`var(${token})`)),
  };
}
/** @param {string} size @param {Colours} c */
const mermaidCss = (size, c) => `
  .node rect, .node polygon, .node path, .node circle, .node ellipse, .cluster rect, .actor, .note, .labelBox { filter: none !important; }
  .node rect, .cluster rect, .actor, .note, .labelBox { rx: 8px; ry: 8px; }
  .node .label text, .nodeLabel, text.actor > tspan { font-weight: 500; }
  text.actor, text.actor > tspan, .messageText, .noteText, .noteText > tspan, .labelText, .loopText { font-size: ${size} !important; }
  .flowchart-link, .messageLine0, .messageLine1 { stroke-width: 1.25px; }
  .edgeLabel text, .edgeLabel tspan, .messageText { fill: ${c.ink.dim} !important; }
  .cluster rect { stroke-dasharray: 4 3; }
  .cluster-label text, .cluster-label tspan { fill: ${c.ink.faint} !important; }
  marker path, .arrowheadPath { fill: ${c.edge} !important; stroke: none !important; }
`;
const font = () => getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim() || 'monospace';
function textSize() {
  const probe = el('span');
  probe.style.fontSize = 'var(--text-sm)';
  document.body.append(probe);
  const size = getComputedStyle(probe).fontSize;
  probe.remove();
  return size;
}

/** @param {string} uri */
function localFile(uri) {
  if (!/^~?\//.test(uri) || uri.startsWith('//')) throw new Error(`only files on this machine can be loaded, not ${uri}`);
  return `/api/file?path=${encodeURIComponent(uri)}`;
}

// Whether this page is the phone's (phone.html, served at `/phone`): its daemon gives it images, never data files (daemon/server.js).
const onPhone = () => location.pathname === '/phone';

/** @param {string} uri */
function refusal(uri) {
  const name = uri.split('/').pop() || uri;
  return new Error(onPhone() ? `it reads a file on the Mac (${name}), which the phone cannot` : `it reads a file (${name}), and only charts an agent wrote may`);
}

// Settings a diagram's own directives and front matter may not change, beside those Mermaid locks itself (its `secure` list, which this one joins).
const MERMAID_LOCKED = ['theme', 'themeVariables', 'themeCSS', 'fontFamily', 'altFontFamily', 'htmlLabels', 'flowchart', 'sequence'];

/** @param {Colours} c */
function mermaidConfig(c) {
  const size = textSize();
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    secure: MERMAID_LOCKED,
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily: font(),
    themeVariables: {
      fontSize: size,
      fontFamily: font(),
      background: 'transparent',
      primaryColor: c.surface.raised,
      primaryBorderColor: c.surface.edge,
      primaryTextColor: c.ink.text,
      secondaryColor: c.surface.window,
      secondaryBorderColor: c.surface.edge,
      secondaryTextColor: c.ink.text,
      tertiaryColor: c.surface.window,
      tertiaryBorderColor: c.surface.edge,
      tertiaryTextColor: c.ink.text,
      mainBkg: c.surface.raised,
      nodeBorder: c.surface.edge,
      textColor: c.ink.text,
      titleColor: c.ink.text,
      lineColor: c.edge,
      clusterBkg: c.cluster,
      clusterBorder: c.surface.edge,
      edgeLabelBackground: c.surface.window,
      actorBkg: c.surface.raised,
      actorBorder: c.surface.edge,
      actorTextColor: c.ink.text,
      actorLineColor: c.ink.line,
      signalColor: c.edge,
      signalTextColor: c.ink.dim,
      labelBoxBkgColor: c.surface.raised,
      labelBoxBorderColor: c.surface.edge,
      labelTextColor: c.ink.text,
      loopTextColor: c.ink.dim,
      noteBkgColor: c.note,
      noteBorderColor: c.noteEdge,
      noteTextColor: c.ink.text,
      activationBkgColor: c.surface.raised,
      activationBorderColor: c.surface.edge,
    },
    themeCSS: mermaidCss(size, c),
    htmlLabels: false,
    flowchart: { useMaxWidth: false, htmlLabels: false, curve: 'basis', wrappingWidth: 200, nodeSpacing: 28, rankSpacing: 40, padding: 12 },
    sequence: {
      useMaxWidth: false,
      mirrorActors: false,
      actorFontFamily: font(),
      messageFontFamily: font(),
      noteFontFamily: font(),
      width: 120,
      height: 36,
      boxMargin: 8,
      actorMargin: 48,
      messageMargin: 36,
      diagramMarginX: 8,
      diagramMarginY: 8,
    },
  };
}

/** @type {Looks | null} Looks Mermaid was last given. */
let mermaidLooks = null;
let mermaidCount = 0;
let mermaidTurn = Promise.resolve();
/** @param {string} source @returns {Promise<string>} */
async function drawMermaid(source) {
  await load(SCRIPTS.mermaid);
  const mermaid = /** @type {any} */ (window).mermaid;
  const now = looks();
  const id = `md-mermaid-${++mermaidCount}`;
  const drawn = mermaidTurn.then(() => {
    if (mermaidLooks !== now) mermaid.initialize(now.mermaid);
    mermaidLooks = now;
    return mermaid.render(id, source);
  });
  mermaidTurn = drawn.catch(() => {});
  try {
    return (await drawn).svg;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'EncodingError') throw new Error('a picture in it did not load (Cockpit shows no pictures from the web)');
    throw err;
  }
}

/** @param {string} url */
function ownUrl(url) {
  const at = URL.parse(url, location.href);
  return at !== null && (at.protocol === 'data:' || at.origin === location.origin);
}

// A CSS value that could load something.
const OUTWARD = /url\s*\(\s*['"]?\s*(?!#)|\\/i;

/** @param {string} svg @returns {string} */
function contained(svg) {
  const template = document.createElement('template');
  template.innerHTML = svg;
  let changed = false;
  for (const node of template.content.querySelectorAll('*')) {
    for (const { name, value } of [...node.attributes]) {
      const link = name === 'href' || name === 'xlink:href';
      if (link ? node.localName !== 'a' && (value.startsWith('#') || ownUrl(value)) : !OUTWARD.test(value)) continue;
      node.removeAttribute(name);
      changed = true;
    }
  }
  return changed ? template.innerHTML : svg;
}

const LIVE_RENDERER = 'cockpit-svg';

/** @returns {Promise<{ vega: any, vegaLite: any }>} */
async function vegaLibs() {
  await load(SCRIPTS.vega);
  await load(SCRIPTS.vegaLite);
  const w = /** @type {any} */ (window);
  if (!w.vega.renderModule(LIVE_RENDERER)) w.vega.renderModule(LIVE_RENDERER, { handler: w.vega.SVGHandler, renderer: ownPaintRenderer(w.vega) });
  return { vega: w.vega, vegaLite: w.vegaLite };
}

/** @param {any} vega @returns {any} */
function ownPaintRenderer(vega) {
  /** @param {unknown} paint */
  const outward = (paint) => typeof paint === 'string' && OUTWARD.test(paint);
  return class extends vega.SVGRenderer {
    /** @param {Element} el @param {any} item */
    style(el, item) {
      const unpainted = item && (outward(item.fill) || outward(item.stroke));
      super.style(el, unpainted ? Object.create(item, { fill: { value: outward(item.fill) ? null : item.fill }, stroke: { value: outward(item.stroke) ? null : item.stroke } }) : item);
    }

    // A redraw can replace the elements the pointer's marks were put on (visual-live.js), so it says when it is done.
    /** @param {any} scene @param {any} markTypes */
    render(scene, markTypes) {
      super.render(scene, markTypes);
      this.element()?.dispatchEvent(new Event('drawn'));
      return this;
    }
  };
}

/** @param {Colours} c */
const vegaConfig = (c) => ({
  background: null,
  font: font(),
  view: { stroke: null, continuousWidth: 560, continuousHeight: 260 },
  range: { category: c.category },
  title: { color: c.ink.text, subtitleColor: c.ink.dim, anchor: 'start', fontSize: 13, fontWeight: 600, offset: 14 },
  axis: {
    domain: false,
    ticks: false,
    gridColor: c.ink.grid,
    labelColor: c.ink.faint,
    labelFontSize: 11,
    labelPadding: 6,
    titleColor: c.ink.dim,
    titleFontSize: 11,
    titleFontWeight: 500,
    titlePadding: 10,
  },
  axisX: { grid: false, domain: true, domainColor: c.ink.line },
  axisBand: { grid: false },
  legend: { labelColor: c.ink.dim, labelFontSize: 11, titleColor: c.ink.faint, titleFontSize: 11, titleFontWeight: 500, symbolType: 'circle', symbolSize: 60, symbolStrokeWidth: 0 },
  header: { labelColor: c.ink.dim, titleColor: c.ink.dim },
  line: { strokeWidth: 2, strokeCap: 'round', strokeJoin: 'round', interpolate: 'monotone' },
  point: { filled: true, size: 24 },
  bar: { cornerRadiusEnd: 3 },
  area: { fillOpacity: 0.18, line: true, interpolate: 'monotone' },
  arc: { stroke: c.surface.window, strokeWidth: 2 },
  text: { color: c.ink.text },
  rule: { color: c.ink.faint },
});

/**
 * @param {string} source
 * @param {boolean} dataFiles
 * @param {{ large: boolean }} [live] the pointer's interactions, added for a live view
 * @returns {Promise<{ view: any, errors: unknown[], reads: string[], added: Live | null }>}
 */
async function vegaView(source, dataFiles, live) {
  const spec = unstackLogScales(JSON.parse(source));
  const added = live ? liveSpec(spec, live.large) : null;
  const { vega, vegaLite } = await vegaLibs();
  const config = looks().vega;
  const compiled = safeSpec(vegaLite.compile(spec, { config: live ? { ...config, mark: { tooltip: true } } : config }).spec);
  const loader = vega.loader();
  /** @type {string[]} */
  const reads = [];
  /** @type {unknown[]} */
  const errors = [];
  loader.sanitize = (/** @type {string} */ uri, /** @type {any} */ options) => {
    if (options?.context === 'href') return Promise.reject(new Error('a chart opens no links'));
    if (!dataFiles || onPhone()) {
      const refused = refusal(uri);
      errors.push(refused);
      return Promise.reject(refused);
    }
    reads.push(uri);
    return Promise.resolve({ href: localFile(uri) });
  };
  /** @param {unknown[]} args */
  const failed = (...args) => void errors.push(args.find((a) => a instanceof Error) ?? args.join(' '));
  const logger = { level: () => logger, error: failed, warn: (/** @type {unknown[]} */ ...args) => args.some((a) => a instanceof Error) && failed(...args), info() {}, debug() {} };
  return { view: new vega.View(vega.parse(compiled), { loader, logger, renderer: LIVE_RENDERER, hover: true }), errors, reads, added };
}

/** @param {any} spec @returns {any} */
function unstackLogScales(spec) {
  if (Array.isArray(spec)) spec.forEach(unstackLogScales);
  else if (spec && typeof spec === 'object') {
    for (const channel of Object.values(spec.encoding ?? {})) {
      if (channel?.scale?.type === 'log' && !('stack' in channel)) channel.stack = false;
    }
    Object.values(spec).forEach(unstackLogScales);
  }
  return spec;
}

/** @param {string} source @param {boolean} dataFiles @returns {Promise<{ svg: string, lasting: boolean }>} */
async function drawVegaLite(source, dataFiles) {
  const { view, errors, reads } = await vegaView(source, dataFiles);
  try {
    const svg = await view.toSVG();
    if (errors.length) throw errors[0];
    return { svg, lasting: reads.length === 0 };
  } finally {
    view.finalize();
  }
}

/** @typedef {{ colours: Colours, mermaid: object, vega: object, key: string }} Looks */
/** @type {Looks | null} */
let settings = null;
function looks() {
  if (!settings) {
    const colours = schemeColours();
    const mermaid = mermaidConfig(colours);
    const vega = vegaConfig(colours);
    settings = { colours, mermaid, vega, key: hash(JSON.stringify([mermaid, vega])) };
  }
  return settings;
}

/** @type {WeakMap<Element, () => void>} How each drawn card draws itself again. */
const redraws = new WeakMap();
onScheme(() => {
  settings = null;
  for (const card of document.querySelectorAll('.md-visual-block')) redraws.get(card)?.();
});

/** @param {string} text */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** @param {VisualLang} lang @param {string} source @param {boolean} dataFiles */
function drawingKey(lang, source, dataFiles) {
  const ui = getDaemon().uiVersion();
  return { key: `${ui ?? ''}\n${looks().key}\n${dataFiles ? 'files' : ''}\n${lang}\n${source}`, lasting: ui !== null };
}

/**
 * @param {{ key: string, lasting: boolean }} at
 * @param {VisualLang} lang
 * @param {string} source
 * @param {boolean} dataFiles
 * @returns {Promise<string>}
 */
function drawing({ key, lasting }, lang, source, dataFiles) {
  let svg = drawings.get(key);
  if (!svg) {
    svg = (lasting ? kept(key) : Promise.resolve(null)).then(async (found) => {
      if (found !== null) return found;
      const drawn = lang === 'mermaid' ? { svg: await drawMermaid(source), lasting: true } : await drawVegaLite(source, dataFiles);
      const shown = contained(drawn.svg);
      if (lasting && drawn.lasting) void keep(key, shown);
      return shown;
    });
    drawings.set(key, svg);
  }
  return svg;
}

const NEAR = '100% 0px';
/** @type {Map<Element, () => void>} */
const waiting = new Map();
/** @type {IntersectionObserver | null} */
let nearing = null;
const SWEEP_MS = 10_000;
/** @type {ReturnType<typeof setInterval> | undefined} */
let sweeping;
function sweep() {
  for (const card of waiting.keys()) {
    if (card.isConnected) continue;
    nearing?.unobserve(card);
    waiting.delete(card);
  }
  idleIfDone();
}
// With no card waiting, the observer goes.
function idleIfDone() {
  if (waiting.size > 0) return;
  nearing?.disconnect();
  nearing = null;
  clearInterval(sweeping);
  sweeping = undefined;
}
/** @param {Element} card @param {() => void} draw */
function whenNear(card, draw) {
  nearing ??= new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        nearing?.unobserve(target);
        waiting.get(target)?.();
        waiting.delete(target);
      }
      idleIfDone();
    },
    { rootMargin: NEAR, scrollMargin: NEAR },
  );
  waiting.set(card, draw);
  nearing.observe(card);
  sweeping ??= setInterval(sweep, SWEEP_MS);
}

let drawingSheet = /** @type {CSSStyleSheet | null} */ (null);
function drawingStyle() {
  if (!drawingSheet) {
    drawingSheet = new CSSStyleSheet();
    drawingSheet.replaceSync('svg { display: block; max-width: 100%; height: auto; }');
  }
  return drawingSheet;
}

/**
 * @param {VisualLang} lang
 * @param {string} source
 * @param {{ dataFiles?: boolean }} [options]
 * @returns {HTMLElement}
 */
export function renderVisual(lang, source, { dataFiles = false } = {}) {
  const kind = lang === 'mermaid' ? 'diagram' : 'chart';
  const name = lang === 'mermaid' ? 'Diagram' : 'Chart';
  const card = el('div', 'md-visual-block');
  const box = el('div', `md-visual is-${lang}`);
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', name);
  card.append(box);
  /** @type {Promise<any> | null} The live chart pointing first mounts, which a redraw finalizes. */
  let live = null;
  /** @param {string} svg */
  const show = (svg) => {
    const view = box.attachShadow({ mode: 'open' });
    view.adoptedStyleSheets = [drawingStyle(), liveSheet()];
    view.innerHTML = svg; // Mermaid's sanitised output, or Vega's own: never the agent's markup
    fit(view);
    const larger = () => showLarger(lang, svg, source, dataFiles, name);
    const expand = button('md-table-copy md-visual-expand is-icon', undefined, larger);
    expand.setAttribute('aria-label', `Show this ${kind} larger`);
    expand.append(expandIcon());
    card.append(saveControl(svg, kind), expand);
    if (lang === 'vega-lite') box.addEventListener('pointerenter', () => void (live = mountChart(view, source, dataFiles, false)), { once: true });
    else {
      const drawing = view.querySelector('svg');
      if (drawing) traceDiagram(drawing);
      box.classList.add('is-zoomable');
    }
    let tapped = false;
    box.addEventListener('pointerdown', (e) => (tapped = e.pointerType === 'touch'));
    // A live chart answers its own clicks, and a tap on a diagram lights a node: the expand button opens those. A click no pointer made (detail 0) is assistive technology's.
    box.addEventListener('click', (e) => {
      if (e.detail !== 0 && (lang === 'vega-lite' || tapped || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
      if (!(document.getSelection()?.isCollapsed ?? true)) return;
      larger();
    });
    box.setAttribute('role', 'button');
    box.setAttribute('aria-label', `${name}: show it larger`);
    box.tabIndex = 0;
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      larger();
    });
    card.dispatchEvent(new Event('load'));
  };
  /** @param {unknown} err */
  const failed = (err) => {
    const code = renderCode(source, lang);
    card.replaceWith(code, el('p', 'md-visual-error', `Could not draw this ${kind}: ${err instanceof Error ? err.message : String(err)}`));
    code.dispatchEvent(new Event('load'));
  };
  const at = drawingKey(lang, source, dataFiles);
  const draw = () => void drawing(at, lang, source, dataFiles).then(show, failed);
  redraws.set(card, () => {
    void live?.then((chart) => chart.finalize(), () => {});
    card.replaceWith(renderVisual(lang, source, { dataFiles }));
  });
  if (drawings.has(at.key)) draw();
  else whenNear(card, draw);
  return card;
}

/** @param {string} svg @param {string} kind */
function saveControl(svg, kind) {
  const save = button('md-table-copy md-visual-save', 'Save');
  const report = copyReport(save, 'Save');
  /** @param {() => Promise<unknown>} act */
  const run = (act) => () => void act().catch(() => report('Save failed'));
  save.addEventListener('click', () =>
    openContextMenu(save, [
      { label: 'SVG file', run: run(async () => download(new Blob([svg], { type: 'image/svg+xml' }), `${kind}.svg`)) },
      { label: 'PNG file', run: run(async () => download(await pngOf(svg), `${kind}.png`)) },
      { label: 'Copy image', run: run(async () => navigator.clipboard.write([new ClipboardItem({ 'image/png': pngOf(svg) })]).then(() => report('Copied'))) },
    ]),
  );
  return save;
}

/** @param {Blob} blob @param {string} name */
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const PNG_SCALE = 2;

/** @param {string} svg @returns {Promise<Blob>} */
async function pngOf(svg) {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const box = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const width = Number(root.getAttribute('width')) || box[2] || 600;
  const height = Number(root.getAttribute('height')) || box[3] || 400;
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = el('canvas');
    canvas.width = Math.ceil(width * PNG_SCALE);
    canvas.height = Math.ceil(height * PNG_SCALE);
    const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
    ctx.fillStyle = looks().colours.surface.window;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('could not draw the image'))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

const MIN_SCALE = 0.7;

const MAX_HEIGHT = 0.6;

/** @param {ShadowRoot} view */
function fit(view) {
  const svg = view.querySelector('svg');
  const width = Number(svg?.getAttribute('width'));
  const height = Number(svg?.getAttribute('height'));
  if (!svg || !(width > 0) || !(height > 0)) return;
  const scale = Math.max(MIN_SCALE, Math.min(1, (innerHeight * MAX_HEIGHT) / height));
  svg.style.width = `${Math.round(width * scale)}px`;
  svg.style.minWidth = `${Math.round(width * MIN_SCALE)}px`;
}

/**
 * Replaces a chart's still drawing with a live one.
 * @param {ShadowRoot} root
 * @param {string} source
 * @param {boolean} dataFiles
 * @param {boolean} large
 * @returns {Promise<any>} the Vega view, for its owner to finalize
 */
async function mountChart(root, source, dataFiles, large) {
  const { view, added } = await vegaView(source, dataFiles, { large });
  const chart = el('div', 'chart');
  const drawn = el('div');
  chart.append(drawn);
  // Before the first run: setting a tooltip handler later resets the renderer, blank until something redraws.
  interact(view, chart, drawn, /** @type {Live} */ (added));
  await view.initialize(drawn).runAsync();
  root.replaceChildren(chart);
  if (!large) fit(root);
  return view;
}

/**
 * Shows a chart or diagram live in the image viewer: a chart redrawn to fill it, a diagram zoomed and panned by the pointer.
 * @param {VisualLang} lang
 * @param {string} svg
 * @param {string} source
 * @param {boolean} dataFiles
 * @param {string} name
 */
function showLarger(lang, svg, source, dataFiles, name) {
  const host = el('div', 'image-viewer-drawing');
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', name);
  const root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [drawingStyle(), liveSheet()];
  root.innerHTML = svg;
  const drawing = root.querySelector('svg');
  if (drawing) fillViewer(drawing);
  /** @type {any} */
  let chart = null;
  let closed = false;
  showLive(host, name, () => {
    closed = true;
    chart?.finalize();
  });
  if (lang === 'mermaid') {
    if (!drawing) return;
    traceDiagram(drawing);
    panZoom(drawing);
    return;
  }
  void mountChart(root, source, dataFiles, true).then((view) => {
    if (closed) view.finalize();
    else chart = view;
  });
}
