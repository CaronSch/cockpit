/** Daily estimated model spend, stacked by model or by feature. */
import { button, el } from '../ui/dom.js';
import { readPref, writePref } from '../ui/prefs.js';
import { columns } from './charts.js';
import { amount, money } from './derive.js';
/** @import { DayStats, Spend } from '../../daemon/stats-journals.js' */

const FEATURES = {
  sessions: 'Session turns',
  scheduled: 'Scheduled runs',
  btw: 'Side questions & shell progress',
  recaps: 'Recaps',
  subagents: 'Subagents (all features)',
  research: 'Deep research',
  mixed: 'Mixed prompt types',
  'reply-suggestions': 'Reply suggestions',
  'decision-reviews': 'Decision reviews',
  'session-titles': 'Session titles',
  'fork-titles': 'Fork titles',
  'connector-suggestions': 'Connector suggestions',
  improvements: 'Improvement hints',
  'spotlight-ask': 'Spotlight Ask',
  'model-rates': 'Model price lookups',
  'prompt-optimizer': 'Prompt optimizer',
  'cache-warm': 'Cache warming',
  compaction: 'Compaction',
  'auto-thinking': 'Auto thinking',
  'composer-prediction': 'Composer prediction',
  'background-jobs': 'Background job labels',
  'skill-descriptions': 'Skill descriptions',
  'web-search': 'Web search',
  unattributed: 'Unattributed',
};
/** @typedef {keyof typeof FEATURES} SpendFeature */

const GROUP_PREF = 'cockpit.stats.spend-grouping';
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

/** @param {string} day */
const dayLabel = (day) => dateFormat.format(new Date(`${day}T12:00`));
/** @param {number} cost */
const price = (cost) => cost > 0 && cost < 0.001 ? '<$0.001' : money(cost);

