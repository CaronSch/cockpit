/** Backup contents: category selection and sizes for export and restore, then the verified archive’s project paths, changes and conflict choices. */
import { button, el } from '../ui/dom.js';
import { errorMessage } from '../ui/format.js';
import { getDaemon } from '../daemon/client.js';
/** @import { BackupExport, BackupGroup, BackupPreview } from '../../daemon/backup.js' */
/** @import { RestorePlan } from '../daemon/client.js' */
/** @typedef {BackupPreview['changes'][number]} Change */
/** @typedef {{ remap: Record<string, string>, groups?: string[], mode?: RestorePlan['mode'] }} PreviewOptions */

/** @param {number} bytes */
export function size(bytes) {
  const scale = bytes < 1e3 ? 0 : bytes < 1e6 ? 1 : bytes < 1e9 ? 2 : bytes < 1e12 ? 3 : 4;
  return `${+(bytes / 1000 ** scale).toFixed(1)}\u00a0${['B', 'KB', 'MB', 'GB', 'TB'][scale]}`;
}

/** @param {...(Node | string)} children */
export function row(...children) {
  const line = el('div', 'omp-row');
  line.append(...children);
  return line;
}

/** Keep the DOM bounded even for years of journals. @template T @param {T[]} items @param {(item: T) => HTMLElement} render */
function pages(items, render) {
  const root = el('div', 'backup-stack');
  const list = el('div', 'backup-list');
  const count = el('span');
  const limit = 20;
  const prev = button('btn', 'Previous', () => draw(start - limit));
  const next = button('btn', 'Next', () => draw(start + limit));
  let start = 0;
  /** @param {number} at */
  function draw(at) {
    start = at;
    const end = Math.min(start + limit, items.length);
    prev.disabled = start === 0;
    next.disabled = end === items.length;
    count.textContent = `${start + 1}–${end} of ${items.length}`;
    list.replaceChildren(...items.slice(start, end).map(render));
  }
  if (items.length > limit) root.append(row(prev, count, next));
  root.append(list);
  draw(0);
  return root;
}

/** @param {string} title @param {...Node} children */
function section(title, ...children) {
  const details = el('details', 'backup-section');
  details.append(el('summary', '', title), ...children);
  return details;
}

/** @param {BackupExport | null} last @param {BackupGroup[]} groups */
export function exportSummary(last, groups) {
  if (!last) return el('span', 'backup-muted', 'No export recorded on this Mac.');
  const names = last.groups.map(id => id === 'browser' ? 'Drafts and preferences from the exporting browser' : groups.find(g => g.id === id)?.label ?? id);
  return section(`Last export on this Mac: ${new Date(last.created).toLocaleString()} · ${size(last.bytes)}`,
    el('code', '', last.filename),
    el('p', '', `Cockpit ${last.version} · ${names.join(', ')}`),
    el('p', 'backup-muted', 'The time is when Cockpit took the snapshot. The size is for the encrypted file. Check your downloads to confirm it was saved.'));
}

/** @param {string[]} messages */
export function warnings(messages) {
  if (!messages.length) return document.createDocumentFragment();
  const details = section(`Warnings (${messages.length})`, pages(messages, (message) => el('p', '', message)));
  details.classList.add('backup-warning');
  details.open = true;
  return details;
}

/** @param {BackupGroup[]} groups @param {string[]} [initial] */
export function categories(groups, initial) {
  const root = el('div', 'backup-stack');
  const list = el('div', 'backup-list');
  const total = el('strong', 'backup-total');
  const dependency = el('p', 'backup-muted', 'Shared conversation files are included automatically with conversations and archives.');
  /** @type {Map<string, HTMLInputElement>} */
  const boxes = new Map();
  /** @type {Map<string, HTMLElement>} */
  const counts = new Map();
  for (const group of groups) {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !initial || initial.includes(group.id);
    boxes.set(group.id, box);
    const name = el('label', 'backup-check');
    name.append(box, group.label);
    const stats = el('span', 'backup-muted');
    counts.set(group.id, stats);
    const info = section(`${group.files.toLocaleString()} ${group.files === 1 ? 'file' : 'files'} · ${size(group.bytes)}`, el('p', 'backup-muted', group.detail));
    const item = el('div', 'backup-category');
    item.append(name, info, stats);
    list.append(item);
  }
  const selected = () => groups.filter(({ id }) => boxes.get(id)?.checked);
  function update() {
    const blobs = boxes.get('blobs');
    const required = !!(boxes.get('sessions')?.checked || boxes.get('archive')?.checked);
    if (blobs) {
      blobs.disabled = required;
      if (required) blobs.checked = true;
    }
    dependency.hidden = !blobs || !required;
    const included = selected();
    total.textContent = `${included.length} of ${groups.length} selected · ${size(included.reduce((n, g) => n + g.bytes, 0))} before compression`;
  }
  /** @param {boolean} checked */
  function setAll(checked) {
    for (const box of boxes.values()) box.checked = checked;
    root.dispatchEvent(new Event('change'));
  }
  root.append(row(button('btn', 'All', () => setAll(true)), button('btn', 'None', () => setAll(false)), total), list, dependency);
  root.addEventListener('change', update);
  update();
  return { root, selected, counts };
}

