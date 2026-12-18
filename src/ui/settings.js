/** App-wide settings, in the Settings dialog the top bar's gear opens. */
import { button, el, iconButton, switchRow } from './dom.js';
import { gearIcon, crossIcon } from './icons.js';
import { openPhoneSetup, remoteText } from './phone-setup.js';
import { openTelegramSetup, telegramText } from './telegram-setup.js';
import { createAtom } from '../state/atom.js';
import { harnessesSummary, openHarnesses } from './harnesses.js';
import { zoomControl } from './zoom.js';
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

/** @typedef {'idleCompaction' | 'decisionReview' | 'improvementHints' | 'plans' | 'adhd' | 'riskNotice'} DaemonSwitch */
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

/** @param {DaemonClient} daemon @param {() => void} [setUp] */
export function phoneAccess(daemon, setUp = () => openPhoneSetup(daemon)) {
  const root = el('div', 'config-phone');
  const { row, box } = switchRow('Phone access', 'Use your agents from your phone, over Tailscale', false, (on, box) => {
    daemon.changeSettings({ remote: on }).then(
      () => on && setUp(),
      () => (box.checked = !on),
    );
  });
  const panel = el('div', 'config-phone-panel');
  const stateLine = el('p', 'config-detail config-phone-state');
  const minutes = el('input', 'field config-phone-minutes');
  minutes.type = 'number';
  minutes.min = '0';
  minutes.step = '1';
  minutes.addEventListener('change', () => daemon.changeSettings({ phoneUnlockMinutes: Number(minutes.value) }).catch(show));
  const unlockRow = el('label', 'config-phone-unlock');
  unlockRow.append(el('span', '', 'Fingerprint or face lasts'), minutes, el('span', '', 'minutes'));
  panel.append(
    stateLine,
    unlockRow,
    el('p', 'config-detail', 'How long the phone sends without asking again; 0 asks before every send.'),
    button('btn', 'Set up a phone', setUp),
  );
  root.append(row, panel);
  function show() {
    const all = daemon.settings();
    const remote = daemon.remote();
    box.checked = all?.remote ?? false;
    panel.hidden = !box.checked;
    stateLine.textContent = remoteText(remote);
    panel.classList.toggle('is-error', remote?.state === 'error');
    if (document.activeElement !== minutes) minutes.value = String(all?.phoneUnlockMinutes ?? 0);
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
export const browserChoice = (daemon, choice) =>
  choiceGroup(daemon, 'browser', 'Agents’ browser (omp only)', 'Where omp agents open web pages; other harnesses use their own', BROWSER_OPTIONS, choice);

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

/** Agents orchestration settings: master switch, spend/provider disclosure, worker memory opt-in and editable limits. @param {DaemonClient} daemon */
function agentsSection(daemon) {
  const root = el('div', 'config-phone config-agents');
  const { row, box } = switchRow(
    'Agents',
    'Let user-started conversations start and message worker agents across harnesses. Workers spend on other providers’ accounts and conversation text crosses providers (including omp’s helpers).',
    false,
    (on, box) => {
      daemon.changeSettings({ agents: on }).catch(() => (box.checked = !on));
    },
  );
  const panel = el('div', 'config-phone-panel');
  const warning = el(
    'p',
    'config-detail',
    'Spend & providers: workers spend on their own provider accounts, and prompts/answers move across providers (and through omp helpers for recaps and suggestions).',
  );
  const { row: memRow, box: memBox } = switchRow(
    'Let workers write memory',
    'Off by default: workers read project memory only and pass durable findings back to the lead to save.',
    false,
    (on, box) => {
      daemon.changeSettings({ workerMemoryWrites: on }).catch(() => (box.checked = !on));
    },
  );
  /**
   * Numeric limit input bound to one integer setting.
   * @param {'maxChildrenPerParent' | 'maxLiveWorkers' | 'agentHopCap' | 'approvalTimeoutMinutes'} key
   * @param {string} label @param {number} min @param {number} max
   */
  const limitField = (key, label, min, max) => {
    const input = el('input', 'field config-phone-minutes');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.addEventListener('change', () => {
      const value = Number(input.value);
      daemon.changeSettings({ [key]: value }).catch(show);
    });
    const line = el('label', 'config-phone-unlock');
    line.append(el('span', '', label), input);
    return { line, input, key };
  };
  const limits = [
    limitField('maxChildrenPerParent', 'Max live children per parent', 1, 50),
    limitField('maxLiveWorkers', 'Max live workers in all', 1, 100),
    limitField('agentHopCap', 'Peer exchange hop cap', 1, 50),
    limitField('approvalTimeoutMinutes', 'Parent approval timeout (min)', 1, 60),
  ];
  panel.append(warning, memRow, ...limits.map((l) => l.line));
  root.append(row, panel);
  function show() {
    const all = daemon.settings();
    const on = all?.agents ?? false;
    box.checked = on;
    panel.hidden = !on;
    memBox.checked = all?.workerMemoryWrites ?? false;
    for (const l of limits) {
      if (document.activeElement !== l.input) l.input.value = String(all?.[l.key] ?? '');
    }
  }
  show();
  return { root, show };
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

  /** @param {() => void} fn */
  const leave = (fn) => () => {
    dialog.close();
    fn();
  };

  /** @type {Map<DaemonSwitch, HTMLInputElement>} */
  const daemonBoxes = new Map();
  /** The parts that follow the daemon, while its settings are shown. @type {{ browser: ReturnType<typeof browserChoice>, memory: ReturnType<typeof memoryChoice>, phone: ReturnType<typeof phoneAccess>, agents: ReturnType<typeof agentsSection>, telegram: () => void, harnesses: () => void, mirror: ReturnType<typeof mirrorChoice> } | null} */
  let live = null;

  function harnessesRow() {
    const { row, detail } = actionRow('Harnesses', '', button('btn', 'Manage', leave(() => openHarnesses(daemon))));
    const draw = () => {
      detail.textContent = harnessesSummary(daemon.harnesses());
    };
    draw();
    return { row, draw };
  }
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
      body.replaceChildren(section('This browser', zoom, ...browserRows), el('p', 'config-detail', 'The daemon’s settings show once it answers.'));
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
    const harnesses = harnessesRow();
    live = {
      browser: browserChoice(daemon, atDaemon.browser),
      memory: memoryChoice(daemon, atDaemon.memory, (prompt) => {
        dialog.close();
        openAgent({ cwd: '~', prompt });
      }),
      phone: phoneAccess(daemon, leave(() => openPhoneSetup(daemon))),
      agents: agentsSection(daemon),
      telegram: telegram.draw,
      harnesses: harnesses.draw,
      mirror: mirrorChoice(daemon),
    };
    live.mirror.show(atDaemon);
    body.replaceChildren(
      section('This browser', zoom, ...browserRows),
      section(
        'Agents & daemon',
        ...switches,
        live.agents.root,
        harnesses.row,
        pullHostsRow(daemon, atDaemon.pullHosts),
      ),
      section('Prompt mirroring', ...live.mirror.rows),
      section('Agents’ browser', live.browser.root),
      section('Memory', live.memory.root),
      section('Phone & Telegram', live.phone.root, telegram.row),
      ...(openBackup ? [section('Backup & Restore', actionRow('Backups', 'Download an encrypted backup, or restore one on this Mac', button('btn', 'Open', leave(openBackup))).row)] : []),
    );
  }

  daemon.onSettings(() => {
    const atDaemon = daemon.settings();
    if (!atDaemon || !dialog.open) return;
    if (!live) return render();
    for (const [key, box] of daemonBoxes) box.checked = atDaemon[key];
    live.agents.show();
    live.browser.show(atDaemon.browser);
    live.memory.show(atDaemon.memory);
    live.mirror.show(atDaemon);
    live.phone.show();
  });
  daemon.onTelegram(() => dialog.open && live?.telegram());
  daemon.onHarnesses(() => dialog.open && live?.harnesses());
  daemon.onRemote(() => dialog.open && live?.phone.show());
  return { root };
}
