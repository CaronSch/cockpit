/** Accounts: each provider's accounts, balanced or in fallback order, in a dialog opened from the top bar (daemon/accounts.js). */
import { button, el, iconButton } from './dom.js';
import { dialogFrame } from './dialog.js';
import { binIcon, gripIcon, pencilIcon, personIcon, plusIcon } from './icons.js';
import { errorMessage } from './format.js';
import { createLogin, providerTitle } from './login.js';
import { providerName } from './model-picker.js';
import { whenLabel } from '../timeline/time.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { AccountState, AccountView, AccountsMode, AccountsView, ProviderAccounts } from '../../daemon/accounts.js' */

const REFRESH_MS = 60_000;
const CONFIRM_MS = 4_000;
const SAVE_AFTER_MS = 400;

/** @type {Record<AccountsMode, string>} */
const MODE_ABOUT = {
  balance: 'omp sends each new conversation to the account whose quota most needs spending before it resets, skipping one at its limit.',
  fallback: 'New conversations use the first account in order with room; the next takes over once it reaches its limit, its reserve, or nearly the end of its five-hour window.',
};

/** @param {AccountState} state */
function stateText(state) {
  if (!state) return '';
  if (state.kind === 'limit') return state.until ? `Limit until ${whenLabel(state.until, Date.now())}` : 'At its limit';
  if (state.kind === 'reserve') return 'In reserve';
  return 'Five-hour window nearly used';
}

/** @param {ProviderAccounts} provider */
const orderedKeys = (provider) => provider.accounts.filter((a) => a.routable).map((a) => a.key);

/** @param {ProviderAccounts} provider @param {string[]} keys */
function arrange(provider, keys) {
  const place = (/** @type {AccountView} */ a) => (a.routable ? keys.indexOf(a.key) : keys.length);
  provider.accounts.sort((a, b) => place(a) - place(b));
}

/** @type {HTMLDialogElement | null} */
let shown = null;

/** The top-bar button that opens and closes Accounts. @param {{ daemon: DaemonClient }} deps */
export function createAccounts({ daemon }) {
  return { root: iconButton(personIcon(), 'Accounts', () => (shown ? shown.close() : openAccounts(daemon))) };
}

