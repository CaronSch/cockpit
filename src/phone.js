/** The phone page (`/phone`, phone.html). */
import { getDaemon, useScopedDaemon } from './daemon/client.js';
import { unlockPhone } from './phone-lock.js';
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

useScopedDaemon(await unlockPhone(/** @type {HTMLElement} */ (document.querySelector('.phone-view'))));
const daemon = getDaemon();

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

/** @type {ScreenWindows} */
const EMPTY = Object.freeze({ windows: [], used: {}, pointed: null });
const SCREEN = { get: () => EMPTY, subscribe: () => () => {} };
const noop = () => {};

const notify = pushSupported() ? createPhoneNotify({ daemon, onOpen: (tapped) => showTapped(tapped), onChange: () => drawNotify() }) : null;
notifyBtn.append(bellIcon());

/** @type {Partial<Record<ConnectionStatus, string>>} */
const STATUS_TEXT = {
  down: 'Can’t reach the Mac',
  unauthorized: 'Scan the QR code in Settings → Phone access on the Mac',
};

/** @type {LeafParams} */
let listParams = { grouped: true };

const IN_MENU = '.omp-nav-btn';

/** The shown conversation's recap: a sheet from the ⋯ menu, as the phone has no hover. */
const recapCard = el('div', 'recap-card');
recapCard.popover = 'auto';
document.body.append(recapCard);
/** @type {((card: HTMLElement) => void) | null} */
let fillRecap = null;

/**
 * @typedef {{ type: string, params: LeafParams, instance: { destroy(): void, paramsChanged?(): void } }} View
 */
/** @type {View | null} */
let shown = null;

/** @returns {LeafParams | null} */
const conversationParams = () => /** @type {{ params?: LeafParams } | null} */ (history.state)?.params ?? null;

/** @param {string} widget @param {LeafParams} params */
function show(widget, params) {
  if (widget !== 'omp') return;
  history.pushState({ params }, '');
  slide('forward');
}

/** @param {'forward' | 'back'} way @param {boolean} [animated] */
function slide(way, animated = false) {
  if (animated || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return render();
  sliding = true;
  document.documentElement.dataset.way = way;
  document.startViewTransition(render);
}

// Whether a slide waits to draw the screen the history entry names.
let sliding = false;

/** @param {'sessions' | 'omp'} type @param {LeafParams} params */
function mount(type, params) {
  shown?.instance.destroy();
  fillRecap = null;
  if (recapCard.matches(':popover-open')) recapCard.hidePopover();
  actionsEl.replaceChildren();
  const def = WIDGETS[type];
  const body = el('div', 'widget-body');
  const label = el('span', 'phone-label');
  titleEl.replaceChildren(...(type === 'omp' ? [] : [def.title]), label);
  phoneEl.dataset.view = type;
  /** @type {View} */
  const view = { type, params, instance: { destroy: noop } };
  const untitled = () => (type !== 'omp' ? '' : view.params.session || view.params.sessionFile ? def.title : 'New conversation');
  label.textContent = untitled();
  /** @type {WidgetContext} */
  const ctx = {
    get params() {
      return view.params;
    },
    setParams(patch) {
      view.params = { ...view.params, ...patch };
      if (shown !== view || sliding) return;
      if (type === 'sessions') listParams = view.params;
      else history.replaceState({ params: view.params }, '');
      view.instance.paramsChanged?.();
    },
    addWidget: noop,
    showWidget: show,
    showInTab: (widget, p) => show(widget, p),
    openTab: show,
    dragWidget: noop,
    setUnread: noop,
    setActivity: noop,
    setLabel(text) {
      label.textContent = text ?? untitled();
    },
    setCrumb: noop,
    headActions: actionsEl,
    screen: SCREEN,
    setHoverCard(fill) {
      if (shown !== view) return;
      fillRecap = fill;
      if (!recapCard.matches(':popover-open')) return;
      if (fill) fill(recapCard);
      else recapCard.hidePopover();
    },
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

function render() {
  sliding = false;
  const params = conversationParams();
  if (params) mount('omp', params);
  else mount('sessions', listParams);
}

function openMore() {
  const own = /** @type {HTMLButtonElement[]} */ ([...actionsEl.querySelectorAll(IN_MENU)]).filter((b) => !b.hidden && !b.disabled);
  /** @type {MenuItem[]} */
  const items = own.map((b) => ({ label: b.getAttribute('aria-label') ?? b.textContent ?? '', run: () => b.click() }));
  const fill = fillRecap;
  if (fill)
    items.push({
      label: 'Recap',
      run: () => {
        fill(recapCard);
        recapCard.showPopover();
      },
    });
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

/** @param {Tapped} tapped */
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
const viewport = window.visualViewport;
if (viewport) {
  // iOS pans the page to keep the caret in view; the app follows the pan, as undoing it made the
  // two fight and the text flicker. iOS shrinks `innerHeight` with the keyboard, not the layout.
  const fit = () => {
    if (viewport.scale > 1) return;
    phoneEl.style.height = `${viewport.height}px`;
    phoneEl.style.translate = viewport.pageTop ? `0 ${viewport.pageTop}px` : '';
    phoneEl.classList.toggle('has-keyboard', document.documentElement.clientHeight - viewport.height > 100);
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
