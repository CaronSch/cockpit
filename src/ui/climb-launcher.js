/** Modal launcher for starting an optimization climb via the orchestrator. */
import { button, el, iconButton } from './dom.js';
import { dialogFrame } from './dialog.js';
import { errorMessage } from './format.js';
import { crossIcon } from './icons.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { ConversationTarget } from '../../daemon/wire.js' */

/**
 * @typedef {{
 *   providerInstanceId: string,
 *   model: string,
 *   label: string,
 *   options?: Array<{ id: string, value: string | boolean }>,
 * }} AgentSlot
 */

/**
 * @typedef {{
 *   providerInstanceId: string,
 *   displayName: string,
 *   driverKind: string,
 *   modelId: string,
 *   label: string,
 *   effortOption: { id: string, values: string[], defaultValue: string } | null,
 * }} CatalogEntry
 */

const DEFAULT_HOURS = 6;
const MAX_HOURS = 720;
const DEFAULT_WORKERS = 16;
const PLACEHOLDER_RE = /(?<![A-Za-z0-9_:])<([a-z][a-zA-Z0-9 _./,-]{1,78}[a-zA-Z0-9_])>/g;
const KNOWN_PLACEHOLDER_RE = /^(?:target|bench|command|cmd|paths?|your|module|files?|metric|symptom|feature|spec|subsystem|workload|service|package|crate|repo|branch|endpoint|dirs?|globs?|placeholder|todo)(?:[_./-][a-z0-9_./-]*)?$/;

/** @param {string} text */
export function hasTemplatePlaceholders(text) {
  for (const m of text.matchAll(PLACEHOLDER_RE)) {
    const inner = m[1];
    if (inner && (/\s/.test(inner) || KNOWN_PLACEHOLDER_RE.test(inner))) return true;
  }
  return false;
}

/** @param {string} raw */
export const parseGlobList = (raw) =>
  raw
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Moves the chosen seat to index 0 (the agent with final say). @template T @param {readonly T[]} items @param {number} lead */
export const leadFirst = (items, lead) => [...items.slice(lead, lead + 1), ...items.filter((_, i) => i !== lead)];

/** Extracts selectable model entries from orchestrator capabilities. @param {Record<string, any> | null} info @returns {{ entries: CatalogEntry[], constraints: string[] }} */
export function catalogFromCapabilities(info) {
  const providers = Array.isArray(info?.capabilities?.providers) ? info.capabilities.providers : [];
  /** @type {CatalogEntry[]} */
  const entries = [];
  /** @type {string[]} */
  const constraints = [];
  for (const p of providers) {
    if (!p || typeof p !== 'object') continue;
    const providerInstanceId = String(p.providerInstanceId ?? p.instanceId ?? p.id ?? '');
    const displayName = String(p.displayName ?? p.name ?? providerInstanceId);
    const driverKind = String(p.driverKind ?? '');
    if (Array.isArray(p.constraints)) {
      for (const c of p.constraints) if (typeof c === 'string' && c.trim()) constraints.push(c.trim());
    }
    const models = Array.isArray(p.models) ? p.models : [];
    for (const m of models) {
      if (!m || typeof m !== 'object' || m.isLegacy) continue;
      const modelId = String(m.id ?? m.slug ?? '');
      if (!providerInstanceId || !modelId) continue;
      const label = `${displayName} · ${String(m.label ?? m.shortName ?? m.name ?? modelId)}`;
      const opts = Array.isArray(m.options) ? m.options : [];
      const eff = opts.find((/** @type {any} */ o) => o && typeof o.id === 'string' && Array.isArray(o.values) && o.values.some((/** @type {any} */ v) => typeof v === 'string'));
      const values = eff ? eff.values.filter((/** @type {any} */ v) => typeof v === 'string') : [];
      const effortOption = eff && values.length ? { id: String(eff.id), values, defaultValue: typeof eff.default === 'string' ? eff.default : values[0] } : null;
      entries.push({ providerInstanceId, displayName, driverKind, modelId, label, effortOption });
    }
  }
  return { entries, constraints };
}

