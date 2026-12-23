/** Optimization campaigns and durable workflow runs from a connected orchestrator. */
import { button, el } from '../ui/dom.js';
import { campaignIcon } from '../ui/icons.js';
import { askConfirm } from '../ui/dialog.js';
import { errorMessage } from '../ui/format.js';
import { openClimbLauncher } from '../ui/climb-launcher.js';
import { DaemonError, getDaemon } from '../daemon/client.js';
import { parseDiff } from '../github/diff.js';
import { formatDuration, formatGain, frontierChart, paretoChart } from '../campaigns/charts.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { OrchestratorWatch } from '../../daemon/orchestrator.js' */

/**
 * @typedef {{
 *   key: string,
 *   campaignId: string | null,
 *   runId: string | null,
 *   title: string,
 *   status: string,
 *   licence: string | null,
 *   gainPct: number | null,
 *   watch: OrchestratorWatch | null,
 * }} CampaignItem
 */

const POLL_MS = 4_000;
const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'stopped', 'skipped', 'exported']);
const LICENCE_STEPS = /** @type {const} */ ([
  ['search', 'Search'],
  ['claim', 'Claim'],
  ['export', 'Export'],
]);

/** @param {string | null | undefined} licence */
const licenceRank = (licence) => (licence === 'export' ? 2 : licence === 'claim' ? 1 : 0);

/** @param {string} status */
const statusTone = (status) => {
  if (status === 'running' || status === 'initializing') return 'is-running';
  if (status === 'completed' || status === 'exported' || status === 'done') return 'is-ok';
  if (status === 'paused' || status === 'waiting') return 'is-warn';
  if (status === 'failed' || status === 'cancelled' || status === 'stopped') return 'is-bad';
  return '';
};

/** @param {Record<string, any>} job */
function workerStateLabel(job) {
  if (job.status === 'completed') return 'Done';
  if (job.status === 'failed') return 'Failed';
  if (job.status !== 'running') return 'Stopped';
  if (job.stage === 'building') return 'Building & testing';
  if (job.stage === 'waiting') return 'Waiting to race';
  if (job.stage === 'racing') return 'Racing';
  return 'Writing';
}

