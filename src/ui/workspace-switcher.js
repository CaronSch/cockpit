/**
 * The workspace tabs in the top bar: one per workspace, the one this window shows selected; a click
 * shows another, + adds one, and a right-click or the shown tab's chevron offers Rename and Delete.
 * A window dragged onto a tab moves to that workspace (`dropAt`, which app.js asks as the drag goes).
 */
import { button, el, iconButton } from './dom.js';
import { errorMessage } from './format.js';
import { chevronIcon, plusIcon } from './icons.js';
import { openContextMenu, opensContextMenu } from './context-menu.js';
import { workspaceName } from '../workspace/model.js';
/** @import { OpenedWorkspace } from '../workspace/shown.js' */
/** @import { Workspace } from '../../daemon/wire.js' */
/** @import { Tree } from '../layout/grid-model.js' */

/** How many workspaces ⌃⌥ and a digit reach. */
const NUMBERED = 9;

/** @param {{ opened: OpenedWorkspace, describe: (tree: Tree) => string }} options */
export function createWorkspaceSwitcher({ opened, describe }) {
  const root = el('div', 'ws-tabs');
  root.setAttribute('role', 'tablist');
  root.setAttribute('aria-label', 'Workspaces');
  // Deleting with windows, and failures, are said in a popover under the tab.
  const note = el('div', 'ws-note');
  note.popover = 'auto';
  root.append(note);

  /** @param {HTMLElement} anchor @param {string} text @param {...HTMLElement} actions */
  function say(anchor, text, ...actions) {
    note.replaceChildren(el('p', '', text));
    if (actions.length) {
      const row = el('div', 'ws-note-actions');
      row.append(...actions);
      note.append(row);
    }
    note.showPopover({ source: anchor });
    actions[0]?.focus();
  }

  if (!opened.ok) {
    const tab = button('ws-tab is-unsaved', 'Not saved', () => say(tab, opened.problem));
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-selected', 'true');
    root.append(tab);
    return { root, dropAt: (/** @type {number} */ _x, /** @type {number} */ _y) => /** @type {Workspace | null} */ (null), report() {} };
  }

  const { shown } = opened;
  /** The workspace being renamed. @type {string | null} */
  let renaming = null;
  /** The workspace a dragged window would drop on. @type {string | null} */
  let dropping = null;

  /** @param {Promise<unknown>} done @param {string} what */
  function attempt(done, what) {
    done.then(
      () => {},
      (err) => {
        const tab = root.querySelector('.ws-tab[aria-selected="true"]');
        if (tab instanceof HTMLElement) say(tab, `Could not ${what}: ${errorMessage(err)}`);
      },
    );
  }

  /** @param {Workspace} w @param {HTMLElement} anchor @param {{ x: number, y: number }} [at] */
  function menu(w, anchor, at) {
    const items = [{ label: 'Rename', run: () => ((renaming = w.id), draw()) }];
    if (shown.list().length > 1) items.push({ label: 'Delete', run: () => remove(w, anchor) });
    openContextMenu(anchor, items, at);
  }

  /** @param {Workspace} w @param {HTMLElement} anchor */
  function remove(w, anchor) {
    if (!w.tree) return attempt(shown.remove(w.id), `delete ${w.name}`);
    const yes = button('btn btn-danger', 'Delete', () => {
      note.hidePopover();
      attempt(shown.remove(w.id), `delete ${w.name}`);
    });
    say(anchor, `Delete ${w.name} and close its windows (${describe(w.tree)})? Agents shown in them keep running; its terminals end.`, yes, button('btn', 'Cancel', () => note.hidePopover()));
  }

  /** @param {Workspace} w */
  function renameField(w) {
    const input = el('input', 'field ws-rename');
    input.value = w.name;
    input.maxLength = 40;
    input.setAttribute('aria-label', `Rename ${w.name}`);
    let done = false;
    /** @param {boolean} save */
    const finish = (save) => {
      if (done) return;
      done = true;
      renaming = null;
      const name = workspaceName(input.value);
      if (save && name !== null && name !== w.name) attempt(shown.rename(w.id, name), `rename ${w.name}`);
      draw();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        finish(e.key === 'Enter');
      }
    });
    input.addEventListener('blur', () => finish(true));
    requestAnimationFrame(() => input.select());
    return input;
  }

  /** @param {Workspace} w @param {number} i */
  function tab(w, i) {
    if (renaming === w.id) return renameField(w);
    const current = w.id === shown.id();
    const saveError = current ? shown.saveError() : null;
    const seg = el('div', 'ws-seg');
    const item = button('ws-tab', w.name + (saveError ? ' · not saved' : ''), () => current || attempt(shown.switchTo(w.id), `show ${w.name}`));
    item.dataset.workspace = w.id;
    item.setAttribute('role', 'tab');
    item.setAttribute('aria-selected', String(current));
    item.setAttribute('aria-label', `${w.name}: ${describe(w.tree)}${saveError ? ', not saved' : ''}`);
    if (i < NUMBERED) item.setAttribute('aria-keyshortcuts', `Control+Alt+${i + 1}`);
    item.tabIndex = current ? 0 : -1;
    item.classList.toggle('is-unsaved', Boolean(saveError));
    item.classList.toggle('is-drop', w.id === dropping);
    item.addEventListener('dblclick', () => ((renaming = w.id), draw()));
    item.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      menu(w, item, { x: e.clientX, y: e.clientY });
    });
    item.addEventListener('keydown', (e) => {
      if (opensContextMenu(e)) {
        e.preventDefault();
        menu(w, item);
      }
    });
    seg.append(item);
    if (current) {
      const more = iconButton(chevronIcon(), `${w.name} actions`, () => menu(w, more));
      more.classList.add('ws-more');
      seg.append(more);
    }
    return seg;
  }

  function draw() {
    const add = iconButton(plusIcon(), 'New workspace', () => attempt(shown.create(), 'add a workspace'));
    add.classList.add('ws-add');
    root.replaceChildren(note, ...shown.list().map(tab), add);
  }

  // A tablist: the arrows move between tabs, Enter shows one.
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = /** @type {HTMLElement[]} */ ([...root.querySelectorAll('.ws-tab')]);
    const at = tabs.indexOf(/** @type {HTMLElement} */ (e.target));
    if (at < 0) return;
    e.preventDefault();
    tabs[(at + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length].focus();
  });

  shown.onChange(() => renaming === null && draw());
  draw();

  return {
    root,
    /**
     * The workspace whose tab is at `x`, `y` (a window dragged there moves to it), marked as where
     * it would go; null when there is none or it is this one.
     * @param {number} x @param {number} y @returns {Workspace | null}
     */
    dropAt(x, y) {
      const hit = /** @type {HTMLElement | null} */ (document.elementFromPoint(x, y)?.closest('.ws-tab'));
      const id = hit && hit.dataset.workspace !== shown.id() ? (hit.dataset.workspace ?? null) : null;
      if (id !== dropping) {
        dropping = id;
        for (const t of root.querySelectorAll('.ws-tab')) t.classList.toggle('is-drop', /** @type {HTMLElement} */ (t).dataset.workspace === id);
      }
      return shown.list().find((w) => w.id === id) ?? null;
    },
    /** @param {string} text */
    report(text) {
      const tab = root.querySelector('.ws-tab[aria-selected="true"]');
      if (tab instanceof HTMLElement) say(tab, text);
    },
  };
}