/** @param {CatalogEntry} entry @returns {AgentSlot} */
function toSlot(entry) {
  return {
    providerInstanceId: entry.providerInstanceId,
    model: entry.modelId,
    label: entry.label,
    ...(entry.effortOption ? { options: [{ id: entry.effortOption.id, value: entry.effortOption.defaultValue }] } : {}),
  };
}

/** Builds initial roster seats purely from live discovered models. @param {readonly CatalogEntry[]} entries */
export function defaultRosterFromCatalog(entries) {
  if (!entries.length) return null;
  // Prefer distinct providers for openers/reviewers when multiple providers are available.
  const firstByProvider = entries.filter((e, i) => entries.findIndex((o) => o.providerInstanceId === e.providerInstanceId) === i);
  const lead = firstByProvider[0] ?? entries[0];
  const second = firstByProvider[1] ?? entries[1] ?? lead;
  const swarm = firstByProvider[firstByProvider.length - 1] ?? lead;
  return {
    architects: [toSlot(lead)],
    openers: second !== lead ? [toSlot(lead), toSlot(second)] : [toSlot(lead)],
    swarm: [toSlot(swarm)],
    reviewers: [toSlot(second)],
  };
}

/**
 * Builds the workflow `input` object for launching an optimization climb.
 * @param {{
 *   project: string,
 *   repoRoot: string,
 *   baseRef?: string,
 *   goal: string,
 *   hours: number,
 *   swarmWorkers: number,
 *   roster?: Record<string, AgentSlot[]> | null,
 *   evalCommand?: string,
 *   correctnessCommand?: string,
 *   prepareCommand?: string,
 *   writableGlobs?: string,
 *   direction?: string,
 *   measurementMode?: string,
 * }} form
 */
export function buildClimbPayload(form) {
  const goal = form.goal.trim();
  const repoRoot = form.repoRoot.trim();
  const project = form.project.trim() || repoRoot.split('/').filter(Boolean).pop() || 'project';
  const baseRef = (form.baseRef ?? '').trim();
  const hours = Math.min(MAX_HOURS, Math.max(0.25, Number.isFinite(form.hours) ? form.hours : DEFAULT_HOURS));
  const swarmWorkers = Math.min(64, Math.max(1, Math.round(Number.isFinite(form.swarmWorkers) ? form.swarmWorkers : DEFAULT_WORKERS)));
  const evalCmd = (form.evalCommand ?? '').trim();
  const corrCmd = (form.correctnessCommand ?? '').trim();
  const prepCmd = (form.prepareCommand ?? '').trim();
  const globsRaw = (form.writableGlobs ?? '').trim();
  const hasEval = Boolean(
    evalCmd &&
      corrCmd &&
      !hasTemplatePlaceholders(evalCmd) &&
      !hasTemplatePlaceholders(corrCmd) &&
      !hasTemplatePlaceholders(prepCmd) &&
      !hasTemplatePlaceholders(globsRaw),
  );
  const globs = parseGlobList(globsRaw);
  const evalConfig = hasEval
    ? {
        repo_root: repoRoot,
        eval_command: evalCmd,
        correctness_command: corrCmd,
        prepare_command: prepCmd || null,
        ...(form.direction ? { direction: form.direction } : {}),
        ...(form.measurementMode ? { measurement_mode: form.measurementMode } : {}),
        ...(globs.length ? { writable_globs: globs } : {}),
      }
    : undefined;

  return {
    project,
    repoRoot,
    ...(baseRef ? { baseRef } : {}),
    goal,
    timeCapSecs: Math.round(hours * 3600),
    swarmWorkers,
    ...(evalConfig ? { evalConfig } : {}),
    ...(form.roster ? { roster: form.roster } : {}),
  };
}

/**
 * Opens the `/climb` launcher modal populated from live orchestrator capabilities.
 * @param {{
 *   daemon: DaemonClient,
 *   ctx: WidgetContext,
 *   cwd?: string | null,
 *   target?: ConversationTarget | null,
 *   initialGoal?: string,
 * }} opts
 */
