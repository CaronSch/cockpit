/** App-wide settings, in the Settings dialog the top bar's gear opens. */
import { button, el, iconButton, switchRow } from './dom.js';
import { gearIcon, crossIcon } from './icons.js';
import { openDeviceSetup, remoteText } from './device-setup.js';
import { onOwnScreen } from '../device-lock.js';
import { openTelegramSetup, telegramText } from './telegram-setup.js';
import { createAtom } from '../state/atom.js';
import { zoomControl } from './zoom.js';
import { schemeControl } from './scheme.js';
import { readPref, writePref } from './prefs.js';
import { errorMessage } from './format.js';
import { openModelPicker, shortModelName } from './model-picker.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Notifier } from '../sessions/notify.js' */
/** @import { BrowserChoice } from '../../daemon/browser.js' */
/** @import { DaemonSettings, MemoryStore, PullHost } from '../../daemon/settings.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */

const SETTINGS_KEY = 'cockpit.settings';
/** @typedef {'animatedSelection'} SettingKey */
/** @typedef {{ key: SettingKey, label: string, detail: string, initial: boolean }} Setting */

/** @type {readonly Setting[]} */
const SETTINGS = [
  { key: 'animatedSelection', label: 'Animated selection', detail: 'Highlight whole words as you drag over a reply', initial: true },
];

/** @typedef {'idleCompaction' | 'decisionReview' | 'improvementHints' | 'promptOptimizer' | 'plans' | 'adhd' | 'riskNotice'} DaemonSwitch */
/** @typedef {{ key: DaemonSwitch, label: string, detail: string }} DaemonSetting */

/** @type {readonly DaemonSetting[]} */
const DAEMON_SETTINGS = [
  { key: 'idleCompaction', label: 'Compact idle conversations', detail: 'Compact long idle conversations before their prompt cache expires' },
  { key: 'decisionReview', label: 'Review decisions', detail: 'List the decisions an agent took without you, under each reply' },
  {
    key: 'improvementHints',
    label: 'Improvement hints',
    detail: 'Once a day, a small model reads your usage counts, recent conversation openings and agent setup, and suggests one change to try on a new conversation',
  },
  {
    key: 'promptOptimizer',
    label: 'Optimize prompts',
    detail: 'An Optimize button under each message box rewrites your draft with GEPA: a small model scores rewrites against what you wrote and keeps the clearest. Needs uv',
  },
  { key: 'plans', label: 'Plans', detail: 'Agents keep a plan you can follow for a large task' },
  { key: 'adhd', label: 'I have ADHD', detail: 'Replies lead with the next step: numbered, short, no preamble' },
  {
    key: 'riskNotice',
    label: 'Risk notices',
    detail: 'For developing Cockpit: say when a threshold in RISKS.md is crossed (tool versions, ~/.cockpit size, default model, session size)',
  },
];

/** @template {string} T @typedef {{ value: T, label: string, detail: string }} ChoiceOption */

/** @type {readonly ChoiceOption<BrowserChoice>[]} */
export const BROWSER_OPTIONS = [
  { value: 'isolated', label: 'A separate browser', detail: 'omp’s own Chrome: never your tabs or logins' },
  { value: 'relay', label: 'Your Chrome', detail: 'Your tabs, through omp’s browser relay extension' },
  { value: 'omp', label: 'As omp is set up', detail: 'Whatever omp’s own config says' },
];

/** @type {readonly ChoiceOption<MemoryStore>[]} */
export const MEMORY_OPTIONS = [
  { value: 'cockpit', label: 'Cockpit’s own', detail: 'Agents keep notes on each project, for the next agent there' },
  { value: 'claude', label: 'Shared with Claude Code', detail: 'The notes Claude Code keeps, read and written by both' },
  { value: 'off', label: 'Off', detail: 'Cockpit gives agents no project memory to load or save' },
];

