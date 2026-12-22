/** Charts and diagrams that answer the pointer: a crosshair, a hover card, a legend pick, zoom and a traced diagram. */
import { el } from '../ui/dom.js';
import { viewerRoom } from '../ui/image-viewer.js';

/** @typedef {{ name: string }} Crosshair What a line or area chart's crosshair names a lone series by */
/** @typedef {{ crosshair: Crosshair | null, zoom: boolean }} Live What Cockpit added to a chart's spec */
/** @typedef {{ colour?: string, name: string, value: string }} Row */

const RANGE_MARKS = new Set(['line', 'area', 'trail']);
const SERIES = ['color', 'stroke', 'fill'];
const COMPOSED = ['facet', 'repeat', 'concat', 'hconcat', 'vconcat'];
const FACETS = ['row', 'column', 'facet'];
const TIP = ['field', 'type', 'timeUnit', 'aggregate', 'bin', 'format', 'formatType'];
const ZOOM = { name: 'cockpit_zoom', select: { type: 'interval', encodings: ['x'] }, bind: 'scales' };

/** @param {any} unit */
const markType = (unit) => (typeof unit.mark === 'string' ? unit.mark : unit.mark?.type);
/** @param {any} def @returns {any} */
const fieldDef = (def) => (def && typeof def === 'object' && typeof def.field === 'string' ? def : null);
/** @param {any} spec */
const faceted = (spec) => FACETS.some((channel) => spec.encoding?.[channel]);

/** @param {any} spec @returns {any[] | null} */
function units(spec) {
  if (!spec || typeof spec !== 'object' || COMPOSED.some((key) => key in spec) || faceted(spec)) return null;
  if (spec.mark) return [spec];
  if (Array.isArray(spec.layer) && spec.layer.every((/** @type {any} */ layer) => layer?.mark && !faceted(layer))) return spec.layer;
  return null;
}

/** @param {any} def @param {string} title */
function tip(def, title) {
  /** @type {Record<string, unknown>} */
  const field = { title };
  for (const key of TIP) if (key in def) field[key] = def[key];
  if (title === 'x' && def.type === 'temporal' && !def.timeUnit && !def.format) field.format = '%a, %b %-d, %Y';
  return field;
}

/** @param {any} x */
const continuous = (x) => (x.type === 'temporal' || x.type === 'quantitative') && !x.bin && !['band', 'point', 'ordinal'].includes(x.scale?.type);

/** @param {any[]} layers @param {any} spec */
const scalesBound = (layers, spec) => [spec, ...layers].some((unit) => Array.isArray(unit.params) && unit.params.some((/** @type {any} */ param) => param?.bind === 'scales'));

/** @param {any} spec */
function sizeForViewer(spec) {
  const room = viewerRoom();
  const aspect = typeof spec.width === 'number' && typeof spec.height === 'number' && spec.height > 0 ? spec.width / spec.height : 560 / 260;
  const width = Math.min(room.width, room.height * aspect);
  spec.width = Math.round(width);
  spec.height = Math.round(width / aspect);
  spec.autosize ??= { type: 'fit', contains: 'padding' };
}

/**
 * Adds to an agent's chart what its live view needs, only where it is a single or layered view, and leaves any other spec as written.
 * @param {any} spec
 * @param {boolean} large
 * @returns {Live}
 */
export function liveSpec(spec, large) {
  const layers = units(spec);
  /** @type {Live} */
  const live = { crosshair: null, zoom: false };
  if (!layers) return live;
  const zoomable = large && !scalesBound(layers, spec);
  for (const unit of layers) {
    const encoding = { ...(unit === spec ? {} : spec.encoding), ...unit.encoding };
    const x = fieldDef(encoding.x);
    const y = fieldDef(encoding.y);
    if (!x || !y) continue;
    if (RANGE_MARKS.has(markType(unit)) && !encoding.tooltip) {
      const series = SERIES.map((channel) => fieldDef(encoding[channel])).find(Boolean);
      unit.encoding = { ...unit.encoding, tooltip: [tip(x, 'x'), tip(y, 'y'), ...(series ? [tip(series, 'series')] : [])] };
      live.crosshair ??= { name: typeof y.title === 'string' ? y.title : y.field };
    }
    if (zoomable && !live.zoom && continuous(x)) {
      unit.params = [...(Array.isArray(unit.params) ? unit.params : []), ZOOM];
      live.zoom = true;
    }
  }
  if (large) sizeForViewer(spec);
  return live;
}

