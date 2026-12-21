/** The account chip under an agent window's message box and its menu: which of a provider's accounts the conversation prefers (daemon/account-picks.js), with each one's usage. */
import { button, el } from './dom.js';
import { personIcon } from './icons.js';
import { errorMessage } from './format.js';
import { openAccounts } from './accounts.js';
import { providerName } from './model-picker.js';
import { whenLabel } from '../timeline/time.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { AccountLimit, AccountState, AccountView, AccountsView, ProviderAccounts } from '../../daemon/accounts.js' */

/** Reading accounts runs `omp usage`, which asks each provider; the chip needs only which accounts there are, so rarely, unless a menu opens. */
const REFRESH_MS = 10 * 60_000;
/** A menu opening rereads usage older than this. */
const OPEN_FRESH_MS = 15_000;
const SPIN_MS = 1400;

/**
 * What the chip shows: `picked` the conversation's account key or null for Auto; `inUse` the one omp reports the
 * conversation on (null until it has sent a request); `switching` while its omp still runs with the earlier pick.
 * @typedef {{ provider: ProviderAccounts, picked: string | null, inUse: string | null, switching: boolean }} AccountChoice
 */
/** @typedef {{ view(): AccountsView | null, readAt(): number, refresh(): Promise<void>, ensure(maxAge?: number): void, subscribe(fn: () => void): () => void }} AccountsCache */

/** @type {WeakMap<DaemonClient, AccountsCache>} */
const caches = new WeakMap();