/** @param {Change} change @param {RestorePlan} plan */
function defaultChoice(change, plan) {
  return plan.mode === 'replace' ? 'Use backup' : change.merge ? 'Merge records' : 'Keep current';
}

/** @param {string} id @param {Change} change @param {RestorePlan} plan */
function conflict(id, change, plan) {
  const { path, both } = change;
  const item = el('div', 'backup-stack');
  const choice = el('select', 'omp-field');
  choice.setAttribute('aria-label', `Resolve ${path}`);
  choice.add(new Option(`Default: ${defaultChoice(change, plan).toLowerCase()}`, ''));
  choice.add(new Option('Keep current', 'current'));
  choice.add(new Option('Use backup', 'incoming'));
  if (both) choice.add(new Option('Keep both', 'both'));
  choice.value = plan.choices[path] ?? '';
  choice.onchange = () => {
    const value = choice.value;
    if (value === 'current' || value === 'incoming' || value === 'both') plan.choices[path] = value;
    else delete plan.choices[path];
  };
  const content = el('div', 'backup-compare');
  content.hidden = true;
  const compare = button('btn', 'Compare text', async () => {
    if (!content.hidden) {
      content.hidden = true;
      content.replaceChildren();
      compare.textContent = 'Compare text';
      return;
    }
    compare.disabled = true;
    compare.textContent = 'Reading…';
    try {
      const { current, incoming } = await getDaemon().compareBackup(id, path);
      for (const [name, text] of [['Current', current], ['Backup', incoming]]) {
        const side = el('div');
        side.append(el('strong', '', name), el('pre', 'omp-pre', text));
        content.append(side);
      }
    } catch (err) {
      content.append(el('p', 'backup-warning', errorMessage(err)));
    }
    content.hidden = false;
    compare.disabled = false;
    compare.textContent = 'Close comparison';
  });
  if (change.movedFrom) item.append(el('p', 'backup-warning', `Use backup moves the conversation and its files from ${change.movedFrom}.`));
  item.append(el('code', '', path), row(choice, compare), content);
  return item;
}

/** @param {BackupPreview['projects']} projects @param {PreviewOptions['remap']} remap @param {(next: PreviewOptions['remap']) => void} apply @param {(dirty: boolean) => void} pending */
function directories(projects, remap, apply, pending) {
  const missing = projects.reduce((n, p) => n + Number(!p.exists), 0);
  const from = el('input', 'omp-field');
  const to = el('input', 'omp-field');
  from.placeholder = 'Original prefix';
  to.placeholder = 'New prefix';
  for (const input of [from, to]) {
    input.spellcheck = false;
    input.setAttribute('aria-label', input.placeholder);
    input.oninput = changed;
  }
  const update = button('btn', 'Update preview', () => apply({ ...remap, [from.value]: to.value }));
  const clear = button('btn', 'Clear', () => {
    from.value = to.value = '';
    changed();
  });
  function changed() {
    update.disabled = !from.value || !to.value;
    clear.hidden = !from.value && !to.value;
    pending(!clear.hidden);
  }
  changed();
  const root = section(`Project directories · ${projects.length - missing} found · ${missing} missing`,
    el('p', 'backup-muted', 'Map a project or an entire folder using absolute paths. Updating the preview resets conflict choices. It does not copy repositories.'),
    row(from, to), row(update, clear));
  if (missing) {
    root.open = true;
    root.classList.add('backup-warning');
  }
  const entries = Object.entries(remap);
  if (entries.length) root.append(pages(entries, ([path, dest]) => row(el('code', '', `${path} → ${dest}`), button('btn', 'Remove', () => {
    const next = { ...remap };
    delete next[path];
    apply(next);
  }))));
  root.append(pages(projects, (project) => {
    const edit = button('btn', 'Remap', () => {
      from.value = project.from;
      to.value = project.to;
      changed();
      to.focus();
      to.select();
    });
    const path = project.from === project.to ? project.from : `${project.from} → ${project.to}`;
    return row(el('code', '', path), el('span', project.exists ? 'backup-muted' : 'backup-warning', project.exists ? 'Found' : 'Missing'), edit);
  }));
  return root;
}

