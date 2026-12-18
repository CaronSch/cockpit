/** Spotlight: a floating search over every conversation and note, as macOS's, opened with ⌘K (Ctrl+K) or the top bar's Search. */
import { button, el, iconButton } from './dom.js';
import { crossIcon, searchIcon } from './icons.js';
import { errorMessage, tildeHome } from './format.js';
import { displayTitle, relativeTime } from '../sessions/order.js';
import { isRunning, showConversation } from '../sessions/running.js';
import { mentions, snippetLine } from '../sessions/snippet.js';
import { renderMarkdown } from '../omp/markdown-dom.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { FoundNote, PastSession } from '../../daemon/wire.js' */
/** @import { AskState } from '../../daemon/ask.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */

const SEARCH_DEBOUNCE_MS = 120;
const RECENT = 8;
const FOUND = 30;
const NOTES = 8;

/** @param {number} from @param {number} to */
const clock = (from, to) => {
  const s = Math.max(0, Math.round((to - from) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/**
 * @param {{ daemon: DaemonClient, show: (params: LeafParams) => void, showNote: (pad: string) => void, notifications: () => boolean }} options
 * @returns {{ root: HTMLButtonElement }}
 */
export function createSpotlight({ daemon, show, showNote, notifications }) {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const open = button('topbar-search', undefined, () => toggle());
  const openText = el('span', 'topbar-search-text');
  open.append(searchIcon(), openText, el('kbd', 'topbar-search-key', mac ? '⌘K' : 'Ctrl+K'));
  open.setAttribute('aria-keyshortcuts', mac ? 'Meta+K' : 'Control+K');

  const dialog = el('dialog', 'dialog spotlight');
  dialog.setAttribute('aria-label', 'Search conversations and notes');
  const input = el('input', 'spotlight-input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = 'Search conversations and notes, or ask an agent';
  input.setAttribute('aria-label', 'Search conversations and notes');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'spotlight-results');
  const askBtn = button('btn btn-quiet spotlight-ask', 'Ask', () => void ask());
  askBtn.append(el('kbd', 'spotlight-ask-key', mac ? '⌘↵' : 'Ctrl+↵'));
  askBtn.setAttribute('aria-keyshortcuts', mac ? 'Meta+Enter' : 'Control+Enter');
  const bar = el('div', 'spotlight-bar');
  bar.append(input, askBtn);
  const card = el('section', 'spotlight-asked');
  card.setAttribute('aria-live', 'polite');
  const list = el('ul', 'spotlight-results');
  list.id = 'spotlight-results';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Results');
  const status = el('p', 'spotlight-status');
  dialog.append(bar, card, list, status);
  document.body.append(dialog);

  /** @type {PastSession[]} */
  let found = [];
  /** @type {FoundNote[]} */
  let notes = [];
  /** @type {{ head: string, named: number | null } | null} */
  let groups = null;
  let picked = 0;
  let seq = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let ticking;
  /** @type {string | null} */
  let home = null;
  /** @type {{ id: number, ended: boolean } | null} */
  let drawn = null;

  function toggle() {
    if (dialog.open) return dialog.close();
    dialog.showModal();
    input.select();
    if (home === null) daemon.config().then((c) => ((home = c.home), draw()), () => {});
    drawAsk();
    void search();
  }

  async function search() {
    const query = input.value.trim();
    const mine = ++seq;
    const asked = daemon.ask();
    if (!query && asked) {
      found = asked.sessions;
      notes = [];
      groups = found.length ? { head: 'Named in the answer', named: null } : null;
      picked = 0;
      status.textContent = '';
      return draw();
    }
    try {
      const [sessions, notesFound] = await Promise.all([daemon.history(query), query ? daemon.findNotes(query) : []]);
      if (mine !== seq) return;
      notes = notesFound.slice(0, NOTES);
      const latestFirst = (/** @type {PastSession[]} */ list) => list.sort((a, b) => b.modifiedAt - a.modifiedAt);
      if (query) {
        const best = sessions.slice(0, FOUND);
        const byName = best.filter((s) => mentions(displayTitle(s), s.match?.terms ?? []));
        found = [...latestFirst(byName), ...latestFirst(best.filter((s) => !byName.includes(s)))];
        groups = { head: '', named: byName.length };
      } else {
        found = latestFirst(sessions).slice(0, RECENT);
        groups = null;
      }
      picked = 0;
      status.textContent = found.length || notes.length ? '' : query ? 'Nothing found.' : 'No conversations yet.';
    } catch (err) {
      if (mine !== seq) return;
      found = [];
      notes = [];
      groups = null;
      status.textContent = `Could not search: ${errorMessage(err)}`;
    }
    draw();
  }

  async function ask() {
    const question = input.value.trim();
    if (!question) {
      status.textContent = 'Type a question first.';
      return input.focus();
    }
    clearTimeout(timer);
    ++seq;
    found = [];
    notes = [];
    groups = null;
    status.textContent = '';
    draw();
    try {
      await daemon.startAsk(question);
      input.value = '';
    } catch (err) {
      status.textContent = `Could not ask: ${errorMessage(err)}`;
    }
  }

  function drawAsk() {
    const asked = daemon.ask();
    card.hidden = !asked;
    clearInterval(ticking);
    if (!asked) return card.replaceChildren();
    const asking = asked.endedAt === null;
    const when = el('span', 'spotlight-asked-when');
    const tick = () => (when.textContent = asking ? clock(asked.startedAt, Date.now()) : relativeTime(/** @type {number} */ (asked.endedAt), Date.now()));
    tick();
    if (asking && dialog.open) ticking = setInterval(tick, 1000);
    const dismiss = iconButton(crossIcon(), asking ? 'Stop asking' : 'Dismiss the answer', () => void daemon.dismissAsk().catch(() => {}));
    const head = el('div', 'spotlight-asked-head');
    head.append(...(asking ? [el('span', 'omp-spin')] : []), el('span', 'spotlight-asked-question', asked.question), when, dismiss);
    card.classList.toggle('is-asking', asking);
    card.classList.toggle('is-failed', asked.error !== null);
    if (asking) {
      const steps = el('ol', 'spotlight-steps');
      const shown = asked.steps.length ? asked.steps : ['Reading the list of conversations'];
      steps.append(...shown.map((text, i) => el('li', i === shown.length - 1 ? 'is-latest' : '', text)));
      const count = asked.stepCount > shown.length ? [el('p', 'spotlight-steps-count', `${asked.stepCount} steps so far`)] : [];
      card.replaceChildren(head, steps, ...count);
    } else if (asked.error !== null) {
      card.replaceChildren(head, el('p', 'spotlight-asked-error', `Could not answer: ${asked.error}`));
    } else {
      const answer = el('div', 'spotlight-answer omp-md');
      answer.append(renderMarkdown(asked.answer || 'The agent gave no answer.'));
      card.replaceChildren(head, answer);
    }
    if (!asking && !asked.seen && dialog.open && document.visibilityState === 'visible') void daemon.askSeen().catch(() => {});
  }

  function drawButton() {
    const asked = daemon.ask();
    const asking = asked !== null && asked.endedAt === null;
    const ready = asked !== null && !asking && !asked.seen;
    open.classList.toggle('is-asking', asking);
    open.classList.toggle('is-ready', ready);
    open.classList.toggle('is-failed', ready && asked?.error !== null);
    openText.textContent = asking ? 'Asking…' : ready ? (asked.error !== null ? 'Ask failed' : 'Answer ready') : 'Search';
    open.setAttribute('aria-label', asking ? 'Search: an agent is answering your question' : ready ? 'Search: the answer to your question is ready' : 'Search');
  }

  /** @param {AskState | null} asked */
  function tell(asked) {
    const landed = asked !== null && asked.endedAt !== null && drawn?.id === asked.id && !drawn.ended;
    drawn = asked && { id: asked.id, ended: asked.endedAt !== null };
    if (!landed || (dialog.open && document.visibilityState === 'visible') || !notifications()) return;
    const note = new Notification(asked.error !== null ? 'Ask failed' : 'Answer ready', { body: asked.question, tag: 'cockpit-ask' });
    note.onclick = () => {
      window.focus();
      if (!dialog.open) toggle();
      note.close();
    };
  }

  daemon.onAsk(() => {
    const asked = daemon.ask();
    tell(asked);
    drawButton();
    if (!dialog.open) return;
    drawAsk();
    if (!input.value.trim()) void search();
  });
  tell(daemon.ask());
  drawButton();

  /** @param {string} text */
  const groupHead = (text) => {
    const head = el('li', 'spotlight-group', text);
    head.setAttribute('role', 'presentation');
    return head;
  };

  /** One result row, `i` counting conversations then notes. @param {number} i @param {HTMLElement} title @param {string} facts @param {{ snippet: string, terms: string[] } | undefined} match */
  const resultRow = (i, title, facts, match) => {
    const row = el('li', 'spotlight-item');
    row.id = `spotlight-item-${i}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(i === picked));
    row.append(title, el('div', 'spotlight-facts', facts));
    if (match?.snippet) row.append(snippetLine(match, 'spotlight-snippet'));
    row.addEventListener('click', () => choose(i));
    row.addEventListener('pointermove', () => pick(i));
    return row;
  };

  function draw() {
    const now = Date.now();
    const rows = found.map((s, i) => {
      const title = s.match ? snippetLine({ snippet: displayTitle(s), terms: s.match.terms }, 'spotlight-title') : el('div', 'spotlight-title', displayTitle(s));
      return resultRow(i, title, `${s.cwd ? tildeHome(s.cwd, home) : ''}  ${relativeTime(s.modifiedAt, now)}`, s.match);
    });
    if (groups && found.length) {
      const { named } = groups;
      if (named !== null) {
        if (named < found.length) rows.splice(named, 0, groupHead('In the conversation'));
        if (named > 0) rows.unshift(groupHead('In the name'));
      } else rows.unshift(groupHead(groups.head));
    }
    if (notes.length) rows.push(groupHead('In notes'));
    rows.push(
      ...notes.map((n, j) =>
        resultRow(found.length + j, snippetLine({ snippet: n.title || 'Untitled', terms: n.match.terms }, 'spotlight-title'), `Notes  ${relativeTime(n.modifiedAt, now)}`, n.match),
      ),
    );
    list.replaceChildren(...rows);
    if (found.length || notes.length) input.setAttribute('aria-activedescendant', `spotlight-item-${picked}`);
    else input.removeAttribute('aria-activedescendant');
  }

  /** @param {number} i */
  function pick(i) {
    const total = found.length + notes.length;
    if (i === picked || !total) return;
    picked = (i + total) % total;
    const rows = list.querySelectorAll('.spotlight-item');
    for (const [n, row] of rows.entries()) row.setAttribute('aria-selected', String(n === picked));
    input.setAttribute('aria-activedescendant', `spotlight-item-${picked}`);
    rows[picked]?.scrollIntoView({ block: 'nearest' });
  }

  /** @param {number} i */
  function choose(i) {
    const s = found[i];
    if (s) {
      const meta = daemon.sessions().find((m) => isRunning(m) && m.sessionFile === s.file) ?? null;
      show(showConversation({ file: s.file, meta, cwd: s.cwd, name: displayTitle(s) }));
    } else showNote(notes[i - found.length].id);
    dialog.close();
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void search(), SEARCH_DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      pick(picked + (event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void ask();
    } else if (event.key === 'Enter' && picked < found.length + notes.length) {
      event.preventDefault();
      choose(picked);
    }
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => clearInterval(ticking));
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      toggle();
    }
  });

  return { root: open };
}
