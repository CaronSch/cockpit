/**
 * App-wide settings, picked in the top bar's Config menu and kept per browser. The menu
 * opens while the pointer rests on Config (and closes a moment after it leaves), or on a
 * click, on Config or in the menu, which keeps it open until a click elsewhere or Esc. A switch's
 * or choice's description shows only while the pointer rests on its name (or its control has the
 * keyboard's focus); the Setup window, which builds the same rows, shows them all.
 *
 * Each setting is a switch with its default; only the ones this browser chose are stored, so a
 * page can tell a choice from the default (`storedSetting`). After them comes this browser's
 * desktop notifications (sessions/notify.js). Below them the menu lists the daemon's settings
 * (daemon/settings.js), the same for every browser, while the daemon can be reached: its
 * switches, Phone access (turning it on opens the phone setup, ui/phone-setup.js), Telegram (its
 * button opens the Telegram setup, ui/telegram-setup.js), which browser agents drive, where they
 * keep their memory (with Import existing memories, which opens an Agent window), and
 * Accounts, whose button opens the Accounts window (ui/accounts.js), where omp is signed in to
 * model providers and their accounts are ordered.
 * The Setup window (widgets/setup.js) offers the same ones but Telegram, Phone access in a step of
 * its own.
 */
import { button, el, switchRow } from './dom.js';
import { openPhoneSetup, remoteText } from './phone-setup.js';
import { openTelegramSetup, telegramText } from './telegram-setup.js';
import { createAtom } from '../state/atom.js';
import { openAccounts } from './accounts.js';
import { harnessesSummary, openHarnesses } from './harnesses.js';
import { openOnHover } from './hover-menu.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Notifier } from '../sessions/notify.js' */
/** @import { BrowserChoice } from '../../daemon/browser.js' */
/** @import { DaemonSettings, MemoryStore } from '../../daemon/settings.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */

const SETTINGS_KEY = 'cockpit.settings';
/** @typedef {'onlyResponses' | 'animatedSelection'} SettingKey */
/** @typedef {{ key: SettingKey, label: string, detail: string, initial: boolean }} Setting */

/** The settings, in the order the menu lists them. @type {readonly Setting[]} */
const SETTINGS = [
  {
    key: 'onlyResponses',
    label: 'Only prompts and responses',
    detail: 'Hide thinking and tool calls in agent windows',
    initial: false,
  },
  {
    key: 'animatedSelection',
    label: 'Animated selection',
    detail: 'Highlight whole words as you drag over a reply',
    initial: true,
  },
];

/** The daemon's settings that are switches. @typedef {'idleCompaction' | 'decisionReview' | 'improvementHints' | 'plans' | 'adhd' | 'riskNotice'} DaemonSwitch */
/** @typedef {{ key: DaemonSwitch, label: string, detail: string }} DaemonSetting */

/** The daemon's switches, in the order the menu lists them. @type {readonly DaemonSetting[]} */
export const DAEMON_SETTINGS = [
  {
    key: 'idleCompaction',
    label: 'Compact idle conversations',
    detail: 'Compact long idle conversations before their prompt cache expires',
  },
  {
    key: 'decisionReview',
    label: 'Review decisions',
    detail: 'List the decisions an agent took without you, under each reply',
  },
  {
    key: 'improvementHints',
    label: 'Improvement hints',
    detail: 'Once a day, a small model reads your usage counts, recent conversation openings and agent setup, and suggests one change to try on a new conversation',
  },
  {
    key: 'plans',
    label: 'Plans',
    detail: 'Agents keep a plan you can follow for a large task',
  },
  {
    key: 'adhd',
    label: 'I have ADHD',
    detail: 'Replies lead with the next step: numbered, short, no preamble',
  },
  {
    key: 'riskNotice',
    label: 'Risk notices',
    detail: 'For developing Cockpit: say when a threshold in RISKS.md is crossed (tool versions, ~/.cockpit size, default model, session size)',
  },
];

/** @template {string} T @typedef {{ value: T, label: string, detail: string }} ChoiceOption */