/** @param {EventTarget | null} node @returns {any} */
function itemOf(node) {
  const item = /** @type {any} */ (node)?.__data__;
  return Array.isArray(item) ? item[0] : item;
}

/** @param {unknown} paint */
const painted = (paint) => typeof paint === 'string' && paint !== 'transparent' && paint !== 'none';
/** @param {any} item @returns {string | undefined} */
const colourOf = (item) => (painted(item?.fill) ? item.fill : painted(item?.stroke) ? item.stroke : undefined);
/** @param {any} item @param {string} colour */
const wears = (item, colour) => item?.fill === colour || item?.stroke === colour;

/** @param {any} entry a legend entry's group item @returns {string | undefined} */
const entryColour = (entry) => colourOf(entry?.items?.find((/** @type {any} */ mark) => mark.role === 'legend-symbol')?.items[0]);
/** @param {any} entry */
function pickable(entry) {
  const colours = entry?.mark?.items?.map(entryColour) ?? [];
  return colours.length > 0 && colours.every(Boolean) && new Set(colours).size === colours.length;
}

/** @param {any} mark @param {(mark: any) => void} visit */
function eachMark(mark, visit) {
  visit(mark);
  if (mark.marktype === 'group') for (const group of mark.items) for (const child of group.items ?? []) eachMark(child, visit);
}

/** @param {any} root @returns {{ x: number, y: number, colour: string | undefined, tip: any }[]} */
function seriesPoints(root) {
  /** @type {{ x: number, y: number, colour: string | undefined, tip: any }[]} */
  const points = [];
  eachMark(root, (mark) => {
    if (mark.role !== 'mark' || !RANGE_MARKS.has(mark.marktype)) return;
    let dx = 0;
    let dy = 0;
    for (let group = mark.group; group; group = group.mark?.group) {
      dx += group.x || 0;
      dy += group.y || 0;
    }
    for (const item of mark.items) {
      if (item.tooltip && typeof item.tooltip === 'object' && 'x' in item.tooltip) points.push({ x: item.x + dx, y: item.y + dy, colour: painted(item.stroke) ? item.stroke : colourOf(item), tip: item.tooltip });
    }
  });
  return points;
}

const NUMBER = /^[-+−]?[\d.,\s]+%?$/;
const PLAIN = /^-?\d+\.\d{3,}$/;
const short = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const small = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 3 });

// Vega-Lite leaves a computed value (a mean, a ratio) at full precision unless the agent gave a format.
/** @param {unknown} value */
function tidy(value) {
  const text = String(value);
  if (!PLAIN.test(text)) return text;
  const number = Number(text);
  return (Math.abs(number) >= 1 ? short : small).format(number);
}

/** @param {unknown} value @param {string | undefined} colour @returns {{ head: string, colour?: string, rows: Row[] }} */
function describe(value, colour) {
  if (!value || typeof value !== 'object') return { head: String(value), colour, rows: [] };
  const entries = Object.entries(value).map(([name, v]) => ({ name, value: tidy(v) }));
  const at = entries.findIndex((entry) => !NUMBER.test(entry.value));
  return { head: at < 0 ? '' : entries[at].value, colour, rows: entries.filter((_, i) => i !== at) };
}

const EDGE = 8;
const GAP = 14;

