/**
 * Cockpit controller: owns the layout atom and wires rendering, interaction and widgets together.
 * The layout is the workspace this window shows (workspace/shown.js).
 */
import { activateTab, addTab, applyDrop, branch, findLeaf, findSlot, insertBeside, listLeaves, moveLeaf, removeLeaf, setLeafParams } from './layout/grid-model.js';
import { computeLayout } from './layout/compute-layout.js';
import { findNeighbor, DIRECTION_KEYS } from './layout/neighbors.js';
import { createAtom } from './state/atom.js';
import { createGridRenderer } from './render/grid-renderer.js';
import { createDropIndicator } from './render/drop-indicator.js';
import { createTabStrips, panelId, tabId } from './render/tab-strip.js';
import { attachSashController } from './interaction/sash-controller.js';
import { attachFullNames } from './ui/full-name.js';
import { createDragController } from './interaction/drag-controller.js';
import { createPalette } from './ui/palette.js';
import { createWorkspaceSwitcher } from './ui/workspace-switcher.js';
import { createUpdateNotice } from './ui/update-notice.js';
import { createRiskNotice } from './ui/risk-notice.js';
import { createNotifier } from './sessions/notify.js';
import { sessionLinks } from './sessions/links.js';
import { createSettings } from './ui/settings.js';
import { createSpotlight } from './ui/spotlight.js';
import { createStats } from './ui/stats.js';
import { createConnectors } from './ui/connectors.js';
import { conversationMatch } from './sessions/running.js';
import { button, el, iconButton } from './ui/dom.js';
import { crossIcon, gripIcon, plusIcon } from './ui/icons.js';
import { errorMessage } from './ui/format.js';
import { getDaemon } from './daemon/client.js';
import { openWorkspace } from './workspace/shown.js';
import { describeWindows, stepFrom } from './workspace/model.js';
import { WIDGETS, newWidgetLeaf } from './widgets/registry.js';
/** @import { Leaf, LeafParams, Tree } from './layout/grid-model.js' */
/** @import { ScreenWindows, TabMatch, WidgetContext, WidgetInstance, WindowActivity } from './widgets/registry.js' */
/** @import { Layout, Rect } from './layout/compute-layout.js' */
/** @import { Palette } from './ui/palette.js' */
/** @import { Workspace } from '../daemon/wire.js' */
/** @import { GridApi } from './interaction/drag-controller.js' */
/** @import { TabFace } from './render/tab-strip.js' */

const LAYOUT_OPTIONS = Object.freeze({ gap: 6, minWidth: 180, minHeight: 120 });
const STACK_BREAKPOINT = 640;
const STACK_ROW_HEIGHT = 260;
/** `--color-family-1` … in tokens.css. */
const FAMILY_COLOURS = 6;

/** @param {string} name */
function familyHash(name) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + /** @type {number} */ (char.codePointAt(0))) >>> 0;
  return hash;
}

/** @template {Element} [T=HTMLElement] @param {ParentNode} root @param {string} selector @returns {T} */
function query(root, selector) {
  const node = /** @type {T | null} */ (root.querySelector(selector));
  if (!node) throw new Error(`[app] missing required element ${selector}`);
  return node;
}

/** The windows on show, not stacked behind another. @param {Layout} layout */
const shownRects = (layout) => new Map([...layout.leaves].filter(([id]) => !layout.hidden.has(id)));

/** @param {Map<string, Rect>} leaves @returns {[string, Rect] | null} */
const largestLeaf = (leaves) =>
  [...leaves].reduce(
    (/** @type {[string, Rect] | null} */ best, entry) =>
      !best || entry[1].w * entry[1].h > best[1].w * best[1].h ? entry : best,
    null,
  );

/** Narrow screens: every window, stacked tabs too, in a scrolling column; the saved tree is untouched. @param {Tree} tree @returns {Tree} */
function stackProjection(tree) {
  const leaves = listLeaves(tree);
  return leaves.length > 1 ? branch('col', leaves) : (leaves[0] ?? null);
}

/** @param {string} widget */
const titleOf = (widget) => WIDGETS[widget]?.title ?? widget;

