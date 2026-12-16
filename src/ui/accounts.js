/**
 * Accounts: the accounts omp is signed in to, several per provider if wanted, and how a
 * provider's conversations are spread over them, in a window floating over the workbench,
 * opened from Config's Accounts row (daemon/accounts.js).
 *
 * At the top, Add an account runs omp login (ui/login.js) for any provider. Below, a card per
 * provider: its accounts, each with its nickname (the pencil sets one), email, organisation and
 * plan, a bar per limit omp measures with when it resets, and what Cockpit reads in its limits
 * for all models (one reached, in omp's reserve, the five-hour window nearly used); the bin signs
 * it out, asked twice. A provider with two accounts or more that omp can name gets Balance or
 * Fallback: on Fallback its accounts are numbered in order, dragged by their grip or moved with
 * the arrow keys on it, and the one a new conversation goes to is marked Next. Each card's Add
 * account signs in another account of that provider.
 *
 * Read when opened, every minute while open, after any change from any page (`onAccounts`) and
 * after a login ends. What the user is in the middle of outlives a reading: a name being typed, a
 * drag, moves not saved yet (saved together once the keys rest) hold the redraw until done, and
 * the focus stays on the control that had it. A modal <dialog>, as Connectors is: Esc or a click
 * outside closes it.
 */
import { button, el } from './dom.js';
import { binIcon, crossIcon, gripIcon, pencilIcon } from './icons.js';
import { errorMessage } from './format.js';
import { createLogin } from './login.js';
import { whenLabel } from '../timeline/time.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { AccountState, AccountView, AccountsMode, AccountsView, ProviderAccounts } from '../../daemon/accounts.js' */

const REFRESH_MS = 60_000;
/** How long Sign out waits for its confirmation. */
const CONFIRM_MS = 4_000;
/** How long moves wait for the next before they are saved, together. */
const SAVE_AFTER_MS = 400;

/** @type {Record<AccountsMode, string>} */
const MODE_ABOUT = {
  balance: 'omp sends each new conversation to the account whose quota most needs spending before it resets, skipping one at its limit.',
  fallback: 'New conversations use the first account in order with room; the next takes over once it reaches its limit, its reserve, or nearly the end of its five-hour window.',
};

/** What Cockpit reads in an account's limits, as its chip says it. @param {AccountState} state */
function stateText(state) {
  if (!state) return '';
  if (state.kind === 'limit') return state.until ? `Limit until ${whenLabel(state.until, Date.now())}` : 'At its limit';
  if (state.kind === 'reserve') return 'In reserve';
  return 'Five-hour window nearly used';
}

/** @param {ProviderAccounts} provider */
const orderedKeys = (provider) => provider.accounts.filter((a) => a.routable).map((a) => a.key);

/** Puts `provider`'s accounts in the order of `keys`, those without a place after them. @param {ProviderAccounts} provider @param {string[]} keys */
function arrange(provider, keys) {
  const place = (/** @type {AccountView} */ a) => (a.routable ? keys.indexOf(a.key) : keys.length);
  provider.accounts.sort((a, b) => place(a) - place(b));
}

/** @type {HTMLDialogElement | null} */
let shown = null;