/**
 * The archive has been verified. A change of paths requires a new preview; narrowing the selection or switching modes does not.
 * @param {BackupPreview} preview @param {PreviewOptions} options
 * @param {{ done: () => void, refresh: (options: PreviewOptions) => void, restore: (plan: RestorePlan) => void }} actions
 */
export function review(preview, options, actions) {
  const root = el('div', 'backup-stack');
  const edit = el('div', 'backup-stack');
  const confirm = el('div', 'backup-stack');
  confirm.hidden = true;
  const groups = categories(preview.groups, options.groups);
  /** @type {RestorePlan} */
  const plan = { groups: [], mode: options.mode ?? 'merge', choices: Object.create(null) };
  const mode = el('select', 'omp-field');
  mode.setAttribute('aria-label', 'Restore mode');
  mode.add(new Option('Merge', 'merge'));
  mode.add(new Option('Replace', 'replace'));
  mode.value = plan.mode;
  const explain = el('p');
  const changes = el('div', 'backup-stack');
  const attention = el('p', 'backup-warning', 'Update the preview or clear the unfinished directory mapping before continuing.');
  attention.hidden = true;
  const summary = el('strong');
  const reviewBtn = button('btn btn-accent', 'Review restore', finish);
  const done = button('btn', 'Done without restoring', actions.done);
  /** @param {PreviewOptions['remap']} remap */
  function refresh(remap) {
    if (Object.keys(plan.choices).length && !window.confirm('Refreshing resets your conflict choices. Continue?')) return;
    stale = reviewBtn.disabled = true;
    actions.refresh({ remap, groups: plan.groups, mode: plan.mode });
  }
  const refreshBtn = button('btn', 'Refresh preview', () => refresh(options.remap));
  const counts = new Map(preview.groups.map((g) => [g.id, { new: 0, same: 0, conflict: 0, remove: 0 }]));
  for (const change of preview.changes) {
    const count = counts.get(change.group);
    if (count) count[change.kind]++;
  }
  let stale = false;
  /** @type {Record<'new' | 'conflict' | 'remove', Change[]>} */
  const list = { new: [], conflict: [], remove: [] };
  const available = () => {
    reviewBtn.disabled = stale || !(list.new.length || list.conflict.length || list.remove.length) || !attention.hidden;
    refreshBtn.disabled = !attention.hidden;
  };
  function draw() {
    plan.mode = mode.value === 'replace' ? 'replace' : 'merge';
    const replace = plan.mode === 'replace';
    explain.className = replace ? 'backup-warning' : 'backup-muted';
    explain.textContent = replace
      ? 'Use backup copies and remove local-only items in selected categories. Shared conversation files are never pruned.'
      : 'Add missing items and keep current ones. For collections like workspaces, add missing records while keeping existing records.';
    plan.groups = groups.selected().map((g) => g.id);
    for (const [id, label] of groups.counts) {
      const n = counts.get(id);
      if (!n) continue;
      label.classList.toggle('backup-warning', n.conflict > 0 || (replace && n.remove > 0));
      label.textContent = [n.new && `${n.new} new`, n.same && `${n.same} identical`,
        n.conflict && `${n.conflict} conflict${n.conflict === 1 ? '' : 's'}`, replace && n.remove && `${n.remove} to remove`].filter(Boolean).join(' · ') || 'Empty';
    }
    list.new.length = list.conflict.length = list.remove.length = 0;
    let skipped = 0;
    for (const change of preview.changes) {
      if (change.kind === 'same' || (!replace && change.kind === 'remove') || !plan.groups.includes(change.group)) continue;
      if (change.movedFrom && !(plan.groups.includes('sessions') && plan.groups.includes('archive'))) {
        skipped++;
        continue;
      }
      list[change.kind].push(change);
    }
    const { length: conflicts } = list.conflict;
    const hasChanges = list.new.length || conflicts || list.remove.length;
    summary.textContent = hasChanges
      ? `${list.new.length} new · ${conflicts} conflict${conflicts === 1 ? '' : 's'}${replace ? ` · ${list.remove.length} to remove` : ''}`
      : plan.groups.length ? 'Nothing to restore' : 'Select a category';
    changes.replaceChildren();
    if (skipped) changes.append(el('p', 'backup-warning', `${skipped} conversations kept in their current location. Moving between active and archived requires both categories.`));
    if (conflicts) {
      const review = section(`Review conflicts (${conflicts})`,
        el('p', 'backup-muted', 'Notes and conversations include their associated files. Compare text is available for small text files.'),
        pages(list.conflict, (change) => conflict(preview.id, change, plan)));
      review.open = true;
      changes.append(review);
    }
    if (list.remove.length) changes.append(section('Review removals', pages(list.remove, (change) => el('code', '', change.path))));
    if (list.new.length) changes.append(section('Review additions', pages(list.new, (change) => el('code', '', change.path))));
    available();
  }
  function finish() {
    /** @type {Record<string, string[]>} */
    const resolutions = { 'Use backup': [], 'Keep current': [], 'Keep both': [], 'Merge records': [] };
    const labels = /** @type {const} */ ({ current: 'Keep current', both: 'Keep both', incoming: 'Use backup' });
    const removals = plan.mode === 'replace' ? ` · ${list.remove.length} to remove` : '';
    const affected = new Set([...list.new, ...list.remove].map(change => change.group));
    // Agent setup and the skills omp learned (Memories) can run code or instruct every agent.
    /** @param {{path:string, group:string}} change */
    const runsCode = change => change.group === 'agent' || change.path.startsWith('agent/managed-skills/');
    let code = list.new.some(runsCode);
    for (const change of list.conflict) {
      const choice = plan.choices[change.path];
      const label = choice ? labels[choice] : defaultChoice(change, plan);
      resolutions[label].push(change.path);
      if (label === 'Keep current') continue;
      affected.add(change.group);
      code ||= runsCode(change);
    }
    const back = button('btn', 'Back', () => {
      confirm.hidden = true;
      edit.hidden = false;
      reviewBtn.focus();
    });
    const browserOnly = affected.size === 1 && affected.has('browser');
    const apply = button('btn btn-accent', browserOnly ? 'Restore & reload' : 'Restore & restart', () => actions.restore(plan));
    apply.disabled = true;
    const trust = el('input');
    trust.type = 'checkbox';
    trust.onchange = () => { apply.disabled = !trust.checked; };
    const check = el('label', 'backup-check');
    check.append(trust, code ? 'I trust this backup. Agent configuration and skills can run code on this Mac.' : 'I trust this backup and have reviewed the changes.');
    const all = plan.groups.length === preview.groups.length;
    const copies = resolutions['Keep both'].length;
    confirm.replaceChildren(
      el('h3', '', `${plan.mode === 'replace' ? 'Replace' : 'Merge'}: ${all ? `all ${plan.groups.length} categories` : groups.selected().map(g => g.label).join(', ')}`),
      el('strong', '', `${list.new.length} new${copies ? ` · ${copies} copied` : ''} · ${resolutions['Use backup'].length} overwritten · ${resolutions['Merge records'].length} merged${removals}`));
    for (const [label, paths] of Object.entries(resolutions)) {
      if (!paths.length) continue;
      const details = section(`${label} (${paths.length})`, pages(paths, path => el('code', '', path)));
      details.open = label !== 'Keep current';
      confirm.append(details);
    }
    if (!affected.size) confirm.append(el('p', '', 'No changes with these choices.'), row(back, button('btn', 'Done without restoring', actions.done)));
    else {
      confirm.append(el('p', '', 'Cockpit keeps an unencrypted rollback copy for manual recovery. Reopen Backup & Restore to see the path.'));
      if (affected.has('automation')) confirm.append(el('p', '', 'Restored schedules are paused. Set a new time in Scheduled prompt to resume one. Imported Bugbot watches stop.'));
      if (affected.has('settings')) confirm.append(el('p', '', 'Imported Cockpit settings have Phone access off.'));
      confirm.append(el('p', 'backup-warning', browserOnly ? 'Save your edits. This page will reload.' : 'Save your edits and close other Cockpit tabs. Wait for agents to finish. Restarting ends terminal shells and reloads this page.'),
        check, row(back, apply));
    }
    edit.hidden = true;
    confirm.hidden = false;
    confirm.tabIndex = -1;
    confirm.focus();
    confirm.scrollIntoView({ block: 'start' });
  }
  edit.append(warnings(preview.warnings));
  if (preview.projects.length) edit.append(directories(preview.projects, options.remap, refresh, (dirty) => {
    attention.hidden = !dirty;
    available();
  }));
  const actionsRow = row(summary, reviewBtn);
  actionsRow.classList.add('backup-actions');
  edit.append(row(el('h3', '', 'Restore mode'), mode, refreshBtn), explain, changes, el('h3', '', 'Categories to restore'), groups.root, attention, row(done), actionsRow);
  groups.root.addEventListener('change', draw);
  mode.onchange = draw;
  draw();
  root.append(el('strong', 'backup-ok', 'Verified · Nothing restored yet'),
    el('p', '', `Created ${new Date(preview.created).toLocaleString()} · Cockpit ${preview.version}`), edit, confirm);
  return root;
}