/** @param {ParentNode} root */
export async function createApp(root) {
  const gridEl = query(root, '#grid');
  const deckEl = query(root, '.deck');
  const emptyEl = query(root, '.grid-empty');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const daemon = getDaemon();
  const opened = await openWorkspace({ daemon });
  const layoutAtom = createAtom(opened.ok ? opened.shown.tree() : null);

  /** When each window was last pressed or focused, in order of use (ctx.screen). @type {Map<string, number>} */
  const usedAt = new Map();
  let uses = 0;
  /** The window under the pointer, and the one holding focus. @type {{ hovered: string | null, focused: string | null }} */
  const pointer = { hovered: null, focused: null };
  /** @returns {ScreenWindows} */
  function screenWindows() {
    const windows = listLeaves(layoutAtom.get());
    /** @type {Record<string, string>} */
    const used = {};
    for (const w of windows) {
      const best = used[w.widget];
      if (best === undefined || (usedAt.get(w.id) ?? 0) > (usedAt.get(best) ?? 0)) used[w.widget] = w.id;
    }
    return { windows, used, pointed: pointer.hovered ?? pointer.focused };
  }
  const screenAtom = createAtom(screenWindows());
  function refreshScreen() {
    const next = screenWindows();
    const now = screenAtom.get();
    const same =
      next.pointed === now.pointed &&
      JSON.stringify(next.used) === JSON.stringify(now.used) &&
      next.windows.length === now.windows.length &&
      next.windows.every((w, i) => w === now.windows[i]);
    if (!same) screenAtom.set(next);
  }
  layoutAtom.subscribe(refreshScreen);
  const indicator = createDropIndicator(gridEl);

  let bounds = { x: 0, y: 0, w: 0, h: 0 };
  let layout = computeLayout(null, bounds, LAYOUT_OPTIONS);
  let frame = 0;
  let pendingAnimate = false;
  /** @type {Palette | null} */
  let palette = null;

  /** @param {Leaf} leaf */
  function mountWidget(leaf) {
    const def = WIDGETS[leaf.widget];
    const title = def?.title ?? `Unknown window (${leaf.widget})`;
    const frameEl = el('article', 'widget');
    frameEl.dataset.id = leaf.id;
    frameEl.dataset.widget = leaf.widget;
    frameEl.setAttribute('aria-labelledby', `title-${leaf.id}`);

    const head = el('header', 'widget-head');
    const grip = button('widget-grip');
    grip.append(gripIcon());
    grip.setAttribute('aria-label', `Move ${title}: drag, or Alt+Shift+Arrow keys`);
    const glyph = el('span', 'widget-glyph', def?.glyph ?? '?');
    glyph.setAttribute('aria-hidden', 'true');
    const heading = el('h2', 'widget-title');
    heading.id = `title-${leaf.id}`;
    const type = el('span', 'widget-type', title);
    // A crumb (the project) takes the type's place: "cockpit / Locate API keys".
    const crumb = el('span', 'widget-crumb');
    const sep = el('span', 'widget-crumb-sep', '/');
    sep.setAttribute('aria-hidden', 'true');
    const label = el('span', 'widget-label');
    crumb.hidden = sep.hidden = label.hidden = true;
    heading.append(type, ' ', crumb, sep, ' ', label);
    // Only with a label, so the head never ends in "cockpit /".
    const drawCrumb = () => {
      const both = Boolean(crumb.textContent && label.textContent);
      crumb.hidden = sep.hidden = !both;
      type.hidden = both;
    };
    const tabs = el('div', 'widget-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Windows here');
    /** @type {HTMLElement[]} */
    const plus = [];
    if (def?.newTab) {
      const add = iconButton(plusIcon(), `New ${title} here`);
      add.classList.add('widget-plus');
      plus.push(add);
    }
    const actions = el('div', 'widget-actions');
    const close = iconButton(crossIcon(), `Close ${title}`);
    close.classList.add('widget-close');
    head.append(grip, glyph, heading, tabs, ...plus, actions, close);

    const body = el('div', 'widget-body');
    body.id = panelId(leaf.id);
    frameEl.append(head, body);
    /** @type {TabFace} */
    const face = { glyph: def?.glyph ?? '?', name: title, unread: false, activity: null };
    faces.set(leaf.id, face);

    /** @type {WidgetContext} */
    const ctx = {
      // Read through the atom, not the mount-time leaf: params change after mount.
      get params() {
        return findLeaf(layoutAtom.get(), leaf.id)?.params ?? {};
      },
      setParams: (/** @type {LeafParams} */ patch) => api.commitTree(setLeafParams(layoutAtom.get(), leaf.id, patch)),
      addWidget: (/** @type {string} */ type, /** @type {LeafParams} */ params) => addWidget(type, params),
      openTab(/** @type {string} */ type, /** @type {LeafParams} */ params) {
        const tree = layoutAtom.get();
        const opened = newWidgetLeaf(type, params);
        const slot = findSlot(tree, leaf.id);
        const index = slot?.kind === 'stack' ? slot.tabs.findIndex((tab) => tab.id === leaf.id) + 1 : undefined;
        api.commitTree(slot ? addTab(tree, leaf.id, opened, index) : opened, { animate: true });
      },
      showWidget: (/** @type {string} */ type, /** @type {LeafParams} */ params) => showWidget(type, params),
      showInTab: (/** @type {string} */ type, /** @type {LeafParams} */ params, /** @type {TabMatch} */ match) => showInTab(type, params, match),
      dragWidget(/** @type {string} */ type, /** @type {LeafParams} */ params, /** @type {PointerEvent} */ event, options = {}) {
        drag.start({ kind: 'new', leaf: newWidgetLeaf(type, params), into: options.into }, event, {
          label: options.label ?? WIDGETS[type]?.title ?? type,
          onEnd: options.onEnd,
        });
      },
      setUnread(/** @type {boolean} */ unread) {
        if (face.unread === unread) return;
        face.unread = unread;
        frameEl.classList.toggle('is-unread', unread);
        redrawTabs();
      },
      setActivity(/** @type {WindowActivity} */ activity) {
        if (face.activity === activity) return;
        face.activity = activity;
        if (activity) glyph.dataset.activity = activity;
        else delete glyph.dataset.activity;
        redrawTabs();
      },
      setLabel(/** @type {string | null} */ text) {
        if (label.textContent === (text ?? '')) return;
        label.textContent = text ?? '';
        label.hidden = !text;
        face.name = text || title;
        drawCrumb();
        redrawTabs();
      },
      setCrumb(/** @type {string | null} */ text) {
        if (crumb.textContent === (text ?? '')) return;
        crumb.textContent = text ?? '';
        drawCrumb();
      },
      headActions: actions,
      screen: screenAtom,
      outline(/** @type {readonly string[]} */ ids) {
        outlines.set(leaf.id, ids);
        drawOutlines();
      },
      setFamily(/** @type {string | null} */ family) {
        if ((families.get(leaf.id) ?? null) === family) return;
        if (family) families.set(leaf.id, family);
        else families.delete(leaf.id);
        drawFamilies();
      },
      get workspace() {
        return opened.ok ? opened.shown.id() : null;
      },
      get shown() {
        return !layout.hidden.has(leaf.id);
      },
    };

    /** @type {WidgetInstance} */
    let instance = { destroy() {} };
    if (!def) {
      body.append(el('p', 'widget-empty', 'This kind of window is not installed.'));
    } else {
      try {
        instance = def.mount(body, ctx) ?? instance;
      } catch (err) {
        console.error(`[app] widget "${leaf.widget}" failed to mount`, err);
        body.replaceChildren(el('p', 'widget-empty widget-error', 'This window failed to load.'));
      }
    }
    let params = leaf.params;
    const offParams = layoutAtom.subscribe((tree) => {
      const next = findLeaf(tree, leaf.id)?.params;
      if (next === params) return;
      params = next;
      instance.paramsChanged?.();
    });
    closers.set(leaf.id, () => instance.closed?.());
    return {
      el: frameEl,
      shownChanged: () => instance.shownChanged?.(),
      destroy() {
        offParams();
        instance.destroy?.();
        closers.delete(leaf.id);
        faces.delete(leaf.id);
        outlines.delete(leaf.id);
        drawOutlines();
        families.delete(leaf.id);
        drawFamilies();
      },
    };
  }

  /** Each window's `closed`, by id. @type {Map<string, () => void>} */
  const closers = new Map();

  /** @type {Map<string, TabFace>} */
  const faces = new Map();

  /** `ctx.outline` calls, by the asking window's id. @type {Map<string, readonly string[]>} */
  const outlines = new Map();
  function drawOutlines() {
    const ids = new Set([...outlines.values()].flat());
    for (const [id, frameEl] of renderer.frameElements()) frameEl.classList.toggle('is-outlined', ids.has(id));
    for (const [id, tab] of strips.tabs()) tab.classList.toggle('is-outlined', ids.has(id));
  }

  /** `ctx.setFamily`, by window id. @type {Map<string, string>} */
  const families = new Map();
  /** One colour per family shown in two or more windows; two families on screen never share one. */
  function drawFamilies() {
    /** @type {Map<string, number>} */
    const count = new Map();
    for (const family of families.values()) count.set(family, (count.get(family) ?? 0) + 1);
    /** @type {Map<string, number>} */
    const colourOf = new Map();
    for (const family of [...count.keys()].filter((f) => /** @type {number} */ (count.get(f)) > 1).sort()) {
      let colour = familyHash(family) % FAMILY_COLOURS;
      for (let tries = 0; tries < FAMILY_COLOURS && [...colourOf.values()].includes(colour); tries++) colour = (colour + 1) % FAMILY_COLOURS;
      colourOf.set(family, colour);
    }
    for (const [id, frameEl] of renderer.frameElements()) {
      const colour = colourOf.get(families.get(id) ?? '');
      const family = colour === undefined ? undefined : String(colour + 1);
      if (frameEl.dataset.family === family) continue;
      if (family === undefined) delete frameEl.dataset.family;
      else frameEl.dataset.family = family;
    }
  }

  const renderer = createGridRenderer(gridEl, { mountWidget, prefersReducedMotion: () => reducedMotion.matches });
  const strips = createTabStrips({
    frameElement: (id) => renderer.frameElement(id),
    frameElements: () => renderer.frameElements(),
    describe: (id) => faces.get(id) ?? { glyph: '?', name: id, unread: false, activity: null },
  });
  /** The tree on screen (the narrow column's, when narrow). @type {Tree} */
  let shownTree = null;
  /** A tab the keyboard moved to, focused once the strips are drawn. @type {string | null} */
  let focusTab = null;
  function drawTabs() {
    strips.draw(shownTree);
    drawOutlines();
  }

  function focusDrawnTab() {
    if (!focusTab) return;
    (document.getElementById(tabId(focusTab)) ?? renderer.frameElement(focusTab)?.querySelector('.widget-grip'))?.focus();
    focusTab = null;
  }
  let tabsFrame = 0;
  function redrawTabs() {
    tabsFrame ||= requestAnimationFrame(() => {
      tabsFrame = 0;
      drawTabs();
    });
  }

  const isStacked = () => bounds.w > 0 && bounds.w < STACK_BREAKPOINT;

  /** @param {Tree} tree @param {boolean} animate */
  function draw(tree, animate) {
    const stacked = isStacked();
    const shown = stacked ? stackProjection(tree) : tree;
    const count = listLeaves(shown).length;
    const frameBounds = stacked
      ? { ...bounds, h: Math.max(bounds.h, count * STACK_ROW_HEIGHT + LAYOUT_OPTIONS.gap * (count - 1)) }
      : bounds;
    const height = stacked ? `${frameBounds.h}px` : '';
    if (gridEl.style.height !== height) gridEl.style.height = height;
    gridEl.classList.toggle('is-stacked', stacked);

    layout = computeLayout(shown, frameBounds, LAYOUT_OPTIONS);
    renderer.render(shown, layout, { animate });
    shownTree = shown;
    drawTabs();
    focusDrawnTab();
    drawFamilies(); // a window colours its bar as it mounts, before the renderer lists its frame
    emptyEl.hidden = Boolean(tree);
  }

  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const animate = pendingAnimate;
      pendingAnimate = false;
      draw(layoutAtom.get(), animate);
    });
  }

  /** @type {GridApi} */
  const api = {
    gridEl,
    indicator,
    layoutOptions: LAYOUT_OPTIONS,
    getTree: () => layoutAtom.get(),
    getLayout: () => layout,
    getBounds: () => bounds,
    isStacked,
    frameElement: (/** @type {string} */ id) => renderer.frameElement(id),
    previewTree: (/** @type {Tree} */ tree) => draw(tree, false),
    /** @param {Tree} tree @param {{ animate?: boolean }} [options] */
    commitTree(tree, { animate = false } = {}) {
      pendingAnimate = pendingAnimate || animate;
      layoutAtom.set(tree);
      schedule();
    },
    onDragStateChange: (/** @type {boolean} */ dragging) => palette?.setDragging(dragging),
  };

  if (opened.ok) layoutAtom.subscribe((/** @type {Tree} */ tree) => opened.shown.update(tree));

  const SLIDE_EASING = 'cubic-bezier(0.2, 0, 0, 1)';
  /** Shows another workspace, sliding in from its side (`step`), as macOS desktops do. @param {Tree} tree @param {number} step */
  function slideTo(tree, step) {
    cancelAnimationFrame(frame);
    frame = 0;
    pendingAnimate = false;
    layoutAtom.set(tree);
    draw(tree, false);
    if (reducedMotion.matches || step === 0) return;
    gridEl.animate([{ transform: `translateX(${Math.sign(step) * 48}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 200, easing: SLIDE_EASING });
  }
  /** No workspace that way: the grid gives a little, and comes back. @param {number} step */
  function nudge(step) {
    if (reducedMotion.matches) return;
    gridEl.animate([{ transform: 'none' }, { transform: `translateX(${step < 0 ? 14 : -14}px)` }, { transform: 'none' }], { duration: 220, easing: SLIDE_EASING });
  }
  if (opened.ok) {
    opened.shown.onTree((tree, change) => (change.how === 'switch' ? slideTo(tree, change.step) : api.commitTree(tree, { animate: true })));
    // ⌃⌥←/→ step through workspaces, ⌃⌥1–9 pick one; captured, so they work from a terminal too.
    window.addEventListener(
      'keydown',
      (event) => {
        if (!event.ctrlKey || !event.altKey || event.metaKey || event.shiftKey || document.body.classList.contains('is-dragging')) return;
        const { shown } = opened;
        const ids = shown.list().map((w) => w.id);
        /** @type {string | null} */
        let target;
        let step = 0;
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          step = event.key === 'ArrowLeft' ? -1 : 1;
          target = stepFrom(ids, shown.id(), step);
        } else if (/^Digit[1-9]$/.test(event.code)) {
          target = ids[Number(event.code.slice(5)) - 1] ?? null;
        } else return;
        event.preventDefault();
        event.stopPropagation();
        if (target) void shown.switchTo(target);
        else if (step !== 0 && !event.repeat) nudge(step);
      },
      { capture: true },
    );
  }

  new ResizeObserver(([entry]) => {
    bounds = { x: 0, y: 0, w: Math.floor(entry.contentRect.width), h: Math.floor(entry.contentRect.height) };
    draw(layoutAtom.get(), false);
  }).observe(deckEl);

  /** @param {string} type @param {LeafParams} [params] */
  function addWidget(type, params) {
    const leaf = newWidgetLeaf(type, params);
    const tree = layoutAtom.get();
    const target = largestLeaf(shownRects(layout));
    const next =
      tree && target ? insertBeside(tree, target[0], target[1].w >= target[1].h ? 'right' : 'down', leaf) : leaf;
    api.commitTree(next, { animate: true });
  }

  /** @param {string} type @param {LeafParams} params */
  function showWidget(type, params) {
    const target = screenAtom.get().used[type];
    if (!target) return addWidget(type, params);
    api.commitTree(activateTab(setLeafParams(layoutAtom.get(), target, params), target));
  }

  /** @param {string} type @param {LeafParams} params @param {TabMatch} match */
  function showInTab(type, params, match) {
    const { windows, used } = screenAtom.get();
    const open = windows.find((w) => w.widget === type && match.same(w.params ?? {}));
    if (open) return void showTab(open.id);
    const target = used[type];
    const tree = layoutAtom.get();
    const last = target && tree ? findLeaf(tree, target) : null;
    if (!tree || !last) return addWidget(type, params);
    if (match.blank(last.params ?? {})) return showWidget(type, params);
    const opened = newWidgetLeaf(type, params);
    usedAt.set(opened.id, ++uses);
    api.commitTree(addTab(tree, last.id, opened), { animate: true });
  }

  /** Shows a stack's tab; false when it was shown already. @param {string} id */
  function showTab(id) {
    usedAt.set(id, ++uses);
    const tree = layoutAtom.get();
    const next = activateTab(tree, id);
    if (next === tree) {
      refreshScreen();
      return false;
    }
    api.commitTree(next);
    return true;
  }

  /** @param {string} id */
  function closeWindow(id) {
    closers.get(id)?.();
    api.commitTree(removeLeaf(layoutAtom.get(), id), { animate: true });
  }

  /** After a keyboard close, focus the window the remaining stack shows. @param {string} id */
  function closeFocusedWindow(id) {
    const before = findSlot(layoutAtom.get(), id);
    const survivor = before?.kind === 'stack' ? before.tabs.find((tab) => tab.id !== id) : undefined;
    closeWindow(id);
    if (!survivor) return;
    const after = findSlot(layoutAtom.get(), survivor.id);
    focusTab = after?.kind === 'stack' ? after.active : survivor.id;
  }

  /** @param {string} id */
  function newTabBeside(id) {
    const tree = layoutAtom.get();
    const leaf = tree && findLeaf(tree, id);
    const make = leaf && WIDGETS[leaf.widget]?.newTab;
    if (!leaf || !make) return;
    api.commitTree(addTab(tree, id, newWidgetLeaf(leaf.widget, make(leaf.params ?? {}))), { animate: true });
  }

  /** @param {Event} event */
  const windowAt = (event) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (event.target).closest?.('.widget'))?.dataset.id ?? null;
  for (const type of ['pointerdown', 'focusin']) {
    gridEl.addEventListener(
      type,
      (event) => {
        const id = windowAt(event);
        if (!id) return;
        usedAt.set(id, ++uses);
        if (type === 'focusin') pointer.focused = id;
        refreshScreen();
      },
      { capture: true },
    );
  }
  gridEl.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.widget')) return; // focusin follows
    pointer.focused = null;
    refreshScreen();
  });
  gridEl.addEventListener('pointerover', (event) => {
    const id = windowAt(event);
    if (id === pointer.hovered) return;
    pointer.hovered = id;
    refreshScreen();
  });
  gridEl.addEventListener('pointerleave', () => {
    pointer.hovered = null;
    refreshScreen();
  });

  attachSashController(api);
  attachFullNames(gridEl);
  const drag = createDragController(api);

  /** @param {EventTarget | null} target */
  const tabAt = (target) => /** @type {HTMLElement | null} */ (/** @type {Element} */ (target).closest?.('.widget-tab'));

  // A window's head drags it; a tab drags its window, shown as it is pressed.
  gridEl.addEventListener('pointerdown', (event) => {
    const target = /** @type {Element} */ (event.target);
    const head = target.closest('.widget-head');
    if (!head || isStacked() || target.closest('.widget-close, .widget-plus, .widget-actions, .widget-tab-close')) return;
    const tab = tabAt(target);
    if (tab && event.button === 1) event.preventDefault(); // a middle click closes it, never scrolls
    if (event.button !== 0) return;
    const frameEl = /** @type {HTMLElement} */ (head.closest('.widget'));
    const id = /** @type {string} */ (tab?.dataset.id ?? frameEl.dataset.id);
    if (tab) showTab(id);
    drag.start({ kind: 'move', id }, event, { label: faces.get(id)?.name ?? '' });
  });

  gridEl.addEventListener('click', (event) => {
    const target = /** @type {Element} */ (event.target);
    const tab = tabAt(target);
    if (tab && target.closest('.widget-tab-close')) return closeWindow(/** @type {string} */ (tab.dataset.id));
    if (tab) return showTab(/** @type {string} */ (tab.dataset.id));
    const close = target.closest('.widget-close');
    if (close) return closeWindow(/** @type {string} */ (/** @type {HTMLElement} */ (close.closest('.widget')).dataset.id));
    const add = target.closest('.widget-plus');
    if (add) newTabBeside(/** @type {string} */ (/** @type {HTMLElement} */ (add.closest('.widget')).dataset.id));
  });

  gridEl.addEventListener('auxclick', (event) => {
    const tab = tabAt(event.target);
    if (tab && event.button === 1) closeWindow(/** @type {string} */ (tab.dataset.id));
  });

  // A strip's tabs, as a tablist: arrows, Home and End move, Delete closes.
  gridEl.addEventListener('keydown', (event) => {
    const tab = tabAt(event.target);
    if (!tab || event.altKey || event.ctrlKey || event.metaKey) return;
    const tabs = /** @type {HTMLElement[]} */ ([.../** @type {HTMLElement} */ (tab.parentElement).children]);
    const at = tabs.indexOf(tab);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      focusTab = /** @type {string} */ (tabs[(to + tabs.length) % tabs.length].dataset.id);
      if (!showTab(focusTab)) focusDrawnTab(); // already shown: no layout redraw
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      closeFocusedWindow(/** @type {string} */ (tab.dataset.id));
    }
  });

  gridEl.addEventListener('keydown', (event) => {
    const grip = /** @type {Element} */ (event.target).closest?.('.widget-grip');
    if (!grip) return;
    const id = /** @type {string} */ (/** @type {HTMLElement} */ (grip.closest('.widget')).dataset.id);
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      closeFocusedWindow(id);
      return;
    }
    const tree = layoutAtom.get();
    const dir = DIRECTION_KEYS[event.key];
    if (!dir || !event.altKey || !event.shiftKey) return;
    event.preventDefault();
    const neighbor = findNeighbor(shownRects(layout), id, dir);
    const next = neighbor
      ? moveLeaf(tree, id, neighbor, dir)
      : applyDrop(tree, { source: { kind: 'move', id }, target: { kind: 'edge' }, dir });
    api.commitTree(next, { animate: true });
  });

  palette = createPalette({
    panel: query(root, '#palette'),
    toggle: query(root, '#palette-toggle'),
    widgets: WIDGETS,
    drag,
    onAdd: addWidget,
  });

  const switcher = createWorkspaceSwitcher({ opened, describe: (tree) => describeWindows(tree, titleOf) });
  query(root, '.topbar-start').append(switcher.root);
  if (opened.ok) {
    const { shown } = opened;
    /** The workspace a drag would drop on now. @type {Workspace | null} */
    let dropTo = null;
    // A window dragged onto a workspace's tab moves there (a new one opens there).
    api.outside = {
      at(source, x, y) {
        dropTo = switcher.dropAt(x, y);
        return dropTo && `${source.kind === 'move' ? 'Move to' : 'Open in'} ${dropTo.name}`;
      },
      drop(source) {
        const to = dropTo;
        const leaf = source.kind === 'move' ? findLeaf(layoutAtom.get(), source.id) : source.leaf;
        if (!to || !leaf) return;
        shown.moveWindow(leaf, to.id).then(
          // Gone from here without being closed: its widget ends nothing (a terminal's shell runs on there).
          () => source.kind === 'move' && api.commitTree(removeLeaf(layoutAtom.get(), leaf.id), { animate: true }),
          (err) => switcher.report(`Could not move it to ${to.name}: ${errorMessage(err)}`),
        );
      },
      end() {
        dropTo = null;
        switcher.dropAt(-1, -1);
      },
    };
  }
  /** Shows a conversation in an agent window, as Spotlight and the Telegram setup do. @param {LeafParams} params */
  const showFound = (params) => showInTab('omp', params, conversationMatch(params));
  // Desktop notifications follow every awake session; a window stacked behind another shows its
  // conversation to nobody.
  const notifier = createNotifier({
    daemon,
    shown: () => {
      const screen = screenAtom.get();
      return new Set(sessionLinks({ ...screen, windows: screen.windows.filter((w) => !layout.hidden.has(w.id)) }).windows.keys());
    },
    show: (params) => showWidget('omp', params),
  });
  const openBackup = WIDGETS.backup ? () => showWidget('backup', {}) : null;
  // A new agent window for the memory import, never a blank one that may show another directory's form.
  const openAgent = (/** @type {LeafParams} */ params) => showInTab('omp', params, { same: () => false, blank: () => false });
  query(root, '#palette-toggle').before(
    createUpdateNotice({ daemon }).root,
    createRiskNotice({ daemon, open: (path, line) => showWidget('file', { path, line }) }).root,
    createSpotlight({ daemon, show: showFound, notifications: () => notifier.active() }).root,
    createStats({ daemon, widgets: WIDGETS }).root,
    createConnectors({ daemon }).root,
    createSettings({ daemon, notifier, openBackup, show: showFound, openAgent }).root,
  );

  // Until this machine has what agents need (daemon/settings.js `setupDone`), an empty screen
  // opens Setup: decided once, as the page first hears the daemon's settings.
  let setupOffered = false;
  function offerSetup() {
    const atDaemon = daemon.settings();
    if (setupOffered || !atDaemon || !opened.ok) return;
    setupOffered = true;
    if (!atDaemon.setupDone && !layoutAtom.get()) addWidget('setup');
  }
  daemon.onSettings(offerSetup);
  offerSetup();

  schedule();
  return { api };
}
