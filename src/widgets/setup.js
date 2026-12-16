/**
 * Setup: what this machine needs before a first agent can start, and the choices worth making
 * first, in one window: omp installed, a model provider signed in (omp's own `omp login`, run by
 * the daemon and shown here as it goes: daemon/setup.js), which browser agents drive, where they
 * keep their memory (a new install starts fresh in Cockpit's own; Import existing memories opens
 * an Agent window to bring in what other tools remember), GitHub's
 * CLI for pull request windows, the phone (optional: Phone access over Tailscale, offered once
 * Tailscale runs here) and the daemon's switches. An empty screen opens it until the checks
 * first pass (the daemon's `setupDone`); the palette opens it any time.
 */
import { button, el, setText } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { createLogin } from '../ui/login.js';
import { DAEMON_SETTINGS, browserChoice, memoryChoice, phoneAccess, switchRow } from '../ui/settings.js';
import { getDaemon } from '../daemon/client.js';
import { backupAvailable } from './backup.js';
/** @import { SetupCheck, SetupStatus } from '../../daemon/setup.js' */
/** @import { WidgetContext } from './registry.js' */

/**
 * One step: a heading with how it stands, what it is for, and what to do while it is missing.
 * @param {string} title @param {string} about
 */
function step(title, about) {
  const root = el('section', 'setup-step');
  const state = el('span', 'setup-state');
  const head = el('h3', 'setup-step-title', title);
  head.append(' ', state);
  const todo = el('div', 'setup-todo');
  root.append(head, el('p', 'setup-about', about), todo);
  return {
    root,
    todo,
    /** @param {SetupCheck | null} check null while it is being checked */
    show(check) {
      root.dataset.state = check ? (check.ok ? 'ok' : 'missing') : 'checking';
      setText(state, check ? `${check.ok ? '✓' : '✗'} ${check.detail}` : 'Checking…');
      todo.hidden = check?.ok !== false;
    },
  };
}

/** Cockpit's one-line installer (install.sh): Bun, omp and Cockpit itself. */
const INSTALL_COMMAND = 'curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh';

/** A command to run in a terminal, as it is typed. @param {string} command */
const shell = (command) => el('code', 'setup-command', command);

/** @param {...(string | Node)} parts */
function para(...parts) {
  const p = el('p');
  p.append(...parts);
  return p;
}

