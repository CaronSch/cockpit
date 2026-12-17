/** Desktop notifications when an agent is done or needs its user, so a session can be left running while the user is elsewhere: the moments that mark a conversation unread (omp/activity.js), as they happen. */
import { readPref, writePref } from '../ui/prefs.js';
import { tildeHome } from '../ui/format.js';
import { alertOf, alertText, signalOf, waitsOnUser } from '../omp/activity.js';
import { formQuestion } from '../omp/html-form.js';
import { conversationKey, follow, followedName, isRunning, noteEvent, showConversation } from './running.js';
/** @import { SessionEvent } from '../../daemon/wire.js' */
/** @import { Alert as AlertText } from '../omp/activity.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Followed } from './running.js' */
/** @typedef {ReturnType<typeof createNotifier>} Notifier */

/** @typedef {AlertText & { at: number }} Alert */

const NOTIFY_KEY = 'cockpit.notify';
const SETTLE_MS = 1000;

/** @param {SessionEvent} event @param {boolean} replayed @returns {Alert | null} */
function alertFor(event, replayed) {
  const signal = replayed ? null : signalOf(event);
  return signal && waitsOnUser(signal) ? { ...alertOf(signal, formQuestion), at: event.at } : null;
}

/** @param {{ visible: boolean, focused: boolean, shown: ReadonlySet<string> }} page @param {string} key */
export const watching = (page, key) => page.visible && page.focused && page.shown.has(key);

/**
 * @param {{ daemon: DaemonClient, shown: () => ReadonlySet<string>, show: (params: LeafParams) => void, }} options `shown` lists the conversations this tab's agent windows show (sessions/links.js); `show` shows one in the agent window used last.
 */
export function createNotifier({ daemon, shown, show }) {
  const supported = typeof Notification === 'function';
  let on = supported && readPref(NOTIFY_KEY) === 'on';
  /** @type {string | null} */
  let home = null;
  daemon
    .config()
    .then((c) => (home = c.home))
    .catch(() => {});

  /** @type {Map<string, { followed: Followed, off: () => void, timer: ReturnType<typeof setTimeout> | null }>} */
  const sessions = new Map();
  /** @type {Map<string, Notification>} */
  const notes = new Map();

  const blocked = () =>
    !supported
      ? 'This browser cannot show notifications for this page (they need https or localhost)'
      : Notification.permission === 'denied'
        ? 'Blocked for this site: allow notifications in the browser’s site settings'
        : null;

  const active = () => on && supported && Notification.permission === 'granted';

  /** @param {boolean} want */
  async function set(want) {
    on = want && supported && (Notification.permission === 'granted' || (await Notification.requestPermission()) === 'granted');
    writePref(NOTIFY_KEY, on ? 'on' : null);
    return on;
  }

  /** @param {string} id */
  function forget(id) {
    const entry = sessions.get(id);
    if (!entry) return;
    entry.off();
    if (entry.timer) clearTimeout(entry.timer);
    sessions.delete(id);
  }

  function sync() {
    const awake = new Set(daemon.sessions().filter(isRunning).map((m) => m.id));
    for (const id of sessions.keys()) if (!awake.has(id)) forget(id);
    for (const id of awake) {
      if (sessions.has(id)) continue;
      /** @type {{ followed: Followed, off: () => void, timer: ReturnType<typeof setTimeout> | null }} */
      const entry = { followed: follow(), off: () => {}, timer: null };
      sessions.set(id, entry);
      entry.off = daemon.subscribe(id, (event) => {
        noteEvent(entry.followed, event);
        const alert = alertFor(event, daemon.replayed(event));
        if (!alert) return;
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          entry.timer = null;
          notify(id, alert);
        }, SETTLE_MS);
      });
    }
  }

  /** @param {string} id @param {Alert} alert */
  function notify(id, alert) {
    const entry = sessions.get(id);
    const meta = daemon.meta(id);
    const ompId = meta?.ompId;
    if (!entry || !meta || !ompId || !on || Notification.permission !== 'granted') return;
    if ((daemon.unreadSince(ompId) ?? -Infinity) < alert.at) return;
    const key = /** @type {string} */ (conversationKey({ sessionFile: meta.sessionFile, session: meta.id }));
    if (watching({ visible: document.visibilityState === 'visible', focused: document.hasFocus(), shown: shown() }, key)) return;
    const name = followedName(entry.followed);
    const note = new Notification(name ?? tildeHome(meta.cwd, home), { body: alertText(alert), tag: ompId });
    note.onclick = () => {
      window.focus();
      show(showConversation({ file: meta.sessionFile, meta, cwd: meta.cwd, name }));
      note.close();
    };
    note.onclose = () => {
      if (notes.get(ompId) === note) notes.delete(ompId);
    };
    notes.get(ompId)?.close();
    notes.set(ompId, note);
  }

  function closeRead() {
    for (const [ompId, note] of notes) if (daemon.unreadSince(ompId) === null) note.close();
  }

  const offSessions = daemon.onSessions(sync);
  const offUnread = daemon.onUnread(closeRead);
  const offReset = daemon.onReset(() => {
    for (const id of [...sessions.keys()]) forget(id);
  });
  sync();

  return {
    active,
    blocked,
    set,
    destroy() {
      offSessions();
      offUnread();
      offReset();
      for (const id of [...sessions.keys()]) forget(id);
      for (const note of notes.values()) note.close();
    },
  };
}
