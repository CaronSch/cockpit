/** omp conversations, one list, sortable and narrowed to a directory. */
import { button, el } from '../ui/dom.js';
import { archiveIcon, chevronIcon, filterIcon, listIcon, mailIcon, mailOpenIcon, openIcon, recapIcon, sortIcon, starIcon, unarchiveIcon } from '../ui/icons.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
import { SORT_KEYS, directoryCounts, displayTitle, isSortKey, naturalDir, relativeTime, sortSessions } from '../sessions/order.js';
import { STATE_LABELS, conversationMatch, listConversations, runningState, showConversation } from '../sessions/running.js';
import { conversationsIn, sessionLinks } from '../sessions/links.js';
import { openContextMenu, opensContextMenu } from '../ui/context-menu.js';
import { onLongPress } from '../ui/long-press.js';
import { openPicker } from '../ui/picker.js';
import { drawRecap } from '../ui/recap-card.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { PastSession, SessionMeta } from '../../daemon/wire.js' */
/** @import { Listed, RunningState } from '../sessions/running.js' */
/** @import { Workspace } from '../../daemon/wire.js' */
/** @import { SortDir, SortKey } from '../sessions/order.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { PickerItem } from '../ui/picker.js' */

export default {
  type: 'sessions',
  title: 'Sessions',
  icon: listIcon,
  description: 'Every agent conversation',

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createSessionsWindow(body, ctx, getDaemon());
  },
};