/** Which browser agents drive (daemon/browser.js), as Setup and the menu offer it. @type {readonly ChoiceOption<BrowserChoice>[]} */
const BROWSER_OPTIONS = [
  {
    value: 'isolated',
    label: 'A separate browser',
    detail: 'omp’s own Chrome: never your tabs or logins',
  },
  {
    value: 'relay',
    label: 'Your Chrome',
    detail: 'Your tabs, through omp’s browser relay extension',
  },
  {
    value: 'omp',
    label: 'As omp is set up',
    detail: 'Whatever omp’s own config says',
  },
];

/** The heading of the browser choice, and what it is about. */
const BROWSER_SETTING = Object.freeze({
  label: 'Agents’ browser',
  detail: 'Where agents open web pages',
});

/** Where agents keep their memory of each project (daemon/settings.js `memory`). @type {readonly ChoiceOption<MemoryStore>[]} */
const MEMORY_OPTIONS = [
  {
    value: 'cockpit',
    label: 'Cockpit’s own',
    detail: 'Agents keep notes on each project, for the next agent there',
  },
  {
    value: 'claude',
    label: 'Shared with Claude Code',
    detail: 'The notes Claude Code keeps, read and written by both',
  },
  {
    value: 'off',
    label: 'Off',
    detail: 'Cockpit gives agents no project memory to load or save',
  },
];

/** The heading of the memory choice, and what it is about. */
const MEMORY_SETTING = Object.freeze({
  label: 'Memory',
  detail: 'What agents remember about each project between conversations',
});

/**
 * The request an import agent is opened with (the cockpit-memory-import skill, daemon/memory/):
 * other tools' memory stores, and their past conversations too if `conversations`.
 * @param {boolean} conversations
 */
const importRequest = (conversations) =>
  `Import what my other coding tools remember into my agents' memory, following the cockpit-memory-import skill: their memory stores${conversations ? ', and my past conversations too' : '. Leave past conversations out'}.`;

/** @typedef {Record<SettingKey, boolean>} Settings */

/** The switches stored, as chosen; anything unknown or not a switch is ignored. @param {string | null} value @returns {Partial<Settings>} */
function parseChosen(value) {
  /** @type {Record<string, unknown>} */
  let saved = {};
  try {
    const parsed = value ? JSON.parse(value) : null;
    if (parsed && typeof parsed === 'object') saved = parsed;
  } catch {
    // Not settings: none chosen.
  }
  return /** @type {Partial<Settings>} */ (Object.fromEntries(SETTINGS.flatMap((s) => (typeof saved[s.key] === 'boolean' ? [[s.key, saved[s.key]]] : []))));
}

/** Stored settings over the defaults; anything unknown or not a switch is ignored. @param {string | null} value @returns {Settings} */
function parseSettings(value) {
  const chosen = parseChosen(value);
  return /** @type {Settings} */ (Object.fromEntries(SETTINGS.map((s) => [s.key, chosen[s.key] ?? s.initial])));
}

/** What this browser stored, or null when it has none (or no storage). @returns {string | null} */
function storedText() {
  try {
    return localStorage.getItem(SETTINGS_KEY);
  } catch {
    return null;
  }
}

/** The settings as they are now; subscribe to follow them. */
export const settings = createAtom(parseSettings(storedText()));

/** What this browser chose for `key`, or null if it never chose. @param {SettingKey} key @returns {boolean | null} */
export const storedSetting = (key) => parseChosen(storedText())[key] ?? null;

/** Sets `key` for this browser, from now on and across reloads. @param {SettingKey} key @param {boolean} on */
export function setSetting(key, on) {
  settings.set({ ...settings.get(), [key]: on });
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...parseChosen(storedText()), [key]: on }));
  } catch {
    // Not kept: it stays as chosen until the page reloads.
  }
}

/** Phone access (the daemon's `remote`, daemon/remote.js), as Config offers it. */
const PHONE_SETTING = Object.freeze({
  label: 'Phone access',
  detail: 'Use your agents from your phone, over Tailscale',
});

