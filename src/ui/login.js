/** Signing omp in to a model provider, or another account, without a conversation. */
import { button, el, setText } from './dom.js';
import { searchIcon } from './icons.js';
import { errorMessage } from './format.js';
import { makerRank, providerIcon, providerName } from './model-picker.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { LoginChoice, LoginState } from '../../daemon/setup.js' */

let lists = 0;
/** omp asks for a secret with words like these; the field then hides what is typed. */
const SECRET = /api key|token|secret|password/i;

/** omp's name for a provider and what its brackets add (`Anthropic (Claude Pro/Max)` → `Anthropic`, `Claude Pro/Max`). @param {string} label */
function labelParts(label) {
  const at = label.indexOf(' (');
  if (at < 0) return { name: label, detail: '' };
  return { name: label.slice(0, at), detail: [...label.slice(at).matchAll(/\(([^()]*)\)/g)].map((m) => m[1]).join(' · ') };
}

/** A provider's mark and name, what omp's brackets add in faint text. @param {string} label omp's name for it @param {string} [id] its id, which finds a mark better than a name */
export function providerTitle(label, id) {
  const { name, detail } = labelParts(label);
  const node = el('span', 'provider-title');
  node.append(providerIcon(id ?? name), el('span', 'provider-title-name', name));
  if (detail) node.append(el('span', 'provider-title-detail', detail));
  return node;
}

/** The model makers first, in omp's order, then the rest by name. @param {LoginChoice[]} choices */
function ordered(choices) {
  return choices
    .map((choice) => {
      const { name } = labelParts(choice.label);
      const maker = makerRank(name);
      return { choice, name, maker: maker === -1 ? Infinity : maker };
    })
    .sort((a, b) => a.maker - b.maker || (a.maker === Infinity ? a.name.localeCompare(b.name) : 0))
    .map((row) => row.choice);
}