/** @param {boolean} conversations */
const importRequest = (conversations) =>
  `Import what my other coding tools remember into my agents' memory, following the cockpit-memory-import skill: their memory stores${conversations ? ', and my past conversations too' : '. Leave past conversations out'}.`;

/** @typedef {Record<SettingKey, boolean>} Settings */

/** @param {string | null} value @returns {Partial<Settings>} */
function parseChosen(value) {
  /** @type {Record<string, unknown>} */
  let saved = {};
  try {
    const parsed = value ? JSON.parse(value) : null;
    if (parsed && typeof parsed === 'object') saved = parsed;
  } catch {}
  return /** @type {Partial<Settings>} */ (Object.fromEntries(SETTINGS.flatMap((s) => (typeof saved[s.key] === 'boolean' ? [[s.key, saved[s.key]]] : []))));
}

/** @param {string | null} value @returns {Settings} */
function parseSettings(value) {
  const chosen = parseChosen(value);
  return /** @type {Settings} */ (Object.fromEntries(SETTINGS.map((s) => [s.key, chosen[s.key] ?? s.initial])));
}

export const settings = createAtom(parseSettings(readPref(SETTINGS_KEY)));

/** @param {SettingKey} key @param {boolean} on */
function setSetting(key, on) {
  settings.set({ ...settings.get(), [key]: on });
  writePref(SETTINGS_KEY, JSON.stringify({ ...parseChosen(readPref(SETTINGS_KEY)), [key]: on }));
}

/** @param {string} name @param {string} detail @param {...Node} controls */
function actionRow(name, detail, ...controls) {
  const row = el('div', 'settings-row');
  const text = el('div', 'settings-row-text');
  const detailEl = el('span', 'config-detail', detail);
  text.append(el('span', 'config-name', name), detailEl);
  row.append(text, ...controls);
  return { row, detail: detailEl };
}

const HOSTS_ABOUT = 'Git hosts other than GitHub, one per line: a name, then a pull request’s link with {n} for its number. Agents’ links to them show as pull requests.';

/** @param {DaemonClient} daemon @param {readonly PullHost[]} hosts */
function pullHostsRow(daemon, hosts) {
  const root = el('div', 'settings-row settings-hosts');
  const text = el('div', 'settings-row-text');
  const detail = el('span', 'config-detail', HOSTS_ABOUT);
  text.append(el('span', 'config-name', 'Other Git hosts'), detail);
  const field = el('textarea', 'field');
  field.rows = 2;
  field.spellcheck = false;
  field.placeholder = 'Forge https://git.example.com/pulls/{n}';
  field.value = hosts.map((h) => `${h.name} ${h.pattern}`).join('\n');
  field.addEventListener('change', () => {
    const lines = field.value.split('\n').map((line) => line.trim()).filter(Boolean);
    const parsed = lines.map((line) => /^(.+?)\s+(https:\/\/\S+)$/.exec(line));
    const bad = lines.find((_, i) => parsed[i]?.[2].split('{n}').length !== 2);
    if (bad !== undefined) return void (detail.textContent = `Not saved: “${bad}” needs a name, then an https link with {n} in it once.`);
    const pullHosts = parsed.map((m) => ({ name: m?.[1] ?? '', pattern: m?.[2] ?? '' }));
    daemon.changeSettings({ pullHosts }).then(
      () => (detail.textContent = HOSTS_ABOUT),
      (err) => (detail.textContent = `Not saved: ${errorMessage(err)}`),
    );
  });
  root.append(text, field);
  return root;
}

const OWN_SCREEN_ONLY = 'Only on the screen of the computer running Cockpit.';

/** A section's controls that only this computer's own screen may use, as the daemon refuses them from the tailnet. @param {string} name @param {...Node} rows */
const localOnly = (name, ...rows) => (onOwnScreen() ? rows : [actionRow(name, OWN_SCREEN_ONLY).row]);

