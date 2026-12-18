/** The model and effort popover of an agent window: a rail of providers, a searchable model list with favourites, and the effort levels. */
import { el, button, svg } from './dom.js';
import { searchIcon } from './icons.js';
import { readPref, writePref } from './prefs.js';
import { errorMessage } from './format.js';

/** @typedef {{ provider: string, id: string, name: string, subtitle?: string, current?: boolean, pick: () => void }} ModelChoice */
/** @typedef {{ label: string, current?: boolean, pick: () => void }} EffortChoice */
/** @typedef {{ models: ModelChoice[], efforts: EffortChoice[], note?: string }} ModelMenu */

/** Brand marks, drawn on a 16-unit grid; `fill` marks a solid shape rather than a line. @type {Record<string, { d: string, color: string, fill?: boolean }>} */
const MARKS = {
  anthropic: { d: 'M8 1.75v12.5M1.75 8h12.5M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8', color: '#d97757' },
  openai: { d: 'M8 2l5.2 3v6L8 14l-5.2-3V5zM8 5.5l2.2 1.25v2.5L8 10.5 5.8 9.25v-2.5z', color: '#e8e8e8' },
  google: { d: 'M8 1.5C8.6 5.5 10.5 7.4 14.5 8 10.5 8.6 8.6 10.5 8 14.5 7.4 10.5 5.5 8.6 1.5 8 5.5 7.4 7.4 5.5 8 1.5z', color: '#6f9bff', fill: true },
  xai: { d: 'M3 2.5l10 11M13 2.5L3 13.5', color: '#e8e8e8' },
  deepseek: { d: 'M2 8.5c2.5-4.5 8.5-5 12-1.5-2 3.5-6.5 5.5-10 3.5M11 7h0', color: '#6b84ff' },
  mistral: { d: 'M2.5 13.5v-11h2.5L8 6l3-3.5h2.5v11M8 6v3', color: '#ff8a3d' },
  openrouter: { d: 'M1.5 8h4l3.5-4.5h4M5.5 8L9 12.5h4M11.25 1.75L13 3.5l-1.75 1.75M11.25 10.75L13 12.5l-1.75 1.75', color: '#a5b0ff' },
  copilot: { d: 'M2.5 12V8.5a5.5 5 0 0 1 11 0V12c-1.5 1.25-3.5 1.75-5.5 1.75S4 13.25 2.5 12zM6 9v1.5M10 9v1.5', color: '#e8e8e8' },
  ollama: { d: 'M5.5 5.5V2M10.5 5.5V2M3.5 14V9.5a4.5 4.5 0 0 1 9 0V14M6.5 9.5h0M9.5 9.5h0', color: '#e8e8e8' },
  kimi: { d: 'M11 2.25A6 6 0 1 0 13.75 11 5 5 0 0 1 11 2.25z', color: '#7ea6ff', fill: true },
  zai: { d: 'M3.5 3.5h9l-9 9h9', color: '#e8e8e8' },
  amazon: { d: 'M2 9c3.5 2.75 8.5 2.75 12 0M11.25 8.25L14 9l-.75 2.75', color: '#ff9900' },
};
/** Which mark a provider id or omp's name for it wears: the first key it contains. */
const ALIASES = [
  ['anthropic', 'anthropic'],
  ['claude', 'anthropic'],
  ['openai', 'openai'],
  ['codex', 'openai'],
  ['google', 'google'],
  ['gemini', 'google'],
  ['vertex', 'google'],
  ['antigravity', 'google'],
  ['xai', 'xai'],
  ['grok', 'xai'],
  ['deepseek', 'deepseek'],
  ['mistral', 'mistral'],
  ['openrouter', 'openrouter'],
  ['chatgpt', 'openai'],
  ['copilot', 'copilot'],
  ['ollama', 'ollama'],
  ['kimi', 'kimi'],
  ['moonshot', 'kimi'],
  ['zai', 'zai'],
  ['z.ai', 'zai'],
  ['zhipu', 'zai'],
  ['bedrock', 'amazon'],
  ['amazon', 'amazon'],
  ['aws', 'amazon'],
];

/** A provider's mark, or its initial on a tile when Cockpit has none. @param {string} provider */
export function providerIcon(provider) {
  const key = provider.toLowerCase();
  const mark = MARKS[ALIASES.find(([part]) => key.includes(part))?.[1] ?? ''];
  if (!mark) return el('span', 'provider-icon is-monogram', (provider[0] ?? '?').toUpperCase());
  const node = svg('svg', { class: 'provider-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true', style: `color:${mark.color}` });
  node.append(svg('path', { d: mark.d, ...(mark.fill ? { fill: 'currentColor' } : { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }) }));
  return node;
}

