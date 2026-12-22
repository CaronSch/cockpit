/** The phone page (`/phone`, phone.html). */
import { getDaemon, useDaemon } from './daemon/client.js';
import { unlockDevice } from './device-lock.js';
import { el } from './ui/dom.js';
import { openContextMenu } from './ui/context-menu.js';
import { arrowDownIcon, arrowUpIcon, backIcon, bellIcon, moreIcon, plusIcon, recapIcon } from './ui/icons.js';
import { createPhoneNotify, pushSupported, tappedConversation } from './sessions/phone-notify.js';
import { showConversation } from './sessions/running.js';
import { WIDGETS } from './widgets/registry.js';
/** @import { LeafParams } from './layout/grid-model.js' */
/** @import { MenuItem } from './ui/context-menu.js' */
/** @import { ScreenWindows, WidgetContext } from './widgets/registry.js' */
/** @import { ConnectionStatus } from './daemon/client.js' */
/** @import { Tapped } from './sessions/phone-notify.js' */

useDaemon(await unlockDevice(/** @type {HTMLElement} */ (document.querySelector('.phone-view')), 'phone'), { scoped: true });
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
const infoEl = query('.phone-info');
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
backBtn.append(backIcon());
newBtn.append(plusIcon());
moreBtn.append(moreIcon());
notifyBtn.append(bellIcon());

/** @type {Partial<Record<ConnectionStatus, string>>} */
const STATUS_TEXT = {
  down: 'Can’t reach the computer running Cockpit',
  unauthorized: 'On the computer running Cockpit, open Settings → Remote access → Add a device, pick this phone and scan its QR code',
};

/** @type {LeafParams} */
let listParams = { grouped: true };