/** @param {string} label @param {'phoneUnlockMinutes' | 'computerUnlockMinutes'} key @param {DaemonClient} daemon @param {() => void} redraw */
function unlockMinutes(label, key, daemon, redraw) {
  const minutes = el('input', 'field config-remote-minutes');
  minutes.type = 'number';
  minutes.min = '0';
  minutes.step = '1';
  minutes.addEventListener('change', () => daemon.changeSettings({ [key]: Number(minutes.value) }).catch(redraw));
  const row = el('label', 'config-remote-unlock');
  row.append(el('span', '', label), minutes, el('span', '', 'minutes'));
  /** @param {number} value */
  const show = (value) => {
    if (document.activeElement !== minutes) minutes.value = String(value);
  };
  return { row, show };
}

/** Forgets every device at once: their passkeys, phones' notifications and linked Telegram chats. @param {DaemonClient} daemon */
function forgetDevices(daemon) {
  const forget = button('btn', 'Forget every device');
  const { row, detail } = actionRow('Lost a device?', '', forget);
  const about = () => {
    const chats = daemon.telegram()?.links.length ?? 0;
    const unlinked = chats === 0 ? '' : chats === 1 ? ', and the linked Telegram chat is unlinked (relink it from its agent)' : `, and the ${chats} linked Telegram chats are unlinked (relink each from its agent)`;
    return `Forget every passkey: no phone or computer opens Cockpit until it is added again, and phones get no notifications${unlinked}.`;
  };
  detail.textContent = about();
  forget.addEventListener('click', () => {
    forget.disabled = true;
    daemon.forgetPasskeys().then(
      () => (detail.textContent = 'Forgotten: add each device again to let it in.'),
      (err) => (detail.textContent = `Not forgotten: ${errorMessage(err)}`),
    ).finally(() => (forget.disabled = false));
  });
  return row;
}

/** @param {DaemonClient} daemon @param {() => void} [addDevice] */
export function remoteAccess(daemon, addDevice = () => openDeviceSetup(daemon)) {
  const root = el('div', 'config-remote');
  /** @param {'phones' | 'computers'} key @param {string} label @param {string} detail */
  const toggle = (key, label, detail) =>
    switchRow(label, detail, false, (on, box) => {
      daemon.changeSettings({ [key]: on }).then(
        () => on && addDevice(),
        () => (box.checked = !on),
      );
    }).box;
  const phones = toggle('phones', 'Phones', 'Use your agents from your phone, over Tailscale');
  const computers = toggle('computers', 'Computers', 'This whole workbench, terminals included, on your other computers, over Tailscale');
  const panel = el('div', 'config-remote-panel');
  const stateLine = el('p', 'config-detail config-remote-state');
  const phoneMinutes = unlockMinutes('A phone’s fingerprint or face lasts', 'phoneUnlockMinutes', daemon, show);
  const computerMinutes = unlockMinutes('A computer’s passkey lasts', 'computerUnlockMinutes', daemon, show);
  panel.append(
    stateLine,
    phoneMinutes.row,
    computerMinutes.row,
    el('p', 'config-detail', 'How long a device sends without asking again; 0 asks before every send.'),
    button('btn', 'Add a device', addDevice),
    forgetDevices(daemon),
  );
  root.append(/** @type {HTMLElement} */ (phones.parentElement), /** @type {HTMLElement} */ (computers.parentElement), panel);
  function show() {
    const all = daemon.settings();
    const remote = daemon.remote();
    phones.checked = all?.phones ?? false;
    computers.checked = all?.computers ?? false;
    panel.hidden = !phones.checked && !computers.checked;
    phoneMinutes.row.hidden = !phones.checked;
    computerMinutes.row.hidden = !computers.checked;
    stateLine.textContent = remoteText(remote);
    panel.classList.toggle('is-error', remote?.state === 'error');
    if (all) {
      phoneMinutes.show(all.phoneUnlockMinutes);
      computerMinutes.show(all.computerUnlockMinutes);
    }
  }
  show();
  return { root, show };
}

