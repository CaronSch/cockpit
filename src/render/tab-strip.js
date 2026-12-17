/** Tab strips of stacked windows. */
import { listStacks } from '../layout/grid-model.js';
import { button, el } from '../ui/dom.js';
import { crossIcon } from '../ui/icons.js';
/** @import { Stack, Tree } from '../layout/grid-model.js' */
/** @import { WindowActivity } from '../widgets/registry.js' */
/** @typedef {{ glyph: string, name: string, unread: boolean, activity: WindowActivity }} TabFace */

/** @param {string} id */
export const tabId = (id) => `tab-${id}`;
/** @param {string} id */
export const panelId = (id) => `panel-${id}`;

/** @param {Element} node @param {string} name @param {string | null} value */
function writeAttr(node, name, value) {
  if (node.getAttribute(name) === value) return;
  if (value === null) node.removeAttribute(name);
  else node.setAttribute(name, value);
}

/**
 * @param {{
 *   frameElement: (id: string) => HTMLElement | null,
 *   frameElements: () => Iterable<[string, HTMLElement]>,
 *   describe: (id: string) => TabFace,
 * }} options
 */
export function createTabStrips({ frameElement, frameElements, describe }) {
  /** @type {Map<string, HTMLElement>} */
  const tabs = new Map();

  /** @param {string} id */
  function createTab(id) {
    const tab = button('widget-tab');
    tab.id = tabId(id);
    tab.dataset.id = id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panelId(id));
    const glyph = el('span', 'widget-tab-glyph');
    const dot = el('span', 'widget-tab-dot');
    const close = el('span', 'widget-tab-close');
    close.append(crossIcon());
    for (const part of [glyph, dot, close]) part.setAttribute('aria-hidden', 'true');
    tab.append(glyph, el('span', 'widget-tab-name'), dot, close);
    return tab;
  }

  /** @param {HTMLElement} tab @param {string} id @param {boolean} active */
  function paint(tab, id, active) {
    const face = describe(id);
    const [glyph, name] = /** @type {HTMLElement[]} */ ([...tab.children]);
    if (glyph.textContent !== face.glyph) glyph.textContent = face.glyph;
    if (name.textContent !== face.name) name.textContent = face.name;
    if (tab.dataset.unread !== String(face.unread)) tab.dataset.unread = String(face.unread);
    writeAttr(tab, 'data-activity', face.activity);
    writeAttr(tab, 'aria-selected', String(active));
    if (tab.tabIndex !== (active ? 0 : -1)) tab.tabIndex = active ? 0 : -1;
  }

  /** @param {HTMLElement} strip @param {Stack} stack */
  function sync(strip, stack) {
    const old = new Map([...strip.children].map((tab) => [/** @type {HTMLElement} */ (tab).dataset.id, /** @type {HTMLElement} */ (tab)]));
    stack.tabs.forEach(({ id }, i) => {
      const tab = old.get(id) ?? createTab(id);
      old.delete(id);
      tabs.set(id, tab);
      paint(tab, id, id === stack.active);
      const here = strip.children[i] ?? null;
      if (here !== tab) strip.insertBefore(tab, here);
    });
    for (const tab of old.values()) tab.remove();
  }

  /** @param {Tree} tree */
  function draw(tree) {
    /** @type {Map<string, Stack>} */
    const stackOf = new Map();
    /** @type {Map<HTMLElement, Stack>} */
    const strips = new Map();
    for (const stack of listStacks(tree)) {
      for (const { id } of stack.tabs) stackOf.set(id, stack);
      const strip = frameElement(stack.active)?.querySelector('.widget-tabs');
      if (strip instanceof HTMLElement) strips.set(strip, stack);
    }
    for (const [id, frame] of frameElements()) {
      const strip = /** @type {HTMLElement} */ (frame.querySelector('.widget-tabs'));
      const tabbed = strips.has(strip);
      frame.classList.toggle('is-tabbed', tabbed);
      if (!tabbed && strip.firstChild) strip.replaceChildren();
      const body = frame.querySelector('.widget-body');
      if (!body) continue;
      const stacked = stackOf.has(id);
      writeAttr(body, 'role', stacked ? 'tabpanel' : null);
      writeAttr(body, 'aria-labelledby', stacked ? tabId(id) : null);
    }
    tabs.clear();
    strips.forEach((stack, strip) => sync(strip, stack));
  }

  return {
    draw,
    /** @returns {ReadonlyMap<string, HTMLElement>} */
    tabs: () => tabs,
  };
}