/** @param {{ onPick: (choice: LoginChoice) => void, onCancel: () => void, signedIn: () => string[] }} deps */
function choicePicker({ onPick, onCancel, signedIn }) {
  const root = el('div', 'login-pick');
  const input = el('input', 'login-search-field');
  input.type = 'text';
  input.placeholder = 'Search providers';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-label', 'Provider');
  const search = el('label', 'login-search');
  search.append(searchIcon(), input);
  const list = el('ul', 'login-pick-list');
  list.id = `login-pick-${++lists}`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Providers');
  input.setAttribute('aria-controls', list.id);
  root.append(search, list);
  /** @type {LoginChoice[]} */
  let choices = [];
  /** @type {LoginChoice[]} */
  let shown = [];
  let active = 0;

  /** @param {number} i */
  function mark(i) {
    if (!shown.length) return input.removeAttribute('aria-activedescendant');
    active = (i + shown.length) % shown.length;
    for (const [n, option] of [...list.children].entries()) {
      option.classList.toggle('is-active', n === active);
      option.setAttribute('aria-selected', String(n === active));
    }
    input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }
  function render() {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const signed = new Set(signedIn());
    shown = choices.filter((c) => words.every((w) => c.label.toLowerCase().includes(w)));
    list.replaceChildren(
      ...(shown.length
        ? shown.map((choice, i) => {
            const option = el('li', 'login-pick-option');
            option.id = `${list.id}-${i}`;
            option.setAttribute('role', 'option');
            option.append(providerTitle(choice.label));
            if (signed.has(choice.label)) option.append(el('span', 'login-pick-signed', 'signed in'));
            option.addEventListener('mousedown', (event) => event.preventDefault());
            option.addEventListener('click', () => pick(choice));
            option.addEventListener('pointermove', () => i !== active && mark(i));
            return option;
          })
        : [el('li', 'login-pick-empty', 'No provider matches')]),
    );
    mark(0);
  }
  /** @param {LoginChoice} choice */
  function pick(choice) {
    input.disabled = true;
    onPick(choice);
  }
  input.addEventListener('input', render);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      mark(active + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (shown[active]) pick(shown[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  });

  return {
    root,
    /** @param {LoginChoice[]} next */
    show(next) {
      choices = ordered(next);
      input.value = '';
      input.disabled = false;
      render();
      input.focus();
    },
  };
}

/** @param {string} output */
const lastLine = (output) => output.trimEnd().split('\n').at(-1)?.trim() ?? '';

/** @param {string} output */
function afterPick(output) {
  const answered = [...output.matchAll(/Enter number \(1-\d+\):[^\n]*\n/g)].at(-1);
  return answered ? output.slice(/** @type {number} */ (answered.index) + answered[0].length) : output;
}

/** The provider picked in omp's list, read back from the list and the answer it echoed, so every window can name it. @param {string} output */
function pickedLabel(output) {
  const answered = [...output.matchAll(/Enter number \(1-\d+\):\s*(\d+)\n/g)].at(-1);
  if (!answered) return null;
  return [...output.slice(0, answered.index).matchAll(new RegExp(`^\\s+${answered[1]}\\. (.+)$`, 'gm'))].at(-1)?.[1] ?? null;
}

/**
 * @param {DaemonClient} daemon
 * @param {{ onEnded?: () => void, label?: string, signedIn?: () => string[] }} [options] `signedIn`: omp's names of the providers already signed in to
 */
export function createLogin(daemon, { onEnded = () => {}, label = 'Sign in…', signedIn = () => [] } = {}) {
  const title = el('div', 'login-title');
  const cancel = button('btn btn-quiet', 'Cancel', () => {
    // Whoever cancels here needs no word that it is cancelled.
    followed = false;
    void daemon.cancelLogin().catch(() => {});
  });
  const head = el('div', 'login-head');
  head.append(title, cancel);
  const status = el('p', 'login-status');
  status.setAttribute('aria-live', 'polite');
  const picker = choicePicker({
    onPick: (choice) => void daemon.answerLogin(choice.number).catch((err) => setText(status, errorMessage(err))),
    onCancel: () => cancel.click(),
    signedIn,
  });
  const browser = el('div', 'login-browser');
  const hint = el('p', 'login-hint');
  const copy = button('btn btn-quiet', 'Copy link', () => {
    const url = daemon.login()?.url;
    if (url) void navigator.clipboard.writeText(url).then(() => setText(copy, 'Copied'), () => setText(copy, 'Copy failed'));
  });
  browser.append(hint, copy);
  const answer = el('input', 'field login-input');
  answer.id = `login-answer-${++lists}`;
  answer.autocomplete = 'off';
  answer.spellcheck = false;
  const question = el('label', 'login-question');
  question.htmlFor = answer.id;
  const form = el('form', 'login-form');
  const answerLine = el('div', 'login-answer');
  // Buttons never submit a form (dom.js): Continue asks it to.
  answerLine.append(answer, button('btn btn-accent', 'Continue', () => form.requestSubmit()));
  form.append(question, answerLine);
  const output = el('pre', 'login-output');
  const details = el('details', 'login-details');
  details.append(el('summary', '', 'What omp says'), output);
  const panel = el('div', 'login');
  panel.append(head, status, picker.root, browser, form, details);

  let followed = daemon.login()?.running ?? false;
  let opened = false;
  let started = false;
  /** The provider this window started a login for, when it named one. @type {{ id: string, label: string } | null} */
  let startedFor = null;
  /** @param {string | null} provider @param {string} [name] omp's name for it */
  function start(provider, name) {
    signIn.disabled = true;
    started = true;
    startedFor = provider ? { id: provider, label: name ?? providerName(provider) } : null;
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
  let shownChoices = '';
  let shownTitle = '';
  /** @param {LoginState} state @param {boolean} secret */
  function statusOf(state, secret) {
    if (!state.running) {
      if (state.cancelled) return 'Sign-in cancelled.';
      const signedIn = state.output.match(/^Logged in to .*$/gm)?.at(-1);
      if (state.exitCode === 0) return signedIn ? `${signedIn}.` : lastLine(state.output) || 'omp login finished.';
      const last = lastLine(state.output);
      return `omp login ended${state.exitCode === null ? '' : ` (exit ${state.exitCode})`}${last ? `: ${last}` : ''}`;
    }
    if (state.ask?.kind === 'pick') return '';
    if (state.url && !secret) return 'Finish signing in in the browser tab omp opened.';
    if (state.ask?.kind === 'line') return '';
    return 'Starting omp login…';
  }
  /** @param {LoginState} state */
  function drawTitle(state) {
    const picked = state.ask?.kind === 'pick' ? null : pickedLabel(state.output);
    const key = state.ask?.kind === 'pick' ? 'pick' : picked ? `picked:${picked}` : startedFor ? `started:${startedFor.id}` : '';
    if (key === shownTitle) return;
    shownTitle = key;
    if (key === 'pick') title.replaceChildren(el('span', 'login-title-text', 'Choose a provider'));
    else if (picked) title.replaceChildren(providerTitle(picked));
    else if (startedFor) title.replaceChildren(providerTitle(startedFor.label, startedFor.id));
    else title.replaceChildren(el('span', 'login-title-text', 'Sign in'));
  }
  function draw() {
    const state = daemon.login();
    const running = state?.running ?? false;
    if (running && !wasRunning) {
      followed = true;
      opened = false;
      if (!started) startedFor = null;
    }
    panel.hidden = !state || !followed;
    if (running && started && !panel.hidden) {
      started = false;
      panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    signIn.disabled = running;
    cancel.hidden = !running;
    if (state) {
      const line = state.ask?.kind === 'line' ? state.ask : null;
      const secret = line !== null && SECRET.test(line.prompt);
      drawTitle(state);
      setText(status, statusOf(state, secret));
      const pick = state.ask?.kind === 'pick' ? state.ask : null;
      picker.root.hidden = !pick;
      const choices = pick ? JSON.stringify(pick.choices) : '';
      if (pick && choices !== shownChoices) picker.show(pick.choices);
      shownChoices = choices;
      browser.hidden = !(running && state.url);
      setText(
        hint,
        secret
          ? 'omp opened the page that gives out keys; copy its link if it did not.'
          : 'Adding a second account of a provider? Sign in to it in that tab first, or open the link in a browser or profile signed in to it.',
      );
      form.hidden = !line;
      if (line && question.textContent !== line.prompt) {
        setText(question, line.prompt);
        answer.type = secret ? 'password' : 'text';
        answer.value = '';
        answer.focus();
      }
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
      details.open = false;
      onEnded();
    }
    wasRunning = running;
  }
  const off = daemon.onLogin(draw);
  draw();
  return { signIn, panel, start, destroy: off };
}