export default {
  type: 'setup',
  title: 'Setup',
  glyph: '✓',
  description: 'What Cockpit needs on this machine (omp, a model sign-in, GitHub) and which browser agents use',

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    const daemon = getDaemon();
    const root = el('div', 'setup');
    root.append(el('p', 'setup-lead', 'A few things before your first agent. Each step is checked here; Check again after fixing one in a terminal.'));
    if (backupAvailable) {
      const restore = button('btn', 'Restore a backup', () => ctx.openTab('backup', { restore: true }));
      root.append(para('Moving from another Mac? ', restore));
    }

    const omp = step('1. omp', 'The coding agent every Agent window runs. Cockpit’s installer installs it.');
    omp.todo.append(para('Run the installer again, then Check again: ', shell(INSTALL_COMMAND)));

    const models = step('2. A model provider', 'Agents need a model to talk to. omp signs in to subscriptions (Claude Pro/Max, ChatGPT, GitHub Copilot…) in your browser.');
    // A login that ends may have signed in: see.
    const login = createLogin(daemon, { onEnded: () => void check() });
    models.todo.append(
      para(login.signIn, ' runs omp login: pick a provider below, then finish in the browser tab it opens. Config’s Accounts adds more accounts later.'),
      login.panel,
      para('Or set an API key (', shell('ANTHROPIC_API_KEY'), ', ', shell('OPENAI_API_KEY'), '…) in the shell that runs ', shell('bun start'), ', and restart it.'),
    );

    const browser = el('section', 'setup-step');
    browser.append(el('h3', 'setup-step-title', '3. Agents’ browser'));

    const memoryStep = el('section', 'setup-step');
    memoryStep.append(el('h3', 'setup-step-title', '4. Memory'));

    const gh = step('5. GitHub (optional)', 'Pull request windows read and comment through GitHub’s CLI, signed in as you. Everything else works without it.');
    gh.todo.append(para('Install it from ', shell('https://cli.github.com'), ', then run ', shell('gh auth login'), ' in a terminal.'));

    const phoneStep = step(
      '6. Your phone (optional)',
      'Read and answer your agents from an Android phone, over Tailscale, while this Mac is awake and Cockpit runs. Only devices signed in to Tailscale as you get in. Everything else works without it.',
    );
    phoneStep.todo.append(para('Install Tailscale on this Mac from ', shell('https://tailscale.com/download'), ', sign in and connect, then Check again.'));
    const phoneReady = el('div', 'setup-phone');
    phoneReady.hidden = true;
    phoneReady.append(
      para(
        'On the phone, install the Tailscale app and sign in with the same account. In Android’s VPN settings, turn on Always-on VPN and Block connections without VPN for Tailscale. Then turn Phone access on: a popup takes the phone through the rest, this Mac’s certificate and then signing in, and Set up a phone opens it again.',
      ),
    );
    phoneStep.root.append(phoneReady);

    const prefs = el('section', 'setup-step');
    prefs.append(
      el('h3', 'setup-step-title', '7. Preferences'),
      el('p', 'setup-about', 'Kept by the daemon, for every browser; Config in the top bar changes them later, and turns on desktop notifications when an agent finishes or needs you.'),
    );
    const prefsList = el('div', 'setup-prefs');
    prefs.append(prefsList);

    const recheck = button('btn', 'Check again', () => void check());
    const start = button('btn btn-accent', 'Start an agent', () => ctx.openTab('omp', {}));
    const actions = el('div', 'setup-actions');
    actions.append(recheck, start);
    root.append(omp.root, models.root, browser, memoryStep, gh.root, phoneStep.root, prefs, actions);
    body.append(root);

    /** Phone access, once the daemon's settings are known. @type {ReturnType<typeof phoneAccess> | null} */
    let phone = null;
    /** Whether Tailscale runs here, as last checked. */
    let tailscaleOk = false;
    /** Phone access is offered once Tailscale runs here, or while it is on (to switch it off). */
    function drawPhone() {
      phoneReady.hidden = !(tailscaleOk || daemon.settings()?.remote === true);
      phone?.show();
    }

    /** @type {ReturnType<typeof browserChoice> | null} */
    let choice = null;
    /** @type {ReturnType<typeof memoryChoice> | null} */
    let memory = null;
    /** @type {Map<string, HTMLInputElement>} */
    const boxes = new Map();
    function drawSettings() {
      const settings = daemon.settings();
      if (!settings) return;
      if (!choice) {
        choice = browserChoice(daemon, settings.browser);
        browser.append(choice.root);
        memory = memoryChoice(daemon, settings.memory, (prompt) => ctx.openTab('omp', { cwd: '~', prompt }));
        memoryStep.append(memory.root);
        phone = phoneAccess(daemon);
        phoneReady.append(phone.root);
        drawPhone();
        prefsList.append(
          ...DAEMON_SETTINGS.map((setting) => {
            const { row, box } = switchRow(setting.label, setting.detail, settings[setting.key], (on) => {
              daemon.changeSettings({ [setting.key]: on }).catch(() => (box.checked = !on));
            });
            boxes.set(setting.key, box);
            return row;
          }),
        );
        return;
      }
      choice.show(settings.browser);
      memory?.show(settings.memory);
      drawPhone();
      for (const setting of DAEMON_SETTINGS) {
        const box = boxes.get(setting.key);
        if (box) box.checked = settings[setting.key];
      }
    }

    let checking = 0;
    async function check() {
      const run = ++checking;
      recheck.disabled = true;
      start.disabled = true;
      for (const s of [omp, models, gh, phoneStep]) s.show(null);
      /** @type {SetupStatus} */
      let status;
      try {
        status = await daemon.setup();
      } catch (err) {
        if (run !== checking) return;
        recheck.disabled = false;
        const failed = { ok: false, detail: `Could not check: ${errorMessage(err)}` };
        for (const s of [omp, models, gh, phoneStep]) s.show(failed);
        return;
      }
      if (run !== checking) return;
      recheck.disabled = false;
      omp.show(status.omp);
      models.show(status.models);
      gh.show(status.gh);
      phoneStep.show(status.tailscale);
      tailscaleOk = status.tailscale.ok;
      drawPhone();
      const ready = status.omp.ok && status.models.ok;
      start.disabled = !ready;
      // Ready once: an empty screen no longer opens Setup.
      if (ready && daemon.settings()?.setupDone === false) daemon.changeSettings({ setupDone: true }).catch(() => {});
    }

    const offSettings = daemon.onSettings(drawSettings);
    const offRemote = daemon.onRemote(drawPhone);
    drawSettings();
    void check();
    return {
      destroy() {
        checking++;
        offSettings();
        login.destroy();
        offRemote();
      },
    };
  },
};
