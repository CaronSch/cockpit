/**
 * The arithmetic behind the Stats window (ui/stats.js), kept free of the DOM so it can be tested: local days, streaks, the addiction score, and money, token and time amounts said briefly.
 */

/** @param {number} n */
const pad = (n) => String(n).padStart(2, '0');

/** @param {number} at */
export function dayKey(at) {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** @param {string} key */
const noonOf = (key) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12);
};

/** @param {number} n @param {number} now */
export function lastDays(n, now) {
  const day = noonOf(dayKey(now));
  day.setDate(day.getDate() - n + 1);
  return Array.from({ length: n }, () => {
    const key = dayKey(day.getTime());
    day.setDate(day.getDate() + 1);
    return key;
  });
}

/** @param {Iterable<string>} active local days (`dayKey`) with something done @param {number} now */
export function streaks(active, now) {
  const days = [...new Set(active)].sort();
  let longest = 0;
  let run = 0;
  /** @type {string | null} */
  let previous = null;
  for (const key of days) {
    const day = noonOf(key);
    day.setDate(day.getDate() - 1);
    run = previous === dayKey(day.getTime()) ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = key;
  }
  const [yesterday, today] = lastDays(2, now);
  const current = previous === today || previous === yesterday ? run : 0;
  return { current, longest };
}

/** @param {{ promptsPerDay: number, streak: number, monthCost: number, parallel: number, night: number }} signs   `night` is the share (0–1) of prompts sent between midnight and 5 a.m. */
export function addiction({ promptsPerDay, streak, monthCost, parallel, night }) {
  const part = (/** @type {number} */ value, /** @type {number} */ full) => Math.min(1, Math.max(0, value / full));
  const score = Math.round(100 * (0.35 * part(promptsPerDay, 80) + 0.2 * part(streak, 30) + 0.15 * part(monthCost, 1500) + 0.15 * part(parallel, 6) + 0.15 * part(night, 0.2)));
  const tier = score < 15 ? 'Curious' : score < 35 ? 'Casual' : score < 55 ? 'Regular' : score < 75 ? 'Hooked' : score < 90 ? 'Terminally online' : 'Send help';
  return { score, tier };
}

/** @param {number} usd */
export const money = (usd) =>
  usd >= 1000 ? `$${Math.round(usd).toLocaleString('en-US')}` : usd >= 1 ? `$${usd.toFixed(2)}` : usd > 0 ? `$${usd.toFixed(usd >= 0.01 ? 2 : 3)}` : '$0';

/** @param {number} n */
export const amount = (n) =>
  n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M` : `${(n / 1e9).toFixed(1)}B`;

/** @param {number} n */
export const whole = (n) => Math.round(n).toLocaleString('en-US');

/** @param {number} ms */
export function span(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return h < 24 * 30 ? `${h}h` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** @param {number} n */
export const bytes = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);

/** @param {number} n @param {string} word */
export const counted = (n, word) => `${whole(n)} ${word}${Math.round(n) === 1 ? '' : 's'}`;

/** @param {number} part @param {number} of */
export const percent = (part, of) => {
  const p = of > 0 ? (100 * part) / of : 0;
  return `${p > 0 && p < 1 ? p.toFixed(1) : Math.round(p)}%`;
};
