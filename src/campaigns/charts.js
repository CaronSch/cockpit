/** SVG frontier and Pareto charts for the Campaigns window. */
import { el, svg } from '../ui/dom.js';
import { pointable } from '../stats/charts.js';

/** @typedef {{ elapsed_secs: number, gain_pct: number, lower_ci_pct?: number, upper_ci_pct?: number, candidate_hash?: string }} FrontierPoint */
/** @typedef {{ label: string, tier: string, net_loc: number, gain_pct: number }} ParetoPoint */

/** @param {number} totalSeconds */
export function formatDuration(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

/** @param {number | null | undefined} gainPct */
export function formatGain(gainPct) {
  if (gainPct === null || gainPct === undefined || !Number.isFinite(gainPct)) return '—';
  return `${gainPct > 0 ? '+' : ''}${gainPct.toFixed(2)}%`;
}

/** @param {number} delta */
export function formatSignedLoc(delta) {
  if (!Number.isFinite(delta) || delta === 0) return '0 LOC';
  return `${delta > 0 ? '+' : ''}${Math.round(delta)} LOC`;
}

/** @param {Record<string, string>} attrs @param {string} text */
function svgText(attrs, text) {
  const node = svg('text', attrs);
  node.textContent = text;
  return node;
}

/**
 * @param {string} title
 * @param {string} rest
 * @param {HTMLElement[]} legend
 * @param {(say: (text: string | null) => void) => Element} draw
 */
function chartCard(title, rest, legend, draw) {
  const caption = el('span', 'camp-chart-caption', rest);
  const figure = el('figure', 'camp-chart');
  const head = el('figcaption', 'camp-chart-head');
  const right = el('span', 'camp-chart-meta');
  if (legend?.length) right.append(...legend);
  right.append(caption);
  head.append(el('span', 'camp-chart-title', title), right);
  figure.append(head, draw((text) => (caption.textContent = text ?? rest)));
  return figure;
}

/** @param {string} cls @param {string} label */
const legendChip = (cls, label) => {
  const item = el('span', 'camp-legend-item');
  item.append(el('span', `camp-legend-dot ${cls}`), label);
  return item;
};

/** @param {readonly FrontierPoint[]} screened @param {readonly FrontierPoint[]} confirmed */
export function frontierChart(screened, confirmed) {
  const all = [...screened, ...confirmed];
  const legend = [legendChip('is-screened', 'Screened'), legendChip('is-confirmed', 'Confirmed')];
  if (!all.length) {
    return chartCard('Frontier Progress', '', legend, () => el('div', 'camp-chart-empty', 'Waiting for first evaluated candidate…'));
  }

  const width = 460;
  const height = 186;
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxSecs = Math.max(60, ...all.map((p) => p.elapsed_secs));
  const gains = all.flatMap((p) => [p.gain_pct, p.lower_ci_pct ?? p.gain_pct, p.upper_ci_pct ?? p.gain_pct]);
  const minGain = Math.min(0, ...gains);
  const maxGain = Math.max(5, ...gains);
  const gainSpan = Math.max(1, maxGain - minGain);

  const sx = (/** @type {number} */ s) => padL + (s / maxSecs) * plotW;
  const sy = (/** @type {number} */ g) => padT + ((maxGain - g) / gainSpan) * plotH;
  const poly = (/** @type {readonly FrontierPoint[]} */ pts) => pts.map((p) => `${sx(p.elapsed_secs).toFixed(1)},${sy(p.gain_pct).toFixed(1)}`).join(' ');

  /** @type {string[]} */
  const descriptions = [];
  const best = Math.max(...all.map((p) => p.gain_pct));

  return chartCard('Frontier Progress', `Peak ${formatGain(best)}`, legend, (say) => {
    const chart = svg('svg', { class: 'camp-svg', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Frontier progress chart' });

    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const value = minGain + gainSpan * (1 - frac);
      const y = padT + frac * plotH;
      chart.append(
        svg('line', { class: 'camp-grid-line', x1: String(padL), y1: String(y), x2: String(width - padR), y2: String(y), ...(frac === 1 ? {} : { 'stroke-dasharray': '2 3' }) }),
        svgText({ class: 'camp-axis-text', x: String(padL - 6), y: String(y + 3), 'text-anchor': 'end' }, `${value.toFixed(1)}%`),
      );
    }

    if (minGain < 0 && maxGain > 0) {
      const zeroY = sy(0);
      chart.append(svg('line', { class: 'camp-zero-line', x1: String(padL), y1: String(zeroY), x2: String(width - padR), y2: String(zeroY) }));
    }

    if (screened.length > 1) chart.append(svg('polyline', { class: 'camp-line-screened', fill: 'none', points: poly(screened) }));
    if (confirmed.length > 1) chart.append(svg('polyline', { class: 'camp-line-confirmed', fill: 'none', points: poly(confirmed) }));

    for (const p of screened) {
      const idx = descriptions.push(`Screened @ ${formatDuration(p.elapsed_secs)}: ${formatGain(p.gain_pct)}`) - 1;
      chart.append(svg('circle', { class: 'camp-dot-screened', 'data-i': String(idx), cx: String(sx(p.elapsed_secs)), cy: String(sy(p.gain_pct)), r: '3' }));
    }

    for (const p of confirmed) {
      const lo = p.lower_ci_pct ?? p.gain_pct;
      const hi = p.upper_ci_pct ?? p.gain_pct;
      const ci = p.lower_ci_pct !== undefined && p.upper_ci_pct !== undefined ? ` [${formatGain(lo)}, ${formatGain(hi)}]` : '';
      const idx = descriptions.push(`Confirmed @ ${formatDuration(p.elapsed_secs)}: ${formatGain(p.gain_pct)}${ci}`) - 1;
      const g = svg('g', { 'data-i': String(idx) });
      if (lo !== hi) {
        g.append(svg('line', { class: 'camp-ci-bar', x1: String(sx(p.elapsed_secs)), y1: String(sy(lo)), x2: String(sx(p.elapsed_secs)), y2: String(sy(hi)) }));
      }
      g.append(svg('circle', { class: 'camp-dot-confirmed', cx: String(sx(p.elapsed_secs)), cy: String(sy(p.gain_pct)), r: '3.75' }));
      chart.append(g);
    }

    chart.append(
      svgText({ class: 'camp-axis-text', x: String(padL), y: String(height - 6), 'text-anchor': 'start' }, formatDuration(0)),
      svgText({ class: 'camp-axis-text', x: String(padL + plotW / 2), y: String(height - 6), 'text-anchor': 'middle' }, formatDuration(maxSecs / 2)),
      svgText({ class: 'camp-axis-text', x: String(width - padR), y: String(height - 6), 'text-anchor': 'end' }, formatDuration(maxSecs)),
    );

    return pointable(chart, (i) => descriptions[i] ?? '', say);
  });
}

/** @param {readonly ParetoPoint[]} points */
export function paretoChart(points) {
  if (!points.length) {
    return chartCard('Pareto: Gain vs. Net LOC', 'Top-left is faster & simpler', [], () => el('div', 'camp-chart-empty', 'No Pareto points recorded yet.'));
  }

  const width = 460;
  const height = 186;
  const padL = 44;
  const padR = 16;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const locs = points.map((p) => p.net_loc);
  const minLoc = Math.min(-20, ...locs);
  const maxLoc = Math.max(20, ...locs);
  const locSpan = Math.max(1, maxLoc - minLoc);

  const gains = points.map((p) => p.gain_pct);
  const minGain = Math.min(0, ...gains);
  const maxGain = Math.max(5, ...gains);
  const gainSpan = Math.max(1, maxGain - minGain);

  const sx = (/** @type {number} */ loc) => padL + ((loc - minLoc) / locSpan) * plotW;
  const sy = (/** @type {number} */ g) => padT + ((maxGain - g) / gainSpan) * plotH;
  const zeroX = sx(0);

  /** @param {string} tier */
  const dotCls = (tier) => (tier === 'confirmation' ? 'camp-dot-confirmed' : tier === 'paired_race' ? 'camp-dot-race' : 'camp-dot-screened');

  return chartCard('Pareto: Gain vs. Net LOC', 'Top-left is faster & simpler', [], (say) => {
    const chart = svg('svg', { class: 'camp-svg', viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Pareto gain versus net lines of code scatter' });

    for (const frac of [0, 0.5, 1]) {
      const value = minGain + gainSpan * (1 - frac);
      const y = padT + frac * plotH;
      chart.append(
        svg('line', { class: 'camp-grid-line', x1: String(padL), y1: String(y), x2: String(width - padR), y2: String(y), ...(frac === 1 ? {} : { 'stroke-dasharray': '2 3' }) }),
        svgText({ class: 'camp-axis-text', x: String(padL - 6), y: String(y + 3), 'text-anchor': 'end' }, `${value.toFixed(1)}%`),
      );
    }

    chart.append(svg('line', { class: 'camp-zero-line', x1: String(zeroX), y1: String(padT), x2: String(zeroX), y2: String(height - padB), 'stroke-dasharray': '3 3' }));

    points.forEach((p, i) => {
      chart.append(svg('circle', { class: dotCls(p.tier), 'data-i': String(i), cx: String(sx(p.net_loc)), cy: String(sy(p.gain_pct)), r: '4.25' }));
    });

    chart.append(
      svgText({ class: 'camp-axis-text', x: String(padL), y: String(height - 6), 'text-anchor': 'start' }, formatSignedLoc(minLoc)),
      svgText({ class: 'camp-axis-text', x: String(zeroX), y: String(height - 6), 'text-anchor': 'middle' }, formatSignedLoc(0)),
      svgText({ class: 'camp-axis-text', x: String(width - padR), y: String(height - 6), 'text-anchor': 'end' }, formatSignedLoc(maxLoc)),
    );

    return pointable(chart, (i) => {
      const p = points[i];
      return p ? `${p.label} (${p.tier}): ${formatGain(p.gain_pct)}, ${formatSignedLoc(p.net_loc)}` : '';
    }, say);
  });
}
