/**
 * Charts for the Stats window (ui/stats.js): columns (stacked or not), bars, a donut, a gauge, a calendar and a punch card, drawn as SVG or plain boxes in the theme's colours; nothing pops up, so each chart's card names what the pointer is on in its caption.
 *
 * Series take the classes `stats-s0` to `stats-s6` and calendar cells `stats-l0` to `stats-l4`
 * (styles/stats.css colours them). A mark the pointer can name carries `data-i`, its index.
 */
import { el, svg } from '../ui/dom.js';

/** Says what the pointer is on, or null as it leaves: the card's caption. @typedef {(text: string | null) => void} Say */
/** `series`: its colour (`stats-s<n>`), else its place among the slices. @typedef {{ label: string, value: number, series?: number }} Slice */

/** @param {number[]} values */
const total = (values) => values.reduce((a, b) => a + b, 0);

/**
 * Has the marks in `node` (those with `data-i`) say what they are while pointed at.
 * @template {Element} E @param {E} node @param {(i: number) => string} describe @param {Say} say @param {(i: number) => void} [select] @returns {E}
 */
function pointable(node, describe, say, select) {
  const markFor = (/** @type {Event} */ event) => event.target instanceof Element ? event.target.closest('[data-i]') : null;
  node.addEventListener('pointerover', (event) => {
    const mark = markFor(event);
    say(mark ? describe(Number(mark.getAttribute('data-i'))) : null);
  });
  if (select) node.addEventListener('click', (event) => {
    const mark = markFor(event);
    if (mark) select(Number(mark.getAttribute('data-i')));
  });
  node.addEventListener('pointerleave', () => say(null));
  return node;
}

/**
 * A chart in a card: its title, a caption naming what the pointer is on (`rest` otherwise), and
 * what `draw` makes, given that caption to speak through.
 * @param {string} title @param {string} rest @param {(say: Say) => Element} draw
 */
export function card(title, rest, draw) {
  const caption = el('span', 'stats-caption', rest);
  const figure = el('figure', 'stats-chart');
  const head = el('figcaption', 'stats-chart-head');
  head.append(el('span', 'stats-chart-title', title), caption);
  figure.append(head, draw((text) => (caption.textContent = text ?? rest)));
  return figure;
}

/**
 * Columns, left to right, each a stack of its series' values (one value: plain columns), scaled to
 * the tallest; the chart stretches to its box.
 * @param {number[][]} stacks @param {(i: number) => string} describe @param {Say} say @param {(i: number) => void} [select]
 */
