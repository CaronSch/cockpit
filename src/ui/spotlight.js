/** Spotlight: a floating search over every conversation and note, as macOS's, opened with ⌘K (Ctrl+K) or the top bar's Search. */
import { button, el, iconButton } from './dom.js';
import { crossIcon, noteIcon, searchIcon } from './icons.js';
import { errorMessage, tildeHome } from './format.js';
import { displayTitle, relativeTime } from '../sessions/order.js';
import { listConversations, showConversation } from '../sessions/running.js';
import { mentions, snippetLine } from '../sessions/snippet.js';
import { renderMarkdown } from '../omp/markdown-dom.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { PastSession } from '../../daemon/wire.js' */
/** @import { AskState } from '../../daemon/ask.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { Listed } from '../sessions/running.js' */

/** @typedef {'all' | 'conversations' | 'notes' | 'running'} Filter */
/** @typedef {{ id: string, title: string, modifiedAt: number, match?: { snippet: string, terms: string[] } }} NoteRow */
/** `notes` is null until fetched: recent notes are fetched only for the Notes filter. @typedef {{ query: string, asked: boolean, sessions: PastSession[], notes: NoteRow[] | null, failed: string | null }} Fetched */

const SEARCH_DEBOUNCE_MS = 120;
const RECENT = 8;
const FOUND = 30;
const NOTES = 8;

/** @type {ReadonlyArray<{ key: Filter, label: string }>} */
const FILTERS = Object.freeze([
  { key: 'all', label: 'All' },
  { key: 'conversations', label: 'Conversations' },
  { key: 'notes', label: 'Notes' },
  { key: 'running', label: 'Running' },
]);

/** @type {Readonly<Record<Filter, string>>} */
const NOTHING_YET = Object.freeze({ all: 'No conversations yet.', conversations: 'No conversations yet.', notes: 'No notes yet.', running: 'Nothing running.' });

/** @type {Readonly<Record<string, string>>} */
const DOT_LABELS = Object.freeze({ asking: 'Needs you', unread: 'Unread', running: 'Running' });