export function createSpendChart() {
  const root = el('figure', 'stats-chart stats-spend');
  const head = el('figcaption', 'stats-chart-head');
  const title = el('span', 'stats-chart-title', 'Spend a day');
  const toggles = el('div', 'stats-spend-toggle');
  toggles.setAttribute('role', 'group');
  toggles.setAttribute('aria-label', 'Group spend by');
  const model = button('btn btn-quiet', 'Model', () => setGrouping(false));
  const feature = button('btn btn-quiet', 'Feature', () => setGrouping(true));
  toggles.append(model, feature);
  head.append(title, toggles);

  const preview = el('span', 'stats-spend-preview');
  preview.setAttribute('aria-hidden', 'true');
  const plot = el('div', '');
  const filters = el('div', 'stats-spend-filters');
  const day = el('select', 'field');
  day.setAttribute('aria-label', 'Spend breakdown period');
  const caption = el('span', 'stats-spend-total');
  filters.append(day, caption);
  const legend = el('ul', 'stats-legend stats-spend-legend');
  const note = el('p', 'stats-spend-note');
  root.append(head, preview, plot, filters, legend, note);

  let byFeature = readPref(GROUP_PREF) === 'feature';
  /** @type {string[]} */
  let keys = [];
  /** @type {Array<DayStats | undefined>} */
  let days = [];
  /** @type {string[]} */
  let topModels = [];
  /** @type {string[]} */
  let series = [];
  /** @type {Map<string, Spend>} */
  let period = new Map();
  let totalCost = 0;
  let totalTokens = 0;

  /** @param {DayStats | undefined} d @returns {Record<string, Spend>} */
  const groups = (d) => (byFeature ? d?.features : d?.models) ?? {};
  /** @param {string} key */
  const label = (key) => byFeature ? FEATURES[/** @type {SpendFeature} */ (key)] : key.replace(/^[^/]+\//, '');

  /** @param {DayStats | undefined} d */
  const tokensFor = (d) => d ? d.input + d.output + d.cacheRead + d.cacheWrite : 0;

  function showBreakdown() {
    const i = keys.indexOf(day.value);
    const selected = days[i];
    caption.textContent = i === -1 ? `${price(totalCost)} · ${amount(totalTokens)} tokens` : `${price(selected?.cost ?? 0)} · ${amount(tokensFor(selected))} tokens`;
    plot.querySelector('.is-selected')?.classList.remove('is-selected');
    if (i >= 0) plot.querySelector(`[data-i="${i}"]`)?.classList.add('is-selected');
    const rows = i === -1 ? [...period] : Object.entries(groups(selected));
    legend.replaceChildren(...rows.filter(([, spend]) => spend.cost > 0 || spend.tokens > 0)
      .sort((a, b) => b[1].cost - a[1].cost || b[1].tokens - a[1].tokens).map(([key, spend]) => {
        const row = el('li', 'stats-legend-row');
        const index = series.indexOf(key);
        row.append(el('span', spend.cost > 0 ? `stats-swatch stats-s${index < 0 ? 6 : index}` : ''), el('span', '', label(key)),
          el('span', 'stats-legend-value', `${price(spend.cost)} · ${amount(spend.tokens)} tokens`));
        return row;
      }));
    if (!legend.childElementCount) legend.append(el('li', 'stats-spend-note', 'No model usage recorded for this period.'));
  }
  day.addEventListener('change', showBreakdown);

  function draw() {
    model.setAttribute('aria-pressed', String(!byFeature));
    feature.setAttribute('aria-pressed', String(byFeature));
    period = new Map();
    totalCost = 0;
    totalTokens = 0;
    for (const d of days) {
      totalCost += d?.cost ?? 0;
      totalTokens += tokensFor(d);
      for (const [key, spend] of Object.entries(groups(d))) {
        const value = period.get(key);
        if (value) {
          value.cost += spend.cost;
          value.tokens += spend.tokens;
        } else period.set(key, { ...spend });
      }
    }
    series = byFeature ? [...period].filter(([, v]) => v.cost > 0).sort((a, b) => b[1].cost - a[1].cost).slice(0, 6).map(([key]) => key) : topModels;
    const stacks = days.map((d) => {
      const spend = groups(d);
      return Array.from({ length: 7 }, (_, i) => i < 6 ? spend[series[i]]?.cost ?? 0 :
        Object.entries(spend).reduce((cost, [key, v]) => series.includes(key) ? cost : cost + v.cost, 0));
    });
    const previewHint = 'Select a bar or pick a day';
    preview.textContent = previewHint;
    plot.replaceChildren(columns(stacks, (i) => `Preview: ${dayLabel(keys[i])} · ${price(days[i]?.cost ?? 0)}`, (text) => (preview.textContent = text ?? previewHint), (i) => {
      day.value = keys[i];
      showBreakdown();
    }));
    showBreakdown();
  }

  /** @param {boolean} value */
  function setGrouping(value) {
    if (byFeature === value) return;
    byFeature = value;
    writePref(GROUP_PREF, value ? 'feature' : 'model');
    draw();
  }

  return {
    root,
    /**
     * @param {string[]} window
     * @param {Map<string, DayStats>} byDay
     * @param {string[]} models
     * @param {string} helperSince
     */
    update(window, byDay, models, helperSince) {
      if (keys.at(-1) !== window.at(-1)) {
        const selected = day.value;
        const option = (/** @type {string} */ value, /** @type {string} */ text) => {
          const item = el('option', '', text);
          item.value = value;
          return item;
        };
        day.replaceChildren(option('', 'Last 60 days'), ...[...window].reverse().map((key) => option(key, '')));
        day.value = window.includes(selected) ? selected : '';
      }
      for (let i = 1; i < day.options.length; i++) {
        const item = day.options[i];
        const text = `${dayLabel(item.value)} · ${price(byDay.get(item.value)?.cost ?? 0)}`;
        if (item.textContent !== text) item.textContent = text;
      }
      note.textContent = `Estimates include omp sessions outside Cockpit. Helper spend recorded since ${helperSince}. Feature view lists subagents separately. Grey combines smaller categories. Tokens include cache reads and writes.`;
      keys = window;
      days = window.map((key) => byDay.get(key));
      topModels = models;
      draw();
      return root;
    },
  };
}