/** omp's ids written as people write them; any other id is title-cased (`amazon-bedrock` → `Amazon Bedrock`). */
const NAMES = /** @type {Record<string, string>} */ ({ openai: 'OpenAI', 'openai-codex': 'OpenAI Codex', xai: 'xAI', deepseek: 'DeepSeek', openrouter: 'OpenRouter', zai: 'Z.AI', 'github-copilot': 'GitHub Copilot' });
/** @param {string} provider */
export function providerName(provider) {
  return NAMES[provider] ?? provider.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** The model makers, in the order pickers list them. */
const MAKERS = ['anthropic', 'openai', 'google', 'xai', 'deepseek', 'mistral'];
/** Where a provider's maker stands in `MAKERS`, or -1 for a cloud hosting others' models or any other provider. @param {string} provider */
export function makerRank(provider) {
  const key = provider.toLowerCase();
  return /bedrock|vertex|azure/.test(key) ? -1 : MAKERS.indexOf(ALIASES.find(([part]) => key.includes(part))?.[1] ?? '');
}
/** The makers first, then clouds that host others' models, then the rest as omp lists them. @param {string} provider */
function rank(provider) {
  const maker = makerRank(provider);
  return maker !== -1 ? maker : /bedrock|vertex|azure|openrouter/.test(provider) ? MAKERS.length : MAKERS.length + 1;
}

/** A model's name without what its icon already says (`Claude Opus 5.5` → `Opus 5.5`) or a bracketed suffix. @param {string} name */
export function shortModelName(name) {
  const short = name.replace(/\s*[([][^)\]]*[)\]]\s*$/, '').replace(/^[^:]{2,20}:\s+/, '').replace(/^(Claude|Anthropic)\s+/i, '');
  return short || name;
}

const FAVOURITES = 'cockpit.modelFavourites';
/** @returns {Set<string>} */
function favourites() {
  try {
    const kept = JSON.parse(readPref(FAVOURITES) ?? '[]');
    return new Set(Array.isArray(kept) ? kept.map(String) : []);
  } catch {
    return new Set();
  }
}
/** @param {ModelChoice} m */
const keyOf = (m) => `${m.provider}/${m.id}`;

