/**
 * omp conversations, one list, sortable and narrowed to a directory. A click shows a conversation in the
 * agent window this screen used last (or a new one); dragging it shows it in the agent window it
 * is dropped on, or in a new window where it is dropped.
 *
 * Every journal is listed, with how it is doing while a session holds it (sessions/running.js):
 * working, needs you, done (unread) or idle; asleep or awake is the daemon's business, not
 * the list's. Showing a conversation needs no omp: its window shows the journal until
 * something is sent.
 *
 * The window's top bar holds its controls: a workspace menu (with more than one workspace: the
 * conversations started in one, daemon/origins.js, open or not; one from before that was kept
 * counts as the workspace's whose windows show it), a directory menu (narrowing runs here) and
 * View, a menu of the sort order, its direction, grouping by status and the archived list. They
 * are this window's own settings, so two Sessions windows can show different slices. Searching is
 * Spotlight's (ui/spotlight.js). The list follows the daemon as journals change, so nothing
 * refreshes it. Grouped by status, the conversations that need their user come first (asking, or
 * news unread), then those at work, then the rest, each group under a heading, in the window's order.
 *
 * Archive moves a conversation out of omp's sessions into the daemon's archive (omp's own
 * resume no longer offers it); "Archived" switches the window to the archived ones, each with
 * Restore. An archived one shows as any other, to read: carrying it on means restoring it. One whose agent is working is not archived until it is done. A new session
 * nothing was sent to has no journal yet: archiving it ends it, and it is gone, not archived.
 *
 * A conversation with news its user has not read (daemon/unread.js) has an indigo bar at its left edge and a bold
 * title, archived or not, and the window's top bar counts those it lists. Showing one from
 * here does not read it: its window does as its user comes in, after drawing where the unread
 * part starts. As in a mail client, a row's envelope marks it unread (closed) or read (open),
 * as its menu (a right-click, the ContextMenu key, Shift+F10) does, beside the row's other actions.
 *
 * Pinned conversations (daemon/pins.js) come first, in the window's order, each with a ★; the
 * ☆ on a row pointed at, or its menu, pins it.
 *
 * Rows show how their conversations are doing (working, needs you, done) and where they are on
 * this screen (sessions/links.js): the one in the agent window used last (where a click shows
 * conversations) is filled with a near-white bar at its left edge, and one shown in another agent window has a grey bar. Pointing at
 * a row (hover, or keyboard focus: a click also focuses a row, but that is not pointing at it
 * once the pointer moves on) outlines its windows, and pointing at an agent window lights its
 * conversation's row.
 *
 * A row's page icon shows its card while the pointer rests on it, or, pressed, until a click
 * elsewhere: the conversation's whole name and its recap (daemon/recaps.js: goal, approach, where
 * it stands). The card lets the pointer through; the row's menu's Recap recaps it afresh.
 */
import { button, el } from '../ui/dom.js';
import { archiveIcon, mailIcon, mailOpenIcon, recapIcon, unarchiveIcon } from '../ui/icons.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { SORT_KEYS, directoryCounts, displayTitle, isSortKey, naturalDir, relativeTime, sortSessions } from '../sessions/order.js';
import { STATE_LABELS, conversationMatch, listConversations, runningState, showConversation } from '../sessions/running.js';
import { conversationsIn, sessionLinks } from '../sessions/links.js';
import { openContextMenu, opensContextMenu } from '../ui/context-menu.js';
import { drawRecap } from '../ui/recap-card.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { PastSession, SessionMeta } from '../../daemon/wire.js' */
/** @import { Listed, RunningState } from '../sessions/running.js' */
/** @import { Workspace } from '../../daemon/wire.js' */
/** @import { SortDir, SortKey } from '../sessions/order.js' */

export default {
  type: 'sessions',
  title: 'Sessions',
  glyph: '☰',
  description: 'Agent conversations: click or drag one to show it in an agent window',

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createSessionsWindow(body, ctx, getDaemon());
  },
};

