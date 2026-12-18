/** Connectors: which MCP servers, skills and omp switches agents load, for all projects or one. */
import { button, el, iconButton } from './dom.js';
import { dialogFrame } from './dialog.js';
import { chevronIcon, plugIcon } from './icons.js';
import { openPicker } from './picker.js';
import { errorMessage, tildeHome } from './format.js';
import { counted } from '../stats/derive.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { ConnectorItem, ConnectorKind, ConnectorProposal, ConnectorsView } from '../../daemon/wire.js' */
/** @import { PickerItem } from './picker.js' */

/** @param {number} at */
const shortDate = (at) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** @param {ConnectorItem} item */
function origin(item) {
  if (item.ompOff) return "off in omp's config";
  const choice = item.from === 'project' ? item.here : item.from === 'all' ? item.all : null;
  const where = item.from === 'project' ? 'this project' : item.from === 'all' ? 'all projects' : item.kind === 'setting' ? "omp's value" : 'default';
  return choice ? `${where} · ${choice.by}, ${shortDate(choice.at)}` : where;
}

/** @param {{ daemon: DaemonClient }} options @returns {{ root: HTMLButtonElement }} */
export function createConnectors({ daemon }) {
  const open = iconButton(plugIcon(), 'Connectors', () => toggle());
  const { dialog, status, body } = dialogFrame('Connectors', { className: 'connectors', detail: 'What your agents load, per project' });
  /** The project shown, or null for all of them. @type {string | null} */
  let chosen = null;
  const projectLabel = el('span', 'connectors-project-label', 'All projects');
  const picker = button('btn connectors-project', '', () => openPicker(picker, projectItems(), { placeholder: 'Search projects' }));
  picker.setAttribute('aria-haspopup', 'listbox');
  picker.append(projectLabel, chevronIcon());
  const filter = el('input', 'field connectors-filter');
  filter.type = 'search';
  filter.placeholder = 'Filter';
  filter.setAttribute('aria-label', 'Filter');
  filter.addEventListener('input', () => view && render(view));
  const suggest = button('btn', 'Suggest settings', () => void suggestFor());
  const bar = el('div', 'connectors-bar');
  bar.append(picker, filter, suggest);
  const note = el('p', 'connectors-note', 'Running agents keep what they started with: an agent takes a change when it next starts or wakes.');
  body.before(bar, note);
  document.body.append(dialog);

  /** @type {ConnectorsView | null} */
  let view = null;
  /** @type {{ project: string, proposals: ConnectorProposal[] | null, error: string | null } | null} */
  let suggestion = null;
  /** @type {string | null} */
  let home = null;
  let settingsOpen = false;
  let seq = 0;

  daemon.onConnectors(() => dialog.open && void load());

  function toggle() {
    if (dialog.open) return dialog.close();
    dialog.showModal();
    void load();
  }

  async function load() {
    const mine = ++seq;
    const project = chosen;
    status.textContent = project ? 'Reading this project’s history…' : 'Reading…';
    try {
      home ??= (await daemon.config()).home;
      const next = await daemon.connectors(project);
      if (mine !== seq || !dialog.open) return;
      show(next);
      status.textContent = '';
    } catch (err) {
      if (mine !== seq) return;
      status.textContent = '';
      const problem = `Could not read the connectors: ${errorMessage(err)}`;
      if (view) status.textContent = problem;
      else body.replaceChildren(el('p', 'connectors-quiet', problem), button('btn', 'Try again', () => void load()));
    }
  }

  /** @returns {PickerItem[]} */
  function projectItems() {
    return [null, ...(view?.projects ?? [])].map((root) => ({
      label: root ? tildeHome(root, home) : 'All projects',
      current: root === chosen,
      pick() {
        if (root === chosen) return;
        chosen = root;
        projectLabel.textContent = root ? tildeHome(root, home) : 'All projects';
        suggestion = null;
        void load();
      },
    }));
  }

  /** @param {ConnectorsView} next */
  function show(next) {
    view = next;
    chosen = next.project;
    projectLabel.textContent = chosen ? tildeHome(chosen, home) : 'All projects';
    suggest.disabled = next.project === null;
    render(next);
  }

  /**
   * @param {string | null} project
   * @param {Array<{ kind: ConnectorKind, name: string, on: boolean | null }>} changes
   * @param {{ suggested?: boolean }} [options]
   */
  async function change(project, changes, options) {
    try {
      await daemon.changeConnectors(project, changes, options);
    } catch (err) {
      status.textContent = `Could not change it: ${errorMessage(err)}`;
      if (view) render(view);
    }
  }

  async function suggestFor() {
    const project = chosen;
    if (!project) return;
    suggestion = { project, proposals: null, error: null };
    suggest.disabled = true;
    if (view) render(view);
    try {
      const proposals = await daemon.suggestConnectors(project);
      if (suggestion?.project === project) suggestion = { project, proposals, error: null };
    } catch (err) {
      if (suggestion?.project === project) suggestion = { project, proposals: null, error: errorMessage(err) };
    }
    suggest.disabled = chosen === null;
    if (view) render(view);
  }

  /** @param {ConnectorsView} current */
  function suggestionPanel(current) {
    if (!suggestion || suggestion.project !== current.project) return null;
    const panel = el('section', 'connectors-suggestion');
    panel.append(el('h3', 'connectors-section-title', 'Suggested'));
    const { project, proposals, error } = suggestion;
    if (error) panel.append(el('p', 'connectors-error', `Could not suggest settings: ${error}`));
    else if (!proposals) panel.append(el('p', 'connectors-quiet', 'A model is reading how this project’s agents used each server and skill… up to two minutes.'));
    else if (!proposals.length) panel.append(el('p', 'connectors-quiet', 'Nothing to change: what is on fits this project’s history.'));
    else {
      const list = el('ul', 'connectors-proposals');
      for (const p of proposals) {
        const row = el('li', 'connectors-proposal');
        row.append(el('span', `connectors-verdict${p.on ? ' is-on' : ''}`, p.on ? 'Turn on' : 'Turn off'), el('span', 'connectors-name', p.name), el('span', 'connectors-kind', p.kind === 'mcp' ? 'MCP server' : 'skill'), el('span', 'connectors-reason', p.reason));
        list.append(row);
      }
      const actions = el('div', 'connectors-actions');
      actions.append(
        button('btn btn-accent', `Apply ${counted(proposals.length, 'change')}`, () => {
          suggestion = null;
          void change(project, proposals.map(({ kind, name, on }) => ({ kind, name, on })), { suggested: true });
        }),
        button('btn', 'Dismiss', () => {
          suggestion = null;
          render(current);
        }),
      );
      panel.append(list, actions);
    }
    return panel;
  }

  /** @param {ConnectorItem} item @param {string | null} project */
  function row(item, project) {
    const line = el('div', `connectors-row${item.ompOff ? ' is-locked' : ''}`);
    const box = el('input', 'switch');
    box.type = 'checkbox';
    box.setAttribute('role', 'switch');
    box.setAttribute('aria-label', item.name);
    box.checked = item.on;
    box.disabled = item.ompOff;
    box.addEventListener('change', () => void change(project, [{ kind: item.kind, name: item.name, on: box.checked }]));
    const text = el('div', 'connectors-text');
    const name = el('div', 'connectors-line');
    name.append(el('span', 'connectors-name', item.name));
    if (item.level) name.append(el('span', 'connectors-kind', item.level));
    text.append(name);
    if (item.description) text.append(el('span', 'connectors-description', item.description));
    const where = el('div', 'connectors-origin');
    where.append(el('span', '', origin(item)));
    if (item.note) where.append(el('span', 'connectors-quiet', item.note));
    const count = el('span', 'connectors-uses', item.uses === null ? '' : counted(item.uses, 'use'));
    const own = project ? item.here : item.all;
    const reset = own
      ? button('btn connectors-reset', 'Reset', () => void change(project, [{ kind: item.kind, name: item.name, on: null }]))
      : el('span', 'connectors-reset-gap');
    if (own) reset.setAttribute('aria-label', `Reset ${item.name} to ${project ? 'the all-projects value' : 'the default'}`);
    line.append(box, text, where, count, reset);
    return line;
  }

  /** @param {ConnectorsView} current */
  function render(current) {
    const words = filter.value.trim().toLowerCase();
    const project = current.project;
    /** @param {ConnectorItem} item */
    const kept = (item) => !words || item.name.toLowerCase().includes(words) || item.description.toLowerCase().includes(words);
    /** @param {ConnectorKind} kind @param {string} title @param {string} empty */
    const section = (kind, title, empty) => {
      const items = current.items.filter((i) => i.kind === kind && kept(i));
      const all = current.items.filter((i) => i.kind === kind);
      const node = el('section', 'connectors-section');
      const head = el('h3', 'connectors-section-title', title);
      head.append(el('span', 'connectors-count', `${all.filter((i) => i.on).length} of ${all.length} on`));
      node.append(head);
      if (!items.length) node.append(el('p', 'connectors-quiet', all.length ? 'None match the filter.' : empty));
      for (const item of items) node.append(row(item, project));
      return node;
    };
    const settings = el('details', 'connectors-settings');
    settings.open = settingsOpen || words !== '';
    settings.addEventListener('toggle', () => {
      if (!words) settingsOpen = settings.open;
    });
    const settingsItems = current.items.filter((i) => i.kind === 'setting');
    const summary = el('summary', 'connectors-section-title', 'Other settings');
    summary.append(el('span', 'connectors-count', `${settingsItems.length} switches of omp’s`));
    settings.append(summary);
    const matching = settingsItems.filter(kept);
    if (!matching.length) settings.append(el('p', 'connectors-quiet', 'None match the filter.'));
    for (const item of matching) settings.append(row(item, project));

    const scroll = body.scrollTop;
    const lead = project
      ? el('p', 'connectors-lead', `${counted(current.sessions ?? 0, 'conversation')} in this project’s history. A switch here applies to this project only.`)
      : el('p', 'connectors-lead', 'A switch here applies to every project that has not chosen otherwise.');
    body.replaceChildren(
      ...[
        lead,
        suggestionPanel(current),
        section('mcp', 'MCP servers', 'No MCP server is configured.'),
        section('skill', 'Skills', 'No skill is installed.'),
        settings,
      ].filter((node) => node !== null),
    );
    body.scrollTop = scroll;
  }

  return { root: open };
}