const IN_MENU = '.omp-nav-btn';
/** @type {Record<string, () => SVGElement>} */
const MENU_ICONS = { 'Previous response': arrowUpIcon, 'Next response': arrowDownIcon };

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
    setDraft: noop,
    setLabel(text) {
      label.textContent = text ?? untitled();
    },
    setCrumb: noop,
    headActions: actionsEl,
    headInfo: infoEl,
    screen: SCREEN,
    setHoverCard(fill) {
      if (shown !== view) return;
      fillRecap = fill;
      if (!recapCard.matches(':popover-open')) return;
      if (fill) fill(recapCard);
      else recapCard.hidePopover();
    },
    outline: noop,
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
  const items = own.map((b) => {
    const label = b.getAttribute('aria-label') ?? b.textContent ?? '';
    return { label, icon: MENU_ICONS[label], run: () => b.click() };
  });
  const fill = fillRecap;
  if (fill)
    items.push({
      label: 'Recap',
      icon: recapIcon,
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

/** The edge swipe's slide out, under way while its history.back() lands. @type {Promise<void> | null} */
let edgeLeaving = null;
/** @type {Navigator & { standalone?: boolean }} */
const iosNavigator = navigator;
// A home-screen app has no system edge swipe to go back, so the page draws its own; Safari has one.
if (iosNavigator.standalone === true || matchMedia('(display-mode: standalone)').matches) edgeSwipeBack();

/** A finger dragged in from the screen's left edge takes the conversation back to the list, as iOS's own swipe does. */
function edgeSwipeBack() {
  const EDGE_PX = 20;
  const FLICK_PX_PER_MS = 0.3;
  // A finger that stopped this long before lifting did not flick.
  const FLICK_REST_MS = 100;
  const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  /** @type {{ id: number, x: number, y: number, dx: number, at: number, speed: number, dragging: boolean } | null} */
  let edge = null;
  /** @param {TouchEvent} event */
  const touchOf = (event) => (edge ? [...event.changedTouches].find((t) => t.identifier === edge?.id) : undefined);
  /** @param {number} to @returns {Promise<void>} */
  const settle = (to) => {
    const from = phoneEl.style.transform;
    phoneEl.style.transform = `translateX(${to}px)`;
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250;
    return phoneEl.animate([{ transform: from }, { transform: phoneEl.style.transform }], { duration, easing: EASE }).finished.then(noop, noop);
  };
  phoneEl.addEventListener('touchstart', (event) => {
    const touch = event.touches.length === 1 ? event.touches[0] : null;
    if (!touch || touch.clientX > EDGE_PX || phoneEl.dataset.view !== 'omp' || sliding || edgeLeaving || document.querySelector(':popover-open')) return;
    edge = { id: touch.identifier, x: touch.clientX, y: touch.clientY, dx: 0, at: event.timeStamp, speed: 0, dragging: false };
  });
  phoneEl.addEventListener(
    'touchmove',
    (event) => {
      const touch = touchOf(event);
      if (!edge || !touch) return;
      const dx = Math.max(0, touch.clientX - edge.x);
      // The first move decides: once iOS has begun scrolling, preventDefault no longer stops it.
      if (!edge.dragging) {
        if (Math.abs(touch.clientY - edge.y) >= dx) {
          edge = null;
          return;
        }
        edge.dragging = true;
        phoneEl.classList.add('is-edge-dragging');
      }
      event.preventDefault();
      edge.speed = (edge.speed + (dx - edge.dx) / Math.max(1, event.timeStamp - edge.at)) / 2;
      edge.dx = dx;
      edge.at = event.timeStamp;
      phoneEl.style.transform = `translateX(${dx}px)`;
    },
    { passive: false },
  );
  /** @param {TouchEvent} event */
  const release = (event) => {
    if (!touchOf(event) || !edge) return;
    const { dx, speed, at, dragging } = edge;
    edge = null;
    if (!dragging) return;
    const flicked = speed > FLICK_PX_PER_MS && event.timeStamp - at < FLICK_REST_MS;
    if (event.type === 'touchend' && (dx > phoneEl.clientWidth / 3 || flicked)) {
      edgeLeaving = settle(phoneEl.clientWidth);
      history.back();
    } else void settle(0).then(edgeDropped);
  };
  phoneEl.addEventListener('touchend', release);
  phoneEl.addEventListener('touchcancel', release);
}

function edgeDropped() {
  phoneEl.classList.remove('is-edge-dragging');
  phoneEl.style.transform = '';
}

/**
 * Keeps iOS from dragging the page itself, which `overflow: hidden` does not stop: a drag goes
 * ahead only where something under the finger scrolls its way, decided on its first move, as iOS
 * no longer lets a scroll it has begun be stopped. Two fingers, or a zoomed page, pan as ever.
 */
function holdPage() {
  /** @type {{ x: number, y: number, scrolls: boolean | null } | null} */
  let press = null;
  document.addEventListener(
    'touchstart',
    (event) => {
      const touch = event.touches[0];
      press = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, scrolls: null } : null;
    },
    { passive: true },
  );
  document.addEventListener(
    'touchmove',
    (event) => {
      if (!press || (window.visualViewport?.scale ?? 1) > 1) return;
      if (press.scrolls === null) {
        const touch = event.touches[0];
        press.scrolls = scrollsFrom(event.target, Math.abs(touch.clientX - press.x), Math.abs(touch.clientY - press.y));
      }
      if (!press.scrolls && event.cancelable) event.preventDefault();
    },
    { passive: false },
  );
}

/**
 * Whether the element a drag starts on, or one around it, scrolls along the drag (or is a slider,
 * which takes it). A sloppy drag, half as much one way as the other, counts for both ways.
 * @param {EventTarget | null} target @param {number} dx @param {number} dy
 */
function scrollsFrom(target, dx, dy) {
  const scrolls = (/** @type {string} */ overflow) => overflow === 'auto' || overflow === 'scroll';
  for (let node = target instanceof Element ? target : null; node && node !== document.documentElement; node = node.parentElement) {
    if (node instanceof HTMLInputElement && node.type === 'range') return true;
    const style = getComputedStyle(node);
    if (dy * 2 >= dx && node.scrollHeight > node.clientHeight && scrolls(style.overflowY)) return true;
    if (dx * 2 >= dy && node.scrollWidth > node.clientWidth && scrolls(style.overflowX)) return true;
  }
  return false;
}

holdPage();
backBtn.addEventListener('click', () => history.back());
newBtn.addEventListener('click', () => show('omp', {}));
moreBtn.addEventListener('click', openMore);
notifyBtn.addEventListener('click', async () => {
  if (!notify) return;
  notifyBtn.disabled = true;
  await notify.set(!notify.on());
  notifyBtn.disabled = false;
});
window.addEventListener('popstate', (event) => {
  const leaving = edgeLeaving;
  if (!leaving) return slide('back', event.hasUAVisualTransition);
  // The drag already slid the conversation away: the list replaces it once it is gone, with no slide of its own.
  edgeLeaving = null;
  sliding = true;
  void leaving.then(() => {
    render();
    edgeDropped();
  });
});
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