/** The groups of "Group by status", in the order they are listed. */
const GROUPS = ['Needs you', 'Working', 'Idle'];

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createSessionsWindow(body, ctx, daemon) {
  const root = el('div', 'sessions');
  body.append(root);

  /** @returns {SortKey} */
  const sortKey = () => (isSortKey(ctx.params.sort) ? ctx.params.sort : 'active');
  /** @returns {SortDir} */
  const sortDir = () => (ctx.params.dir === 'asc' || ctx.params.dir === 'desc' ? ctx.params.dir : naturalDir(sortKey()));
  const showArchived = () => ctx.params.archived === true;
  /** The one directory this window shows, or null for all. */
  const directory = () => (typeof ctx.params.directory === 'string' && ctx.params.directory ? ctx.params.directory : null);
  const grouped = () => ctx.params.grouped === true;
  /** The workspace whose conversations this window shows, or null for all (and for one deleted since). */
  const workspace = () => daemon.workspaces()?.find((w) => w.id === ctx.params.workspace) ?? null;

  // ── controls, in the window's top bar ──
  const workspaces = el('select', 'sessions-menu');
  workspaces.setAttribute('aria-label', 'Workspace');
  /** What the workspace options were last built from, so an open menu is not rebuilt for nothing. */
  let workspacesSignature = '';
  const directories = el('select', 'sessions-menu');
  directories.setAttribute('aria-label', 'Directory');
  /** What the directory options were last built from, so an open menu is not rebuilt for nothing. */
  let directoriesSignature = '';
  const view = button('omp-tool-btn sessions-view', 'View');
  view.setAttribute('aria-haspopup', 'menu');
  ctx.headActions.replaceChildren(workspaces, directories, view);
  // Loading, failing, empty: said once, above the list; a full list says nothing.
  const status = el('p', 'sessions-status');
  status.setAttribute('aria-live', 'polite');
  const list = el('ul', 'sessions-list');
  list.setAttribute('aria-label', 'Sessions');
  root.append(status, list);
  /** Each group's heading, as "Group by status" lists them. */
  const headings = GROUPS.map(() => {
    const heading = el('li', 'sessions-group');
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', '2');
    return heading;
  });

  /** @type {PastSession[]} */
  let sessions = [];
  /** @type {string | null} */
  let error = null;
  /** Why the last row action (Archive, Restore, a mark) failed, until the next one. @type {string | null} */
  let moveError = null;
  let loading = false;
  let loaded = false;
  let requestSeq = 0;
  /** @type {string | null} */
  let home = null;
  /** Rows, by conversation key. @type {Map<string, { signature: string, node: HTMLElement }>} */
  const rows = new Map();
  /** What each row shows, by its key, as last drawn. @type {Map<string, Listed>} */
  let shown = new Map();
  /** Where conversations are shown on this screen (see drawLinks). */
  let links = sessionLinks(ctx.screen.get());
  /** The rows pointed at: under the pointer, and holding focus. @type {{ hovered: string | null, focused: string | null }} */
  const pointing = { hovered: null, focused: null };
  let frame = 0;
  /** Redraws once per frame however many events arrive. */
  const scheduleDraw = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };

  daemon
    .config()
    .then((c) => {
      home = c.home;
      draw();
    })
    .catch(() => {});

  async function load() {
    const seq = ++requestSeq;
    loading = true;
    drawStatus();
    try {
      const next = await daemon.history('', { archived: showArchived() });
      if (seq !== requestSeq) return;
      sessions = next;
      error = null;
      loaded = true;
    } catch (err) {
      if (seq !== requestSeq) return;
      error = errorMessage(err);
    } finally {
      if (seq === requestSeq) {
        loading = false;
        draw();
      }
    }
  }

  /** @param {string | null} cwd */
  function shortDir(cwd) {
    if (!cwd) return 'unknown directory';
    return tildeHome(cwd, home);
  }

  /** Every conversation this window may list: archived ones on their own, else every one, awake or not, in its directory. */
  const candidates = () => listConversations(sessions, showArchived() ? [] : daemon.sessions(), { directory: directory() });

  /**
   * The conversations of `candidates` that belong to workspace `w`: those started there, and
   * those with no workspace noted (started before origins were kept) that its windows show.
   * @param {Listed[]} all @param {Workspace} w
   */
  function inWorkspace(all, w) {
    const origins = daemon.origins();
    const shown = conversationsIn(w.tree);
    return all.filter((c) => {
      const origin = origins[c.meta?.ompId ?? c.id];
      return origin ? origin === w.id : shown.has(c.key);
    });
  }

  /** The conversations this window lists: in its workspace, if it has one. */
  function listed() {
    const all = candidates();
    const chosen = workspace();
    return chosen ? inWorkspace(all, chosen) : all;
  }

  /** What a row's conversation is called: its awake session's name, else its journal's. @param {Listed} c */
  const nameOf = (c) => (c.meta && daemon.activity(c.meta.id)?.name) ?? (c.title || c.firstPrompt ? displayTitle(c) : null);

  /** @param {Listed} c */
  const isUnread = (c) => daemon.unreadSince(c.meta?.ompId ?? (c.id || null)) !== null;

  /** @param {Listed} c */
  const isPinned = (c) => daemon.isPinned(c.meta?.ompId ?? (c.id || null));

  /** How an awake conversation is doing, or null for one asleep. @param {Listed} c @returns {RunningState | null} */
  const stateOf = (c) => (c.meta ? runningState(daemon.activity(c.meta.id), c.meta, isUnread(c)) : null);

  /** How many shells and subagents an awake conversation has running (omp/running-work.js). @param {Listed} c */
  const workOf = (c) => (c.meta ? (daemon.activity(c.meta.id)?.work ?? 0) : 0);

  /** Which of `GROUPS` `c` is listed in, grouped by status. @param {Listed} c */
  const group = (c) => {
    const state = stateOf(c);
    if (state === 'asking' || isUnread(c)) return 0;
    return state === 'working' || state === 'starting' ? 1 : 2;
  };

  /**
   * Whether Archive is offered for `c`: a listed journal, or a new session omp has not written
   * one for (nothing sent yet, nothing to keep), unless it is still starting or working.
   * @param {Listed} c
   */
  const archivable = (c) => (isEmpty(c) ? stateOf(c) === 'idle' : sessions.some((s) => s.file === c.file));

  /** An awake session with no listed journal: a new one nothing was sent to. @param {Listed} c */
  const isEmpty = (c) => c.meta !== null && !sessions.some((s) => s.file === c.file);

  /** The row's conversation, as last drawn. @param {HTMLElement} row */
  const conversationAt = (row) => shown.get(row.dataset.key ?? '') ?? null;

  /**
   * The agent window settings that show the row's conversation (an archived one to read, until
   * it is restored).
   * @param {HTMLElement} row @returns {import('../layout/grid-model.js').LeafParams | null}
   */
  function paramsFor(row) {
    const c = conversationAt(row);
    return c ? showConversation({ file: c.file, meta: c.meta, cwd: c.cwd, name: nameOf(c) }) : null;
  }

  /** omp's id for the row's conversation (what its unread mark is kept under), if known. @param {HTMLElement} row */
  function ompIdOf(row) {
    const c = conversationAt(row);
    return c?.meta?.ompId ?? (c?.id || null);
  }

  /** Marks the row's conversation read or unread. @param {HTMLElement} row @param {boolean} unread */
  function mark(row, unread) {
    const id = ompIdOf(row);
    const since = daemon.unreadSince(id);
    if (id === null || unread === (since !== null)) return;
    (since === null ? daemon.markUnread(id) : daemon.markRead(id, since)).catch((err) => {
      moveError = `Could not mark it ${unread ? 'unread' : 'read'}: ${errorMessage(err)}`;
      draw();
    });
  }

  /** Pins the row's conversation to the top, or unpins it. @param {HTMLElement} row @param {boolean} pinned */
  function pin(row, pinned) {
    const id = ompIdOf(row);
    if (id === null) return;
    daemon.pin(id, pinned).catch((err) => {
      moveError = `Could not ${pinned ? 'pin' : 'unpin'} it: ${errorMessage(err)}`;
      draw();
    });
  }

  /**
   * Shows the row's conversation: in a new tab beside the agent window this screen used last
   * (the window showing it already, if one does). It stays unread until its user comes into that
   * window, which draws its unread line first.
   * @param {HTMLElement} row
   */
  function show(row) {
    const params = paramsFor(row);
    if (!params) return;
    ctx.showInTab('omp', params, conversationMatch(params));
  }

  /**
   * Opens the row's menu: show it, mark it read or unread, and its own last action.
   * @param {HTMLElement} row @param {HTMLElement} anchor @param {{ x: number, y: number }} [at]
   */
  function openRowMenu(row, anchor, at) {
    /** @type {import('../ui/context-menu.js').MenuItem[]} */
    const items = [];
    const c = conversationAt(row);
    if (paramsFor(row)) items.push({ label: 'Show', run: () => show(row) });
    const id = ompIdOf(row);
    if (id !== null) {
      const unread = daemon.unreadSince(id) !== null;
      items.push({ label: unread ? 'Mark as read' : 'Mark as unread', run: () => mark(row, !unread) });
      const pinned = daemon.isPinned(id);
      items.push({ label: pinned ? 'Unpin' : 'Pin to top', run: () => pin(row, !pinned) });
      if (c && journalOf(c)) items.push({ label: 'Recap', run: () => recapRow(row) });
    }
    /** The row's own button for an action, which shows that the action is under way. @param {string} kind */
    const control = (kind) => /** @type {HTMLButtonElement} */ (row.querySelector(`.sessions-${kind}`));
    if (c?.file && showArchived()) items.push({ label: 'Restore', run: () => void move(c, control('restore')) });
    else if (c && archivable(c)) items.push({ label: 'Archive', run: () => void move(c, control('archive')) });
    openContextMenu(anchor, items, at);
  }

  /**
   * Archives or restores `c`, then lists again: the row moves to the other list.
   * @param {Listed} c @param {HTMLButtonElement} control
   */
  async function move(c, control) {
    control.disabled = true;
    moveError = null;
    try {
      if (showArchived()) await daemon.restorePastSession(c.file);
      else if (c.meta && isEmpty(c)) await daemon.end(c.meta.id);
      else await daemon.archivePastSession(c.file);
    } catch (err) {
      moveError = `Could not ${showArchived() ? 'restore' : 'archive'} “${nameOf(c) ?? c.file}”: ${errorMessage(err)}`;
      control.disabled = false;
    }
    await load();
  }

  /**
   * A row's text: its title on one line, and a dimmer line of facts below it.
   * @param {string} title @param {string[]} facts
   */
  function rowText(title, facts) {
    const main = el('div', 'sessions-main');
    const meta = el('div', 'sessions-meta');
    // The spaces keep the facts separate words for copy and screen readers; flex layout ignores them.
    facts.forEach((fact, i) => meta.append(...(i ? [' '] : []), el('span', i === 0 ? 'sessions-dir' : '', fact)));
    main.append(el('div', 'sessions-title', title), meta);
    return main;
  }

  /** Says "Unread" to a screen reader; the row's bar says it to the eye. @param {boolean} unread */
  function unreadLabel(unread) {
    return unread ? [el('span', 'sessions-sr', 'Unread')] : [];
  }

  /** A row action drawn as an icon: `label` says what it does, to screen readers. @param {string} name @param {SVGElement} icon @param {string} label */
  function iconAction(name, icon, label) {
    const action = button(`sessions-action sessions-icon ${name}`);
    action.append(icon);
    action.setAttribute('aria-label', label);
    return action;
  }

  /** The row's ★ (pinned) or ☆, which pins or unpins it. @param {boolean} pinned */
  function pinButton(pinned) {
    const star = button('sessions-action sessions-pin', pinned ? '★' : '☆');
    star.setAttribute('aria-label', 'Pin to top');
    star.setAttribute('aria-pressed', String(pinned));
    return star;
  }

  /** States worth a word in the row: the rest read from the bar (done) or need none (idle). */
  const SAID = new Set(['starting', 'working', 'asking']);

  /** @param {Listed} c @param {number} now */
  function renderRow(c, now) {
    const archived = showArchived();
    const unread = isUnread(c);
    const pinned = isPinned(c);
    const state = stateOf(c);
    const row = el('li', `sessions-item${state ? ` is-${state}` : ''}${archived ? ' is-archived' : ''}${unread ? ' is-unread' : ''}${pinned ? ' is-pinned' : ''}`);
    row.tabIndex = 0;
    row.dataset.key = c.key;
    const facts = [shortDir(c.cwd), relativeTime(c.modifiedAt, now), ...(c.prompts ? [`${c.prompts} prompt${c.prompts === 1 ? '' : 's'}`] : [])];
    const main = rowText(nameOf(c) ?? 'New session', facts);
    if (state && SAID.has(state)) main.querySelector('.sessions-meta')?.append(' ', el('span', 'sessions-state', STATE_LABELS[state]));
    const work = workOf(c);
    if (work) main.querySelector('.sessions-meta')?.append(' ', el('span', 'sessions-state', `${work} running`));
    // Recap and mark read/unread first, the most used; archive last, away from the row's
    // leading edge where a stray click would take a conversation out of the list.
    const actions = el('div', 'sessions-actions');
    if ((c.meta?.ompId || c.id) && journalOf(c)) actions.append(iconAction('sessions-recap-btn', recapIcon(), 'Recap'));
    // As a mail client: a closed envelope marks it unread, an open one marks an unread one read.
    if (c.meta?.ompId || c.id) actions.append(unread ? iconAction('sessions-mark', mailOpenIcon(), 'Mark as read') : iconAction('sessions-mark', mailIcon(), 'Mark as unread'));
    if (archived) actions.append(iconAction('sessions-restore', unarchiveIcon(), 'Restore'));
    else if (archivable(c)) actions.append(iconAction('sessions-archive', archiveIcon(), 'Archive'));
    // Over the row's right end, not beside its text: hidden, they take none of its width.
    const tools = el('div', 'sessions-tools');
    tools.append(actions, ...(c.meta?.ompId || c.id ? [pinButton(pinned)] : []));
    row.append(...unreadLabel(unread), main, tools);
    return row;
  }

  /** The workspace menu: every workspace, each with how many conversations it lists; hidden while there is only one. */
  function drawWorkspaces() {
    const all = daemon.workspaces() ?? [];
    const candidatesNow = candidates();
    const options = all.map((w) => ({ value: w.id, text: `${w.name} (${inWorkspace(candidatesNow, w).length})` }));
    const signature = JSON.stringify(options);
    if (signature !== workspacesSignature) {
      workspacesSignature = signature;
      const any = el('option', '', 'All workspaces');
      any.value = '';
      workspaces.replaceChildren(
        any,
        ...options.map((o) => {
          const option = el('option', '', o.text);
          option.value = o.value;
          return option;
        }),
      );
    }
    workspaces.value = workspace()?.id ?? '';
    workspaces.hidden = all.length < 2 && !workspace();
  }

  function drawDirectories() {
    const options = directoryCounts(sessions, directory()).map((d) => ({ value: d.cwd, text: `${shortDir(d.cwd)} (${d.count})` }));
    const signature = JSON.stringify(options);
    if (signature !== directoriesSignature) {
      directoriesSignature = signature;
      const all = el('option', '', 'All directories');
      all.value = '';
      directories.replaceChildren(
        all,
        ...options.map((o) => {
          const option = el('option', '', o.text);
          option.value = o.value;
          return option;
        }),
      );
    }
    directories.value = directory() ?? '';
  }

  /** @param {number} count how many conversations are listed */
  function drawStatus(count = shown.size) {
    status.classList.toggle('is-error', error !== null || moveError !== null);
    if (error) status.textContent = `Could not list sessions: ${error}`;
    else if (moveError) status.textContent = moveError;
    else if (!loaded) status.textContent = 'Loading sessions…';
    else if (count === 0) status.textContent = workspace() && !directory() ? `No conversation was started in ${workspace()?.name} yet.` : directory() || workspace() ? 'No session matches.' : showArchived() ? 'No archived sessions.' : 'No sessions yet.';
    else status.textContent = '';
    status.hidden = status.textContent === '';
  }

  /** View's menu: what the list is sorted by, which way, and whether it lists the archive. */
  function openView() {
    const key = sortKey();
    openContextMenu(view, [
      ...SORT_KEYS.map((s) => ({
        label: s.label,
        checked: s.key === key,
        run: () => {
          ctx.setParams({ sort: s.key, dir: naturalDir(s.key) });
          draw();
        },
      })),
      'separator',
      {
        label: 'Reverse order',
        checked: sortDir() !== naturalDir(key),
        run: () => {
          ctx.setParams({ dir: sortDir() === 'asc' ? 'desc' : 'asc' });
          draw();
        },
      },
      {
        label: 'Group by status',
        checked: grouped(),
        run: () => {
          ctx.setParams({ grouped: !grouped() });
          draw();
        },
      },
      'separator',
      { label: 'Archived sessions', checked: showArchived(), run: toggleArchived },
    ]);
  }

  function toggleArchived() {
    ctx.setParams({ archived: !showArchived() });
    // The other list's rows are not these; show none until it arrives.
    sessions = [];
    loaded = false;
    moveError = null;
    draw();
    void load();
  }

  function draw() {
    list.setAttribute('aria-label', showArchived() ? 'Archived sessions' : 'Sessions');
    drawWorkspaces();
    drawDirectories();

    const now = Date.now();
    // Pinned ones come first; grouped, within their group (the sort is stable).
    const sorted = sortSessions(listed(), sortKey(), sortDir());
    const conversations = [...sorted.filter(isPinned), ...sorted.filter((c) => !isPinned(c))];
    const groupOf = new Map(conversations.map((c) => [c.key, grouped() ? group(c) : 0]));
    conversations.sort((a, b) => (groupOf.get(a.key) ?? 0) - (groupOf.get(b.key) ?? 0));
    shown = new Map(conversations.map((c) => [c.key, c]));
    drawStatus(conversations.length);
    // Rows are rebuilt only when what they show changed, so a redraw does not steal focus.
    const live = new Set();
    // Headings only where they tell groups apart.
    const several = grouped() && new Set(groupOf.values()).size > 1;
    /** The list's nodes in order: rows, and grouped, each group's heading before its first row. @type {HTMLElement[]} */
    const nodes = [];
    conversations.forEach((c, i) => {
      live.add(c.key);
      const g = groupOf.get(c.key) ?? 0;
      if (several && g !== groupOf.get(conversations[i - 1]?.key)) {
        headings[g].textContent = `${GROUPS[g]} · ${conversations.filter((o) => groupOf.get(o.key) === g).length}`;
        nodes.push(headings[g]);
      }
      const signature = JSON.stringify([nameOf(c), c.firstPrompt, c.cwd, c.prompts, relativeTime(c.modifiedAt, now), home, showArchived(), isUnread(c), isPinned(c), stateOf(c), workOf(c), sessions.some((s) => s.file === c.file)]);
      let entry = rows.get(c.key);
      if (!entry || entry.signature !== signature) {
        const node = renderRow(c, now);
        if (entry) {
          const hadFocus = entry.node.contains(document.activeElement);
          entry.node.replaceWith(node);
          if (hadFocus) node.focus();
        }
        entry = { signature, node };
        rows.set(c.key, entry);
      }
      nodes.push(entry.node);
    });
    nodes.forEach((node, i) => {
      const at = list.children[i];
      if (at !== node) list.insertBefore(node, at ?? null);
    });
    // What is left after them: rows gone, and headings of groups now empty.
    while (list.children.length > nodes.length) list.lastElementChild?.remove();
    for (const key of rows.keys()) if (!live.has(key)) rows.delete(key);
    drawLinks();
    // The card follows its row: drawn again (under the row's new node, if it was rebuilt), or gone with it.
    if (cardOpen()) {
      const node = cardKey === null ? null : rows.get(cardKey)?.node;
      if (!node) closeCard();
      else {
        drawCard();
        if (node !== cardAnchor) {
          card.hidePopover();
          cardAnchor = node;
          card.showPopover({ source: node });
        }
      }
    }
    const unread = conversations.filter(isUnread).length;
    ctx.setLabel([showArchived() ? 'Archived' : '', unread ? `${unread} unread` : ''].filter(Boolean).join(' · ') || null);
  }

  // ── interaction ──
  /** @param {EventTarget | null} target @returns {HTMLElement | null} */
  const rowAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target)?.closest?.('.sessions-item'));

  // A row drags out from anywhere on it; its actions only act.
  root.addEventListener('pointerdown', (event) => {
    // Pressing a recap icon toggles its card (pressRecap); anywhere else on the rows closes it.
    const recap = recapAt(event.target);
    if (recap) heldAtPress = cardHeld && cardOpen() && cardKey === keyAt(recap);
    else if (rowAt(event.target)) closeCard();
    if (event.button !== 0 || /** @type {Element} */ (event.target).closest('.sessions-action')) return;
    const row = rowAt(event.target);
    const params = row && paramsFor(row);
    if (!row || !params) return;
    const label = row.querySelector('.sessions-title')?.textContent ?? 'Agent';
    ctx.dragWidget('omp', params, event, { label, into: true });
  });
  root.addEventListener('contextmenu', (event) => {
    const row = rowAt(event.target);
    if (!row) return;
    event.preventDefault();
    row.focus();
    openRowMenu(row, row, { x: event.clientX, y: event.clientY });
  });
  root.addEventListener('click', (event) => {
    const row = rowAt(event.target);
    if (!row) return;
    const control = /** @type {Element} */ (event.target).closest('button');
    const c = conversationAt(row);
    if (!control) show(row);
    else if (c && control.classList.contains('sessions-pin')) pin(row, !isPinned(c));
    else if (control.classList.contains('sessions-recap-btn')) pressRecap(row);
    else if (control.classList.contains('sessions-mark')) mark(row, !row.classList.contains('is-unread'));
    else if (c && (control.classList.contains('sessions-archive') || control.classList.contains('sessions-restore'))) void move(c, /** @type {HTMLButtonElement} */ (control));
  });
  root.addEventListener('keydown', (event) => {
    const row = /** @type {HTMLElement} */ (event.target);
    if (!row.classList?.contains('sessions-item')) return;
    if (opensContextMenu(event)) {
      event.preventDefault();
      openRowMenu(row, row);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      show(row);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const rowsShown = [...root.querySelectorAll('.sessions-item')];
      const next = rowsShown[rowsShown.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
      /** @type {HTMLElement | undefined} */ (next)?.focus();
    }
  });

  workspaces.addEventListener('change', () => {
    ctx.setParams({ workspace: workspaces.value || null });
    draw();
  });
  directories.addEventListener('change', () => {
    ctx.setParams({ directory: directories.value || null });
    draw();
  });
  view.addEventListener('click', openView);

  const offUnread = daemon.onUnread(scheduleDraw);
  const offPins = daemon.onPins(scheduleDraw);
  const offSessions = daemon.onSessions(scheduleDraw);
  const offActivity = daemon.onActivity(scheduleDraw);
  // A workspace's windows change what it shows; its name and the list of them, the menu; where
  // a conversation was started is noted once omp names it.
  const offWorkspaces = daemon.onWorkspaces(scheduleDraw);
  const offOrigins = daemon.onOrigins(scheduleDraw);
  const offStatus = daemon.onStatus((s) => {
    if (s === 'open') void load();
  });
  // The daemon says when a journal changes: omp wrote one, or a session was archived or restored.
  const offHistory = daemon.onHistory(() => void load());
  const offRecaps = daemon.onRecaps(() => cardOpen() && drawCard());

  // ── recap: a card under the row whose recap icon is pointed at or pressed (ui/recap-card.js) ──
  // It lets the pointer through, so it never blocks the rows it covers: a fresh recap is asked
  // for from the row's menu.
  const card = el('div', 'recap-card sessions-recap');
  // Light-dismissed (a click elsewhere, Esc), which a touch screen opening it needs.
  card.popover = 'auto';
  root.append(card);
  /** The row whose card shows (or last showed), the node it is anchored to, and why the last Recap was refused. */
  let cardKey = /** @type {string | null} */ (null);
  let cardAnchor = /** @type {HTMLElement | null} */ (null);
  let cardFailed = /** @type {string | null} */ (null);
  /** Whether the card stays once the pointer leaves its icon: it was pressed, or the menu's Recap opened it. */
  let cardHeld = false;
  /** Whether the card the last pointerdown on a recap icon found was held there, before light dismiss could close it. @type {boolean | null} */
  let heldAtPress = null;
  /** The row whose recap icon the pointer is on. @type {string | null} */
  let cardPointed = null;
  let restTimer = 0;
  const cardOpen = () => card.matches(':popover-open');
  /** @param {EventTarget | null} target @returns {HTMLElement | null} */
  const recapAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target)?.closest?.('.sessions-recap-btn'));

  /**
   * The journal of `c`, to recap it from: a listed one, or the one its awake session writes
   * (the daemon reads either); null for a session omp has not given one yet.
   * @param {Listed} c
   */
  const journalOf = (c) => c.file || null;

  function drawCard() {
    const c = cardKey === null ? null : (shown.get(cardKey) ?? null);
    if (!c) return closeCard();
    const state = daemon.recap(c.meta?.ompId ?? (c.id || null));
    const hint = !state?.recap && journalOf(c) ? 'Right-click it for Recap.' : null;
    drawRecap(card, { name: nameOf(c), state, now: Date.now(), failed: cardFailed, onRecap: null, hint });
  }

  /**
   * Shows the card of row `key`, under `row`; `held`, it stays once the pointer leaves the icon.
   * @param {string} key @param {HTMLElement} row @param {boolean} held
   */
  function openCard(key, row, held) {
    clearTimeout(restTimer);
    if (key !== cardKey) cardFailed = null;
    cardKey = key;
    cardHeld = held;
    drawCard();
    if (cardOpen() && cardAnchor === row) return;
    if (cardOpen()) card.hidePopover();
    cardAnchor = row;
    card.showPopover({ source: row });
  }

  function closeCard() {
    clearTimeout(restTimer);
    cardKey = null;
    cardAnchor = null;
    cardHeld = false;
    if (cardOpen()) card.hidePopover();
  }

  /** The row's recap icon pressed: its card, held, or closed if it was held already. @param {HTMLElement} row */
  function pressRecap(row) {
    const key = row.dataset.key ?? null;
    // A keyboard press has no pointerdown before it.
    const held = heldAtPress ?? (cardHeld && cardOpen() && cardKey === key);
    heldAtPress = null;
    if (key === null || held) closeCard();
    else openCard(key, row, true);
  }

  /** The row's menu's Recap: its card, and a new recap. @param {HTMLElement} row */
  function recapRow(row) {
    const c = conversationAt(row);
    const id = ompIdOf(row);
    const file = c && journalOf(c);
    if (!c || !id || !file) return;
    const key = c.key;
    openCard(key, row, true);
    cardFailed = null;
    daemon.requestRecap(id, file).catch((err) => {
      if (cardKey !== key) return;
      cardFailed = errorMessage(err);
      drawCard();
    });
  }

  /** How long the pointer rests on a recap icon before its card shows: crossing it on the way elsewhere shows nothing. */
  const CARD_REST_MS = 250;
  /** The pointer moved onto recap icon `icon` (null: off every one). @param {HTMLElement | null} icon */
  function pointCard(icon) {
    const row = icon && rowAt(icon);
    const key = row?.dataset.key ?? null;
    if (key === cardPointed) return;
    cardPointed = key;
    clearTimeout(restTimer);
    if (cardOpen() && !cardHeld && key !== cardKey) closeCard();
    if (key === null || !row || (cardOpen() && key === cardKey)) return;
    restTimer = window.setTimeout(() => {
      // Not over a menu someone opened, nor during a drag.
      if (document.querySelector(':popover-open:not(.sessions-recap)') || document.body.classList.contains('is-dragging')) return;
      openCard(key, row, false);
    }, CARD_REST_MS);
  }

  // ── links to this screen's agent windows ──
  /** Marks each row by where its conversation is shown, and outlines the pointed row's windows. */
  function drawLinks() {
    for (const [key, { node }] of rows) {
      node.classList.toggle('is-shown', links.windows.has(key));
      node.classList.toggle('is-current', links.current === key);
      node.classList.toggle('is-pointed', links.pointed === key);
      if (links.current === key) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    }
    const key = pointing.hovered ?? pointing.focused;
    ctx.outline(key ? (links.windows.get(key) ?? []) : []);
  }
  const offScreen = ctx.screen.subscribe((screen) => {
    links = sessionLinks(screen);
    drawLinks();
  });
  /** @param {EventTarget | null} target */
  const keyAt = (target) => rowAt(target)?.dataset.key ?? null;
  root.addEventListener('pointerover', (event) => {
    if (event.pointerType === 'mouse') pointCard(recapAt(event.target));
    const key = keyAt(event.target);
    if (key === pointing.hovered) return;
    pointing.hovered = key;
    drawLinks();
  });
  root.addEventListener('pointerleave', () => {
    pointing.hovered = null;
    drawLinks();
    pointCard(null);
  });
  // Only keyboard focus points: a click focuses its row too, and that focus would otherwise
  // keep the row's windows outlined after the pointer has moved on.
  root.addEventListener('focusin', (event) => {
    const target = /** @type {Element} */ (event.target);
    pointing.focused = target.matches(':focus-visible') ? keyAt(target) : null;
    drawLinks();
  });
  root.addEventListener('focusout', (event) => {
    if (root.contains(/** @type {Node | null} */ (event.relatedTarget))) return; // focusin follows
    pointing.focused = null;
    drawLinks();
  });

  draw();
  void load();

  return {
    destroy() {
      closeCard();
      offRecaps();
      offHistory();
      offScreen();
      ctx.outline([]);
      ctx.headActions.replaceChildren();
      requestSeq++; // drop any answer still on its way
      offSessions();
      offUnread();
      offPins();
      offStatus();
      offActivity();
      offWorkspaces();
      offOrigins();
      cancelAnimationFrame(frame);
      root.remove();
    },
  };
}