/** @param {string} role */
function roleLabel(role) {
  if (role === 'frontier_opener') return 'Frontier Opener';
  return role.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** @param {string | null | undefined} from @param {string | number | null | undefined} to */
function elapsedBetween(from, to) {
  if (!from) return '—';
  const start = Date.parse(from);
  const end = typeof to === 'number' ? to : to ? Date.parse(to) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '—';
  return formatDuration((end - start) / 1000);
}

/** @param {string[]} cols */
function tableHead(cols) {
  const thead = el('thead');
  const tr = el('tr');
  for (const c of cols) tr.append(el('th', '', c));
  thead.append(tr);
  return thead;
}

/** Renders a unified git diff using Cockpit's diff parser. @param {string} patch */
function renderDiff(patch) {
  const files = parseDiff(patch);
  if (!files.length) return el('p', 'camp-muted', 'No diff changes recorded.');
  const box = el('div', 'camp-diff');
  for (const file of files) {
    const card = el('div', 'camp-diff-file');
    const head = el('div', 'camp-diff-head');
    head.append(
      el('code', 'camp-diff-path', file.from ? `${file.from} → ${file.path}` : file.path),
      el('span', 'camp-diff-counts', `+${file.additions} / -${file.deletions}`),
    );
    card.append(head);
    if (file.binary) {
      card.append(el('p', 'camp-muted', 'Binary file changed.'));
    } else {
      const pre = el('pre', 'camp-diff-code');
      for (const hunk of file.hunks) {
        pre.append(el('div', 'camp-diff-line is-hunk', hunk.header));
        for (const line of hunk.lines) {
          const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
          pre.append(el('div', `camp-diff-line is-${line.kind}`, `${sign}${line.text}`));
        }
      }
      card.append(pre);
    }
    box.append(card);
  }
  return box;
}

export default {
  type: 'campaigns',
  title: 'Campaigns',
  description: 'Optimization campaigns and workflow runs',
  icon: campaignIcon,
  available: () => getDaemon().orchestrator() !== null,
  newParams: () => ({ campaignId: null, runId: null, view: 'progress' }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createCampaignsWindow(body, ctx, getDaemon());
  },
};

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createCampaignsWindow(body, ctx, daemon) {
  const root = el('div', 'camp');
  const layout = el('div', 'camp-layout');
  const sidebar = el('aside', 'camp-sidebar');
  const main = el('div', 'camp-main');

  // Persistent slots keep interactive controls (especially the steering input) focused across refreshes.
  const bannerSlot = el('div', 'camp-slot');
  const questionsSlot = el('div', 'camp-slot');
  const topSlot = el('div', 'camp-slot');

  const controlsCard = el('section', 'camp-card camp-controls');
  controlsCard.hidden = true;
  const ctrlRow = el('div', 'camp-btn-row');
  const toggleBtn = button('btn', 'Pause', () => void runControl(campaignDetail?.status === 'paused' ? 'resume' : 'pause'));
  const budgetBtn = button('btn', '+2h Budget', () => void runControl('update_budget', 7_200));
  const consolidateBtn = button('btn', 'Consolidate', () => void runControl('consolidate'));
  const stopBtn = button('btn btn-danger', 'Stop', () => void runControl('stop'));
  ctrlRow.append(toggleBtn, budgetBtn, consolidateBtn, stopBtn);

  const steerForm = el('form', 'camp-steer');
  const steerInput = /** @type {HTMLInputElement} */ (el('input', 'field camp-steer-input'));
  steerInput.type = 'text';
  steerInput.setAttribute('aria-label', 'Steer active search');
  steerInput.placeholder = 'Steer active search (e.g. avoid allocations in inner loop)…';
  const steerBtn = /** @type {HTMLButtonElement} */ (el('button', 'btn', 'Steer'));
  steerBtn.type = 'submit';
  steerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void sendSteer();
  });
  steerForm.append(steerInput, steerBtn);
  const steerNotesSlot = el('div', 'camp-steer-notes');
  controlsCard.append(ctrlRow, steerForm, steerNotesSlot);

  const bodySlot = el('div', 'camp-slot');

  main.append(bannerSlot, questionsSlot, topSlot, controlsCard, bodySlot);
  layout.append(sidebar, main);
  root.append(layout);
  body.append(root);

  const climbBtn = button('btn btn-accent', 'New climb', () => openClimbLauncher({ daemon, ctx }));
  const refreshBtn = button('btn btn-quiet', 'Refresh', () => void refreshAll(true));
  const progressTab = button('btn btn-quiet', 'Progress', () => ctx.setParams({ view: 'progress' }));
  const stepsTab = button('btn btn-quiet', 'Steps', () => ctx.setParams({ view: 'steps' }));
  const tabs = el('span', 'camp-view-tabs');
  tabs.append(progressTab, stepsTab);
  ctx.headActions.append(tabs, refreshBtn, climbBtn);

  /** @type {string | null} */
  let activeKey = null;
  /** @type {string | null} */
  let lastSelStatus = null;
  /** @type {Map<string, { campaignId: string | null, runId: string | null, title: string, status: string }>} */
  const standaloneRuns = new Map();
  /** @type {Record<string, any> | null} */
  let campaignDetail = null;
  /** @type {Record<string, any> | null} */
  let workflowDetail = null;
  /** @type {string | null} */
  let workflowError = null;
  /** @type {string | null} */
  let diffPatch = null;
  /** @type {'idle' | 'loading' | 'loaded' | 'error'} */
  let diffState = 'idle';
  /** @type {string | null} */
  let diffError = null;
  /** @type {Record<string, any> | null} */
  let verifyData = null;
  let showDiff = false;
  let busy = false;
  /** @type {string | null} */
  let loadError = null;
  /** @type {string | null} */
  let actionError = null;
  /** @type {string | null} */
  let actionNotice = null;
  let reqSeq = 0;
  /** @type {symbol | null} */
  let refreshToken = null;
  let hadOrchestrator = Boolean(daemon.orchestrator());
  let destroyed = false;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;

  const currentView = () => (ctx.params.view === 'steps' ? 'steps' : 'progress');

  /** Resets all per-selection detail state when switching to a different campaign/run. @param {string | null} nextKey @param {string | null} [nextStatus] */
  function resetForSelection(nextKey, nextStatus = null) {
    if (nextKey === activeKey) return false;
    activeKey = nextKey;
    lastSelStatus = nextStatus;
    campaignDetail = null;
    workflowDetail = null;
    workflowError = null;
    diffPatch = null;
    diffState = 'idle';
    diffError = null;
    verifyData = null;
    showDiff = false;
    loadError = null;
    actionError = null;
    actionNotice = null;
    steerInput.value = '';
    reqSeq += 1;
    return true;
  }

  /** Combines SSE campaigns, local watches, and any standalone launched param run into one list. @returns {CampaignItem[]} */
  function buildItems() {
    const view = daemon.orchestrator();
    if (!view) return [];
    const watches = view.watches ?? [];
    const rawCampaigns = view.campaigns ?? [];
    /** @type {CampaignItem[]} */
    const list = [];
    const matchedRuns = new Set();

    for (const c of rawCampaigns) {
      const cid = String(c.campaign_id ?? '');
      if (!cid) continue;
      const watch = watches.find((w) => w.campaignId === cid) ?? null;
      if (watch) matchedRuns.add(watch.runId);
      list.push({
        key: `c:${cid}`,
        campaignId: cid,
        runId: watch?.runId ?? null,
        title: String(c.title ?? watch?.title ?? cid),
        status: String(c.status ?? 'unknown'),
        licence: typeof c.licence === 'string' ? c.licence : null,
        gainPct: typeof c.best_gain_pct === 'number' ? c.best_gain_pct : (watch?.gainPct ?? null),
        watch,
      });
    }

    for (const w of watches) {
      if (matchedRuns.has(w.runId)) continue;
      list.push({
        key: `r:${w.runId}`,
        campaignId: w.campaignId,
        runId: w.runId,
        title: w.title || w.workflow,
        status: w.status,
        licence: null,
        gainPct: w.gainPct,
        watch: w,
      });
    }

    // Preserve standalone launches (without a conversation watch) even after selecting other items.
    const wantCid = typeof ctx.params.campaignId === 'string' && ctx.params.campaignId ? ctx.params.campaignId : null;
    const wantRun = typeof ctx.params.runId === 'string' && ctx.params.runId ? ctx.params.runId : null;
    const isKnown = (/** @type {string | null} */ cid, /** @type {string | null} */ rid) =>
      Boolean((cid && list.some((i) => i.campaignId === cid)) || (rid && list.some((i) => i.runId === rid)));
    if ((wantCid || wantRun) && !isKnown(wantCid, wantRun)) {
      const key = wantCid ? `c:${wantCid}` : `r:${wantRun}`;
      if (!standaloneRuns.has(key)) {
        standaloneRuns.set(key, { campaignId: wantCid, runId: wantRun, title: wantCid ?? wantRun ?? key, status: 'running' });
      }
    }
    for (const [key, entry] of standaloneRuns) {
      if (isKnown(entry.campaignId, entry.runId)) {
        standaloneRuns.delete(key);
        continue;
      }
      list.unshift({
        key,
        campaignId: entry.campaignId,
        runId: entry.runId,
        title: entry.title,
        status: entry.status,
        licence: null,
        gainPct: null,
        watch: null,
      });
    }
    return list;
  }

  /** @param {CampaignItem[]} all @returns {CampaignItem | null} */
  function pickSelected(all) {
    if (!all.length) return null;
    const wantCid = typeof ctx.params.campaignId === 'string' ? ctx.params.campaignId : null;
    const wantRun = typeof ctx.params.runId === 'string' ? ctx.params.runId : null;
    return (
      (wantCid && all.find((i) => i.campaignId === wantCid)) ||
      (wantRun && all.find((i) => i.runId === wantRun)) ||
      all[0]
    );
  }

  /** @param {CampaignItem | null} sel */
  function syncChrome(sel) {
    const view = daemon.orchestrator();
    ctx.setCrumb(view?.label ?? null);
    climbBtn.hidden = !view?.features.climb;
    ctx.setLabel(sel ? sel.title : null);
    tabs.hidden = !sel || !sel.runId;
    progressTab.classList.toggle('is-active', currentView() === 'progress');
    stepsTab.classList.toggle('is-active', currentView() === 'steps');
    const anyAsking = Boolean(view?.watches.some((w) => w.pendingQuestions.length > 0));
    const anyRunning = Boolean(sel && !TERMINAL.has(sel.status));
    ctx.setActivity(anyAsking ? 'asking' : anyRunning ? 'working' : null);
  }

  /** @param {boolean} [force] */
  async function refreshAll(force = false) {
    const view = daemon.orchestrator();
    if (!view || destroyed) return draw();
    if (refreshToken && !force) return;
    const token = Symbol();
    refreshToken = token;
    const seq = ++reqSeq;
    try {
      if (view.features.campaigns) {
        try {
          await daemon.refreshOrchestratorCampaigns();
          if (seq !== reqSeq || destroyed) return;
          loadError = null;
        } catch (err) {
          if (seq !== reqSeq || destroyed) return;
          loadError = errorMessage(err);
        }
      }
      await refreshSelected(seq);
    } finally {
      if (refreshToken === token) refreshToken = null;
    }
  }

  /** @param {number} [seq] */
  async function refreshSelected(seq = ++reqSeq) {
    const view = daemon.orchestrator();
    const all = buildItems();
    const sel = pickSelected(all);
    resetForSelection(sel?.key ?? null, sel?.status ?? null);
    if (!view || !sel || destroyed) return draw();
    const targetKey = sel.key;
    if (showDiff && diffState === 'idle') {
      diffState = 'loading';
      draw();
    }
    /** @type {Promise<void>[]} */
    const tasks = [];
    if (sel.campaignId && view.features.campaigns) {
      tasks.push(
        daemon
          .orchestratorCampaign(sel.campaignId, { diff: showDiff })
          .then((res) => {
            if (seq !== reqSeq || destroyed || activeKey !== targetKey) return;
            campaignDetail = res?.campaign ?? res ?? null;
            if (showDiff) {
              diffPatch = typeof res?.diff?.patch_diff === 'string' ? res.diff.patch_diff : '';
              diffState = 'loaded';
              diffError = null;
            }
            if (res?.verify) verifyData = res.verify;
            loadError = null;
          })
          .catch((err) => {
            if (seq !== reqSeq || destroyed || activeKey !== targetKey) return;
            const msg = errorMessage(err);
            loadError = msg;
            if (showDiff && diffState === 'loading') {
              diffState = 'error';
              diffError = msg;
            }
          }),
      );
    }
    if (sel.runId && view.features.workflows) {
      tasks.push(
        daemon
          .readOrchestratorWorkflow(sel.runId)
          .then((res) => {
            if (seq !== reqSeq || destroyed || activeKey !== targetKey) return;
            workflowDetail = res;
            workflowError = null;
            const entry = standaloneRuns.get(targetKey);
            if (entry && res?.run) {
              if (typeof res.run.title === 'string' && res.run.title) entry.title = res.run.title;
              if (typeof res.run.status === 'string') entry.status = res.run.status;
            }
          })
          .catch((err) => {
            if (seq !== reqSeq || destroyed || activeKey !== targetKey) return;
            workflowError = errorMessage(err);
          }),
      );
    }
    await Promise.all(tasks);
    if (!destroyed && seq === reqSeq && activeKey === targetKey) draw();
  }

  /** Shared busy/error/identity lifecycle for user actions. @param {string} targetKey @param {() => Promise<void>} fn */
  async function runAction(targetKey, fn) {
    if (busy || activeKey !== targetKey) return;
    busy = true;
    actionError = null;
    actionNotice = null;
    draw();
    try {
      await fn();
    } catch (err) {
      if (!destroyed && activeKey === targetKey) actionError = errorMessage(err);
    } finally {
      busy = false;
      if (!destroyed) draw();
    }
  }

  /** @param {string} verb @param {number} [addSecs] */
  async function runControl(verb, addSecs) {
    const targetKey = activeKey;
    const camp = campaignDetail;
    const cid = camp?.campaign_id ?? null;
    if (!targetKey || !cid || typeof camp?.revision !== 'number' || busy) return;
    if (verb === 'stop') {
      const ok = await askConfirm('Stop this optimization campaign? Workers will finish or cancel and no further search rounds will run.', 'Stop campaign');
      if (!ok || destroyed || activeKey !== targetKey) return;
    }
    await runAction(targetKey, async () => {
      try {
        const res = await daemon.controlOrchestratorCampaign(cid, {
          expectedRevision: camp.revision,
          verb,
          ...(addSecs !== undefined ? { addSecs } : {}),
        });
        if (destroyed || activeKey !== targetKey) return;
        if (res?.campaign) campaignDetail = res.campaign;
        actionNotice = verb === 'update_budget' ? 'Added +2h budget.' : `Applied ${verb.replace(/_/g, ' ')}.`;
        await refreshSelected();
      } catch (err) {
        if (err instanceof DaemonError && err.status === 409) {
          if (destroyed || activeKey !== targetKey) return;
          actionError = 'Campaign state changed while submitting — refreshed to the latest revision. Try again if still needed.';
          await refreshSelected();
          return;
        }
        throw err;
      }
    });
  }

  async function sendSteer() {
    const targetKey = activeKey;
    const camp = campaignDetail;
    const cid = camp?.campaign_id ?? null;
    const text = steerInput.value.trim();
    if (!targetKey || !cid || typeof camp?.revision !== 'number' || !text || busy) return;
    await runAction(targetKey, async () => {
      try {
        const res = await daemon.steerOrchestratorCampaign(cid, { expectedRevision: camp.revision, text });
        if (destroyed || activeKey !== targetKey) return;
        if (res?.campaign) campaignDetail = res.campaign;
        steerInput.value = '';
        actionNotice = 'Steering note sent.';
        await refreshSelected();
      } catch (err) {
        if (err instanceof DaemonError && err.status === 409) {
          if (destroyed || activeKey !== targetKey) return;
          actionError = 'Campaign revision updated — refreshed. Re-send steering if needed.';
          await refreshSelected();
          return;
        }
        throw err;
      }
    });
  }

  async function runVerify() {
    const targetKey = activeKey;
    const cid = campaignDetail?.campaign_id ?? null;
    if (!targetKey || !cid || busy) return;
    await runAction(targetKey, async () => {
      const res = await daemon.verifyOrchestratorCampaign(cid);
      if (destroyed || activeKey !== targetKey) return;
      verifyData = res?.verify ?? res ?? null;
    });
  }

  /** @param {string} runId @param {string} wait @param {string} choice */
  function answerQuestion(runId, wait, choice) {
    const targetKey = activeKey;
    if (!targetKey) return;
    void runAction(targetKey, async () => {
      await daemon.signalOrchestratorWorkflow(runId, wait, { choice });
      if (destroyed || activeKey !== targetKey) return;
      actionNotice = `Sent decision "${choice}".`;
      await refreshSelected();
    });
  }

  /** @param {OrchestratorWatch | null} watch */
  function drawQuestions(watch) {
    questionsSlot.replaceChildren();
    if (!watch?.pendingQuestions.length) return;
    const box = el('section', 'camp-card camp-questions');
    box.append(el('h3', 'camp-section-title', 'Decision required'));
    for (const q of watch.pendingQuestions) {
      const row = el('div', 'camp-question');
      const qHead = el('div', 'camp-hero-top');
      qHead.append(el('div', 'camp-question-title', q.title), el('span', 'camp-pill is-warn', q.kind.replace(/_/g, ' ')));
      row.append(qHead);
      const btns = el('div', 'camp-btn-row');
      const choices = q.choices.length ? q.choices : ['approve', 'reject'];
      for (const choice of choices) {
        const b = button('btn btn-accent', choice.replace(/_/g, ' '), () => answerQuestion(watch.runId, q.wait, choice));
        b.disabled = busy;
        btns.append(b);
      }
      row.append(btns);
      box.append(row);
    }
    questionsSlot.append(box);
  }

  /** @param {Record<string, any>} camp */
  function drawProgress(camp) {
    const terminal = TERMINAL.has(String(camp.status ?? ''));
    const initializing = camp.status === 'initializing';

    // Claim-first headline + Search -> Claim -> Export licence stepper.
    const hero = el('section', 'camp-card camp-hero');
    const heroTop = el('div', 'camp-hero-top');
    const pills = el('div', 'camp-pills');
    pills.append(el('span', `camp-pill ${statusTone(String(camp.status ?? ''))}`, String(camp.status ?? 'unknown')));
    if (typeof camp.revision === 'number') pills.append(el('span', 'camp-rev', `r${camp.revision}`));
    heroTop.append(el('h2', 'camp-headline', String(camp.claim_headline || camp.title || camp.campaign_id)), pills);
    hero.append(heroTop);

    const stepper = el('ol', 'camp-stepper');
    stepper.setAttribute('aria-label', 'Evidence licence progress');
    const rank = licenceRank(camp.licence);
    LICENCE_STEPS.forEach(([key, label], i) => {
      const step = el('li', `camp-step${rank >= i ? ' is-reached' : ''}${camp.licence === key ? ' is-current' : ''}`);
      step.append(el('span', 'camp-step-dot'), el('span', 'camp-step-label', label));
      stepper.append(step);
    });
    hero.append(stepper);

    if (camp.export_artifact_path) {
      const exp = el('div', 'camp-export-path');
      exp.append(el('span', 'camp-pill is-ok', 'Exported draft'), el('code', 'camp-mono', String(camp.export_artifact_path)));
      hero.append(exp);
    }

    // KPI strip.
    const kpis = el('section', 'camp-kpis');
    const metric = (/** @type {string} */ label, /** @type {string} */ value, emphasis = false) => {
      const card = el('div', `camp-kpi${emphasis ? ' is-emphasis' : ''}`);
      card.append(el('span', 'camp-kpi-label', label), el('span', 'camp-kpi-value', value));
      return card;
    };
    const workers = camp.workers ? `${camp.workers.active ?? 0} / ${camp.workers.completed ?? 0}` : '—';
    const mde = typeof camp.aa_mde_pct === 'number' ? `±${camp.aa_mde_pct.toFixed(2)}%` : '—';
    const timeVal =
      typeof camp.elapsed_secs === 'number' && typeof camp.time_cap_secs === 'number'
        ? `${formatDuration(camp.elapsed_secs)} / ${formatDuration(camp.time_cap_secs)}`
        : typeof camp.elapsed_secs === 'number'
          ? formatDuration(camp.elapsed_secs)
          : '—';
    kpis.append(
      metric('Best Gain', formatGain(camp.best_gain_pct), true),
      metric('Workers', workers),
      metric('Legs', camp.legs_completed !== undefined ? String(camp.legs_completed) : '—'),
      metric('A/A MDE', mde),
      metric('Time', timeVal),
    );
    topSlot.replaceChildren(hero, kpis);

    // Update persistent CAS controls + steering input in place (preserves focus & typing!).
    controlsCard.hidden = false;
    const canAct = !busy && typeof camp.revision === 'number' && !terminal;
    toggleBtn.textContent = camp.status === 'paused' ? 'Resume' : 'Pause';
    toggleBtn.className = camp.status === 'paused' ? 'btn btn-accent' : 'btn';
    toggleBtn.disabled = !canAct || initializing;
    budgetBtn.disabled = !canAct;
    consolidateBtn.disabled = !canAct || initializing;
    stopBtn.disabled = !canAct;
    steerInput.disabled = !canAct;
    steerBtn.disabled = !canAct;
    const steering = Array.isArray(camp.steering) ? camp.steering.slice(-3) : [];
    steerNotesSlot.hidden = steering.length === 0;
    steerNotesSlot.replaceChildren(...steering.map((s) => el('span', 'camp-steer-chip', String(s))));

    // Frontier & Pareto SVG charts.
    const charts = el('section', 'camp-charts');
    charts.append(
      frontierChart(Array.isArray(camp.frontier?.screened) ? camp.frontier.screened : [], Array.isArray(camp.frontier?.confirmed) ? camp.frontier.confirmed : []),
      paretoChart(Array.isArray(camp.pareto) ? camp.pareto : []),
    );

    // Swarm workers table.
    const workersCard = el('section', 'camp-card');
    workersCard.append(el('h3', 'camp-section-title', 'Workers'));
    const jobs = Array.isArray(camp.jobs) ? camp.jobs : [];
    if (!jobs.length) {
      workersCard.append(el('p', 'camp-muted', 'No worker has started yet.'));
    } else {
      const wrap = el('div', 'camp-table-wrap');
      const table = el('table', 'camp-table');
      table.append(tableHead(['State', 'Trying', 'Result', 'Time']));
      const tbody = el('tbody');
      for (const job of jobs) {
        const tr = el('tr');
        const st = el('td');
        st.append(el('span', `camp-pill ${statusTone(String(job.status ?? ''))}`, workerStateLabel(job)));
        tr.append(
          st,
          el('td', '', String(job.task ?? '—')),
          el('td', 'camp-muted', String(job.outcome ?? '—')),
          el('td', 'camp-num', elapsedBetween(job.started_at, job.finished_at)),
        );
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      workersCard.append(wrap);
    }

    // Role attribution table.
    const roleCard = el('section', 'camp-card');
    roleCard.append(el('h3', 'camp-section-title', 'Agent Role Attribution'));
    const stats = Array.isArray(camp.role_stats) ? camp.role_stats : [];
    if (!stats.length) {
      roleCard.append(el('p', 'camp-muted', 'Waiting for first agent evaluation…'));
    } else {
      const wrap = el('div', 'camp-table-wrap');
      const table = el('table', 'camp-table');
      table.append(tableHead(['Role', 'Model', 'Attempted', 'Passed', 'Promoted', 'Confirmed', 'Best Gain']));
      const tbody = el('tbody');
      for (const stat of stats) {
        const tr = el('tr');
        tr.append(
          el('td', '', roleLabel(String(stat.role ?? ''))),
          el('td', 'camp-mono camp-muted', String(stat.model_label || '—')),
          el('td', 'camp-num', String(stat.attempted ?? 0)),
          el('td', 'camp-num', String(stat.passed_correctness ?? 0)),
          el('td', 'camp-num', String(stat.promoted ?? 0)),
          el('td', 'camp-num', String(stat.confirmed ?? 0)),
          el('td', `camp-num${typeof stat.best_gain_pct === 'number' && stat.best_gain_pct > 0 ? ' is-gain' : ''}`, formatGain(stat.best_gain_pct)),
        );
        tbody.append(tr);
      }
      table.append(tbody);
      wrap.append(table);
      roleCard.append(wrap);
    }

    // Export & cryptographic receipt verification.
    const exportCard = el('section', 'camp-card');
    const expHead = el('div', 'camp-hero-top');
    expHead.append(el('h3', 'camp-section-title', 'Export & Verification'));
    const expBtns = el('div', 'camp-btn-row');
    const diffBtn = button('btn', showDiff ? 'Hide diff' : 'Show diff', () => {
      showDiff = !showDiff;
      if (showDiff) {
        diffState = 'loading';
        diffError = null;
        draw();
        void refreshSelected();
      } else {
        draw();
      }
    });
    const verifyBtn = button('btn', 'Verify receipts', () => void runVerify());
    verifyBtn.disabled = busy;
    const exportBtn = button('btn btn-accent', 'Export draft', () => void runControl('export_draft'));
    exportBtn.disabled = busy || typeof camp.revision !== 'number' || camp.licence !== 'export';
    expBtns.append(diffBtn, verifyBtn, exportBtn);
    expHead.append(expBtns);
    exportCard.append(expHead);

    if (verifyData) {
      const valid = verifyData.valid === true;
      const summary = el('div', `camp-verify ${valid ? 'is-ok' : 'is-bad'}`);
      summary.append(
        el('span', `camp-pill ${valid ? 'is-ok' : 'is-bad'}`, valid ? 'Receipts verified' : 'Verification failed'),
        el('span', 'camp-muted', `${verifyData.verified_receipts ?? 0} verified · ${verifyData.failed_receipts ?? 0} failed`),
      );
      exportCard.append(summary);
    }
    if (showDiff) {
      if (diffState === 'loading') exportCard.append(el('p', 'camp-muted', 'Loading diff…'));
      else if (diffState === 'error') exportCard.append(el('div', 'camp-banner is-bad', diffError || 'Could not load diff.'));
      else exportCard.append(renderDiff(diffPatch ?? ''));
    }

    bodySlot.replaceChildren(charts, workersCard, roleCard, exportCard);
  }

  /** @param {CampaignItem} sel @param {string} runId @param {Record<string, any> | null} wf */
  function drawSteps(sel, runId, wf) {
    controlsCard.hidden = true;
    const run = wf?.run ?? null;
    const steps = Array.isArray(wf?.steps) ? wf.steps : [];

    const head = el('section', 'camp-card camp-hero');
    const top = el('div', 'camp-hero-top');
    const status = String(run?.status ?? sel.status ?? 'unknown');
    top.append(el('h2', 'camp-headline', String(run?.title || sel.title || runId)), el('span', `camp-pill ${statusTone(status)}`, status));
    head.append(top);
    if (run?.detail) head.append(el('p', 'camp-muted', String(run.detail)));

    const targetKey = sel.key;
    const btns = el('div', 'camp-btn-row');
    if (TERMINAL.has(status)) {
      const resumeBtn = button('btn btn-accent', 'Resume run', () => {
        void runAction(targetKey, async () => {
          await daemon.resumeOrchestratorWorkflow(runId);
          if (destroyed || activeKey !== targetKey) return;
          actionNotice = 'Workflow resumed.';
          await refreshSelected();
        });
      });
      resumeBtn.disabled = busy;
      btns.append(resumeBtn);
    } else {
      const cancelBtn = button('btn btn-danger', 'Cancel run', async () => {
        const ok = await askConfirm('Cancel this workflow run?', 'Cancel run');
        if (!ok || destroyed || activeKey !== targetKey) return;
        await runAction(targetKey, async () => {
          await daemon.cancelOrchestratorWorkflow(runId, 'Cancelled from Cockpit');
          if (destroyed || activeKey !== targetKey) return;
          actionNotice = 'Workflow cancelled.';
          await refreshSelected();
        });
      });
      cancelBtn.disabled = busy;
      btns.append(cancelBtn);
    }
    head.append(btns);
    topSlot.replaceChildren(head);

    const listCard = el('section', 'camp-card');
    listCard.append(el('h3', 'camp-section-title', 'Workflow steps'));
    if (workflowError) {
      listCard.append(el('div', 'camp-banner is-bad', workflowError));
    } else if (!steps.length) {
      listCard.append(el('p', 'camp-muted', wf ? 'No steps recorded yet.' : 'Loading workflow steps…'));
    } else {
      const list = el('ol', 'camp-steps');
      for (const step of steps) {
        const row = el('li', 'camp-step-row');
        row.append(
          el('span', `camp-pill ${statusTone(String(step.status ?? ''))}`, String(step.status ?? '')),
          el('span', 'camp-step-name', String(step.name ?? '')),
          el('span', 'camp-muted', String(step.kind ?? '')),
          el('span', 'camp-num camp-muted', elapsedBetween(step.startedAt, step.endedAt)),
        );
        list.append(row);
      }
      listCard.append(list);
    }
    bodySlot.replaceChildren(listCard);
  }

  function draw() {
    const view = daemon.orchestrator();
    const all = buildItems();
    const sel = pickSelected(all);
    resetForSelection(sel?.key ?? null, sel?.status ?? null);
    syncChrome(sel);

    sidebar.replaceChildren();
    bannerSlot.replaceChildren();
    questionsSlot.replaceChildren();

    if (!view) {
      sidebar.hidden = true;
      controlsCard.hidden = true;
      topSlot.replaceChildren();
      bodySlot.replaceChildren(el('div', 'camp-empty', 'No external orchestrator is configured on this machine.'));
      return;
    }

    sidebar.hidden = all.length === 0;
    for (const item of all) {
      const btn = button(`camp-item${sel?.key === item.key ? ' is-selected' : ''}`, '', () => {
        ctx.setParams({ campaignId: item.campaignId, runId: item.runId });
      });
      const rowTop = el('div', 'camp-item-top');
      rowTop.append(el('span', 'camp-item-title', item.title));
      if (item.gainPct !== null) rowTop.append(el('span', 'camp-item-gain', formatGain(item.gainPct)));
      const rowMeta = el('div', 'camp-item-meta');
      rowMeta.append(el('span', `camp-pill ${statusTone(item.status)}`, item.status));
      if (item.licence) rowMeta.append(el('span', 'camp-muted', item.licence));
      if (item.watch?.pendingQuestions.length) rowMeta.append(el('span', 'camp-pill is-warn', 'Decision'));
      btn.append(rowTop, rowMeta);
      sidebar.append(btn);
    }

    const errText = actionError || loadError || view.error;
    if (errText) bannerSlot.append(el('div', 'camp-banner is-bad', String(errText)));
    if (actionNotice) bannerSlot.append(el('div', 'camp-banner is-ok', actionNotice));

    if (!sel) {
      controlsCard.hidden = true;
      topSlot.replaceChildren();
      const empty = el('div', 'camp-empty');
      empty.append(el('p', '', 'No active campaigns or watched runs yet.'));
      if (view.features.climb) {
        empty.append(button('btn btn-accent', 'Launch a climb', () => openClimbLauncher({ daemon, ctx })));
      }
      bodySlot.replaceChildren(empty);
      return;
    }

    drawQuestions(sel.watch);

    if (currentView() === 'steps' && sel.runId) {
      drawSteps(sel, sel.runId, workflowDetail);
    } else if (campaignDetail) {
      drawProgress(campaignDetail);
    } else if (sel.runId) {
      drawSteps(sel, sel.runId, workflowDetail);
    } else {
      controlsCard.hidden = true;
      topSlot.replaceChildren();
      bodySlot.replaceChildren(el('div', 'camp-empty', loadError ? 'Could not load campaign.' : 'Loading campaign…'));
    }
  }

  function syncPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (!ctx.shown || destroyed) return;
    pollTimer = setInterval(() => {
      if (!ctx.shown || refreshToken) return;
      const sel = pickSelected(buildItems());
      if (sel && !TERMINAL.has(sel.status)) void refreshAll();
    }, POLL_MS);
  }

  const unsub = daemon.onOrchestrator(() => {
    const nowHas = Boolean(daemon.orchestrator());
    const justConnected = !hadOrchestrator && nowHas;
    hadOrchestrator = nowHas;
    const sel = pickSelected(buildItems());
    const prevStatus = lastSelStatus;
    const switched = resetForSelection(sel?.key ?? null, sel?.status ?? null);
    lastSelStatus = sel?.status ?? null;
    draw();
    if (ctx.shown && justConnected) {
      void refreshAll(true);
    } else if (ctx.shown && sel && (switched || (prevStatus !== null && prevStatus !== sel.status))) {
      void refreshSelected();
    }
  });

  draw();
  if (ctx.shown) void refreshAll(true);
  syncPolling();

  return {
    paramsChanged() {
      const sel = pickSelected(buildItems());
      resetForSelection(sel?.key ?? null, sel?.status ?? null);
      draw();
      void refreshSelected();
    },
    shownChanged() {
      syncPolling();
      if (ctx.shown) void refreshAll(true);
    },
    destroy() {
      destroyed = true;
      unsub();
      if (pollTimer) clearInterval(pollTimer);
    },
  };
}
