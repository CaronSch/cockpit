/**
 * Setup: what this machine needs before a first agent, as a short checklist: omp and a model sign-in (omp's own `omp login`, run by the daemon:
 * daemon/setup.js), then GitHub's CLI and the phone (Phone access, once Tailscale runs here), then the two choices worth making first, the
 * agents' browser and their memory, each folded to its current answer. Everything else is in Settings.
 */
import { button, el, setText } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { createLogin } from '../ui/login.js';
import { BROWSER_OPTIONS, MEMORY_OPTIONS, browserChoice, memoryChoice, phoneAccess } from '../ui/settings.js';
import { getDaemon } from '../daemon/client.js';
import { backupAvailable } from './backup.js';
/** @import { SetupCheck, SetupStatus } from '../../daemon/setup.js' */
/** @import { WidgetContext } from './registry.js' */

const INSTALL_COMMAND = 'curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh';

/** @param {string} command */
const shell = (command) => el('code', 'setup-command', command);

/** @param {...(string | Node)} parts */
function para(...parts) {
  const p = el('p');
  p.append(...parts);
  return p;
}

/** A checklist row: its mark, name and what the check found; what to do shows under it while the check fails. @param {string} title */
function item(title) {
  const root = el('li', 'setup-item');
  const mark = el('span', 'setup-mark');
  mark.setAttribute('aria-hidden', 'true');
  const detail = el('span', 'setup-detail');
  const todo = el('div', 'setup-todo');
  const text = el('div', 'setup-text');
  text.append(el('span', 'setup-name', title), detail, todo);
  root.append(mark, text);
  return {
    root,
    todo,
    /** @param {SetupCheck | null} check null while it is being checked */
    show(check) {
      root.dataset.state = check ? (check.ok ? 'ok' : 'missing') : 'checking';
      setText(detail, check ? check.detail : 'Checking…');
      todo.hidden = check?.ok !== false;
    },
  };
}

/** @param {string} title @param {...HTMLElement} items */
function group(title, ...items) {
  const list = el('ul', 'setup-list');
  list.append(...items);
  const root = el('section', 'setup-group');
  root.append(el('h3', 'section-title', title), list);
  return root;
}

/** A choice folded to its current answer, opening to its options. @param {string} title @param {HTMLElement} control */
function choice(title, control) {
  const root = el('li', 'setup-choice');
  const fold = el('details');
  const answer = el('span', 'setup-detail');
  const summary = el('summary');
  summary.append(el('span', 'setup-name', title), answer);
  fold.append(summary, control);
  root.append(fold);
  return { root, fold, answer };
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

    const recheck = button('btn btn-quiet', 'Check again', () => void check());
    const head = el('header', 'setup-head');
    head.append(el('h2', 'setup-title', 'Set up Cockpit'), recheck);

    const omp = item('omp');
    omp.todo.append(para('Run the installer, then Check again:'), el('code', 'setup-command is-block', INSTALL_COMMAND));
    const models = item('A model sign-in');
    const login = createLogin(daemon, { onEnded: () => void check() });
    models.todo.append(para(login.signIn, ' Pick a provider, then finish in the browser tab it opens.'), login.panel);

    const gh = item('GitHub CLI');
    gh.todo.append(para('For pull request windows: install ', shell('gh'), ' from cli.github.com, then run ', shell('gh auth login'), '.'));
    const phoneItem = item('Your phone');
    phoneItem.todo.append(para('Install Tailscale on this Mac from tailscale.com, sign in, then Check again.'));
    const phone = phoneAccess(daemon);
    phone.root.hidden = true;
    phoneItem.root.querySelector('.setup-text')?.append(phone.root);

    const browser = choice('Agents’ browser', el('div'));
    const memory = choice('Memory', el('div'));

    const start = button('btn btn-accent', 'Start an agent', () => ctx.openTab('omp', {}));
    const foot = el('footer', 'setup-foot');
    foot.append(start);
    if (backupAvailable) foot.append(button('btn btn-quiet', 'Restore a backup', () => ctx.openTab('backup', { restore: true })));

    root.append(
      head,
      group('Needed', omp.root, models.root),
      group('Optional', gh.root, phoneItem.root),
      group('Choices', browser.root, memory.root),
      foot,
    );
    body.append(root);

    let tailscaleOk = false;
    function drawPhone() {
      phone.root.hidden = !(tailscaleOk || daemon.settings()?.remote === true);
      phone.show();
    }

    /** @type {ReturnType<typeof browserChoice> | null} */
    let browserControl = null;
    /** @type {ReturnType<typeof memoryChoice> | null} */
    let memoryControl = null;
    function drawSettings() {
      const settings = daemon.settings();
      if (!settings) return;
      if (!browserControl) {
        browserControl = browserChoice(daemon, settings.browser);
        memoryControl = memoryChoice(daemon, settings.memory, (prompt) => ctx.openTab('omp', { cwd: '~', prompt }));
        browser.fold.lastElementChild?.replaceWith(browserControl.root);
        memory.fold.lastElementChild?.replaceWith(memoryControl.root);
      }
      browserControl.show(settings.browser);
      memoryControl?.show(settings.memory);
      setText(browser.answer, BROWSER_OPTIONS.find((o) => o.value === settings.browser)?.label ?? '');
      setText(memory.answer, MEMORY_OPTIONS.find((o) => o.value === settings.memory)?.label ?? '');
      drawPhone();
    }

    const checked = [omp, models, gh, phoneItem];
    let checking = 0;
    async function check() {
      const run = ++checking;
      recheck.disabled = true;
      start.disabled = true;
      for (const s of checked) s.show(null);
      /** @type {SetupStatus} */
      let status;
      try {
        status = await daemon.setup();
      } catch (err) {
        if (run !== checking) return;
        recheck.disabled = false;
        const failed = { ok: false, detail: `Could not check: ${errorMessage(err)}` };
        for (const s of checked) s.show(failed);
        return;
      }
      if (run !== checking) return;
      recheck.disabled = false;
      omp.show(status.omp);
      models.show(status.models);
      gh.show(status.gh);
      phoneItem.show(status.tailscale);
      tailscaleOk = status.tailscale.ok;
      drawPhone();
      const ready = status.omp.ok && status.models.ok;
      start.disabled = !ready;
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