/** Opens Accounts, or brings the open one forward. @param {DaemonClient} daemon */
export function openAccounts(daemon) {
  if (shown) return shown.focus();
  const { dialog, status, body } = dialogFrame('Accounts', { className: 'accounts', detail: 'The model providers your agents sign in to' });
  const login = createLogin(daemon, { onEnded: () => void load(), signedIn: () => view?.providers.map((p) => p.name) ?? [] });
  const addButton = button('accounts-add', undefined, () => login.start(null));
  const plus = el('span', 'accounts-add-plus');
  plus.append(plusIcon());
  const addText = el('span', 'accounts-add-text');
  addText.append(el('span', 'accounts-add-title', 'Add an account'), el('span', 'accounts-quiet', 'Sign omp in to a provider, or to another account of one'));
  addButton.append(plus, addText);
  const add = el('section', 'accounts-adding');
  add.append(addButton, login.panel);
  const note = el('p', 'connectors-note', 'Each conversation stays on one account, as its prompt cache belongs to it. A change reaches running agents when they next start or wake.');
  const list = el('div', 'accounts-list');
  list.append(el('p', 'accounts-empty', 'Loading accounts…'));
  body.append(add, list);
  body.before(note);

  /** @type {AccountsView | null} */
  let view = null;
  /** @type {{ key: string, draft: string } | null} */
  let renaming = null;
  /** @type {{ key: string, timer: ReturnType<typeof setTimeout>, busy: boolean } | null} */
  let confirming = null;
  /** @type {{ provider: string, key: string } | null} */
  let dragging = null;
  /** @type {Map<string, ReturnType<typeof setTimeout>>} */
  const unsaved = new Map();
  let saving = 0;
  /** @type {AccountsView | null} */
  let latest = null;
  /** @type {string | null} */
  let focusNext = null;

  const busy = () => renaming !== null || dragging !== null || unsaved.size > 0 || saving > 0;
  function catchUp() {
    if (!latest) return;
    view = latest;
    latest = null;
  }
  function settle() {
    if (!latest || busy()) return;
    catchUp();
    render();
  }

  let reading = '';
  /** @param {string} text */
  const readingSays = (text) => {
    if (status.textContent === reading) status.textContent = text;
    reading = text;
  };

  let readingNow = false;
  let readAgain = false;
  async function load() {
    if (readingNow) {
      readAgain = true;
      return;
    }
    readingNow = true;
    try {
      const next = await daemon.accounts();
      readingSays('');
      if (busy()) latest = next;
      else {
        view = next;
        latest = null;
        render();
      }
    } catch (err) {
      const why = `Could not read the accounts: ${errorMessage(err)}`;
      if (view) readingSays(why);
      else {
        readingSays('');
        list.replaceChildren(el('p', 'accounts-error', why));
      }
    } finally {
      readingNow = false;
      if (readAgain) {
        readAgain = false;
        void load();
      }
    }
  }

  /** @param {() => Promise<unknown>} act */
  async function send(act) {
    saving++;
    status.textContent = reading = '';
    try {
      await act();
    } catch (err) {
      status.textContent = errorMessage(err);
    } finally {
      saving--;
      void load();
    }
  }

  /** @param {ProviderAccounts} provider */
  function saveMoves(provider) {
    clearTimeout(unsaved.get(provider.id));
    unsaved.delete(provider.id);
    void send(() => daemon.chooseAccounts(provider.id, provider.mode, orderedKeys(provider)));
  }

  /** @param {ProviderAccounts} provider */
  function moved(provider) {
    render();
    clearTimeout(unsaved.get(provider.id));
    unsaved.set(
      provider.id,
      setTimeout(() => saveMoves(provider), SAVE_AFTER_MS),
    );
  }

  /** @param {ProviderAccounts} provider @param {string} key @param {number} to */
  function move(provider, key, to) {
    const keys = orderedKeys(provider);
    const from = keys.indexOf(key);
    if (from < 0 || to < 0 || to >= keys.length || to === from) return;
    keys.splice(to, 0, ...keys.splice(from, 1));
    arrange(provider, keys);
    moved(provider);
  }

  /** @param {ProviderAccounts} provider @param {string} key @param {string} target @param {boolean} after */
  function dropAt(provider, key, target, after) {
    if (key === target) return;
    const keys = orderedKeys(provider).filter((k) => k !== key);
    keys.splice(keys.indexOf(target) + (after ? 1 : 0), 0, key);
    arrange(provider, keys);
    moved(provider);
  }

  /** @param {ProviderAccounts} provider @param {AccountsMode} mode */
  function setMode(provider, mode) {
    if (provider.mode === mode) return;
    provider.mode = mode;
    focusNext = `${provider.id}:mode:${mode}`;
    render();
    if (unsaved.has(provider.id)) saveMoves(provider);
    else void send(() => daemon.chooseAccounts(provider.id, mode));
  }

  /** @param {AccountView} account */
  function askSignOut(account) {
    if (confirming) clearTimeout(confirming.timer);
    confirming = {
      key: account.key,
      busy: false,
      timer: setTimeout(() => {
        const asked = confirming?.key;
        confirming = null;
        if (asked && document.activeElement instanceof HTMLElement && document.activeElement.dataset.focus?.startsWith(`${asked}:`)) focusNext = `${asked}:signout`;
        render();
      }, CONFIRM_MS),
    };
    focusNext = `${account.key}:keep`;
    render();
  }

  /** @param {AccountView['limits'][number]} limit */
  function bar(limit) {
    const node = el('div', 'accounts-limit');
    const used = limit.used === null ? null : Math.max(0, Math.min(1, limit.used));
    const track = el('div', 'accounts-track');
    const fill = el('div', `accounts-fill${used !== null && used >= 0.9 ? ' is-high' : ''}`);
    fill.style.width = `${(used ?? 0) * 100}%`;
    track.append(fill);
    track.setAttribute('role', 'meter');
    track.setAttribute('aria-label', limit.label);
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    if (used !== null) track.setAttribute('aria-valuenow', String(Math.round(used * 100)));
    node.append(
      el('span', 'accounts-limit-label', limit.label),
      track,
      el('span', 'accounts-limit-used', used === null ? '—' : `${Math.round(used * 100)}%`),
      el('span', 'accounts-limit-reset', limit.resetsAt ? `resets ${whenLabel(limit.resetsAt, Date.now())}` : ''),
    );
    return node;
  }

  /**
   * @param {ProviderAccounts} provider
   * @param {AccountView} account
   * @param {number} place
   * @param {HTMLElement} line
   */
  function grip(provider, account, place, line) {
    const handle = button('accounts-grip', undefined, () => {});
    handle.dataset.focus = `${account.key}:grip`;
    handle.append(el('span', 'accounts-place', String(place + 1)), gripIcon());
    handle.setAttribute('aria-label', `${account.nickname ?? account.label}, number ${place + 1}: move with the arrow keys`);
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      move(provider, account.key, place + (event.key === 'ArrowUp' ? -1 : 1));
    });
    handle.draggable = true;
    handle.addEventListener('dragstart', (event) => {
      dragging = { provider: provider.id, key: account.key };
      event.dataTransfer?.setData('text/plain', account.label);
      event.dataTransfer?.setDragImage(line, 16, 16);
      line.classList.add('is-dragging');
    });
    handle.addEventListener('dragend', () => {
      dragging = null;
      line.classList.remove('is-dragging');
      settle();
    });
    return handle;
  }

  /** @param {ProviderAccounts} provider @param {AccountView} account @param {HTMLElement} line */
  function droppable(provider, account, line) {
    /** @param {DragEvent} event */
    const after = (event) => {
      const box = line.getBoundingClientRect();
      return event.clientY > box.top + box.height / 2;
    };
    const clear = () => line.classList.remove('is-drop-before', 'is-drop-after');
    line.addEventListener('dragover', (event) => {
      if (dragging?.provider !== provider.id || dragging.key === account.key) return;
      event.preventDefault();
      clear();
      line.classList.add(after(event) ? 'is-drop-after' : 'is-drop-before');
    });
    line.addEventListener('dragleave', clear);
    line.addEventListener('drop', (event) => {
      if (dragging?.provider !== provider.id) return;
      event.preventDefault();
      clear();
      const { key } = dragging;
      dragging = null;
      dropAt(provider, key, account.key, after(event));
    });
  }

  /** @param {AccountView} account */
  function who(account) {
    const node = el('div', 'accounts-who');
    if (renaming?.key === account.key) {
      const editing = renaming;
      const input = el('input', 'field accounts-rename');
      input.dataset.focus = `${account.key}:rename-input`;
      input.value = editing.draft;
      input.placeholder = account.label;
      input.maxLength = 40;
      input.setAttribute('aria-label', `Nickname for ${account.label}`);
      input.addEventListener('input', () => (editing.draft = input.value));
      const finish = (/** @type {boolean} */ save) => {
        if (renaming !== editing) return;
        renaming = null;
        focusNext = `${account.key}:rename`;
        const name = editing.draft.trim();
        if (!busy()) catchUp();
        if (save && name !== (account.nickname ?? '')) {
          for (const shownAccount of [view, latest].flatMap((v) => v?.providers.flatMap((p) => p.accounts) ?? [])) if (shownAccount.key === account.key) shownAccount.nickname = name || null;
          void send(() => daemon.renameAccount(account.key, name));
        }
        render();
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener('blur', () => input.isConnected && finish(true));
      node.append(input);
      focusNext = input.dataset.focus;
    } else {
      const name = el('span', 'accounts-name');
      name.append(el('span', `accounts-dot${account.state ? ` is-${account.state.kind}` : ''}`), el('span', 'accounts-name-text', account.nickname ?? account.label));
      node.append(name);
    }
    const facts = [account.nickname ? account.label : null, account.org, account.plan, account.type === 'api_key' ? 'API key' : null].filter((f) => f !== null);
    if (facts.length) node.append(el('span', 'accounts-facts', facts.join(' · ')));
    return node;
  }

  /** @param {ProviderAccounts} provider @param {AccountView} account */
  function actions(provider, account) {
    const end = el('div', 'accounts-end');
    const name = account.nickname ?? account.label;
    if (confirming?.key === account.key) {
      const asked = confirming;
      const confirm = button('btn btn-danger', 'Sign out', () => {
        if (asked.busy) return;
        asked.busy = true;
        clearTimeout(asked.timer);
        confirm.disabled = true;
        void send(async () => {
          status.textContent = `Signing out of ${name}…`;
          try {
            const { warning } = await daemon.removeAccount(provider.id, account.credentialId);
            status.textContent = warning ?? '';
          } finally {
            if (confirming === asked) confirming = null;
          }
        });
      });
      confirm.dataset.focus = `${account.key}:confirm`;
      confirm.disabled = asked.busy;
      confirm.setAttribute('aria-label', `Sign out of ${name}`);
      const keep = button('btn', 'Keep', () => {
        clearTimeout(asked.timer);
        confirming = null;
        focusNext = `${account.key}:signout`;
        render();
      });
      keep.dataset.focus = `${account.key}:keep`;
      end.append(confirm, keep);
      return end;
    }
    const rename = iconButton(pencilIcon(), `Rename ${name}`, () => {
      renaming = { key: account.key, draft: account.nickname ?? '' };
      render();
    });
    rename.dataset.focus = `${account.key}:rename`;
    const signOut = iconButton(binIcon(), `Sign out of ${name}`, () => askSignOut(account));
    signOut.dataset.focus = `${account.key}:signout`;
    end.append(rename, signOut);
    return end;
  }

  /** @param {ProviderAccounts} provider @param {AccountView} account @param {number} place */
  function row(provider, account, place) {
    const line = el('div', `accounts-row${account.next ? ' is-next' : ''}`);
    line.dataset.key = account.key;
    const lead = el('div', 'accounts-lead');
    if (provider.mode === 'fallback' && place >= 0) {
      lead.append(grip(provider, account, place, line));
      droppable(provider, account, line);
    }
    const limits = el('div', 'accounts-limits');
    limits.append(...account.limits.map(bar));
    const chip = account.next ? el('span', 'accounts-chip is-next', 'Next') : account.state ? el('span', 'accounts-chip', stateText(account.state)) : el('span', 'accounts-chip-gap');
    line.append(...(provider.mode === 'fallback' ? [lead] : []), who(account), limits, chip, actions(provider, account));
    return line;
  }

  /** @param {ProviderAccounts} provider */
  function modes(provider) {
    const group = el('div', 'accounts-modes');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', `How ${provider.name} spreads conversations`);
    for (const [mode, label] of /** @type {const} */ ([['balance', 'Balance'], ['fallback', 'Fallback']])) {
      const on = provider.mode === mode;
      const option = button(`accounts-mode${on ? ' is-on' : ''}`, label, () => setMode(provider, mode));
      option.dataset.focus = `${provider.id}:mode:${mode}`;
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-checked', String(on));
      option.tabIndex = on ? 0 : -1;
      option.addEventListener('keydown', (event) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        setMode(provider, provider.mode === 'balance' ? 'fallback' : 'balance');
      });
      group.append(option);
    }
    return group;
  }

  /** @param {ProviderAccounts} provider */
  function card(provider) {
    const node = el('section', `accounts-provider${provider.mode === 'fallback' ? ' is-fallback' : ''}`);
    const top = el('div', 'accounts-provider-head');
    const title = el('h3', 'accounts-provider-name');
    title.append(
      providerTitle(provider.name === provider.id ? providerName(provider.id) : provider.name, provider.id),
      el('span', 'accounts-count', provider.accounts.length === 1 ? '1 account' : `${provider.accounts.length} accounts`),
    );
    top.append(title);
    const routable = orderedKeys(provider);
    const switchable = routable.length >= 2 || provider.mode === 'fallback';
    if (switchable) top.append(modes(provider));
    const addHere = button('btn btn-quiet accounts-add-here', 'Add account', () => login.start(provider.id, provider.name));
    addHere.prepend(plusIcon());
    addHere.dataset.focus = `${provider.id}:add`;
    addHere.disabled = daemon.login()?.running ?? false;
    top.append(addHere);
    node.append(top);
    if (switchable) node.append(el('p', 'accounts-about', MODE_ABOUT[provider.mode]));
    for (const account of provider.accounts) node.append(row(provider, account, routable.indexOf(account.key)));
    return node;
  }

  function render() {
    if (!view) return;
    const scroll = body.scrollTop;
    const active = document.activeElement;
    const keep = focusNext ?? (active instanceof HTMLElement && list.contains(active) ? (active.dataset.focus ?? null) : null);
    focusNext = null;
    list.replaceChildren(
      ...view.errors.map((error) => el('p', 'accounts-error', error)),
      ...(view.providers.length ? view.providers.map(card) : view.errors.length ? [] : [emptyState()]),
      ...(view.providers.some((p) => p.accounts.some((a) => a.limits.length))
        ? [el('p', 'accounts-quiet', 'Limits are omp’s measurements; what a chip says is Cockpit’s reading of them, not omp’s own choice.')]
        : []),
    );
    body.scrollTop = scroll;
    const target = focusNext ?? keep;
    focusNext = null;
    if (target) /** @type {HTMLElement | null} */ (list.querySelector(`[data-focus="${CSS.escape(target)}"]`))?.focus();
  }

  function emptyState() {
    const node = el('div', 'accounts-empty');
    node.append(
      el('p', 'accounts-empty-title', 'No accounts yet'),
      el('p', 'accounts-quiet', 'Add one above: a subscription such as Claude Pro/Max or ChatGPT Plus/Pro, or a provider’s API key. Agents start once omp is signed in to one.'),
    );
    return node;
  }

  function drawLogin() {
    const running = daemon.login()?.running ?? false;
    addButton.hidden = running;
    for (const add of list.querySelectorAll('.accounts-add-here')) /** @type {HTMLButtonElement} */ (add).disabled = running;
  }
  const offLogin = daemon.onLogin(drawLogin);
  drawLogin();
  const offAccounts = daemon.onAccounts(() => void load());
  const timer = setInterval(() => void load(), REFRESH_MS);
  dialog.addEventListener('close', () => {
    offAccounts();
    offLogin();
    clearInterval(timer);
    if (confirming) clearTimeout(confirming.timer);
    for (const [provider, wait] of unsaved) {
      clearTimeout(wait);
      const shownProvider = view?.providers.find((p) => p.id === provider);
      if (shownProvider) void daemon.chooseAccounts(provider, shownProvider.mode, orderedKeys(shownProvider)).catch(() => {});
    }
    login.destroy();
    dialog.remove();
    shown = null;
  });
  document.body.append(dialog);
  shown = dialog;
  dialog.showModal();
  void load();
}