export function openClimbLauncher({ daemon, ctx, cwd = null, target = null, initialGoal = '' }) {
  const orch = daemon.orchestrator();
  const { dialog, status, body } = dialogFrame('Launch optimization climb', {
    className: 'climb-dialog',
    detail: orch?.label ?? 'Orchestrator',
  });

  const formEl = el('form', 'climb-form');
  const goalInput = /** @type {HTMLTextAreaElement} */ (el('textarea', 'field climb-goal'));
  goalInput.rows = 3;
  goalInput.placeholder = 'Improve latency or throughput of a target workload while keeping every test green…';
  goalInput.value = initialGoal.trim();

  const repoInput = /** @type {HTMLInputElement} */ (el('input', 'field'));
  repoInput.type = 'text';
  repoInput.value = cwd ?? '';
  repoInput.placeholder = '/path/to/repository';

  const projectInput = /** @type {HTMLInputElement} */ (el('input', 'field'));
  projectInput.type = 'text';
  projectInput.placeholder = 'Project name (defaults to repo folder)';

  const projectSelect = /** @type {HTMLSelectElement} */ (el('select', 'field'));
  projectSelect.hidden = true;

  const baseRefInput = /** @type {HTMLInputElement} */ (el('input', 'field'));
  baseRefInput.type = 'text';
  baseRefInput.placeholder = 'Optional git ref (default: HEAD)';

  const hoursInput = /** @type {HTMLInputElement} */ (el('input', 'field'));
  hoursInput.type = 'number';
  hoursInput.min = '0.25';
  hoursInput.max = String(MAX_HOURS);
  hoursInput.step = '0.25';
  hoursInput.value = String(DEFAULT_HOURS);

  const workersInput = /** @type {HTMLInputElement} */ (el('input', 'field'));
  workersInput.type = 'number';
  workersInput.min = '1';
  workersInput.max = '64';
  workersInput.step = '1';
  workersInput.value = String(DEFAULT_WORKERS);

  const rosterBox = el('div', 'climb-roster');
  const constraintsBox = el('div', 'climb-constraints');
  constraintsBox.hidden = true;

  // Collapsible fast-path evaluation configuration.
  const evalDetails = el('details', 'climb-eval');
  evalDetails.append(el('summary', 'climb-eval-summary', 'Fast-path evaluation (optional — leave blank for auto-discovery)'));
  const evalCmd = /** @type {HTMLInputElement} */ (el('input', 'field'));
  evalCmd.placeholder = 'Benchmark command returning metric';
  const corrCmd = /** @type {HTMLInputElement} */ (el('input', 'field'));
  corrCmd.placeholder = 'Correctness test command';
  const prepCmd = /** @type {HTMLInputElement} */ (el('input', 'field'));
  prepCmd.placeholder = 'Optional prepare / build command';
  const globsInput = /** @type {HTMLInputElement} */ (el('input', 'field'));
  globsInput.placeholder = 'Optional writable globs (comma-separated)';
  const dirSelect = /** @type {HTMLSelectElement} */ (el('select', 'field'));
  for (const [val, label] of [
    ['', 'Auto direction'],
    ['minimize', 'Minimize (lower is better)'],
    ['maximize', 'Maximize (higher is better)'],
  ]) {
    const opt = el('option', '', label);
    opt.value = val;
    dirSelect.append(opt);
  }
  const modeSelect = /** @type {HTMLSelectElement} */ (el('select', 'field'));
  for (const [val, label] of [
    ['', 'Auto measurement mode'],
    ['paired', 'Paired race'],
    ['benchmark', 'Benchmark'],
  ]) {
    const opt = el('option', '', label);
    opt.value = val;
    modeSelect.append(opt);
  }
  const evalGrid = el('div', 'climb-grid');
  evalGrid.append(
    field('Eval command', evalCmd),
    field('Correctness command', corrCmd),
    field('Prepare command', prepCmd),
    field('Writable globs', globsInput),
    field('Direction', dirSelect),
    field('Measurement mode', modeSelect),
  );
  evalDetails.append(evalGrid);

  const errorEl = el('p', 'climb-error');
  errorEl.hidden = true;

  const cancelBtn = button('btn', 'Cancel', () => dialog.close());
  const launchBtn = /** @type {HTMLButtonElement} */ (el('button', 'btn btn-accent', 'Start climb'));
  launchBtn.type = 'submit';
  const actions = el('div', 'dialog-actions');
  actions.append(cancelBtn, launchBtn);

  const row1 = el('div', 'climb-grid');
  row1.append(field('Repository root', repoInput), field('Project', projectInput));
  const row2 = el('div', 'climb-grid climb-grid-3');
  row2.append(field('Base ref', baseRefInput), field('Time cap (hours)', hoursInput), field('Swarm workers', workersInput));

  formEl.append(field('Optimization goal', goalInput), projectSelect, row1, row2, constraintsBox, rosterBox, evalDetails, errorEl, actions);
  body.append(formEl);

  /** @type {CatalogEntry[]} */
  let catalog = [];
  /** @type {Record<'architects' | 'openers' | 'swarm' | 'reviewers', AgentSlot[]> | null} */
  let roster = null;

  /** @param {string} label @param {HTMLElement} control */
  function field(label, control) {
    const wrap = el('label', 'climb-field');
    wrap.append(el('span', 'climb-label', label), control);
    return wrap;
  }

  function renderRoster() {
    rosterBox.replaceChildren();
    if (!catalog.length || !roster) {
      rosterBox.append(el('p', 'climb-note', 'Using orchestrator default agent roster.'));
      return;
    }
    const r = roster;
    /** @type {Array<['architects' | 'openers' | 'swarm' | 'reviewers', string, string]>} */
    const roles = [
      ['architects', 'Architects', 'Designs eval harness & strategy (first seat has final say)'],
      ['openers', 'Openers', 'Explores bold starting candidates'],
      ['swarm', 'Swarm', 'High-throughput candidate search'],
      ['reviewers', 'Reviewers', 'Audits winning diff before export'],
    ];
    for (const [key, title, hint] of roles) {
      const group = el('div', 'climb-role');
      const head = el('div', 'climb-role-head');
      head.append(
        el('span', 'climb-role-title', title),
        el('span', 'climb-role-hint', hint),
        button('btn btn-quiet', '+ Seat', () => {
          r[key].push(toSlot(catalog[0]));
          renderRoster();
        }),
      );
      const list = el('div', 'climb-seats');
      r[key].forEach((slot, idx) => {
        const seat = el('div', 'climb-seat');
        const sel = /** @type {HTMLSelectElement} */ (el('select', 'field climb-seat-model'));
        sel.setAttribute('aria-label', `${title} seat ${idx + 1} model`);
        catalog.forEach((entry, ci) => {
          const opt = el('option', '', entry.label);
          opt.value = String(ci);
          if (entry.providerInstanceId === slot.providerInstanceId && entry.modelId === slot.model) opt.selected = true;
          sel.append(opt);
        });
        sel.addEventListener('change', () => {
          const picked = catalog[Number(sel.value)];
          if (picked) {
            r[key][idx] = toSlot(picked);
            renderRoster();
          }
        });
        seat.append(sel);

        const match = catalog.find((e) => e.providerInstanceId === slot.providerInstanceId && e.modelId === slot.model);
        if (match?.effortOption) {
          const effOpt = match.effortOption;
          const effSel = /** @type {HTMLSelectElement} */ (el('select', 'field climb-seat-effort'));
          effSel.setAttribute('aria-label', `${title} seat ${idx + 1} ${effOpt.id}`);
          const cur = slot.options?.find((o) => o.id === effOpt.id)?.value ?? effOpt.defaultValue;
          for (const val of effOpt.values) {
            const opt = el('option', '', val);
            opt.value = val;
            if (val === cur) opt.selected = true;
            effSel.append(opt);
          }
          effSel.addEventListener('change', () => {
            r[key][idx] = { ...slot, options: [{ id: effOpt.id, value: effSel.value }] };
          });
          seat.append(effSel);
        }

        if (idx === 0 && r[key].length > 1) {
          seat.append(el('span', 'climb-lead-badge', 'Lead'));
        } else if (idx > 0) {
          seat.append(
            button('btn btn-quiet', 'Lead', () => {
              r[key] = leadFirst(r[key], idx);
              renderRoster();
            }),
          );
        }
        if (r[key].length > 1) {
          seat.append(
            iconButton(crossIcon(), `Remove ${title.toLowerCase()} seat ${idx + 1}`, () => {
              r[key].splice(idx, 1);
              renderRoster();
            }),
          );
        }
        list.append(seat);
      });
      group.append(head, list);
      rosterBox.append(group);
    }
  }

  let closed = false;
  dialog.addEventListener('close', () => {
    closed = true;
    dialog.remove();
  });

  // Load live capabilities and registered projects.
  status.textContent = 'Loading capabilities…';
  void daemon
    .orchestratorInfo()
    .then((info) => {
      if (closed) return;
      status.textContent = info.campaignHealth?.status ? `Daemon: ${info.campaignHealth.status}` : 'Ready';
      const parsed = catalogFromCapabilities(info);
      catalog = parsed.entries;
      roster = defaultRosterFromCatalog(catalog);
      renderRoster();
      if (parsed.constraints.length) {
        constraintsBox.hidden = false;
        constraintsBox.replaceChildren(...parsed.constraints.map((c) => el('p', 'climb-constraint', c)));
      }
      const projects = Array.isArray(info?.projects?.projects) ? info.projects.projects : [];
      if (projects.length) {
        projectSelect.hidden = false;
        projectSelect.setAttribute('aria-label', 'Registered project');
        projectSelect.replaceChildren(el('option', '', 'Pick a registered project…'));
        for (const p of projects) {
          projectSelect.append(el('option', '', `${p.title ?? p.name ?? p.id} — ${p.workspaceRoot ?? ''}`));
          if (cwd && p.workspaceRoot && cwd.startsWith(p.workspaceRoot) && !projectInput.value) {
            projectInput.value = String(p.title ?? p.name ?? '');
          }
        }
        projectSelect.addEventListener('change', () => {
          const picked = projects[projectSelect.selectedIndex - 1];
          if (!picked) return;
          if (picked.workspaceRoot) repoInput.value = String(picked.workspaceRoot);
          if (picked.title ?? picked.name) projectInput.value = String(picked.title ?? picked.name);
        });
      }
    })
    .catch((err) => {
      if (closed) return;
      status.textContent = 'Capabilities unavailable';
      errorEl.hidden = false;
      errorEl.textContent = errorMessage(err);
    });

  formEl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const goal = goalInput.value.trim();
    const repoRoot = repoInput.value.trim();
    if (!goal || !repoRoot) {
      errorEl.hidden = false;
      errorEl.textContent = !goal ? 'Enter an optimization goal.' : 'Enter the repository root path.';
      return;
    }
    errorEl.hidden = true;
    launchBtn.disabled = true;
    status.textContent = 'Starting…';
    try {
      const input = buildClimbPayload({
        project: projectInput.value,
        repoRoot,
        baseRef: baseRefInput.value,
        goal,
        hours: Number(hoursInput.value),
        swarmWorkers: Number(workersInput.value),
        roster,
        evalCommand: evalCmd.value,
        correctnessCommand: corrCmd.value,
        prepareCommand: prepCmd.value,
        writableGlobs: globsInput.value,
        direction: dirSelect.value,
        measurementMode: modeSelect.value,
      });
      const res = await daemon.startOrchestratorWorkflow({
        input,
        title: goal.slice(0, 72),
        ...(target ? { target } : {}),
      });
      const runId = typeof res?.run?.runId === 'string' ? res.run.runId : null;
      dialog.close();
      ctx.showWidget('campaigns', { runId, campaignId: null, view: 'progress' });
    } catch (err) {
      errorEl.hidden = false;
      errorEl.textContent = errorMessage(err);
      status.textContent = '';
      launchBtn.disabled = false;
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  goalInput.focus();
}
