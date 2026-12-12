/**
 * The phone page (`/phone`, phone.html): the Sessions list, then one conversation full screen,
 * then Back, for a phone reaching the daemon over its owner's tailnet (daemon/remote.js).
 *
 * It mounts the workbench's own Sessions and Agent widgets, one at a time, with a context of its
 * own instead of the grid's: no grid or workspace, as a phone shows one widget at a time.
 * Opening a conversation pushes a history entry holding its params,
 * so the back gesture returns to the list and a reload reopens the conversation. The page's
 * daemon client is scoped: it streams the events of the conversations opened here only. Read and
 * reply only: no agent is started from the phone. The list's bell turns the phone's notifications
 * on and off (sessions/phone-notify.js), and a tapped one shows its conversation.
 */
import { getDaemon, useScopedDaemon } from './daemon/client.js';
import { unlockPhone } from './phone-lock.js';
import { setSetting, settings, storedSetting } from './ui/settings.js';
import { el } from './ui/dom.js';
import { bellIcon } from './ui/icons.js';
import { createPhoneNotify, pushSupported, tappedConversation } from './sessions/phone-notify.js';
import { showConversation } from './sessions/running.js';
import { WIDGETS } from './widgets/registry.js';
/** @import { LeafParams } from './layout/grid-model.js' */
/** @import { ScreenWindows, WidgetContext } from './widgets/registry.js' */
/** @import { ConnectionStatus } from './daemon/client.js' */
/** @import { Tapped } from './sessions/phone-notify.js' */

// Nothing is asked of the daemon until the phone's passkey unlocks the page.
useScopedDaemon(await unlockPhone(/** @type {HTMLElement} */ (document.querySelector('.phone-view'))));
const daemon = getDaemon();
// Prompts and responses only, until this browser chooses otherwise: a phone is for reading.
if (storedSetting('onlyResponses') === null) setSetting('onlyResponses', true);

/** @template {HTMLElement} T @param {string} selector @returns {T} */
function query(selector) {
  const node = /** @type {T | null} */ (document.querySelector(selector));
  if (!node) throw new Error(`[phone] missing required element ${selector}`);
  return node;
}
const backBtn = query('.phone-back');
const titleEl = query('.phone-title');
const workBtn = query('.phone-work');
const notifyBtn = /** @type {HTMLButtonElement} */ (query('.phone-notify'));
const actionsEl = query('.phone-actions');
const statusEl = query('.phone-status');
const viewEl = query('.phone-view');

/** A screen with no windows: the phone shows one widget, never beside another. @type {ScreenWindows} */
const EMPTY = Object.freeze({ windows: [], used: {}, pointed: null });
const SCREEN = { get: () => EMPTY, subscribe: () => () => {} };
const noop = () => {};

/** The phone's notifications, where this browser can be sent them. */
const notify = pushSupported() ? createPhoneNotify({ daemon, onOpen: (tapped) => showTapped(tapped), onChange: () => drawNotify() }) : null;
notifyBtn.append(bellIcon());

/** What the top bar says while the page cannot use the daemon. @type {Partial<Record<ConnectionStatus, string>>} */
const STATUS_TEXT = {
  down: 'Can’t reach the Mac',
  unauthorized: 'Scan the QR code in Config → Phone access on the Mac',
};

/** The list's own settings (search, sort, directory), kept for as long as the page is open. @type {LeafParams} */
let listParams = {};

/** @typedef {{ type: string, params: LeafParams, instance: { destroy(): void, paramsChanged?(): void } }} View */
/** The widget shown. @type {View | null} */
let shown = null;

/** The conversation the page's history entry shows, if any. @returns {LeafParams | null} */
const conversationParams = () => /** @type {{ params?: LeafParams } | null} */ (history.state)?.params ?? null;

/** Shows a conversation full screen, a step the Back button undoes. @param {string} widget @param {LeafParams} params */
function show(widget, params) {
  if (widget !== 'omp') return;
  history.pushState({ params }, '');
  render();
}

/**
 * Mounts `type` with `params` in place of what was shown, which is destroyed (that never ends
 * a session: it is the daemon's).
 * @param {'sessions' | 'omp'} type @param {LeafParams} params
 */
function mount(type, params) {
  shown?.instance.destroy();
  actionsEl.replaceChildren();
  const def = WIDGETS[type];
  const body = el('div', 'widget-body');
  const label = el('span', 'phone-label');
  titleEl.replaceChildren(def.title, label);
  /** @type {View} */
  const view = { type, params, instance: { destroy: noop } };
  /** @type {WidgetContext} */
  const ctx = {
    get params() {
      return view.params;
    },
    setParams(patch) {
      view.params = { ...view.params, ...patch };
      if (shown !== view) return; // gone already: its history entry is another's now
      if (type === 'sessions') listParams = view.params;
      else if (view.params.session || view.params.sessionFile) history.replaceState({ params: view.params }, '');
      // The conversation is gone (nothing was ever said in it): the phone starts no new one.
      else return history.back();
      view.instance.paramsChanged?.();
    },
    addWidget: noop,
    showWidget: show,
    // One conversation at a time here: a new tab is the conversation shown.
    showInTab: (widget, p) => show(widget, p),
    openTab: noop,
    dragWidget: noop,
    setUnread: noop,
    // No glyph here: the transcript's own Working line says it.
    setActivity: noop,
    setLabel(text) {
      label.textContent = text ?? '';
    },
    headActions: actionsEl,
    screen: SCREEN,
    outline: noop,
    setFamily: noop,
    workspace: null,
    shown: true,
  };
  body.dataset.widget = type;
  viewEl.replaceChildren(body);
  shown = view;
  view.instance = def.mount(body, ctx);
  backBtn.hidden = type !== 'omp';
  workBtn.hidden = type !== 'omp';
  notifyBtn.hidden = !notify || type !== 'sessions';
}

/** Shows what the page's history entry names: a conversation, else the list. */
function render() {
  const params = conversationParams();
  if (params) mount('omp', params);
  else mount('sessions', listParams);
}

function drawWork() {
  workBtn.setAttribute('aria-pressed', String(!settings.get().onlyResponses));
}

function drawStatus() {
  const text = STATUS_TEXT[daemon.status()] ?? notify?.problem();
  statusEl.textContent = text ?? '';
  statusEl.hidden = !text;
}

function drawNotify() {
  notifyBtn.setAttribute('aria-pressed', String(notify?.on() ?? false));
  drawStatus();
}

/** Shows the conversation a tapped notification names, read as it was at the notification. @param {Tapped} tapped */
function showTapped({ file, cwd, id, at }) {
  daemon.markRead(id, at).catch(() => {});
  if (conversationParams()?.sessionFile !== file) show('omp', showConversation({ file, meta: null, cwd, name: null }));
}

backBtn.addEventListener('click', () => history.back());
workBtn.addEventListener('click', () => setSetting('onlyResponses', !settings.get().onlyResponses));
notifyBtn.addEventListener('click', async () => {
  if (!notify) return;
  notifyBtn.disabled = true;
  await notify.set(!notify.on());
  notifyBtn.disabled = false;
});
window.addEventListener('popstate', render);
settings.subscribe(drawWork);
daemon.onStatus(drawStatus);
drawWork();
drawStatus();
render();
const tapped = tappedConversation();
if (tapped) showTapped(tapped);