/**
 * @template {'browser' | 'memory'} K
 * @param {DaemonClient} daemon
 * @param {K} key
 * @param {string} legend
 * @param {string} about
 * @param {readonly ChoiceOption<DaemonSettings[K]>[]} options
 * @param {DaemonSettings[K]} choice
 */
function choiceGroup(daemon, key, legend, about, options, choice) {
  const root = el('fieldset', 'config-group');
  root.append(el('legend', 'config-legend', legend), el('p', 'config-detail', about));
  const name = `${key}-${crypto.randomUUID().slice(0, 8)}`;
  let current = choice;
  const radios = options.map((option) => {
    const row = el('label', 'config-setting');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = option.value;
    radio.checked = option.value === choice;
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

/** @param {DaemonClient} daemon @param {BrowserChoice} choice */
export const browserChoice = (daemon, choice) => choiceGroup(daemon, 'browser', 'Agents’ browser', 'Where agents open web pages', BROWSER_OPTIONS, choice);

/** @param {DaemonClient} daemon @param {MemoryStore} choice @param {(request: string) => void} openAgent */
export function memoryChoice(daemon, choice, openAgent) {
  const group = choiceGroup(daemon, 'memory', 'Memory', 'What agents remember about each project between conversations', MEMORY_OPTIONS, choice);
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

/** Which model prompts are mirrored to, if any. @param {DaemonClient} daemon */
function mirrorChoice(daemon) {
  const pick = button('btn', '');
  const off = button('btn btn-quiet', 'Turn off', () => void daemon.changeSettings({ mirrorModel: null }).catch(() => {}));
  const target = actionRow('Mirror prompts to', 'A conversation’s prompts also go to this model once you turn on Mirror under its message box, with read-only tools, to load-test it; its replies are thrown away', pick, off);
  pick.addEventListener('click', () =>
    openModelPicker(pick, async () => {
      const current = daemon.settings()?.mirrorModel;
      return {
        models: (await daemon.mirrorModels()).map((m) => ({
          ...m,
          current: m.provider === current?.provider && m.id === current.modelId,
          pick: () => void daemon.changeSettings({ mirrorModel: { provider: m.provider, modelId: m.id, name: m.name } }).catch(() => {}),
        })),
        efforts: [],
      };
    }),
  );
  /** @param {DaemonSettings} next */
  function show(next) {
    pick.textContent = next.mirrorModel ? shortModelName(next.mirrorModel.name) : 'Choose a model';
    off.hidden = !next.mirrorModel;
  }
  return { rows: [target.row], show };
}

/** @param {Notifier} notifier */
function notificationsRow(notifier) {
  const blocked = notifier.blocked();
  const { row, box } = switchRow('Desktop notifications', blocked ?? 'When an agent finishes or needs you', notifier.active(), (on) => {
    void notifier.set(on).then((now) => (box.checked = now));
  });
  box.disabled = blocked !== null;
  return row;
}

/** @param {string} title @param {...Node} rows */
function section(title, ...rows) {
  const root = el('section', 'settings-section');
  root.append(el('h3', 'settings-heading', title), ...rows);
  return root;
}

/**
 * @param {{ daemon: DaemonClient, notifier: Notifier, openBackup: (() => void) | null, show: (params: LeafParams) => void, openAgent: (params: LeafParams) => void }} options
 */
export function createSettings({ daemon, notifier, openBackup, show, openAgent }) {
  const dialog = el('dialog', 'dialog settings');
  dialog.setAttribute('aria-label', 'Settings');
  const head = el('header', 'dialog-head');
  head.append(el('h2', 'dialog-title', 'Settings'), iconButton(crossIcon(), 'Close', () => dialog.close()));
  const body = el('div', 'dialog-body settings-body');
  dialog.append(head, body);
  dialog.addEventListener('click', (event) => event.target === dialog && dialog.close());
  document.body.append(dialog);
  const root = iconButton(gearIcon(), 'Settings', () => {
    render();
    dialog.showModal();
  });
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const zoom = actionRow('Text size', `Also ${mod}+ and ${mod}− anywhere; ${mod}0 resets`, zoomControl()).row;
  const colours = actionRow('Colours', 'How Cockpit looks in this browser', schemeControl()).row;
  colours.classList.add('settings-scheme');

  /** @param {() => void} fn */
  const leave = (fn) => () => {
    dialog.close();
    fn();
  };

  /** @type {Map<DaemonSwitch, HTMLInputElement>} */
  const daemonBoxes = new Map();
  /** The parts that follow the daemon, while its settings are shown. @type {{ browser: ReturnType<typeof browserChoice>, memory: ReturnType<typeof memoryChoice>, remote: ReturnType<typeof remoteAccess> | null, telegram: () => void, mirror: ReturnType<typeof mirrorChoice> } | null} */
  let live = null;

  function telegramRow() {
    const manage = button('btn', '', leave(() => openTelegramSetup(daemon, show)));
    const { row, detail } = actionRow('Telegram', '', manage);
    const draw = () => {
      const view = daemon.telegram();
      detail.textContent = `Reach your agents from Telegram. ${telegramText(view)}.`;
      row.classList.toggle('is-error', view?.bot?.state === 'refused' || (view?.account?.state === 'refused' && !view.login));
      manage.textContent = view?.bot || view?.account || view?.login ? 'Manage' : 'Set up';
    };
    draw();
    return { row, draw };
  }

  function render() {
    const now = settings.get();
    const atDaemon = daemon.settings();
    daemonBoxes.clear();
    const browserRows = [...SETTINGS.map((s) => switchRow(s.label, s.detail, now[s.key], (on) => setSetting(s.key, on)).row), notificationsRow(notifier)];
    if (!atDaemon) {
      live = null;
      body.replaceChildren(section('This browser', colours, zoom, ...browserRows), el('p', 'config-detail', 'The daemon’s settings show once it answers.'));
      return;
    }
    const switches = DAEMON_SETTINGS.map((setting) => {
      const { row, box } = switchRow(setting.label, setting.detail, atDaemon[setting.key], (on, box) => {
        daemon.changeSettings({ [setting.key]: on }).catch(() => (box.checked = !on));
      });
      daemonBoxes.set(setting.key, box);
      return row;
    });
    const telegram = telegramRow();
    live = {
      browser: browserChoice(daemon, atDaemon.browser),
      memory: memoryChoice(daemon, atDaemon.memory, (prompt) => {
        dialog.close();
        openAgent({ cwd: '~', prompt });
      }),
      remote: onOwnScreen() ? remoteAccess(daemon, leave(() => openDeviceSetup(daemon))) : null,
      telegram: telegram.draw,
      mirror: mirrorChoice(daemon),
    };
    live.mirror.show(atDaemon);
    body.replaceChildren(
      section('This browser', colours, zoom, ...browserRows),
      section('Agents & daemon', ...switches, pullHostsRow(daemon, atDaemon.pullHosts)),
      section('Prompt mirroring', ...live.mirror.rows),
      section('Agents’ browser', live.browser.root),
      section('Memory', live.memory.root),
      section('Remote access', ...localOnly('Phones and computers', ...(live.remote ? [live.remote.root] : []))),
      section('Telegram', ...localOnly('Telegram', telegram.row)),
      ...(openBackup ? [section('Backup & Restore', ...localOnly('Backups', actionRow('Backups', 'Download an encrypted backup, or restore one on this computer', button('btn', 'Open', leave(openBackup))).row))] : []),
    );
  }

  daemon.onSettings(() => {
    const atDaemon = daemon.settings();
    if (!atDaemon || !dialog.open) return;
    if (!live) return render();
    for (const [key, box] of daemonBoxes) box.checked = atDaemon[key];
    live.browser.show(atDaemon.browser);
    live.memory.show(atDaemon.memory);
    live.mirror.show(atDaemon);
    live.remote?.show();
  });
  daemon.onTelegram(() => dialog.open && live?.telegram());
  daemon.onRemote(() => dialog.open && live?.remote?.show());
  return { root };
}