export function columns(stacks, describe, say, select) {
  const height = 100;
  const max = Math.max(1e-9, ...stacks.map(total));
  const chart = svg('svg', { class: 'stats-columns', viewBox: `0 0 ${stacks.length * 10} ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  stacks.forEach((stack, i) => {
    const column = svg('g', { 'data-i': String(i) });
    column.append(svg('rect', { class: 'stats-hit', x: String(i * 10), y: '0', width: '10', height: String(height) }));
    let top = height;
    stack.forEach((value, s) => {
      const h = (value / max) * (height - 4);
      if (h <= 0) return;
      top -= h;
      column.append(svg('rect', { class: `stats-s${s}`, x: String(i * 10 + 1.5), y: String(top), width: '7', height: String(h) }));
    });
    chart.append(column);
  });
  return pointable(chart, describe, say, select);
}

/**
 * Bars across, longest first as given, each with its label and value; `part` (0–1) marks a share
 * of a bar apart (the calls that failed, say).
 * @param {Array<{ label: string, value: number, part?: number, note?: string }>} items @param {(value: number) => string} format
 */
export function bars(items, format) {
  const max = Math.max(1e-9, ...items.map((item) => item.value));
  const list = el('ol', 'stats-bars');
  for (const item of items) {
    const row = el('li', 'stats-bar');
    const fill = el('span', 'stats-bar-fill');
    fill.style.setProperty('--size', `${(100 * item.value) / max}%`);
    if (item.part) fill.style.setProperty('--part', `${Math.min(100, 100 * item.part)}%`);
    const label = el('span', 'stats-bar-label', item.label);
    if (item.note) label.append(el('span', 'stats-bar-note', item.note));
    row.append(fill, label, el('span', 'stats-bar-value', format(item.value)));
    list.append(row);
  }
  return list;
}

/**
 * A donut of `slices` with its legend, each slice in its series' colour (the last, `stats-s6`, for
 * what is left over), its share said in the legend and in the caption as it is pointed at.
 * @param {Slice[]} slices @param {(value: number) => string} format @param {Say} say
 */
export function donut(slices, format, say) {
  const sum = Math.max(1e-9, total(slices.map((s) => s.value)));
  const box = el('div', 'stats-donut');
  // r = 100 / 2π: the circle's length is 100, so a share is its dash.
  const ring = svg('svg', { viewBox: '0 0 42 42', 'aria-hidden': 'true' });
  ring.append(svg('circle', { class: 'stats-donut-track', cx: '21', cy: '21', r: '15.9155' }));
  let start = 0;
  slices.forEach((slice, i) => {
    const share = (100 * slice.value) / sum;
    ring.append(svg('circle', { class: `stats-donut-slice stats-s${slice.series ?? Math.min(i, 6)}`, 'data-i': String(i), cx: '21', cy: '21', r: '15.9155', 'stroke-dasharray': `${share} ${100 - share}`, 'stroke-dashoffset': String(25 - start) }));
    start += share;
  });
  const legend = el('ul', 'stats-legend');
  slices.forEach((slice, i) => {
    const row = el('li', 'stats-legend-row');
    row.dataset.i = String(i);
    row.append(el('span', `stats-swatch stats-s${slice.series ?? Math.min(i, 6)}`), el('span', 'stats-legend-label', slice.label), el('span', 'stats-legend-value', `${format(slice.value)} · ${Math.round((100 * slice.value) / sum)}%`));
    legend.append(row);
  });
  const describe = (/** @type {number} */ i) => `${slices[i].label}: ${format(slices[i].value)}, ${((100 * slices[i].value) / sum).toFixed(1)}%`;
  box.append(pointable(ring, describe, say), pointable(legend, describe, say));
  return box;
}

/** A half ring filled to `score` of 100, the score in its middle. @param {number} score */
export function gauge(score) {
  const box = el('div', 'stats-gauge');
  const arc = 'M 6 46 A 40 40 0 0 1 86 46';
  const dial = svg('svg', { viewBox: '0 0 92 50', 'aria-hidden': 'true' });
  dial.append(svg('path', { class: 'stats-gauge-track', d: arc, pathLength: '100' }), svg('path', { class: 'stats-gauge-fill', d: arc, pathLength: '100', 'stroke-dasharray': `${score} 100` }));
  box.append(dial, el('span', 'stats-gauge-score', String(score)));
  return box;
}

/**
 * A calendar of the days given, a column per week (Monday on top), the latest on the right, each
 * day shaded by its count among the others (four steps), months named over their first week.
 * @param {string[]} days local days (`YYYY-MM-DD`), oldest first, starting on a Monday
 * @param {(day: string) => number} count @param {(i: number) => string} describe @param {Say} say
 */
export function calendar(days, count, describe, say) {
  const weeks = Math.ceil(days.length / 7);
  const top = 9;
  const chart = svg('svg', { class: 'stats-calendar', viewBox: `0 0 ${weeks * 12} ${top + 7 * 12}`, 'aria-hidden': 'true' });
  const counts = days.map(count);
  const sorted = counts.filter((n) => n > 0).sort((a, b) => a - b);
  /** The count at quantile `q` of the days with any. @param {number} q */
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const steps = [at(0.25), at(0.5), at(0.75)];
  let month = '';
  days.forEach((day, i) => {
    const week = Math.floor(i / 7);
    const n = counts[i];
    const level = n === 0 ? 0 : 1 + steps.filter((s) => n > s).length;
    chart.append(svg('rect', { class: `stats-l${level}`, 'data-i': String(i), x: String(week * 12), y: String(top + (i % 7) * 12), width: '10', height: '10', rx: '2' }));
    if (i % 7 === 0 && day.slice(0, 7) !== month) {
      month = day.slice(0, 7);
      const label = svg('text', { class: 'stats-axis', x: String(week * 12), y: '7' });
      label.textContent = new Date(`${day}T12:00`).toLocaleDateString(undefined, { month: 'short' });
      chart.append(label);
    }
  });
  return pointable(chart, describe, say);
}

/** Weekdays as the punch card names its rows, Monday first. */
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * A week's hours, Monday on top and midnight on the left, each a dot sized by its count.
 * @param {number[]} hours 168 counts, Monday 0:00 first @param {(i: number) => string} describe @param {Say} say
 */
export function punchcard(hours, describe, say) {
  const left = 24;
  const max = Math.max(1, ...hours);
  const chart = svg('svg', { class: 'stats-punchcard', viewBox: `0 0 ${left + 24 * 12} ${7 * 12 + 12}`, 'aria-hidden': 'true' });
  WEEKDAYS.forEach((name, d) => {
    const label = svg('text', { class: 'stats-axis', x: '0', y: String(d * 12 + 9) });
    label.textContent = name;
    chart.append(label);
  });
  for (const h of [0, 6, 12, 18]) {
    const label = svg('text', { class: 'stats-axis', x: String(left + h * 12 + 1), y: String(7 * 12 + 10) });
    label.textContent = `${h}h`;
    chart.append(label);
  }
  hours.forEach((n, i) => {
    const x = left + (i % 24) * 12;
    const y = Math.floor(i / 24) * 12;
    const cell = svg('g', { 'data-i': String(i) });
    cell.append(svg('rect', { class: 'stats-hit', x: String(x), y: String(y), width: '12', height: '12' }));
    if (n > 0) cell.append(svg('circle', { class: 'stats-dot', cx: String(x + 6), cy: String(y + 6), r: String(1 + 4.5 * Math.sqrt(n / max)) }));
    chart.append(cell);
  });
  return pointable(chart, describe, say);
}