/** @param {HTMLElement} host */
function valueCard(host) {
  const card = el('div', 'value-card');
  card.popover = 'manual';
  host.append(card);
  return {
    /** @param {{ head: string, colour?: string, rows: Row[] }} shown @param {number} x @param {number} y */
    show({ head, colour, rows }, x, y) {
      const top = el('div', 'value-card-head');
      if (head && colour) top.append(dot(colour));
      if (head) top.append(head);
      card.replaceChildren(...(head ? [top] : []), ...rows.map(row));
      if (!card.matches(':popover-open')) card.showPopover();
      const { width, height } = card.getBoundingClientRect();
      const room = document.documentElement;
      const left = x + GAP + width > room.clientWidth - EDGE ? x - GAP - width : x + GAP;
      const above = y + GAP + height > room.clientHeight - EDGE ? y - GAP - height : y + GAP;
      card.style.left = `${Math.max(EDGE, left)}px`;
      card.style.top = `${Math.max(EDGE, above)}px`;
    },
    hide() {
      if (card.matches(':popover-open')) card.hidePopover();
    },
  };
}

/** @param {string} colour */
function dot(colour) {
  const node = el('span', 'value-card-dot');
  node.style.background = colour;
  return node;
}

/** @param {Row} entry */
function row({ colour, name, value }) {
  const line = el('div', 'value-card-row');
  line.append(colour ? dot(colour) : el('span'), el('span', '', name), el('b', '', value));
  return line;
}

/**
 * Wires a live chart: its card, hover, legend pick and crosshair.
 * @param {any} view the Vega view, drawn into `drawn`
 * @param {HTMLElement} chart what holds the drawing and its overlays
 * @param {HTMLElement} drawn
 * @param {Live} live
 */