/** Opens the Accounts window, unless it is open already. @param {DaemonClient} daemon */
export function openAccounts(daemon) {
  if (shown) return;
  const dialog = /** @type {HTMLDialogElement} */ (el('dialog', 'accounts'));
  dialog.setAttribute('aria-label', 'Accounts');
  const titles = el('div', 'connectors-titles');
  titles.append(el('h2', 'connectors-title', 'Accounts'), el('span', 'connectors-tagline', 'The model providers your agents sign in to'));
  const status = el('span', 'connectors-status');
  status.setAttribute('aria-live', 'polite');
  const close = button('connectors-close', undefined, () => dialog.close());
  close.append(crossIcon());
  close.setAttribute('aria-label', 'Close');
  const head = el('header', 'connectors-head');
  head.append(titles, status, close);

  const login = createLogin(daemon, { label: 'Add an account…', onEnded: () => void load() });
  const add = el('section', 'accounts-add');
  const addLine = el('div', 'accounts-add-line');
  addLine.append(login.signIn, el('span', 'accounts-quiet', 'Signs omp in to any provider, or to another account of one.'));
  add.append(addLine, login.panel);
  const note = el('p', 'connectors-note', 'Each conversation stays on one account, as its prompt cache belongs to it. A change reaches running agents when they next start or wake.');
  const body = el('div', 'accounts-body');
  const list = el('div', 'accounts-list');
  body.append(add, list);
  dialog.append(head, note, body);

  /** @type {AccountsView | null} */
  let view = null;
  /** The name being typed, for the account `key`. @type {{ key: string, draft: string } | null} */
  let renaming = null;
  /** The account asked to be signed out, until confirmed or the wait ends. @type {{ key: string, timer: ReturnType<typeof setTimeout>, busy: boolean } | null} */
  let confirming = null;
  /** The account being dragged. @type {{ provider: string, key: string } | null} */
  let dragging = null;
  /** Moves not saved yet, by provider: saved once the keys rest. @type {Map<string, ReturnType<typeof setTimeout>>} */
  const unsaved = new Map();
  /** Changes sent and not answered yet. */
  let saving = 0;
  /** A reading that came while the user was in the middle of something: shown once they are done, as their change applies to what is shown. @type {AccountsView | null} */
  let latest = null;
  /** The control to focus after the next redraw, by its `data-focus`, instead of the one focused. @type {string | null} */
  let focusNext = null;

  const busy = () => renaming !== null || dragging !== null || unsaved.size > 0 || saving > 0;
  /** Takes up the reading that came while busy, if one did. */
  function catchUp() {
    if (!latest) return;
    view = latest;
    latest = null;
  }
  /** Draws what came while busy, once no longer. */
  function settle() {
    if (!latest || busy()) return;
    catchUp();
    render();
  }

  /** What the last reading wrote in the status line: a reading clears only its own words, never what a change answered. */
  let reading = '';
  /** @param {string} text */
  const readingSays = (text) => {
    if (status.textContent === reading) status.textContent = text;
    reading = text;
  };

  /** A reading under way, and whether another was asked for meanwhile: readings run one at a time, the asks while one runs making one more after it. */
  let readingNow = false;
  let readAgain = false;
  async function load() {
    if (readingNow) {
      readAgain = true;
      return;
    }
    readingNow = true;
    if (!view) readingSays('Asking omp…');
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
      readingSays(`Could not read the accounts: ${errorMessage(err)}`);
    } finally {
      readingNow = false;
      if (readAgain) {
        readAgain = false;
        void load();
      }
    }
  }

  /**
   * Sends one change, then reads the accounts as the daemon kept them. What it answers stays in
   * the status line until the next change.
   * @param {() => Promise<unknown>} act
   */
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

  /** Saves the moves `provider` waits to save now, with its mode. @param {ProviderAccounts} provider */
  function saveMoves(provider) {
    clearTimeout(unsaved.get(provider.id));
    unsaved.delete(provider.id);
    void send(() => daemon.chooseAccounts(provider.id, provider.mode, orderedKeys(provider)));
  }

  /** Shows the moves made in `provider`'s order at once, and saves them once the keys rest. @param {ProviderAccounts} provider */
  function moved(provider) {
    render();
    clearTimeout(unsaved.get(provider.id));
    unsaved.set(
      provider.id,
      setTimeout(() => saveMoves(provider), SAVE_AFTER_MS),
    );
  }

  /** Moves account `key` of `provider` to place `to` among those ordered. @param {ProviderAccounts} provider @param {string} key @param {number} to */
  function move(provider, key, to) {
    const keys = orderedKeys(provider);
    const from = keys.indexOf(key);
    if (from < 0 || to < 0 || to >= keys.length || to === from) return;
    keys.splice(to, 0, ...keys.splice(from, 1));
    arrange(provider, keys);
    moved(provider);
  }

  /** Puts account `key` of `provider` before `target`, or after it. @param {ProviderAccounts} provider @param {string} key @param {string} target @param {boolean} after */
  function dropAt(provider, key, target, after) {
    if (key === target) return;
    const keys = orderedKeys(provider).filter((k) => k !== key);
    keys.splice(keys.indexOf(target) + (after ? 1 : 0), 0, key);
    arrange(provider, keys);
    moved(provider);
  }

  /** Switches `provider` to `mode`, at once here; the daemon keeps its order, or takes the moves not saved yet with it. @param {ProviderAccounts} provider @param {AccountsMode} mode */
  function setMode(provider, mode) {
    if (provider.mode === mode) return;
    provider.mode = mode;
    focusNext = `${provider.id}:mode:${mode}`;
    render();
    if (unsaved.has(provider.id)) saveMoves(provider);
    else void send(() => daemon.chooseAccounts(provider.id, mode));
  }

  /** Asks to sign out of `account`, focusing Keep: the safe answer. @param {AccountView} account */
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

  /** A limit's bar: its label, how much of it is used, and when it resets. @param {AccountView['limits'][number]} limit */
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
    const line = el('div', 'accounts-limit-line');
    line.append(el('span', 'accounts-limit-label', limit.label), el('span', 'accounts-limit-used', used === null ? '—' : `${Math.round(used * 100)}%`));
    node.append(line, track);
    if (limit.resetsAt) node.append(el('span', 'accounts-quiet', `resets ${whenLabel(limit.resetsAt, Date.now())}`));
    return node;
  }

  /** The grip of an ordered account: its place, a drag handle, and the arrow keys. @param {ProviderAccounts} provider @param {AccountView} account @param {number} place @param {HTMLElement} line */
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
    // Only the grip drags, so the row's text can still be selected.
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

  /** Makes an ordered row a place to drop another of its provider's accounts, before or after it. @param {ProviderAccounts} provider @param {AccountView} account @param {HTMLElement} line */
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
      // The grip may be redrawn before its `dragend`: the drag ends here.
      dragging = null;
      dropAt(provider, key, account.key, after(event));
    });
  }

  /** Who the account is: its name (or the box renaming it) and what tells it apart. @param {AccountView} account */
  function who(account) {
    const node = el('div', 'accounts-who');
    if (renaming?.key === account.key) {
      const editing = renaming;
      const input = el('input', 'accounts-rename');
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
        // A reading held back for a move not saved yet waits for it.
        if (!busy()) catchUp();
        if (save && name !== (account.nickname ?? '')) {
          // Shown at once, on what is shown and what waits to be, until the daemon's answer.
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
      node.append(el('span', 'accounts-name', account.nickname ?? account.label));
    }
    const facts = [account.nickname ? account.label : null, account.org, account.plan, account.type === 'api_key' ? 'API key' : null].filter((f) => f !== null);
    if (facts.length) node.append(el('span', 'accounts-facts', facts.join(' · ')));
    return node;
  }

  /** Rename and Sign out, or the sign-out's confirmation. @param {ProviderAccounts} provider @param {AccountView} account */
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
            // Done, or failed (the error is said): either way the question is over.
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
    const rename = button('accounts-icon', undefined, () => {
      renaming = { key: account.key, draft: account.nickname ?? '' };
      render();
    });
    rename.dataset.focus = `${account.key}:rename`;
    rename.append(pencilIcon());
    rename.setAttribute('aria-label', `Rename ${name}`);
    const signOut = button('accounts-icon', undefined, () => askSignOut(account));
    signOut.dataset.focus = `${account.key}:signout`;
    signOut.append(binIcon());
    signOut.setAttribute('aria-label', `Sign out of ${name}`);
    end.append(rename, signOut);
    return end;
  }

  /** One account's row. @param {ProviderAccounts} provider @param {AccountView} account @param {number} place its place among those ordered, -1 when not */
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
    // Only Fallback numbers its accounts: Balance's rows have no grip column.
    line.append(...(provider.mode === 'fallback' ? [lead] : []), who(account), limits, chip, actions(provider, account));
    return line;
  }

  /** Balance or Fallback, as one radio group: one stop for Tab, the arrow keys between them. @param {ProviderAccounts} provider */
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

  /** A provider's card. @param {ProviderAccounts} provider */
  function card(provider) {
    const node = el('section', `accounts-provider${provider.mode === 'fallback' ? ' is-fallback' : ''}`);
    const top = el('div', 'accounts-provider-head');
    const title = el('h3', 'accounts-provider-name', provider.name);
    title.append(el('span', 'connectors-count', provider.accounts.length === 1 ? '1 account' : `${provider.accounts.length} accounts`));
    top.append(title);
    const routable = orderedKeys(provider);
    // On Fallback the switch stays, so the order can be left even with one account to order.
    const switchable = routable.length >= 2 || provider.mode === 'fallback';
    if (switchable) top.append(modes(provider));
    const addHere = button('btn accounts-add-here', 'Add account', () => login.start(provider.id));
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
      ...(view.providers.length ? view.providers.map(card) : view.errors.length ? [] : [el('p', 'accounts-empty', 'No accounts yet. Add one to start an agent.')]),
      ...(view.providers.some((p) => p.accounts.some((a) => a.limits.length))
        ? [el('p', 'accounts-quiet', 'Limits are omp’s measurements; what a chip says is Cockpit’s reading of them, not omp’s own choice.')]
        : []),
    );
    body.scrollTop = scroll;
    // A control drawn just now may ask for the focus itself (the box renaming an account).
    const target = focusNext ?? keep;
    focusNext = null;
    if (target) /** @type {HTMLElement | null} */ (list.querySelector(`[data-focus="${CSS.escape(target)}"]`))?.focus();
  }

  // A running login leaves no card's Add account to press: one login runs at a time.
  const offLogin = daemon.onLogin(() => {
    for (const add of list.querySelectorAll('.accounts-add-here')) /** @type {HTMLButtonElement} */ (add).disabled = daemon.login()?.running ?? false;
  });
  const offAccounts = daemon.onAccounts(() => void load());
  const timer = setInterval(() => void load(), REFRESH_MS);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    offAccounts();
    offLogin();
    clearInterval(timer);
    if (confirming) clearTimeout(confirming.timer);
    // Moves not saved yet are saved: closing is not undoing.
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
