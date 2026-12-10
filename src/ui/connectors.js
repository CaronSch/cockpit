/**
 * Connectors: which MCP servers, skills and omp settings the agents of each project load, in a window floating over the workbench, opened from the top bar.
 *
 * A project picker (All projects first, then the projects of the history, most recently active
 * first), a filter, and three sections: MCP servers, Skills, and Other settings (omp's booleans,
 * collapsed). Each row has a switch showing the value in force, where it comes from (all
 * projects, this project, omp's config), who chose it and when, and, for a project, how often
 * its agents used it. A switch in a project sets that project's choice, in All projects the
 * choice for every project; Reset takes a choice back. What omp's own config turns off stays off.
 * Suggest settings asks a model to read the project's history (daemon/connectors.js) and lists
 * what it would change, each with its reason; Apply makes them the project's choices.
 *
 * A modal <dialog>, as Stats is: Esc or a click outside closes it.
 */
import { button, el } from './dom.js';
import { crossIcon, plugIcon } from './icons.js';
import { errorMessage, tildeHome } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { ConnectorItem, ConnectorKind, ConnectorProposal, ConnectorsView } from '../../daemon/wire.js' */

const ALL_PROJECTS = '';

/** @param {number} at */
const shortDate = (at) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** @param {number} n */
const uses = (n) => `${n} use${n === 1 ? '' : 's'}`;

/** Where an item's value comes from, and who chose it, as a row says it. @param {ConnectorItem} item */
function origin(item) {
  if (item.ompOff) return "off in omp's config";
  const choice = item.from === 'project' ? item.here : item.from === 'all' ? item.all : null;
  const where = item.from === 'project' ? 'this project' : item.from === 'all' ? 'all projects' : item.kind === 'setting' ? "omp's value" : 'default';
  return choice ? `${where} · ${choice.by}, ${shortDate(choice.at)}` : where;
}

/**
 * @param {{ daemon: DaemonClient }} options
 * @returns {{ root: HTMLButtonElement }} the top bar's Connectors button
 */
export function createConnectors({ daemon }) {
  const open = button('topbar-btn connectors-open', undefined, () => toggle());
  open.append(plugIcon());
  open.setAttribute('aria-label', 'Connectors');

  const dialog = el('dialog', 'connectors');
  dialog.setAttribute('aria-label', 'Connectors');
  const titles = el('div', 'connectors-titles');
  titles.append(el('h2', 'connectors-title', 'Connectors'), el('span', 'connectors-tagline', 'What your agents load, per project'));
  const status = el('span', 'connectors-status');
  status.setAttribute('aria-live', 'polite');
  const close = button('connectors-close', undefined, () => dialog.close());
  close.append(crossIcon());
  close.setAttribute('aria-label', 'Close');
  const head = el('header', 'connectors-head');
  head.append(titles, status, close);

  const picker = el('select', 'connectors-project');
  picker.setAttribute('aria-label', 'Project');
  picker.addEventListener('change', () => {
    suggestion = null;
    void load();
  });
  const filter = el('input', 'connectors-filter');
  filter.type = 'search';
  filter.placeholder = 'Filter';
  filter.setAttribute('aria-label', 'Filter');
  filter.addEventListener('input', () => view && render(view));
  const suggest = button('connectors-suggest', 'Suggest settings', () => void suggestFor());
  const bar = el('div', 'connectors-bar');
  bar.append(picker, filter, suggest);
  const note = el('p', 'connectors-note', 'Running agents keep what they started with: an agent takes a change when it next starts or wakes.');
  const body = el('div', 'connectors-body');
  dialog.append(head, bar, note, body);
  document.body.append(dialog);

  /** @type {ConnectorsView | null} */
  let view = null;
  /** The proposals shown for the project shown, or why there are none yet. @type {{ project: string, proposals: ConnectorProposal[] | null, error: string | null } | null} */
  let suggestion = null;
  /** @type {string | null} */
  let home = null;
  /** Settings' section open: kept across redraws. */
  let settingsOpen = false;
  let seq = 0;

  const shown = () => (picker.value === ALL_PROJECTS ? null : picker.value);
  // An agent's `connectors enable`, or another page, changes the choices: an open window shows it.
  daemon.onConnectors(() => dialog.open && void load());

  function toggle() {
    if (dialog.open) return dialog.close();
    dialog.showModal();
    void load();
  }

  async function load() {
    const mine = ++seq;
    const project = shown();
    status.textContent = project ? 'Reading this project’s history…' : 'Reading…';
    try {
      home ??= (await daemon.config()).home;
      const next = await daemon.connectors(project);
      if (mine !== seq || !dialog.open) return;
      show(next);
      status.textContent = '';
    } catch (err) {
      if (mine === seq) status.textContent = `Could not read the connectors: ${errorMessage(err)}`;
    }
  }

  /** @param {ConnectorsView} next */
  function show(next) {
    view = next;
    picker.replaceChildren(new Option('All projects', ALL_PROJECTS), ...next.projects.map((root) => new Option(tildeHome(root, home), root)));
    picker.value = next.project ?? ALL_PROJECTS;
    suggest.disabled = next.project === null;
    render(next);
  }

  /**
   * Changes the choices of `project` (null: every project's), the one the row or suggestion was
   * drawn for, and shows the result.
   * @param {string | null} project @param {Array<{ kind: ConnectorKind, name: string, on: boolean | null }>} changes @param {{ suggested?: boolean }} [options]
   */
  async function change(project, changes, options) {
    const mine = ++seq;
    try {
      const next = await daemon.changeConnectors(project, changes, options);
      if (mine === seq) show(next);
    } catch (err) {
      status.textContent = `Could not change it: ${errorMessage(err)}`;
      if (view) render(view);
    }
  }

  async function suggestFor() {
    const project = shown();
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
    suggest.disabled = shown() === null;
    if (view) render(view);
  }

  /** The suggestion panel for the project shown, if one was asked for. @param {ConnectorsView} current */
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
        button('connectors-apply', `Apply ${proposals.length} change${proposals.length === 1 ? '' : 's'}`, () => {
          suggestion = null;
          void change(project, proposals.map(({ kind, name, on }) => ({ kind, name, on })), { suggested: true });
        }),
        button('connectors-dismiss', 'Dismiss', () => {
          suggestion = null;
          render(current);
        }),
      );
      panel.append(list, actions);
    }
    return panel;
  }

  /** A row of the view of `project` (null: all projects). @param {ConnectorItem} item @param {string | null} project */
  function row(item, project) {
    const line = el('div', `connectors-row${item.ompOff ? ' is-locked' : ''}`);
    const box = el('input', 'connectors-switch');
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
    const count = el('span', 'connectors-uses', item.uses === null ? '' : uses(item.uses));
    const own = project ? item.here : item.all;
    const reset = own
      ? button('connectors-reset', 'Reset', () => void change(project, [{ kind: item.kind, name: item.name, on: null }]))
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
      ? el('p', 'connectors-lead', `${current.sessions ?? 0} conversation${current.sessions === 1 ? '' : 's'} in this project’s history. A switch here applies to this project only.`)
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

  // A click on the backdrop lands on the dialog itself, outside its box.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  return { root: open };
}
