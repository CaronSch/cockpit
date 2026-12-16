/**
 * Signing omp in to a model provider, or another account, without a conversation: `omp login`,
 * run by the daemon (daemon/setup.js) and shown as it goes. The daemon runs one login at a time,
 * so every page showing it shows the same one. The Setup window and the Accounts window
 * (ui/accounts.js) each show one.
 *
 * What omp waits on is the daemon's reading of its output (`LoginState.ask`): its numbered list
 * of providers becomes a list to search, picked with the arrow keys and Enter or a click, which
 * answers omp with the number; a question (a code to paste) becomes a line to answer. Once omp
 * opened the provider's sign-in page, a line says to finish there, with the page's link to copy
 * into another browser or profile, as a second account of a provider is signed in where the
 * first is not. What omp says past the list (a device code, a warning before a yes) opens under
 * it, as the step may need it; what is typed is never shown back.
 */
import { button, el, setText } from './dom.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { LoginChoice, LoginState } from '../../daemon/setup.js' */

let lists = 0;

/**
 * A list of choices to search: a text box, and under it, while it has focus, the choices its
 * words match. `onPick` hears the one picked.
 * @param {(choice: LoginChoice) => void} onPick
 */
function choicePicker(onPick) {
  const root = el('div', 'login-pick');
  const input = el('input', 'login-pick-input');
  input.type = 'search';
  input.placeholder = 'Search providers';
  input.autocomplete = 'off';
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-label', 'Provider');
  const list = el('ul', 'login-pick-list');
  list.id = `login-pick-${++lists}`;
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  root.append(input, list);
  /** @type {LoginChoice[]} */
  let choices = [];
  /** @type {LoginChoice[]} */
  let shown = [];
  let active = 0;

  /** @param {boolean} open */
  const setOpen = (open) => {
    list.hidden = !open;
    input.setAttribute('aria-expanded', String(open));
  };
  function render() {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    shown = choices.filter((c) => words.every((w) => c.label.toLowerCase().includes(w)));
    active = Math.min(active, Math.max(0, shown.length - 1));
    list.replaceChildren(
      ...(shown.length
        ? shown.map((choice, i) => {
            const option = el('li', `login-pick-option${i === active ? ' is-active' : ''}`, choice.label);
            option.id = `${list.id}-${i}`;
            option.setAttribute('role', 'option');
            option.setAttribute('aria-selected', String(i === active));
            // Keeps the focus in the box, so the list stays open for the click.
            option.addEventListener('mousedown', (event) => event.preventDefault());
            option.addEventListener('click', () => pick(choice));
            return option;
          })
        : [el('li', 'login-pick-empty', 'No provider matches')]),
    );
    if (shown.length) input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
    else input.removeAttribute('aria-activedescendant');
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }
  /** @param {LoginChoice} choice */
  function pick(choice) {
    setOpen(false);
    input.value = choice.label;
    input.disabled = true;
    onPick(choice);
  }
  input.addEventListener('focus', () => setOpen(true));
  input.addEventListener('blur', () => setOpen(false));
  input.addEventListener('input', () => {
    active = 0;
    setOpen(true);
    render();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (shown.length) active = (active + (event.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      render();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (shown[active]) pick(shown[active]);
    } else if (event.key === 'Escape' && !list.hidden) {
      // Closes the list, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  });

  return {
    root,
    /** Shows `next` to pick from, the box empty and ready. @param {LoginChoice[]} next */
    show(next) {
      choices = next;
      input.value = '';
      input.disabled = false;
      active = 0;
      render();
      input.focus();
    },
  };
}

/** The last line omp printed, said as it ended. @param {string} output */
const lastLine = (output) => output.trimEnd().split('\n').at(-1)?.trim() ?? '';

/** What omp said after its provider list was answered (all of it when there was no list): the sign-in's own steps. @param {string} output */
function afterPick(output) {
  const answered = [...output.matchAll(/Enter number \(1-\d+\):[^\n]*\n/g)].at(-1);
  return answered ? output.slice(/** @type {number} */ (answered.index) + answered[0].length) : output;
}

/**
 * The button that starts a login (omp lists its providers to pick from), and the panel that shows
 * it: how it stands, what omp waits on, and Cancel. A login that ended before this panel saw it
 * run is not shown: it is old news.
 * @param {DaemonClient} daemon
 * @param {{ onEnded?: () => void, label?: string }} [options] `onEnded`: a login just ended, which may have signed in; `label`: the button's
 */
export function createLogin(daemon, { onEnded = () => {}, label = 'Sign in…' } = {}) {
  const status = el('p', 'login-status');
  status.setAttribute('aria-live', 'polite');
  const picker = choicePicker((choice) => void daemon.answerLogin(choice.number).catch((err) => setText(status, errorMessage(err))));
  const browser = el('div', 'login-browser');
  const copy = button('btn', 'Copy link', () => {
    const url = daemon.login()?.url;
    if (url) void navigator.clipboard.writeText(url).then(() => setText(copy, 'Copied'), () => setText(copy, 'Copy failed'));
  });
  browser.append(
    el('p', 'login-hint', 'Adding a second account of a provider? Sign in to it in that tab first, or open the link in a browser or profile signed in to it.'),
    copy,
  );
  const answer = el('input', 'login-input');
  answer.id = `login-answer-${++lists}`;
  answer.autocomplete = 'off';
  const question = el('label', 'login-question');
  question.htmlFor = answer.id;
  const form = el('form', 'login-form');
  // Buttons never submit a form (dom.js): Send asks it to.
  form.append(question, answer, button('btn', 'Send', () => form.requestSubmit()));
  const cancel = button('btn', 'Cancel', () => void daemon.cancelLogin().catch(() => {}));
  const output = el('pre', 'login-output');
  const details = el('details', 'login-details');
  details.append(el('summary', '', 'What omp says'), output);
  const actions = el('div', 'login-actions');
  actions.append(cancel);
  const panel = el('div', 'login');
  panel.append(status, picker.root, browser, form, actions, details);

  /** Whether this panel saw the login it shows run, so its end is news here. */
  let followed = daemon.login()?.running ?? false;
  /** Whether what omp says was opened for this login: once, as it moves past the provider list. */
  let opened = false;
  /** Whether this panel started the login it waits to see run, so it scrolls to it once shown. */
  let started = false;
  /** @param {string | null} provider */
  function start(provider) {
    signIn.disabled = true;
    started = true;
    daemon.startLogin(provider ?? undefined).catch((err) => {
      started = false;
      // What the daemon kept of a login that never ran is news here too.
      followed = true;
      draw();
      panel.hidden = false;
      setText(status, errorMessage(err));
    });
  }
  const signIn = button('btn btn-accent', label, () => start(null));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const line = answer.value;
    answer.value = '';
    daemon.answerLogin(line).catch((err) => setText(status, errorMessage(err)));
  });

  let wasRunning = daemon.login()?.running ?? false;
  /** The choices shown, so a redraw does not empty the search. */
  let shownChoices = '';
  /** @param {LoginState} state */
  function statusOf(state) {
    if (!state.running) {
      if (state.cancelled) return 'Sign-in cancelled.';
      // omp names the account it signed in to, then where it keeps it; else says why nothing was kept.
      const signedIn = state.output.match(/^Logged in to .*$/gm)?.at(-1);
      if (state.exitCode === 0) return signedIn ? `${signedIn}.` : lastLine(state.output) || 'omp login finished.';
      const last = lastLine(state.output);
      return `omp login ended${state.exitCode === null ? '' : ` (exit ${state.exitCode})`}${last ? `: ${last}` : ''}`;
    }
    if (state.ask?.kind === 'pick') return 'Pick the provider to sign in to.';
    if (state.ask?.kind === 'line') return 'omp needs an answer to go on: what it says is below.';
    if (state.url) return 'Finish signing in in the browser tab omp opened.';
    return 'Starting omp login…';
  }
  function draw() {
    const state = daemon.login();
    const running = state?.running ?? false;
    if (running && !wasRunning) {
      followed = true;
      opened = false;
    }
    panel.hidden = !state || !followed;
    if (running && started && !panel.hidden) {
      started = false;
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    signIn.disabled = running;
    actions.hidden = !running;
    if (state) {
      setText(status, statusOf(state));
      const pick = state.ask?.kind === 'pick' ? state.ask : null;
      picker.root.hidden = !pick;
      const choices = pick ? JSON.stringify(pick.choices) : '';
      if (pick && choices !== shownChoices) picker.show(pick.choices);
      shownChoices = choices;
      browser.hidden = !(running && state.url);
      const line = state.ask?.kind === 'line' ? state.ask : null;
      form.hidden = !line;
      if (line && question.textContent !== line.prompt) {
        setText(question, line.prompt);
        answer.value = '';
        answer.focus();
      }
      // Past the list, omp's steps (a device code, a warning to agree to) are read where they are.
      const steps = afterPick(state.output);
      details.hidden = Boolean(pick) || !steps.trim();
      if (running && !pick && steps.trim() && !opened) {
        details.open = opened = true;
      }
      const atEnd = output.scrollTop + output.clientHeight >= output.scrollHeight - 4;
      setText(output, steps.trim());
      if (atEnd || details.open) output.scrollTop = output.scrollHeight;
    }
    if (wasRunning && !running) {
      setText(copy, 'Copy link');
      // Its steps are done with: still a click away.
      details.open = false;
      onEnded();
    }
    wasRunning = running;
  }
  const off = daemon.onLogin(draw);
  draw();
  return { signIn, panel, start, destroy: off };
}