export function interact(view, chart, drawn, live) {
  const { crosshair } = live;
  const card = valueCard(chart);
  const guide = el('div', 'guide');
  guide.hidden = true;
  const dots = el('div', 'dots');
  chart.append(guide, dots);
  chart.classList.toggle('is-zoomable', live.zoom);
  /** @type {string | null} */
  let picked = null;
  let touching = false;
  /** @type {Element | null} */
  let lit = null;
  /** @type {ReturnType<typeof seriesPoints> | null} */
  let points = null;
  /** @type {PointerEvent | null} */
  let traced = null;

  // A mark Vega splits into groups (stacked bars with rounded ends, facets) keeps its name in each.
  /** @param {Element | null} node */
  const light = (node) => {
    if (node === lit) return;
    lit?.classList.remove('is-lit');
    lit = node?.parentElement?.matches('.role-mark') ? node : null;
    lit?.classList.add('is-lit');
    const mark = itemOf(lit)?.mark;
    for (const other of drawn.querySelectorAll('.role-mark > *')) {
      const its = itemOf(other)?.mark;
      other.classList.toggle('is-dim', !!mark && other !== lit && (its === mark || (its?.name !== undefined && its?.name === mark.name)));
    }
  };
  // A card a tap left open goes with the next touch outside the chart.
  /** @param {PointerEvent} event */
  const away = (event) => event.composedPath().includes(chart) || clear();
  const clear = () => {
    card.hide();
    light(null);
    guide.hidden = true;
    dots.replaceChildren();
    traced = null;
    removeEventListener('scroll', clear, true);
    removeEventListener('pointerdown', away, true);
  };
  /** @param {{ head: string, colour?: string, rows: Row[] }} shown @param {MouseEvent} event */
  const showCard = (shown, event) => {
    card.show(shown, event.clientX, event.clientY);
    addEventListener('scroll', clear, { capture: true, passive: true });
    addEventListener('pointerdown', away, true);
  };

  /** @param {MouseEvent} event @param {any} item @param {unknown} value */
  const hover = (event, item, value) => {
    if (crosshair) return;
    if (value == null || item?.mark?.role !== 'mark') return touching ? undefined : clear();
    light(itemOf(event.target) === item ? /** @type {Element} */ (event.target) : null);
    showCard(describe(value, colourOf(item)), event);
  };
  view.tooltip((/** @type {unknown} */ _handler, /** @type {MouseEvent} */ event, /** @type {any} */ item, /** @type {unknown} */ value) => hover(event, item, value));

  /** @param {PointerEvent} event */
  const trace = (event) => {
    const svg = drawn.querySelector('svg');
    if (!crosshair || !svg) return;
    const box = svg.getBoundingClientRect();
    const scale = box.width / (Number(svg.getAttribute('width')) || box.width);
    const [ox, oy] = view.origin();
    const x = (event.clientX - box.left) / scale - ox;
    const y = (event.clientY - box.top) / scale - oy;
    const height = view.signal('height');
    if (x < 0 || x > view.signal('width') || y < 0 || y > height) return clear();
    points ??= seriesPoints(view.scenegraph().root);
    const shown = points.filter((point) => !picked || point.colour === picked);
    let nearest = Infinity;
    for (const point of shown) if (Math.abs(point.x - x) < Math.abs(nearest - x)) nearest = point.x;
    const seen = new Set();
    const here = shown
      .filter((point) => Math.abs(point.x - nearest) < 0.5 && !seen.has(`${point.colour}|${Math.round(point.y)}`) && seen.add(`${point.colour}|${Math.round(point.y)}`))
      .sort((a, b) => a.y - b.y);
    if (!here.length) return clear();
    traced = event;
    guide.hidden = false;
    guide.style.left = `${(ox + nearest) * scale}px`;
    guide.style.top = `${oy * scale}px`;
    guide.style.height = `${height * scale}px`;
    dots.replaceChildren(
      ...here.map((point) => {
        const mark = el('span', 'dot');
        mark.style.left = `${(ox + point.x) * scale}px`;
        mark.style.top = `${(oy + point.y) * scale}px`;
        if (point.colour) mark.style.background = point.colour;
        return mark;
      }),
    );
    const rows = here.map((point) => ({ colour: point.colour, name: String(point.tip.series ?? crosshair.name), value: tidy(point.tip.y) }));
    showCard({ head: String(here[0].tip.x), rows }, event);
  };

  const showPick = () => {
    for (const node of drawn.querySelectorAll('.role-mark > *')) node.classList.toggle('is-faded', !!picked && !wears(itemOf(node), picked));
    for (const node of drawn.querySelectorAll('.role-legend-symbol > *, .role-legend-label > *')) {
      const entry = itemOf(node)?.mark?.group;
      node.classList.toggle('is-faded', !!picked && pickable(entry) && entryColour(entry) !== picked);
    }
  };
  const findPickable = () => {
    const symbol = itemOf(drawn.querySelector('.role-legend-symbol > *'));
    chart.classList.toggle('is-pickable', pickable(symbol?.mark?.group));
  };
  findPickable();

  drawn.addEventListener('drawn', () => {
    points = null;
    findPickable();
    showPick();
    if (traced) trace(traced);
  });
  chart.addEventListener(
    'pointerdown',
    (event) => {
      touching = event.pointerType === 'touch';
      if (!touching) return;
      const target = /** @type {Element} */ (event.target);
      if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
      if (crosshair) return trace(event);
      const item = itemOf(target);
      if (item?.mark?.role === 'mark' && item.tooltip != null) hover(event, item, item.tooltip);
      else clear();
    },
    true,
  );
  chart.addEventListener('pointermove', (event) => {
    touching = event.pointerType === 'touch';
    trace(event);
  });
  chart.addEventListener('pointerleave', () => touching || clear());
  chart.addEventListener('click', (event) => {
    const item = itemOf(event.target);
    const role = item?.mark?.role;
    if (role === 'legend-symbol' || role === 'legend-label') {
      const entry = item.mark.group;
      if (!pickable(entry)) return;
      const colour = entryColour(entry) ?? null;
      picked = picked === colour ? null : colour;
    } else if (picked && role !== 'mark') picked = null;
    else return;
    showPick();
    if (traced) trace(traced);
  });
}

/** @param {string} id @param {Map<string, Element>} nodes @returns {[string, string] | null} */
function linkEnds(id, nodes) {
  const body = /^L_(.+)_\d+$/.exec(id)?.[1] ?? '';
  for (let at = body.indexOf('_'); at > 0; at = body.indexOf('_', at + 1)) {
    const from = body.slice(0, at);
    const to = body.slice(at + 1);
    if (nodes.has(from) && nodes.has(to)) return [from, to];
  }
  return null;
}

/**
 * Lights a flowchart's node under the pointer and the links that meet it, dimming the rest; other diagrams stay as drawn.
 * @param {SVGSVGElement} svg
 */
