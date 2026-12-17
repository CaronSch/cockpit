/** Moments said briefly, for the timeline window and the agent window's Scheduled line, kept free of the DOM so they can be tested: when a scheduled prompt runs (the daemon's schedule tool says it the same way), which day it falls on, how long ago something happened, and a moment as a `datetime-local` field holds it. */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** @param {number} at */
const dayStart = (at) => new Date(at).setHours(0, 0, 0, 0);

/** @param {number} at */
export const timeOfDay = (at) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/** @param {number} at @param {number} now */
export function whenLabel(at, now) {
  const then = new Date(at);
  if (then.toDateString() === new Date(now).toDateString()) return timeOfDay(at);
  if (at - now < 6 * DAY) return `${then.toLocaleDateString(undefined, { weekday: 'short' })} ${timeOfDay(at)}`;
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** @param {number} at @param {number} now */
export function dayLabel(at, now) {
  const days = Math.round((dayStart(at) - dayStart(now)) / DAY);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  const then = new Date(at);
  if (days < 7) return then.toLocaleDateString(undefined, { weekday: 'short' });
  return then.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** @param {number} at @param {number} now */
export const dueLabel = (at, now) => (at - now < HOUR ? `in ${Math.max(1, Math.ceil((at - now) / MIN))}m` : timeOfDay(at));

/** @param {number} ms */
export function ago(ms) {
  if (ms < MIN) return '<1m';
  if (ms < HOUR) return `${Math.floor(ms / MIN)}m`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)}h`;
  return `${Math.floor(ms / DAY)}d`;
}

/** @param {number} ms */
export function agoPrecise(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return h % 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${Math.floor(h / 24)}d`;
}

/** @param {number} at */
export function toLocalInput(at) {
  const d = new Date(at);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** @param {number} ms */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  /** @type {[number, string][]} */
  const units = [
    [Math.floor(s / 86_400), 'd'],
    [Math.floor((s % 86_400) / 3600), 'h'],
    [Math.floor((s % 3600) / 60), 'min'],
  ];
  const first = units.findIndex(([n]) => n > 0);
  return units
    .slice(first, first + 2)
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n} ${unit}`)
    .join(' ');
}