/**
 * The Phone access switch and, while it is on, how it is doing, how long the phone's passkey
 * unlocks sending (the daemon's `phoneUnlockMinutes`), and Set up a phone, which opens the phone
 * setup (phone-setup.js), as turning the switch on here does. `show` follows the daemon. Config
 * and Setup each show one.
 * @param {DaemonClient} daemon
 */
export function phoneAccess(daemon) {
  const root = el('div', 'config-phone');
  const { row, box } = switchRow(PHONE_SETTING.label, PHONE_SETTING.detail, false, (on, box) => {
    // The daemon tells every page, this one too; until then the switch shows the choice.
    daemon.changeSettings({ remote: on }).then(
      () => on && openPhoneSetup(daemon),
      () => (box.checked = !on),
    );
  });
  const panel = el('div', 'config-phone-panel');
  const stateLine = el('p', 'config-detail config-phone-state');
  const minutes = el('input', 'config-phone-minutes');
  minutes.type = 'number';
  minutes.min = '0';
  minutes.step = '1';
  minutes.addEventListener('change', () => {
    const value = Number(minutes.value);
    // Refused (not a whole number of minutes, or too long): it goes back to the daemon's.
    daemon.changeSettings({ phoneUnlockMinutes: value }).catch(show);
  });
  const unlockRow = el('label', 'config-phone-unlock');
  unlockRow.append(el('span', '', 'Fingerprint or face lasts'), minutes, el('span', '', 'minutes'));
  panel.append(
    stateLine,
    unlockRow,
    el('p', 'config-detail', 'How long the phone sends without asking again; 0 asks before every send.'),
    button('btn', 'Set up a phone', () => openPhoneSetup(daemon)),
  );
  root.append(row, panel);
  function show() {
    const all = daemon.settings();
    const on = all?.remote ?? false;
    const remote = daemon.remote();
    box.checked = on;
    panel.hidden = !on;
    stateLine.textContent = remoteText(remote);
    panel.classList.toggle('is-error', remote?.state === 'error');
    if (document.activeElement !== minutes) minutes.value = String(all?.phoneUnlockMinutes ?? 0);
  }
  show();
  return { root, show };
}

/**
 * A choice of one of the daemon's settings: one radio per option with what it means, each
 * changing the setting; `show` follows a change made elsewhere.
 * @template {'browser' | 'memory'} K
 * @param {DaemonClient} daemon @param {K} key @param {{ label: string, detail: string }} heading
 * @param {readonly ChoiceOption<DaemonSettings[K]>[]} options @param {DaemonSettings[K]} choice
 */
function choiceGroup(daemon, key, heading, options, choice) {
  const root = el('fieldset', 'config-group');
  root.append(el('legend', 'config-legend', heading.label), el('p', 'config-detail', heading.detail));
  const name = `${key}-${crypto.randomUUID().slice(0, 8)}`;
  let current = choice;
  const radios = options.map((option) => {
    const row = el('label', 'config-setting');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = option.value;
    radio.checked = option.value === choice;
    // The daemon tells every page, this one too; until then the radio shows the choice.
    radio.addEventListener('change', () => radio.checked && daemon.changeSettings({ [key]: option.value }).catch(() => show(current)));
    row.append(radio, el('span', 'config-name', option.label), el('span', 'config-detail', option.detail));
    root.append(row);
    return radio;
  });
  /** @param {DaemonSettings[K]} next */
  function show(next) {
    current = next;
    for (const radio of radios) radio.checked = radio.value === next;
  }
  return { root, show };
}

/** The browser choice (the daemon's `browser`). @param {DaemonClient} daemon @param {BrowserChoice} choice */
export const browserChoice = (daemon, choice) => choiceGroup(daemon, 'browser', BROWSER_SETTING, BROWSER_OPTIONS, choice);

/**
 * The memory choice (the daemon's `memory`) and, while memory is on, Import existing memories:
 * `openAgent` opens an Agent window with the request waiting in its box, to read, and send on the
 * model the user picks.
 * @param {DaemonClient} daemon @param {MemoryStore} choice @param {(request: string) => void} openAgent
 */
