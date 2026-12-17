/**
 * Workspaces: named layouts, each a tree of windows, which a browser window shows one at a time
 * and switches between, kept by the daemon so a layout outlives a browser profile and an address change.
 */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { loadStateFile } from './state-file.js';
// Shared with the browser, so both agree on what a valid id, name and layout are.
import { WORKSPACE_ID, newWorkspaceId, nextWorkspaceName, workspaceName } from '../src/workspace/model.js';
import { applyDrop, findLeaf, isValidTree, listLeaves, removeLeaf } from '../src/layout/grid-model.js';
/** @import { Workspace } from './wire.js' */
/** @import { Leaf, Tree } from '../src/layout/grid-model.js' */

const VERSION = 2;
/** Widgets there are no more, whose windows held nothing. */
const RETIRED_WIDGETS = new Set(['pane']);

/** @param {Tree} tree */
const withoutRetired = (tree) =>
  listLeaves(tree)
    .filter((leaf) => RETIRED_WIDGETS.has(leaf.widget))
    .reduce((rest, leaf) => removeLeaf(rest, leaf.id), tree);

/** @param {any} w @returns {boolean} */
const isWorkspace = (w) =>
  WORKSPACE_ID.test(w?.id) && workspaceName(w.name) === w.name && Number.isInteger(w.rev) && w.rev >= 0 && isValidTree(w.tree);

/** @param {any} data @returns {Workspace[] | null} */
function readFile(data) {
  if (data?.version !== VERSION || !Array.isArray(data.workspaces) || data.workspaces.length === 0 || !data.workspaces.every(isWorkspace)) return null;
  if (new Set(data.workspaces.map((/** @type {Workspace} */ w) => w.id)).size !== data.workspaces.length) return null;
  return data.workspaces.map((/** @type {Workspace} */ w) => ({ id: w.id, name: w.name, rev: w.rev, tree: withoutRetired(w.tree) }));
}

/** @param {string} name @returns {Workspace} */
const emptyWorkspace = (name) => ({ id: newWorkspaceId(), name, rev: 0, tree: null });

/**
 * Legacy per-browser-window screens, `main`'s first, each as a workspace of its own.
 * @param {string} dir @returns {Promise<Workspace[]>}
 */
async function legacyScreens(dir) {
  const files = (await readdir(dir).catch(() => /** @type {string[]} */ ([]))).filter((f) => f.endsWith('.json')).sort((a, b) => Number(b === 'main.json') - Number(a === 'main.json') || a.localeCompare(b));
  /** @type {Workspace[]} */
  const found = [];
  for (const file of files) {
    /** @type {any} */
    let data;
    try {
      data = JSON.parse(await Bun.file(join(dir, file)).text());
    } catch {}
    if (data?.version !== 1 || !Array.isArray(data.screens)) continue;
    for (const screen of data.screens) {
      const tree = isValidTree(screen?.tree) ? withoutRetired(screen.tree) : null;
      if (tree) found.push({ ...emptyWorkspace(nextWorkspaceName(found.map((w) => w.name))), tree });
    }
  }
  return found;
}

/**
 * Loads the workspaces kept in `file`, from the screens in `legacyDir` the first time.
 * @param {{ file: string, legacyDir: string }} options
 */
export async function loadWorkspaces({ file, legacyDir }) {
  const fresh = !(await Bun.file(file).exists());
  const migrated = fresh ? await legacyScreens(legacyDir) : [];
  const store = await loadStateFile({
    file,
    what: 'a workspaces file',
    initial: /** @type {readonly Workspace[]} */ (migrated.length > 0 ? migrated : [emptyWorkspace(nextWorkspaceName([]))]),
    read: readFile,
    write: (workspaces) => ({ version: VERSION, workspaces }),
  });
  if (fresh) await store.set([...store.get()]); // written at once, so the migration runs once

  /** @param {string} id */
  const indexOf = (id) => {
    if (!WORKSPACE_ID.test(id)) throw new RangeError(`not a workspace id: ${id}`);
    return store.get().findIndex((w) => w.id === id);
  };
  /** @param {number} at @param {Workspace} next */
  const replace = (at, next) => store.set(store.get().map((w, i) => (i === at ? next : w)));

  return {
    all: store.get,
    /** @param {string | null} name @returns {Workspace} */
    create(name) {
      const all = store.get();
      const made = emptyWorkspace(name ?? nextWorkspaceName(all.map((w) => w.name)));
      void store.set([...all, made]);
      return made;
    },
    /** @param {string} id @param {string} name @returns {boolean} false: no such workspace */
    rename(id, name) {
      const at = indexOf(id);
      if (at < 0) return false;
      void replace(at, { ...store.get()[at], name });
      return true;
    },
    /**
     * Stores the layout made from rev `base`; refused with the current workspace if another window saved first.
     * @param {string} id @param {Tree} tree @param {number} base
     * @returns {{ ok: true, rev: number } | { ok: false, current: Workspace | null }}
     */
    save(id, tree, base) {
      if (!isValidTree(tree)) throw new RangeError('not a layout tree');
      const at = indexOf(id);
      const current = store.get()[at] ?? null;
      if (!current || current.rev !== base) return { ok: false, current };
      const rev = base + 1;
      void replace(at, { ...current, rev, tree });
      return { ok: true, rev };
    },
    /**
     * Adds a window dragged from another workspace along the right edge.
     * @param {string} id @param {Leaf} leaf
     * @returns {'moved' | 'missing' | 'there'} `there`: a window with its id is there already
     */
    addWindow(id, leaf) {
      const at = indexOf(id);
      const current = store.get()[at];
      if (!current) return 'missing';
      if (findLeaf(current.tree, leaf.id)) return 'there';
      const tree = applyDrop(current.tree, { source: { kind: 'new', leaf }, target: { kind: 'edge' }, dir: 'right' });
      void replace(at, { ...current, rev: current.rev + 1, tree });
      return 'moved';
    },
    /**
     * Deletes a workspace; the last one is never deleted.
     * @param {string} id @returns {Workspace | 'missing' | 'last'} what was deleted
     */
    remove(id) {
      const at = indexOf(id);
      const all = store.get();
      if (at < 0) return 'missing';
      if (all.length === 1) return 'last';
      void store.set(all.filter((_, i) => i !== at));
      return all[at];
    },
    subscribe: store.subscribe,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadWorkspaces>>} Workspaces */