/** The page's accounts, read once for all its agent windows. @param {DaemonClient} daemon @returns {AccountsCache} */
export function accountsCache(daemon) {
  const known = caches.get(daemon);
  if (known) return known;
  /** @type {AccountsView | null} */
  let view = null;
  /** @type {Promise<void> | null} */
  let reading = null;
  let readAt = 0;
  let triedAt = -Infinity;
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const refresh = () =>
    (reading ??= daemon
      .accounts()
      .then(
        (next) => {
          view = next;
          readAt = Date.now();
          listeners.forEach((fn) => fn());
        },
        // Unreadable (omp down, or the phone, which has no accounts route): no window offers a choice until a later read.
        () => {},
      )
      .finally(() => {
        reading = null;
      }));
  daemon.onAccounts(() => void refresh());
  /** @type {AccountsCache} */
  const cache = {
    view: () => view,
    readAt: () => readAt,
    refresh,
    ensure(maxAge = REFRESH_MS) {
      if (reading || Date.now() - Math.max(readAt, triedAt) < maxAge) return;
      triedAt = Date.now();
      void refresh();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  caches.set(daemon, cache);
  return cache;
}

/** A provider's accounts when a conversation can choose between them: two or more a selector names. @param {AccountsView} view @param {string} provider */
export function choicesFor(view, provider) {
  const found = view.providers.find((p) => p.id === provider);
  return found && found.accounts.filter((a) => a.routable).length >= 2 ? found : null;
}

/** An account as the user tells it apart: its nickname, else its org when another account shares its sign-in. @param {ProviderAccounts} provider @param {AccountView} account */
export function accountName(provider, account) {
  if (account.nickname) return account.nickname;
  const shared = provider.accounts.some((a) => a !== account && a.label === account.label);
  return shared && account.org ? account.org : account.label;
}

/** @param {ProviderAccounts} provider @param {AccountView} account */
function facts(provider, account) {
  const name = accountName(provider, account);
  return [account.plan, account.org !== name ? account.org : null, account.label !== name ? account.label : null].filter((f) => f !== null).join(' · ');
}

/** Why omp passes over an account, to follow its name. @param {NonNullable<AccountState>} state */
function stateWhy(state) {
  if (state.kind === 'limit') return state.until ? `at its limit until ${whenLabel(state.until, Date.now())}` : 'at its limit';
  if (state.kind === 'reserve') return 'down to its reserve';
  return 'near the end of its five-hour window';
}

/** @param {AccountChoice} choice */
const accountsOf = (choice) => ({
  picked: choice.picked === null ? undefined : choice.provider.accounts.find((a) => a.key === choice.picked),
  used: choice.inUse === null ? undefined : choice.provider.accounts.find((a) => a.key === choice.inUse),
});

/** @param {AccountState} state */
const dot = (state) => el('span', `account-dot${state ? ` is-${state.kind}` : ''}`);

/** Draws the chip into `btn`; returns its key, so an unchanged chip is not redrawn. @param {HTMLButtonElement} btn @param {AccountChoice} choice @param {string} drawn */
export function drawAccountChip(btn, choice, drawn) {
  const { provider } = choice;
  const { picked, used } = accountsOf(choice);
  const lead = picked ?? used;
  const name = lead ? accountName(provider, lead) : 'Auto';
  const moved = picked && used && used !== picked && !choice.switching ? used : undefined;
  const note = picked ? (choice.switching ? 'next message' : moved ? `→ ${accountName(provider, moved)}` : '') : used ? 'Auto' : '';
  const warn = (moved ?? lead)?.state ?? null;
  const key = [name, note, Boolean(moved), warn?.kind ?? ''].join('\n');
  if (key === drawn) return drawn;
  btn.replaceChildren(
    personIcon(),
    el('span', 'omp-account-name', name),
    ...(note ? [el('span', `omp-account-note${moved ? ' is-moved' : ''}`, note)] : []),
    ...(warn ? [dot(warn)] : []),
  );
  const said = picked
    ? choice.switching
      ? `, from the next message`
      : moved
        ? `, but omp moved this conversation to ${accountName(provider, moved)}`
        : ''
    : used
      ? `, chosen by omp`
      : '';
  btn.setAttribute('aria-label', `${picked ? 'Preferred account' : 'Account'}: ${name}${said}`);
  btn.classList.toggle('is-picked', Boolean(picked));
  return key;
}

/** @param {AccountLimit} limit */
function limitRow(limit) {
  const used = limit.used === null ? null : Math.max(0, Math.min(1, limit.used));
  const track = el('span', 'account-menu-track');
  const fill = el('span', `account-menu-fill${used !== null && used >= 0.9 ? ' is-high' : ''}`);
  fill.style.width = `${(used ?? 0) * 100}%`;
  track.append(fill);
  track.setAttribute('role', 'meter');
  track.setAttribute('aria-label', limit.label);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  if (used !== null) track.setAttribute('aria-valuenow', String(Math.round(used * 100)));
  return [
    el('span', 'account-menu-limit-label', limit.label),
    track,
    el('span', 'account-menu-limit-used', used === null ? '—' : `${Math.round(used * 100)}%`),
    el('span', 'account-menu-limit-reset', limit.resetsAt ? `resets ${whenLabel(limit.resetsAt, Date.now())}` : ''),
  ];
}

const checkMark = () => el('span', 'account-menu-check', '✓');
const spinner = () => {
  const spin = el('span', 'omp-spin');
  spin.style.animationDelay = `${-(performance.now() % SPIN_MS)}ms`;
  return spin;
};

/** @type {WeakMap<HTMLElement, HTMLElement>} */
const open = new WeakMap();

/**
 * Opens the account menu above `anchor`, or closes the one it has open.
 * @param {HTMLElement} anchor
 * `watch` hears other changes to `current()`, such as omp telling which account is in use.
 * @param {{ daemon: DaemonClient, cache: AccountsCache, current: () => AccountChoice | null, pick: (key: string | null) => Promise<void>, watch: (fn: () => void) => () => void, onOpen: () => void }} options
 */
export function openAccountMenu(anchor, { daemon, cache, current, pick, watch, onOpen }) {
  const shown = open.get(anchor);
  if (shown) return shown.hidePopover();
  const root = el('div', 'account-menu');
  root.popover = 'auto';
  root.setAttribute('role', 'menu');
  root.tabIndex = -1;
  /** The key being picked (null: Auto), until the daemon has it. @type {{ key: string | null } | null} */
  let pending = null;
  /** @type {string | null} */
  let failed = null;
  /** @type {HTMLButtonElement[]} */
  let items = [];

  const close = () => root.hidePopover();

  /** @param {string | null} key */
  async function choose(key) {
    const choice = current();
    if (!choice || pending) return;
    if (key === choice.picked) return close();
    pending = { key };
    failed = null;
    draw();
    try {
      await pick(key);
      pending = null;
      close();
    } catch (err) {
      pending = null;
      failed = errorMessage(err);
      draw();
    }
  }

  /** @param {string} title @param {Node[]} sub @param {string | null} key @param {boolean} checked @param {Node[]} [trail] */
  function item(title, sub, key, checked, trail = []) {
    const b = button(`account-menu-item${checked ? ' is-current' : ''}`);
    b.setAttribute('role', 'menuitemradio');
    b.setAttribute('aria-checked', String(checked));
    b.disabled = pending !== null;
    const head = el('span', 'account-menu-item-head');
    const mark = pending && pending.key === key ? spinner() : checked ? checkMark() : el('span', 'account-menu-check');
    head.append(el('span', 'account-menu-item-name', title), ...trail, mark);
    b.append(head, ...sub);
    b.addEventListener('click', () => void choose(key));
    return b;
  }

  function draw() {
    const choice = current();
    if (!choice) return close();
    const focused = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const { provider } = choice;
    const { picked, used } = accountsOf(choice);
    const routable = provider.accounts.filter((a) => a.routable);
    const order = routable.map((a) => accountName(provider, a));
    const autoAbout = provider.mode === 'fallback' ? `In the Accounts order: ${order.join(', then ')}` : 'omp spreads conversations across the accounts';
    const head = el('div', 'account-menu-head');
    head.append(el('span', 'account-menu-title', 'Preferred account'), el('span', 'account-menu-provider', providerName(provider.id)));
    const auto = item('Auto', [el('span', 'account-menu-sub', autoAbout)], null, choice.picked === null);
    auto.classList.add('is-auto');
    items = [
      auto,
      ...routable.map((account) => {
        const inUse = used === account && !choice.switching;
        const trail = inUse ? [el('span', `account-menu-pill${picked && picked !== account ? ' is-moved' : ''}`, 'In use')] : [];
        const about = facts(provider, account);
        // Per-model limits (a tier) would crowd the menu; the Accounts window shows them.
        const limits = account.limits.filter((l) => l.tier === null);
        /** @type {Node[]} */
        const sub = [];
        if (about) sub.push(el('span', 'account-menu-sub', about));
        if (limits.length) {
          const grid = el('span', 'account-menu-limits');
          grid.append(...limits.flatMap(limitRow));
          sub.push(grid);
        }
        if (account.state) sub.push(el('span', `account-menu-state is-${account.state.kind}`, `${stateWhy(account.state).replace(/^./, (c) => c.toUpperCase())}`));
        const b = item(accountName(provider, account), sub, account.key, choice.picked === account.key, trail);
        b.querySelector('.account-menu-item-name')?.before(dot(account.state));
        return b;
      }),
    ];
    const list = el('div', 'account-menu-list');
    list.append(...items);
    const foot = el('div', 'account-menu-foot');
    const moved = picked && used && used !== picked && !choice.switching ? used : undefined;
    const note = failed
      ? el('p', 'account-menu-note is-error', failed)
      : moved && picked
        ? el(
            'p',
            'account-menu-note is-moved',
            `omp moved this conversation to ${accountName(provider, moved)}${picked.state ? `: ${accountName(provider, picked)} is ${stateWhy(picked.state)}` : ''}. It moves back once ${accountName(provider, picked)} has room.`,
          )
        : el(
            'p',
            'account-menu-note',
            choice.switching
              ? 'Switches at the next message.'
              : 'omp moves the conversation off the preferred account when it runs low or out, and back once it has room. Switching reads the conversation again once, without the cache.',
          );
    const manage = button('account-menu-manage', 'Manage accounts', () => {
      close();
      openAccounts(daemon);
    });
    foot.append(note, manage);
    root.replaceChildren(head, list, foot);
    if (focused >= 0) items[Math.min(focused, items.length - 1)]?.focus();
  }

  root.addEventListener('keydown', (event) => {
    const at = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const to =
      event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? (at < 0 ? items.length - 1 : at - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : null;
    if (to === null || !items.length) return;
    event.preventDefault();
    items[(to + items.length) % items.length].focus();
  });
  const offs = [cache.subscribe(draw), daemon.onAccountPicks(draw), watch(draw)];
  root.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'closed') return;
    for (const off of offs) off();
    root.remove();
    if (open.get(anchor) === root) open.delete(anchor);
    anchor.removeAttribute('aria-expanded');
    if (!document.activeElement || document.activeElement === document.body) anchor.focus({ preventScroll: true });
  });
  (anchor.closest('dialog[open]') ?? document.body).append(root);
  open.set(anchor, root);
  anchor.setAttribute('aria-expanded', 'true');
  draw();
  root.showPopover({ source: anchor });
  (items.find((b) => b.getAttribute('aria-checked') === 'true') ?? items[0])?.focus();
  cache.ensure(OPEN_FRESH_MS);
  onOpen();
}