export function memoryChoice(daemon, choice, openAgent) {
  const group = choiceGroup(daemon, 'memory', MEMORY_SETTING, MEMORY_OPTIONS, choice);
  const panel = el('div', 'config-memory-import');
  const conversations = switchRow('Also from past conversations', 'Slower and costs more; the model you pick reads them', false, () => {});
  panel.append(
    conversations.row,
    button('btn', 'Import existing memories', () => openAgent(importRequest(conversations.box.checked))),
    el('p', 'config-detail', 'An agent looks for what other coding tools remember, and shows you before anything goes live'),
  );
  group.root.append(panel);
  /** @param {MemoryStore} next */
  function show(next) {
    group.show(next);
    panel.hidden = next === 'off';
  }
  show(choice);
  return { root: group.root, show };
}

/**
 * Desktop notifications, as Config offers them: this browser's, off until turned on here (which
 * asks the browser's permission), and saying why when the browser will not show them.
 * @param {Notifier} notifier
 */
function notificationsRow(notifier) {
  const blocked = notifier.blocked();
  const detail = blocked ?? 'When an agent finishes or needs you';
  const { row, box } = switchRow('Desktop notifications', detail, notifier.active(), (on) => {
    void notifier.set(on).then((now) => (box.checked = now));
  });
  box.disabled = blocked !== null;
  return row;
}

/**
 * Telegram, as Config offers it: how it is doing (red once Telegram refused a connection), and
 * a button that opens the Telegram setup (ui/telegram-setup.js) through `open`. `show` follows
 * the daemon.
 * @param {DaemonClient} daemon @param {() => void} open
 */
function telegramGroup(daemon, open) {
  const root = el('div', 'config-accounts config-telegram');
  const state = el('span', 'config-detail');
  const manage = button('btn', 'Set up Telegram', open);
  root.append(el('span', 'config-accounts-label', 'Telegram'), state, manage);
  function show() {
    const view = daemon.telegram();
    state.textContent = `Reach your agents from Telegram. ${telegramText(view)}.`;
    root.classList.toggle('is-error', view?.bot?.state === 'refused' || (view?.account?.state === 'refused' && !view.login));
    manage.textContent = view?.bot || view?.account || view?.login ? 'Manage Telegram' : 'Set up Telegram';
  }
  show();
  return { root, show };
}

/** Accounts: one row, its button opening the Accounts window through `open`. @param {() => void} open */
function accountsGroup(open) {
  const root = el('div', 'config-accounts');
  root.append(el('span', 'config-accounts-label', 'Accounts'), el('span', 'config-detail', 'Model providers, their accounts, and their order'), button('btn', 'Manage accounts', open));
  return root;
}

/** Harnesses: one row summarizing installed profiles, opening the Harnesses window through `open`. @param {DaemonClient} daemon @param {() => void} open */
function harnessesGroup(daemon, open) {
  const root = el('div', 'config-accounts');
  const detail = el('span', 'config-detail');
  root.append(el('span', 'config-accounts-label', 'Harnesses'), detail, button('btn', 'Manage harnesses', open));
  const show = () => {
    detail.textContent = harnessesSummary(daemon.harnesses());
  };
  show();
  return { root, show };
}

/** A heading over a group of settings: whose they are. @param {string} text */
const heading = (text) => el('p', 'config-heading', text);

/**
 * The top bar's Config button and its menu. `show` shows a conversation in an agent window;
 * `openAgent` opens a new one.
 * @param {{ daemon: DaemonClient, notifier: Notifier, openBackup: (() => void) | null, show: (params: LeafParams) => void, openAgent: (params: LeafParams) => void }} options
 */