export function traceDiagram(svg) {
  /** @type {Map<string, Element>} */
  const nodes = new Map();
  for (const node of svg.querySelectorAll('g.node')) {
    const name = /flowchart-(.+)-\d+$/.exec(node.id)?.[1];
    if (name) nodes.set(name, node);
  }
  /** @type {Map<Element, Element[]>} */
  const links = new Map();
  for (const path of svg.querySelectorAll('path.flowchart-link[data-id]')) {
    const id = path.getAttribute('data-id') ?? '';
    const ends = linkEnds(id, nodes);
    if (!ends) continue;
    const label = svg.querySelector(`.edgeLabel .label[data-id="${CSS.escape(id)}"]`)?.closest('.edgeLabel');
    for (const end of ends) {
      const node = /** @type {Element} */ (nodes.get(end));
      links.set(node, [...(links.get(node) ?? []), path, ...(label ? [label] : [])]);
    }
  }
  if (!links.size) return;
  /** @type {Element | null} */
  let shown = null;
  /** @param {EventTarget | null} target */
  const trace = (target) => {
    const node = target instanceof Element ? target.closest('g.node') : null;
    if (node === shown) return;
    for (const was of svg.querySelectorAll('.is-lit')) was.classList.remove('is-lit');
    svg.classList.toggle('is-tracing', !!node);
    node?.classList.add('is-lit');
    for (const link of (node && links.get(node)) ?? []) link.classList.add('is-lit');
    shown = node;
  };
  svg.addEventListener('pointerover', (event) => event.pointerType === 'touch' || trace(event.target));
  svg.addEventListener('pointerleave', (event) => event.pointerType === 'touch' || trace(null));
  svg.addEventListener('pointerdown', (event) => event.pointerType === 'touch' && trace(event.target));
}

/** @type {CSSStyleSheet | null} */
let sheet = null;
/** Styles for a live drawing's shadow root, where the page's stylesheets do not reach. */
export function liveSheet() {
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      .chart { position: relative; touch-action: pan-y; }
      .chart.is-zoomable { touch-action: none; }
      :is(.role-mark, .role-legend-symbol, .role-legend-label) > * { transition: opacity 120ms; }
      .role-mark > .is-dim { opacity: 0.35; }
      .role-mark > .is-faded:not(.is-lit) { opacity: 0.12; }
      :is(.role-legend-symbol, .role-legend-label) > .is-faded { opacity: 0.35; }
      .is-pickable :is(.role-legend-symbol, .role-legend-label) > * { cursor: pointer; pointer-events: auto; }
      .guide { position: absolute; width: 0; border-left: 1px dashed var(--color-line-focus); pointer-events: none; }
      .dot { position: absolute; width: 8px; height: 8px; translate: -50% -50%; border-radius: 50%; box-shadow: 0 0 0 2px var(--color-inset); pointer-events: none; }
      .value-card {
        inset: auto; margin: 0; padding: 8px 10px; min-width: 120px; max-width: 280px;
        border: 1px solid var(--color-line-strong); border-radius: 10px;
        background: var(--color-surface-raised); box-shadow: 0 8px 24px -8px var(--shadow-depth);
        color: var(--color-text-dim); font: 12px / 1.5 var(--font-ui); pointer-events: none;
      }
      .value-card-head { display: flex; align-items: center; gap: 6px; color: var(--color-text-faint); }
      .value-card-head + .value-card-row { margin-top: 4px; }
      .value-card-row { display: grid; grid-template-columns: 8px 1fr auto; align-items: center; gap: 8px; }
      .value-card-row > :nth-child(2) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .value-card-row > b { color: var(--color-text); font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
      .value-card-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; }
      svg.is-tracing .node:not(.is-lit) { opacity: 0.35; }
      svg.is-tracing .flowchart-link:not(.is-lit), svg.is-tracing .edgeLabel:not(.is-lit) { opacity: 0.25; }
      .node, .flowchart-link, .edgeLabel { transition: opacity 120ms; }
      .node.is-lit :is(rect, polygon, path, circle, ellipse) { stroke: var(--color-accent) !important; }
      .flowchart-link.is-lit { stroke: var(--color-accent) !important; stroke-width: 2px !important; }
    `);
  }
  return sheet;
}