const starIcon = () => {
  const node = svg('svg', { class: 'model-star-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  node.append(svg('path', { d: 'M8 1.75l1.9 3.95 4.35.55-3.2 3 .8 4.3L8 11.45 4.15 13.55l.8-4.3-3.2-3 4.35-.55z' }));
  return node;
};
const allIcon = () => {
  const node = svg('svg', { class: 'stroke-icon', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  node.append(svg('path', { d: 'M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z' }));
  return node;
};

/** @type {WeakMap<HTMLElement, HTMLElement>} */
const open = new WeakMap();

/**
 * Opens the model popover above `anchor`, or closes the one it has open.
 * @param {HTMLElement} anchor
 * @param {() => Promise<ModelMenu>} load
 * @param {(() => void) | null} [signIn] offers the providers omp has no login for
 */
export function openModelPicker(anchor, load, signIn = null) {
  const shown = open.get(anchor);
  if (shown) return shown.hidePopover();
  const root = el('div', 'model-picker');
  root.popover = 'auto';
  root.tabIndex = -1;
  const rail = el('div', 'model-rail');
  rail.setAttribute('role', 'tablist');
  const field = el('input', 'model-search-field');
  field.type = 'text';
  field.placeholder = 'Search models…';
  field.spellcheck = false;
  field.autocomplete = 'off';
  const search = el('label', 'model-search');
  search.append(searchIcon(), field);
  const list = el('div', 'model-list');
  list.setAttribute('role', 'listbox');
  const footerNote = el('p', 'picker-note');
  footerNote.hidden = true;
  const middle = el('div', 'model-main');
  middle.append(search, list, footerNote);
  const effortHead = el('div', 'model-effort-head');
  const effortList = el('div', 'model-effort-list');
  const effort = el('div', 'model-effort');
  effort.append(effortHead, effortList);
  root.append(rail, middle, effort);

  /** @type {ModelMenu} */
  let menu = { models: [], efforts: [] };
  const stars = favourites();
  /** '' is every model, '*' the favourites, else a provider. */
  let view = '';
  /** @type {HTMLElement[]} */
  let rows = [];
  let active = 0;
  const close = () => root.hidePopover();

  /** @param {number} i */
  function mark(i) {
    if (!rows.length) return;
    active = (i + rows.length) % rows.length;
    rows.forEach((r, n) => {
      r.classList.toggle('is-active', n === active);
      // Tab from the search reaches the highlighted model's star, so the keyboard can favourite too.
      /** @type {HTMLButtonElement} */ (r.querySelector('.model-star')).tabIndex = n === active ? 0 : -1;
    });
    rows[active].scrollIntoView({ block: 'nearest' });
  }
  const activeStar = () => /** @type {HTMLButtonElement | null | undefined} */ (rows[active]?.querySelector('.model-star'));
  /** @param {string} to @param {Element} icon @param {string} label */
  function railButton(to, icon, label) {
    const b = button(`model-rail-item${view === to ? ' is-current' : ''}`);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-selected', String(view === to));
    b.append(icon);
    b.addEventListener('click', () => {
      view = to;
      draw();
      field.focus();
    });
    return b;
  }
  function draw() {
    const providers = [...new Set(menu.models.map((m) => m.provider))];
    rail.hidden = providers.length < 2 && !stars.size && !signIn;
    rail.replaceChildren(railButton('*', starIcon(), 'Favorites'), railButton('', allIcon(), 'All models'), ...providers.map((p) => railButton(p, providerIcon(p), providerName(p))));
    if (signIn) {
      const more = button('model-rail-item model-rail-more', '+', () => {
        close();
        signIn();
      });
      more.setAttribute('aria-label', 'Sign in to more providers');
      rail.append(more);
    }
    const q = field.value.trim().toLowerCase();
    const shownModels = menu.models.filter(
      (m) => (view === '*' ? stars.has(keyOf(m)) : !view || m.provider === view) && (!q || `${m.name} ${m.id} ${m.provider} ${m.subtitle ?? ''}`.toLowerCase().includes(q)),
    );
    rows = shownModels.map((m) => {
      const row = el('div', `model-row${m.current ? ' is-current' : ''}`);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(Boolean(m.current)));
      const starred = stars.has(keyOf(m));
      const star = button(`model-star${starred ? ' is-on' : ''}`);
      star.setAttribute('aria-label', starred ? 'Remove from favorites' : 'Add to favorites');
      star.append(starIcon());
      star.addEventListener('click', (event) => {
        event.stopPropagation();
        const refocus = document.activeElement === star;
        if (!stars.delete(keyOf(m))) stars.add(keyOf(m));
        writePref(FAVOURITES, JSON.stringify([...stars]));
        const at = active;
        draw();
        mark(Math.min(at, rows.length - 1));
        if (refocus) (activeStar() ?? field).focus();
      });
      row.append(providerIcon(m.provider), el('span', 'model-row-name', m.name), el('span', 'model-row-provider', m.subtitle ?? providerName(m.provider)), star);
      row.addEventListener('click', () => {
        close();
        m.pick();
      });
      row.addEventListener('pointermove', () => mark(rows.indexOf(row)));
      return row;
    });
    const note = !menu.models.length ? 'No models: sign in to a provider' : q ? 'No match' : view === '*' ? 'Star a model to keep it here' : 'No models';
    list.replaceChildren(...(rows.length ? rows : [el('p', 'picker-note', note)]));
    footerNote.textContent = menu.note ?? '';
    footerNote.hidden = !menu.note;
    mark(q ? 0 : Math.max(0, shownModels.findIndex((m) => m.current)));
  }
  function drawEffort() {
    const current = menu.models.find((m) => m.current);
    effort.hidden = !menu.efforts.length;
    effortHead.replaceChildren(el('span', '', 'Thinking level'), el('span', 'model-effort-model', current ? shortModelName(current.name) : ''));
    effortList.replaceChildren(
      ...menu.efforts.map((e, i) => {
        const b = button(`model-effort-item${e.current ? ' is-current' : ''}`, e.label);
        b.setAttribute('aria-pressed', String(Boolean(e.current)));
        b.addEventListener('click', () => {
          const refocus = document.activeElement === b;
          for (const other of menu.efforts) other.current = other === e;
          drawEffort();
          if (refocus) /** @type {HTMLElement | undefined} */ (effortList.children[i])?.focus();
          e.pick();
        });
        return b;
      }),
    );
  }

  field.addEventListener('input', draw);
  root.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      mark(active + (event.key === 'ArrowDown' ? 1 : -1));
      if (/** @type {Element} */ (event.target).classList.contains('model-star')) activeStar()?.focus();
    } else if (event.key === 'Enter' && event.target === field && rows[active]) {
      event.preventDefault();
      rows[active].click();
    }
  });
  root.addEventListener('toggle', (event) => {
    if (/** @type {ToggleEvent} */ (event).newState !== 'closed') return;
    root.remove();
    if (open.get(anchor) === root) open.delete(anchor);
    anchor.removeAttribute('aria-expanded');
    if (!document.activeElement || document.activeElement === document.body) anchor.focus({ preventScroll: true });
  });
  (anchor.closest('dialog[open]') ?? document.body).append(root);
  open.set(anchor, root);
  anchor.setAttribute('aria-expanded', 'true');
  root.showPopover({ source: anchor });
  list.replaceChildren(el('p', 'picker-note', 'Loading…'));
  effort.hidden = true;
  // A phone's keyboard would cover the sheet it opens; there the list is for thumbs.
  if (!matchMedia('(pointer: coarse)').matches) field.focus();
  else root.focus();
  // A chip redrawn while the list loads leaves nothing to sit above: close rather than float at the corner.
  const still = () => root.matches(':popover-open') && (anchor.isConnected || (close(), false));
  load().then(
    (loaded) => {
      if (!still()) return;
      menu = { ...loaded, models: loaded.models.toSorted((a, b) => rank(a.provider) - rank(b.provider)) };
      view = menu.models.some((m) => stars.has(keyOf(m))) ? '*' : '';
      draw();
      drawEffort();
    },
    (err) => still() && list.replaceChildren(el('p', 'picker-note is-error', errorMessage(err))),
  );
}