const GROUPS = ['Needs you', 'Working', 'Idle'];

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createSessionsWindow(body, ctx, daemon) {
  const root = el('div', 'sessions');
  body.append(root);
  // The phone has no hover and no right-click: its rows swipe and long-press instead.
  const phone = root.closest('.phone') !== null;

  /** @returns {SortKey} */
  const sortKey = () => (isSortKey(ctx.params.sort) ? ctx.params.sort : 'active');
  /** @returns {SortDir} */
  const sortDir = () => (ctx.params.dir === 'asc' || ctx.params.dir === 'desc' ? ctx.params.dir : naturalDir(sortKey()));
  const showArchived = () => ctx.params.archived === true;
  const directory = () => (typeof ctx.params.directory === 'string' && ctx.params.directory ? ctx.params.directory : null);
  const grouped = () => ctx.params.grouped === true;
  const workspace = () => daemon.workspaces()?.find((w) => w.id === ctx.params.workspace) ?? null;

  /** @param {string} name */
  const filterButton = (name) => {
    const node = button('btn btn-quiet sessions-menu', '');
    node.setAttribute('aria-haspopup', 'listbox');
    node.setAttribute('aria-label', name);
    node.append(el('span', 'sessions-menu-label'), chevronIcon());
    return node;
  };
  const workspaces = filterButton('Workspace');
  const directories = filterButton('Directory');
  // Below NARROW_PX the two filters fold into this one funnel, so the head keeps the window's name readable.
  const filter = button('btn btn-icon sessions-filter', '');
  filter.setAttribute('aria-haspopup', 'listbox');
  filter.setAttribute('aria-label', 'Filter');
  filter.append(filterIcon());
  const view = button('btn btn-icon sessions-view', '');
  view.append(sortIcon());
  view.setAttribute('aria-label', 'Sort and show');
  view.setAttribute('aria-haspopup', 'menu');
  ctx.headActions.replaceChildren(workspaces, directories, filter, view);
  let narrow = false;
  const status = el('p', 'sessions-status');
  status.setAttribute('aria-live', 'polite');
  const list = el('ul', 'sessions-list');
  list.setAttribute('aria-label', 'Sessions');
  root.append(status, list);
  /** @type {Map<number, boolean>} */
  const folded = new Map();
  let total = 0;
  /** @param {number} g */
  const isCollapsed = (g) => folded.get(g) ?? (g === GROUPS.length - 1 && total > 20);
  const headings = GROUPS.map((_, g) => {
    const heading = el('li', 'sessions-group');
    heading.setAttribute('role', 'heading');
    heading.setAttribute('aria-level', '2');
    heading.append(
      button('sessions-group-toggle', '', () => {
        folded.set(g, !isCollapsed(g));
        draw();
      }),
    );
    return heading;
  });

  /** @type {PastSession[]} */
  let sessions = [];
  /** @type {string | null} */
  let error = null;
  /** @type {string | null} */
  let moveError = null;
  let loading = false;
  let loaded = false;
  let requestSeq = 0;
  /** @type {string | null} */
  let home = null;
  /** @type {Map<string, { signature: string, node: HTMLElement }>} */
  const rows = new Map();
  /** @type {Map<string, Listed>} */
  let shown = new Map();
  let links = sessionLinks(ctx.screen.get());
  /** @type {{ hovered: string | null, focused: string | null }} */
  const pointing = { hovered: null, focused: null };
  let frame = 0;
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

  const candidates = () => listConversations(sessions, showArchived() ? [] : daemon.sessions(), { directory: directory() });

  /** @param {Listed[]} all @param {Workspace} w */
  function inWorkspace(all, w) {
    const origins = daemon.origins();
    const shown = conversationsIn(w.tree);
    return all.filter((c) => {
      const origin = origins[c.meta?.ompId ?? c.id];
      return origin ? origin === w.id : shown.has(c.key);
    });
  }

  function listed() {
    const all = candidates();
    const chosen = workspace();
    return chosen ? inWorkspace(all, chosen) : all;
  }

  /** @param {Listed} c */
  const nameOf = (c) => (c.meta && daemon.activity(c.meta.id)?.name) ?? (c.title || c.firstPrompt ? displayTitle(c) : null);

  /** @param {Listed} c */
  const isUnread = (c) => daemon.unreadSince(c.meta?.ompId ?? (c.id || null)) !== null;

  /** @param {Listed} c */
  const isPinned = (c) => daemon.isPinned(c.meta?.ompId ?? (c.id || null));

  /** @param {Listed} c @returns {RunningState | null} */
  const stateOf = (c) => (c.meta ? runningState(daemon.activity(c.meta.id), c.meta, isUnread(c)) : null);

  /** @param {Listed} c */
  const workOf = (c) => (c.meta ? (daemon.activity(c.meta.id)?.work ?? 0) : 0);

  /** @param {Listed} c */
  const group = (c) => {
    const state = stateOf(c);
    if (state === 'asking' || isUnread(c)) return 0;
    return state === 'working' || state === 'starting' ? 1 : 2;
  };

  /** @param {Listed} c */
  const archivable = (c) => (isEmpty(c) ? stateOf(c) === 'idle' : sessions.some((s) => s.file === c.file));

  /** @param {Listed} c */
  const isEmpty = (c) => c.meta !== null && !sessions.some((s) => s.file === c.file);

  /** @param {HTMLElement} row */
  const conversationAt = (row) => shown.get(row.dataset.key ?? '') ?? null;

  /** @param {HTMLElement} row @returns {import('../layout/grid-model.js').LeafParams | null} */
  function paramsFor(row) {
    const c = conversationAt(row);
    return c ? showConversation({ file: c.file, meta: c.meta, cwd: c.cwd, name: nameOf(c) }) : null;
  }

  /** @param {HTMLElement} row */
  function ompIdOf(row) {
    const c = conversationAt(row);
    return c?.meta?.ompId ?? (c?.id || null);
  }

  /** @param {HTMLElement} row @param {boolean} unread */
  function mark(row, unread) {
    const id = ompIdOf(row);
    const since = daemon.unreadSince(id);
    if (id === null || unread === (since !== null)) return;
    (since === null ? daemon.markUnread(id) : daemon.markRead(id, since)).catch((err) => {
      moveError = `Could not mark it ${unread ? 'unread' : 'read'}: ${errorMessage(err)}`;
      draw();
    });
  }

  /** @param {HTMLElement} row @param {boolean} pinned */
  function pin(row, pinned) {
    const id = ompIdOf(row);
    if (id === null) return;
    daemon.pin(id, pinned).catch((err) => {
      moveError = `Could not ${pinned ? 'pin' : 'unpin'} it: ${errorMessage(err)}`;
      draw();
    });
  }

  /** @param {HTMLElement} row */
  function show(row) {
    const params = paramsFor(row);
    if (!params) return;
    ctx.showInTab('omp', params, conversationMatch(params));
  }

  /** @param {HTMLElement} row @param {HTMLElement} anchor @param {{ x: number, y: number }} [at] */
  function openRowMenu(row, anchor, at) {
    /** @type {import('../ui/context-menu.js').MenuItem[]} */
    const items = [];
    const c = conversationAt(row);
    if (paramsFor(row)) items.push({ label: 'Show', icon: openIcon, run: () => show(row) });
    const id = ompIdOf(row);
    if (id !== null) {
      const unread = daemon.unreadSince(id) !== null;
      items.push({ label: unread ? 'Mark as read' : 'Mark as unread', icon: unread ? mailOpenIcon : mailIcon, run: () => mark(row, !unread) });
      const pinned = daemon.isPinned(id);
      items.push({ label: pinned ? 'Unpin' : 'Pin to top', icon: starIcon, run: () => pin(row, !pinned) });
      if (c && journalOf(c)) items.push({ label: 'Recap', icon: recapIcon, run: () => recapRow(row) });
    }
    /** @param {string} kind */
    const control = (kind) => /** @type {HTMLButtonElement} */ (row.querySelector(`.sessions-${kind}`));
    if (c?.file && showArchived()) items.push({ label: 'Restore', icon: unarchiveIcon, run: () => void move(c, control('restore')) });
    else if (c && archivable(c)) items.push({ label: 'Archive', icon: archiveIcon, run: () => void move(c, control('archive')) });
    openContextMenu(anchor, items, at);
  }

  /** @param {Listed} c @param {HTMLButtonElement} control */
  async function move(c, control) {
    control.disabled = true;
    moveError = null;
    try {
      if (showArchived()) await daemon.restorePastSession(c.file);
      else if (c.meta && isEmpty(c)) await daemon.end(c.meta.id);
      else {
        const archived = await daemon.archivePastSession(c.file);
        if (phone) offerUndo(c, archived);
      }
    } catch (err) {
      moveError = `Could not ${showArchived() ? 'restore' : 'archive'} “${nameOf(c) ?? c.file}”: ${errorMessage(err)}`;
      control.disabled = false;
    }
    await load();
  }

  const UNDO_MS = 5000;
  const undoBar = el('div', 'sessions-undo');
  undoBar.setAttribute('role', 'status');
  let undoTimer = 0;
  /** @param {Listed} c @param {string} archived where its journal went */
  function offerUndo(c, archived) {
    clearTimeout(undoTimer);
    const undo = button('btn btn-quiet', 'Undo', async () => {
      undoBar.remove();
      try {
        await daemon.restorePastSession(archived);
      } catch (err) {
        moveError = `Could not restore “${nameOf(c) ?? c.file}”: ${errorMessage(err)}`;
      }
      await load();
    });
    undoBar.replaceChildren(el('span', 'sessions-undo-text', `Archived “${nameOf(c) ?? 'New session'}”`), undo);
    root.append(undoBar);
    undoTimer = window.setTimeout(() => undoBar.remove(), UNDO_MS);
  }

  /** What a row's swipe uncovers: marking it read or unread from the left, archiving or restoring it from the right. @param {Listed} c @param {boolean} unread @param {boolean} archived */
  function swipeActions(c, unread, archived) {
    const under = el('div', 'sessions-swipe');
    /** @param {HTMLElement} node @param {SVGElement} icon @param {string} label */
    const action = (node, icon, label) => {
      node.append(icon, el('span', '', label));
      return node;
    };
    // Marking needs no button: a row never rests open on it, as the swipe itself marks.
    if (c.meta?.ompId || c.id) under.append(action(el('span', 'sessions-swipe-mark'), unread ? mailOpenIcon() : mailIcon(), unread ? 'Read' : 'Unread'));
    if (archived) under.append(action(button('sessions-restore'), unarchiveIcon(), 'Restore'));
    else if (archivable(c)) under.append(action(button('sessions-archive'), archiveIcon(), 'Archive'));
    return under;
  }

  /** @param {boolean} unread */
  function unreadLabel(unread) {
    return unread ? [el('span', 'sessions-sr', 'Unread')] : [];
  }

  /** @param {string} name @param {SVGElement} icon @param {string} label */
  function iconAction(name, icon, label) {
    const action = button(`btn btn-icon sessions-action ${name}`);
    action.append(icon);
    action.setAttribute('aria-label', label);
    return action;
  }

  /** @param {boolean} pinned */
  function pinButton(pinned) {
    const star = button('btn btn-icon sessions-action sessions-pin', pinned ? '★' : '☆');
    star.setAttribute('aria-label', 'Pin to top');
    star.setAttribute('aria-pressed', String(pinned));
    return star;
  }

  /** @type {Map<string, string>} */
  let projects = new Map();
  /** @param {(string | null)[]} cwds */
  function projectNames(cwds) {
    const parts = [...new Set(cwds)].flatMap((cwd) => (cwd ? [/** @type {[string, string[]]} */ ([cwd, tildeHome(cwd, home).split('/').filter(Boolean)])] : []));
    const last = (/** @type {string[]} */ p) => p.at(-1) ?? '~';
    /** @type {Map<string, number>} */
    const uses = new Map();
    for (const [, p] of parts) uses.set(last(p), (uses.get(last(p)) ?? 0) + 1);
    return new Map(parts.map(([cwd, p]) => [cwd, (uses.get(last(p)) ?? 0) > 1 ? p.slice(-2).join('/') : last(p)]));
  }
  /** @param {string | null} cwd */
  const project = (cwd) => (cwd ? (projects.get(cwd) ?? cwd) : 'No project');

  /** @param {Listed} c */
  const idOf = (c) => c.meta?.ompId ?? (c.id || null);

  /** Parent conversation id if `c` is a linked child in the registry, else null. @param {Listed} c */
  const parentIdOf = (c) => {
    const id = idOf(c);
    if (!id) return null;
    const agents = daemon.agents();
    const resolved = agents.aliases[id] ?? id;
    return agents.links[resolved]?.parent ?? null;
  };

  /**
   * Orders `conversations` so linked children appear directly beneath their parent when their
   * parent is also in the list, preserving each parent's sort position.
   * @param {Listed[]} items @returns {Array<{ item: Listed, nested: boolean }>}
   */
  function nestLinked(items) {
    const byId = new Map(items.flatMap((c) => {
      const id = idOf(c);
      return id ? [[id, c]] : [];
    }));
    /** @type {Map<string, Listed[]>} */
    const childrenByParent = new Map();
    /** @type {Set<string>} */
    const nestedKeys = new Set();
    for (const c of items) {
      const pid = parentIdOf(c);
      if (pid && byId.has(pid) && idOf(c) !== pid) {
        const list = childrenByParent.get(pid) ?? [];
        list.push(c);
        childrenByParent.set(pid, list);
        nestedKeys.add(c.key);
      }
    }
    /** @type {Array<{ item: Listed, nested: boolean }>} */
    const out = [];
    for (const c of items) {
      if (nestedKeys.has(c.key)) continue;
      out.push({ item: c, nested: false });
      const id = idOf(c);
      const kids = id ? childrenByParent.get(id) : null;
      if (kids) for (const kid of kids) out.push({ item: kid, nested: true });
    }
    return out;
  }

  /** @param {Listed} c @param {number} now @param {boolean} [nested] */
  function renderRow(c, now, nested = false) {
    const archived = showArchived();
    const unread = isUnread(c);
    const pinned = isPinned(c);
    const state = stateOf(c);
    const row = el('li', `sessions-item${state ? ` is-${state}` : ''}${archived ? ' is-archived' : ''}${unread ? ' is-unread' : ''}${pinned ? ' is-pinned' : ''}${nested ? ' is-child' : ''}`);
    row.tabIndex = 0;
    row.dataset.key = c.key;
    const top = el('div', 'sessions-meta');
    top.append(el('span', 'sessions-dir', project(c.cwd)));
    const work = workOf(c);
    if (work) top.append(el('span', 'sessions-work', `${work} running`));
    const said = state && state !== 'idle' ? state : unread ? 'done' : null;
    if (said) top.append(el('span', `sessions-state is-${said}`, STATE_LABELS[said]));
    else top.append(el('span', 'sessions-time', relativeTime(c.modifiedAt, now).replace(/ ago$/, '')));
    const main = el('div', 'sessions-main');
    main.append(top, el('div', 'sessions-title', nameOf(c) ?? 'New session'));
    if (phone) {
      row.append(...unreadLabel(unread), swipeActions(c, unread, archived), main);
      return row;
    }
    const actions = el('div', 'sessions-actions');
    if ((c.meta?.ompId || c.id) && journalOf(c)) actions.append(iconAction('sessions-recap-btn', recapIcon(), 'Recap'));
    if (c.meta?.ompId || c.id) actions.append(unread ? iconAction('sessions-mark', mailOpenIcon(), 'Mark as read') : iconAction('sessions-mark', mailIcon(), 'Mark as unread'));
    if (archived) actions.append(iconAction('sessions-restore', unarchiveIcon(), 'Restore'));
    else if (archivable(c)) actions.append(iconAction('sessions-archive', archiveIcon(), 'Archive'));
    const tools = el('div', 'sessions-tools');
    tools.append(actions, ...(c.meta?.ompId || c.id ? [pinButton(pinned)] : []));
    row.append(...unreadLabel(unread), main, tools);
    return row;
  }

  /** @param {HTMLElement} node @param {string | null} chosen @param {string} all */
  function label(node, chosen, all) {
    const text = /** @type {HTMLElement} */ (node.firstElementChild);
    if (text.textContent !== (chosen ?? all)) text.textContent = chosen ?? all;
    node.classList.toggle('is-set', chosen !== null);
  }

  /** Whether a workspace filter is worth offering: there is more than one workspace, or one is chosen. */
  const offersWorkspaces = () => (daemon.workspaces()?.length ?? 0) > 1 || workspace() !== null;

  function drawFilters() {
    const chosenWorkspace = workspace();
    const chosenDirectory = directory();
    label(workspaces, chosenWorkspace?.name ?? null, 'All workspaces');
    label(directories, chosenDirectory && shortDir(chosenDirectory), 'All directories');
    workspaces.hidden = narrow || !offersWorkspaces();
    directories.hidden = narrow;
    filter.hidden = !narrow;
    filter.classList.toggle('is-set', chosenWorkspace !== null || chosenDirectory !== null);
    const chosen = [chosenWorkspace?.name, chosenDirectory && shortDir(chosenDirectory)].filter(Boolean).join(', ');
    filter.setAttribute('aria-label', chosen ? `Filter: ${chosen}` : 'Filter');
    view.classList.toggle('is-set', sortKey() !== 'active' || sortDir() !== naturalDir(sortKey()) || grouped() || showArchived());
  }

  /** @param {LeafParams} params */
  const choose = (params) => {
    ctx.setParams(params);
    draw();
  };

  /** @returns {PickerItem[]} */
  function workspaceItems() {
    const chosen = workspace()?.id ?? null;
    const now = candidates();
    return [
      { label: 'All workspaces', current: chosen === null, pick: () => choose({ workspace: null }) },
      ...(daemon.workspaces() ?? []).map((w) => ({ label: w.name, detail: String(inWorkspace(now, w).length), current: w.id === chosen, pick: () => choose({ workspace: w.id }) })),
    ];
  }

  /** @returns {PickerItem[]} */
  function directoryItems() {
    const chosen = directory();
    return [
      { label: 'All directories', current: chosen === null, pick: () => choose({ directory: null }) },
      ...directoryCounts(sessions, chosen).map((d) => ({ label: shortDir(d.cwd), detail: String(d.count), current: d.cwd === chosen, pick: () => choose({ directory: d.cwd }) })),
    ];
  }

  function openFilter() {
    openPicker(
      filter,
      [
        ...(offersWorkspaces() ? workspaceItems().map((i) => ({ ...i, group: 'Workspace' })) : []),
        ...directoryItems().map((i) => ({ ...i, group: 'Directory' })),
      ],
      { placeholder: 'Find a workspace or directory', search: true },
    );
  }

  /** @param {number} count */
  function drawStatus(count = shown.size) {
    status.classList.toggle('is-error', error !== null || moveError !== null);
    if (error) status.textContent = `Could not list sessions: ${error}`;
    else if (moveError) status.textContent = moveError;
    else if (!loaded) status.textContent = 'Loading sessions…';
    else if (count === 0) status.textContent = workspace() && !directory() ? `No conversation was started in ${workspace()?.name} yet.` : directory() || workspace() ? 'No session matches.' : showArchived() ? 'No archived sessions.' : 'No sessions yet.';
    else status.textContent = '';
    status.hidden = status.textContent === '';
  }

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
    sessions = [];
    loaded = false;
    moveError = null;
    draw();
    void load();
  }

  function draw() {
    list.setAttribute('aria-label', showArchived() ? 'Archived sessions' : 'Sessions');
    drawFilters();

    const now = Date.now();
    const sorted = sortSessions(listed(), sortKey(), sortDir());
    const flat = [...sorted.filter(isPinned), ...sorted.filter((c) => !isPinned(c))];
    const groupOf = new Map(flat.map((c) => [c.key, grouped() ? group(c) : 0]));
    flat.sort((a, b) => (groupOf.get(a.key) ?? 0) - (groupOf.get(b.key) ?? 0));
    const ordered = nestLinked(flat);
    const conversations = ordered.map((e) => e.item);
    // A nested child shares its parent's status group so it stays indented right under it.
    let parentGroup = 0;
    for (const { item, nested } of ordered) {
      if (nested) groupOf.set(item.key, parentGroup);
      else parentGroup = groupOf.get(item.key) ?? 0;
    }
    shown = new Map(conversations.map((c) => [c.key, c]));
    projects = projectNames(conversations.map((c) => c.cwd));
    drawStatus(conversations.length);
    const live = new Set();
    const several = grouped() && new Set(groupOf.values()).size > 1;
    total = conversations.length;
    /** @type {HTMLElement[]} */
    const nodes = [];
    ordered.forEach(({ item: c, nested }, i) => {
      const g = groupOf.get(c.key) ?? 0;
      if (several && g !== groupOf.get(ordered[i - 1]?.item.key)) {
        const toggle = /** @type {HTMLButtonElement} */ (headings[g].firstElementChild);
        toggle.setAttribute('aria-expanded', String(!isCollapsed(g)));
        toggle.replaceChildren(el('span', '', GROUPS[g]), el('span', 'sessions-group-count', String(conversations.filter((o) => groupOf.get(o.key) === g).length)), chevronIcon());
        nodes.push(headings[g]);
      }
      if (several && isCollapsed(g)) return;
      live.add(c.key);
      const signature = JSON.stringify([nameOf(c), c.firstPrompt, project(c.cwd), relativeTime(c.modifiedAt, now), showArchived(), isUnread(c), isPinned(c), stateOf(c), workOf(c), sessions.some((s) => s.file === c.file), nested]);
      let entry = rows.get(c.key);
      if (!entry || entry.signature !== signature) {
        const node = renderRow(c, now, nested);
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
    while (list.children.length > nodes.length) list.lastElementChild?.remove();
    for (const key of rows.keys()) if (!live.has(key)) rows.delete(key);
    drawLinks();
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

  /** @param {EventTarget | null} target @returns {HTMLElement | null} */
  const rowAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target)?.closest?.('.sessions-item'));

  root.addEventListener('pointerdown', (event) => {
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
    if (!row || swiped) return;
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

  const SWIPE_SLOP_PX = 10;
  const ACTION_PX = 88;
  /** @type {{ row: HTMLElement, id: number, x: number, y: number, dx: number, sideways: boolean } | null} */
  let swipe = null;
  /** The row a short swipe left holds open on its Archive. @type {HTMLElement | null} */
  let opened = null;
  // Whether the press that just ended was a swipe or closed a row, so its click opens nothing.
  let swiped = false;

  /** @param {HTMLElement} row @param {number} dx */
  function slideRow(row, dx) {
    if (dx) row.dataset.swipe = dx < 0 ? 'left' : 'right';
    row.style.setProperty('--swipe', `${dx}px`);
  }

  /** @param {PointerEvent} event */
  function endSwipe(event) {
    if (swipe?.id !== event.pointerId) return;
    const { row, dx, sideways } = swipe;
    swipe = null;
    if (!sideways) return;
    swiped = true;
    row.classList.remove('is-swiping');
    const c = conversationAt(row);
    const control = /** @type {HTMLButtonElement | null} */ (row.querySelector('.sessions-archive, .sessions-restore'));
    if (event.type === 'pointerup' && c && control && dx < -row.clientWidth / 2) {
      slideRow(row, -row.clientWidth);
      void move(c, control).then(() => slideRow(row, 0));
    } else if (event.type === 'pointerup' && dx < -ACTION_PX / 2) {
      slideRow(row, -ACTION_PX);
      opened = row;
    } else {
      if (event.type === 'pointerup' && dx > ACTION_PX) mark(row, !row.classList.contains('is-unread'));
      slideRow(row, 0);
    }
  }

  if (phone) {
    onLongPress(root, '.sessions-item', (row) => openRowMenu(row, row));
    root.addEventListener('pointerdown', (event) => {
      swiped = false;
      const row = rowAt(event.target);
      if (opened?.isConnected) {
        if (opened.contains(/** @type {Element} */ (event.target).closest('.sessions-archive, .sessions-restore'))) return;
        slideRow(opened, 0);
        opened = null;
        swiped = true;
        return;
      }
      opened = null;
      if (event.pointerType !== 'touch' || !row) return;
      swipe = { row, id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, sideways: false };
    });
    root.addEventListener('pointermove', (event) => {
      if (swipe?.id !== event.pointerId) return;
      const dx = event.clientX - swipe.x;
      const dy = event.clientY - swipe.y;
      if (!swipe.sideways) {
        if (Math.abs(dy) >= SWIPE_SLOP_PX && Math.abs(dy) > Math.abs(dx)) swipe = null;
        if (!swipe || Math.abs(dx) < SWIPE_SLOP_PX) return;
        swipe.sideways = true;
        swipe.row.setPointerCapture(event.pointerId);
        swipe.row.classList.add('is-swiping');
      }
      const left = swipe.row.querySelector('.sessions-archive, .sessions-restore') !== null;
      const right = swipe.row.querySelector('.sessions-swipe-mark') !== null;
      swipe.dx = dx < 0 ? (left ? dx : 0) : right ? dx : 0;
      slideRow(swipe.row, swipe.dx);
    });
    root.addEventListener('pointerup', endSwipe);
    root.addEventListener('pointercancel', endSwipe);
  }

  workspaces.addEventListener('click', () => openPicker(workspaces, workspaceItems(), { placeholder: 'Find a workspace', search: true }));
  directories.addEventListener('click', () => openPicker(directories, directoryItems(), { placeholder: 'Find a directory', search: true }));
  filter.addEventListener('click', openFilter);
  view.addEventListener('click', openView);

  const NARROW_PX = 420;
  const widths = new ResizeObserver(([entry]) => {
    const now = entry.contentRect.width < NARROW_PX;
    if (now === narrow) return;
    narrow = now;
    drawFilters();
  });
  // The phone gives the filters a scrolling row of their own, so they never need to fold there.
  if (!phone) widths.observe(root);

  const offUnread = daemon.onUnread(scheduleDraw);
  const offPins = daemon.onPins(scheduleDraw);
  const offSessions = daemon.onSessions(scheduleDraw);
  const offActivity = daemon.onActivity(scheduleDraw);
  const offWorkspaces = daemon.onWorkspaces(scheduleDraw);
  const offOrigins = daemon.onOrigins(scheduleDraw);
  const offAgents = daemon.onAgents(scheduleDraw);
  const offStatus = daemon.onStatus((s) => {
    if (s === 'open') void load();
  });
  const offHistory = daemon.onHistory(() => void load());
  const offRecaps = daemon.onRecaps(() => cardOpen() && drawCard());

  // It lets the pointer through, so it never blocks the rows it covers: a fresh recap is asked
  const card = el('div', 'recap-card sessions-recap');
  card.popover = 'auto';
  root.append(card);
  let cardKey = /** @type {string | null} */ (null);
  let cardAnchor = /** @type {HTMLElement | null} */ (null);
  let cardFailed = /** @type {string | null} */ (null);
  let cardHeld = false;
  /** @type {boolean | null} */
  let heldAtPress = null;
  /** @type {string | null} */
  let cardPointed = null;
  let restTimer = 0;
  const cardOpen = () => card.matches(':popover-open');
  /** @param {EventTarget | null} target @returns {HTMLElement | null} */
  const recapAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target)?.closest?.('.sessions-recap-btn'));

  /** @param {Listed} c */
  const journalOf = (c) => c.file || null;

  function drawCard() {
    const c = cardKey === null ? null : (shown.get(cardKey) ?? null);
    if (!c) return closeCard();
    const state = daemon.recap(c.meta?.ompId ?? (c.id || null));
    const hint = !state?.recap && journalOf(c) ? 'Right-click it for Recap.' : null;
    drawRecap(card, { name: nameOf(c), state, now: Date.now(), failed: cardFailed, onRecap: null, hint });
  }

  /** @param {string} key @param {HTMLElement} row @param {boolean} held */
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

  /** @param {HTMLElement} row */
  function pressRecap(row) {
    const key = row.dataset.key ?? null;
    const held = heldAtPress ?? (cardHeld && cardOpen() && cardKey === key);
    heldAtPress = null;
    if (key === null || held) closeCard();
    else openCard(key, row, true);
  }

  /** @param {HTMLElement} row */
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

  const CARD_REST_MS = 250;
  /** @param {HTMLElement | null} icon */
  function pointCard(icon) {
    const row = icon && rowAt(icon);
    const key = row?.dataset.key ?? null;
    if (key === cardPointed) return;
    cardPointed = key;
    clearTimeout(restTimer);
    if (cardOpen() && !cardHeld && key !== cardKey) closeCard();
    if (key === null || !row || (cardOpen() && key === cardKey)) return;
    restTimer = window.setTimeout(() => {
      if (document.querySelector(':popover-open:not(.sessions-recap)') || document.body.classList.contains('is-dragging')) return;
      openCard(key, row, false);
    }, CARD_REST_MS);
  }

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
  root.addEventListener('focusin', (event) => {
    const target = /** @type {Element} */ (event.target);
    pointing.focused = target.matches(':focus-visible') ? keyAt(target) : null;
    drawLinks();
  });
  root.addEventListener('focusout', (event) => {
    if (root.contains(/** @type {Node | null} */ (event.relatedTarget))) return;
    pointing.focused = null;
    drawLinks();
  });

  draw();
  void load();

  return {
    destroy() {
      closeCard();
      clearTimeout(undoTimer);
      offRecaps();
      offHistory();
      offScreen();
      ctx.outline([]);
      widths.disconnect();
      ctx.headActions.replaceChildren();
      requestSeq++;
      offSessions();
      offUnread();
      offPins();
      offStatus();
      offActivity();
      offWorkspaces();
      offOrigins();
      offAgents();
      cancelAnimationFrame(frame);
      root.remove();
    },
  };
}