/** @template {{ modifiedAt: number }} T @param {readonly T[]} list */
const latestFirst = (list) => [...list].sort((a, b) => b.modifiedAt - a.modifiedAt);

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
  const glass = searchIcon();
  glass.classList.add('spotlight-glass');
  bar.append(glass, input, askBtn);
  const pills = el('div', 'spotlight-filters');
  pills.setAttribute('role', 'group');
  pills.setAttribute('aria-label', 'Show');
  const pillButtons = FILTERS.map(({ key, label }) => {
    const b = button('chip spotlight-filter', label, () => (setFilter(key), input.focus()));
    b.tabIndex = -1;
    return b;
  });
  pills.append(...pillButtons, el('kbd', 'spotlight-filters-key', 'Tab'));
  const card = el('section', 'spotlight-asked');
  card.setAttribute('aria-live', 'polite');
  const list = el('ul', 'spotlight-results');
  list.id = 'spotlight-results';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Results');
  const status = el('p', 'spotlight-status');
  dialog.append(bar, pills, card, list, status);
  document.body.append(dialog);

  /** @type {Filter} */
  let filter = 'all';
  /** @type {Fetched} */
  let fetched = { query: '', asked: false, sessions: [], notes: null, failed: null };
  /** @type {Listed[]} */
  let found = [];
  /** @type {NoteRow[]} */
  let notes = [];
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
    filter = 'all';
    drawFilters();
    if (home === null) daemon.config().then((c) => ((home = c.home), draw()), () => {});
    drawAsk();
    void search();
  }

  async function search() {
    const query = input.value.trim();
    const mine = ++seq;
    const asked = daemon.ask();
    if (!query && asked) {
      fetched = { query, asked: true, sessions: asked.sessions, notes: [], failed: null };
      return refilter(true);
    }
    try {
      const notesWanted = query ? daemon.findNotes(query) : filter === 'notes' ? daemon.scratchpads() : null;
      const [sessions, notesFound] = await Promise.all([daemon.history(query), notesWanted]);
      if (mine !== seq) return;
      fetched = { query, asked: false, sessions, notes: notesFound, failed: null };
    } catch (err) {
      if (mine !== seq) return;
      fetched = { query, asked: false, sessions: [], notes: [], failed: `Could not search: ${errorMessage(err)}` };
    }
    refilter(true);
  }

  /** @param {Filter} next */
  function setFilter(next) {
    if (next === filter) return;
    filter = next;
    drawFilters();
    if (filter === 'notes' && fetched.notes === null) void search();
    else refilter(true);
  }

  function drawFilters() {
    for (const [i, b] of pillButtons.entries()) b.setAttribute('aria-pressed', String(FILTERS[i].key === filter));
  }

  /** What the fetched results show under the filter, without asking the daemon again. @param {boolean} fresh */
  function refilter(fresh) {
    const { query, asked, sessions, failed } = fetched;
    const listed = listConversations(sessions, daemon.sessions(), { directory: null });
    const own = query || asked ? listed.slice(0, sessions.length) : listed;
    const narrowed = filter !== 'all';
    const kept = filter === 'notes' ? [] : filter === 'running' ? own.filter((c) => c.meta) : own;
    if (asked) found = kept;
    else if (query) {
      const best = kept.slice(0, FOUND);
      const byName = best.filter((c) => mentions(nameOf(c), c.match?.terms ?? []));
      found = [...latestFirst(byName), ...latestFirst(best.filter((c) => !byName.includes(c)))];
    } else found = latestFirst(kept).slice(0, narrowed ? FOUND : RECENT);
    const shownNotes = filter === 'notes' || (filter === 'all' && query) ? (fetched.notes ?? []) : [];
    notes = (query ? shownNotes : latestFirst(shownNotes)).slice(0, narrowed ? FOUND : NOTES);
    picked = fresh ? 0 : Math.min(picked, Math.max(0, found.length + notes.length - 1));
    status.textContent = failed ?? (found.length || notes.length || asked ? '' : query ? 'Nothing found.' : NOTHING_YET[filter]);
    draw();
  }

  /** @param {Listed} c */
  const nameOf = (c) => (c.meta && daemon.activity(c.meta.id)?.name) || (c.title || c.firstPrompt ? displayTitle(c) : 'New session');

  /** The Sessions window's notions: an agent asking or awake, a conversation unread. @param {Listed} c */
  function dotOf(c) {
    const activity = c.meta && daemon.activity(c.meta.id);
    if (activity?.asking) return 'asking';
    if (daemon.unreadSince(c.meta?.ompId ?? (c.id || null)) !== null) return 'unread';
    return c.meta ? 'running' : 'idle';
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

  const restate = () => dialog.open && refilter(false);
  daemon.onSessions(restate);
  daemon.onActivity(restate);
  daemon.onUnread(restate);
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

  /**
   * One result line, `i` counting conversations then notes; the matched passage goes under it only when the title does not show the match.
   * @param {number} i @param {Element} lead @param {string} name @param {string | null} cwd @param {number} at @param {{ snippet: string, terms: string[] } | undefined} match @param {number} now
   */
  const resultRow = (i, lead, name, cwd, at, match, now) => {
    const row = el('li', 'spotlight-item');
    row.id = `spotlight-item-${i}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(i === picked));
    lead.classList.add('spotlight-lead');
    const title = match ? snippetLine({ snippet: name, terms: match.terms }, 'spotlight-title') : el('div', 'spotlight-title', name);
    row.append(lead, title);
    if (cwd) row.append(el('span', 'spotlight-dir', tildeHome(cwd, home)));
    row.append(el('span', 'spotlight-when', relativeTime(at, now)));
    if (match?.snippet && !mentions(name, match.terms)) row.append(snippetLine(match, 'spotlight-snippet'));
    row.addEventListener('click', () => choose(i));
    row.addEventListener('pointermove', () => pick(i));
    return row;
  };

  /** @param {Listed} c */
  const dot = (c) => {
    const state = dotOf(c);
    const node = el('span', `spotlight-dot is-${state}`);
    if (state in DOT_LABELS) {
      node.setAttribute('role', 'img');
      node.setAttribute('aria-label', DOT_LABELS[state]);
    }
    return node;
  };

  function draw() {
    const now = Date.now();
    const rows = found.map((c, i) => resultRow(i, dot(c), nameOf(c), c.cwd, c.modifiedAt, c.match, now));
    if (fetched.asked && found.length) rows.unshift(groupHead('Named in the answer'));
    rows.push(...notes.map((n, j) => resultRow(found.length + j, noteIcon(), n.title || 'Untitled', null, n.modifiedAt, n.match, now)));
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
    const c = found[i];
    if (c) show(showConversation({ file: c.file, meta: c.meta, cwd: c.cwd, name: c.title || c.firstPrompt ? nameOf(c) : null }));
    else showNote(notes[i - found.length].id);
    dialog.close();
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void search(), SEARCH_DEBOUNCE_MS);
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      const at = FILTERS.findIndex((f) => f.key === filter);
      setFilter(FILTERS[(at + (event.shiftKey ? -1 : 1) + FILTERS.length) % FILTERS.length].key);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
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