export function createConfigMenu({ daemon, notifier, openBackup, show, openAgent }) {
  const root = el('div', 'config');
  const toggle = button('topbar-btn config-toggle', 'Config');
  toggle.setAttribute('aria-haspopup', 'true');
  const menu = el('div', 'config-menu');
  menu.popover = 'auto';
  toggle.popoverTargetElement = menu;
  root.append(toggle, menu);
  const backup = openBackup && button('btn', 'Backup & Restore', () => {
    menu.hidePopover();
    openBackup();
  });

  // Opened while the pointer rests on it (ui/hover-menu.js); a click pins it open.
  openOnHover({ toggle, menu, areas: [root] });
  menu.addEventListener('toggle', (event) => {
    const opened = /** @type {ToggleEvent} */ (event).newState === 'open';
    toggle.setAttribute('aria-expanded', String(opened));
    if (!opened) return;
    render();
  });
  /** The daemon's settings' switches, while the menu is open. @type {Map<DaemonSwitch, HTMLInputElement>} */
  const daemonBoxes = new Map();
  /** The browser choice, while the menu is open with the daemon's settings. @type {ReturnType<typeof browserChoice> | null} */
  let browser = null;
  /** The memory choice, while the menu is open with the daemon's settings. @type {ReturnType<typeof memoryChoice> | null} */
  let memory = null;
  /** Phone access, while the menu is open with the daemon's settings. @type {ReturnType<typeof phoneAccess> | null} */
  let phone = null;
  /** Telegram, while the menu is open with the daemon's settings. @type {ReturnType<typeof telegramGroup> | null} */
  let telegram = null;
  /** Harnesses, while the menu is open with the daemon's settings. @type {ReturnType<typeof harnessesGroup> | null} */
  let harnesses = null;
  function render() {
    const now = settings.get();
    const atDaemon = daemon.settings();
    daemonBoxes.clear();
    browser = atDaemon ? browserChoice(daemon, atDaemon.browser) : null;
    memory = atDaemon
      ? memoryChoice(daemon, atDaemon.memory, (prompt) => {
          menu.hidePopover();
          openAgent({ cwd: '~', prompt });
        })
      : null;
    phone = atDaemon ? phoneAccess(daemon) : null;
    // The popup closes the menu, whose button would then hold focus hidden: Config takes it back.
    telegram = atDaemon
      ? telegramGroup(daemon, () => {
          toggle.focus();
          openTelegramSetup(daemon, show);
        })
      : null;
    const accounts = atDaemon
      ? accountsGroup(() => {
          toggle.focus();
          menu.hidePopover();
          openAccounts(daemon);
        })
      : null;
    harnesses = atDaemon
      ? harnessesGroup(daemon, () => {
          toggle.focus();
          menu.hidePopover();
          openHarnesses(daemon);
        })
      : null;
    menu.replaceChildren(
      ...(backup && atDaemon ? [backup] : []),
      heading('This browser'),
      ...SETTINGS.map((setting) => switchRow(setting.label, setting.detail, now[setting.key], (on) => setSetting(setting.key, on)).row),
      notificationsRow(notifier),
      ...(atDaemon ? [heading('Every browser')] : []),
      ...(atDaemon
        ? DAEMON_SETTINGS.map((setting) => {
            const { row, box } = switchRow(setting.label, setting.detail, atDaemon[setting.key], (on, box) => {
              // The daemon tells every page, this one too; until then the switch shows the choice.
              daemon.changeSettings({ [setting.key]: on }).catch(() => (box.checked = !on));
            });
            daemonBoxes.set(setting.key, box);
            return row;
          })
        : []),
      ...(phone ? [phone.root] : []),
      ...(telegram ? [telegram.root] : []),
      ...(browser ? [browser.root] : []),
      ...(memory ? [memory.root] : []),
      ...(harnesses ? [harnesses.root] : []),
      ...(accounts ? [accounts] : []),
    );
  }
  // Another page may change them while the menu is open here.
  daemon.onSettings(() => {
    const atDaemon = daemon.settings();
    if (!atDaemon || !menu.matches(':popover-open')) return;
    if (!browser) return render();
    for (const [key, box] of daemonBoxes) box.checked = atDaemon[key];
    browser.show(atDaemon.browser);
    memory?.show(atDaemon.memory);
    phone?.show();
  });
  daemon.onTelegram(() => {
    if (menu.matches(':popover-open')) telegram?.show();
  });
  daemon.onRemote(() => {
    if (menu.matches(':popover-open')) phone?.show();
  });
  daemon.onHarnesses(() => {
    if (menu.matches(':popover-open')) harnesses?.show();
  });
  return { root };
}
