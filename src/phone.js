/**
 * The phone page (`/phone`, phone.html): the Sessions list, then one conversation full screen,
 * then Back, for a phone reaching the daemon over its owner's tailnet (daemon/remote.js).
 *
 * It mounts the workbench's own Sessions and Agent widgets, one at a time, with a context of its
 * own instead of the grid's: no grid or workspace, as a phone shows one widget at a time.
 * Opening a conversation pushes a history entry holding its params,
 * so the back gesture returns to the list and a reload reopens the conversation. The page's
 * daemon client is scoped: it streams the events of the conversations opened here only. The
 * list's + starts a conversation (the Agent window's own start form, a step Back undoes), and its
 * bell turns the phone's notifications on and off (sessions/phone-notify.js), a tapped one showing
 * its conversation. A conversation's top bar keeps only its name and, while the agent works, Stop:
 * its other controls, and Show work, are in the ⋯ menu.
 */
import { getDaemon, useScopedDaemon } from './daemon/client.js';
import { unlockPhone } from './phone-lock.js';
import { setSetting, settings, storedSetting } from './ui/settings.js';
import { el } from './ui/dom.js';
import { openContextMenu } from './ui/context-menu.js';
import { bellIcon } from './ui/icons.js';
import { createPhoneNotify, pushSupported, tappedConversation } from './sessions/phone-notify.js';
import { showConversation } from './sessions/running.js';
import { WIDGETS } from './widgets/registry.js';
/** @import { LeafParams } from './layout/grid-model.js' */
/** @import { MenuItem } from './ui/context-menu.js' */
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
const phoneEl = query('.phone');
const backBtn = query('.phone-back');
const titleEl = query('.phone-title');
const newBtn = query('.phone-new');
const moreBtn = query('.phone-more');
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

/** The list's own settings (sort, directory, grouping), kept for as long as the page is open. @type {LeafParams} */
let listParams = { grouped: true };

/** A conversation's own top-bar controls the ⋯ menu holds, kept out of the bar by the phone's CSS. */
const IN_MENU = '.omp-nav-btn, .omp-recap';

/** @typedef {{ type: string, params: LeafParams, instance: { destroy(): void, paramsChanged?(): void } }} View */
/** The widget shown. @type {View | null} */
let shown = null;

/** The conversation the page's history entry shows, if any. @returns {LeafParams | null} */
const conversationParams = () => /** @type {{ params?: LeafParams } | null} */ (history.state)?.params ?? null;

/** Shows a conversation full screen, a step the Back button undoes. @param {string} widget @param {LeafParams} params */
function show(widget, params) {
  if (widget !== 'omp') return;
  history.pushState({ params }, '');
  slide('forward');
}

/**
 * Draws what the history entry names as an app moves between its screens: `forward` slides the
 * new one in over what was shown, `back` slides what was shown away. Still, where the phone's own
 * back gesture has animated it already, or its user asks for less motion.
 * @param {'forward' | 'back'} way @param {boolean} [animated]
 */
function slide(way, animated = false) {
  if (animated || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return render();
  sliding = true;
  document.documentElement.dataset.way = way;
  document.startViewTransition(render);
}

/**
 * Whether a slide waits to draw the screen the history entry names: until it does, the one
 * leaving is still mounted, and must not write its settings into that entry.
 */
let sliding = false;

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
  titleEl.replaceChildren(...(type === 'omp' ? [] : [def.title]), label);
  phoneEl.dataset.view = type;
  /** @type {View} */
  const view = { type, params, instance: { destroy: noop } };
  // A conversation is named by its own name alone; until it has one, by the widget's, or as new.
  const untitled = () => (type !== 'omp' ? '' : view.params.session || view.params.sessionFile ? def.title : 'New conversation');
  label.textContent = untitled();
  /** @type {WidgetContext} */
  const ctx = {
    get params() {
      return view.params;
    },
    setParams(patch) {
      view.params = { ...view.params, ...patch };
      if (shown !== view || sliding) return; // gone, or going: its history entry is another's now
      if (type === 'sessions') listParams = view.params;
      else history.replaceState({ params: view.params }, '');
      view.instance.paramsChanged?.();
    },
    addWidget: noop,
    showWidget: show,
    // One conversation at a time here: a new tab is the conversation shown (a fork, say).
    showInTab: (widget, p) => show(widget, p),
    openTab: show,
    dragWidget: noop,
    setUnread: noop,
    // No glyph here: the transcript's own Working line says it.
    setActivity: noop,
    setLabel(text) {
      label.textContent = text ?? untitled();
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
  backBtn.hidden = moreBtn.hidden = type !== 'omp';
  newBtn.hidden = type !== 'sessions';
  notifyBtn.hidden = !notify || type !== 'sessions';
}

/** Shows what the page's history entry names: a conversation, else the list. */
function render() {
  sliding = false;
  const params = conversationParams();
  if (params) mount('omp', params);
  else mount('sessions', listParams);
}

/** The ⋯ menu: the conversation's own controls it holds (IN_MENU) that can act now, then Show work. */
function openMore() {
  const own = /** @type {HTMLButtonElement[]} */ ([...actionsEl.querySelectorAll(IN_MENU)]).filter((b) => !b.hidden && !b.disabled);
  /** @type {MenuItem[]} */
  const items = own.map((b) => ({ label: b.getAttribute('aria-label') ?? b.textContent ?? '', run: () => b.click() }));
  if (items.length) items.push('separator');
  const work = !settings.get().onlyResponses;
  items.push({ label: 'Show work', checked: work, run: () => setSetting('onlyResponses', work) });
  openContextMenu(moreBtn, items);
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

/** Shows the conversation a tapped notification names; its window reads it as its user comes in. @param {Tapped} tapped */
function showTapped({ file, cwd }) {
  if (conversationParams()?.sessionFile !== file) show('omp', showConversation({ file, meta: null, cwd, name: null }));
}

backBtn.addEventListener('click', () => history.back());
newBtn.addEventListener('click', () => show('omp', {}));
moreBtn.addEventListener('click', openMore);
notifyBtn.addEventListener('click', async () => {
  if (!notify) return;
  notifyBtn.disabled = true;
  await notify.set(!notify.on());
  notifyBtn.disabled = false;
});
window.addEventListener('popstate', (event) => slide('back', event.hasUAVisualTransition));
// iOS lays its keyboard over the page instead of shrinking it (it ignores the viewport's
// interactive-widget), and scrolls the page to the box being typed in: the page takes the height
// the keyboard leaves and stays at the top, so the message box sits on the keyboard, under the bar.
const viewport = window.visualViewport;
if (viewport) {
  const fit = () => {
    if (viewport.scale > 1) return; // pinched in: the page keeps its size
    phoneEl.style.height = `${viewport.height}px`;
    phoneEl.classList.toggle('has-keyboard', innerHeight - viewport.height > 100);
    scrollTo(0, 0);
  };
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
  fit();
}
daemon.onStatus(drawStatus);
drawStatus();
render();
const tapped = tappedConversation();
if (tapped) showTapped(tapped);
