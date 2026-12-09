/**
 * Stats: how hooked the user is on their agents, in a window floating over the workbench, opened from the top bar.
 *
 * It sets what the daemon counted (daemon/stats.js, since it began counting: tiles marked ◦)
 * beside what omp's journals say (all time, read by the daemon's worker), grouped by who acts on
 * whom: you and your agents both ways, agents and their models, agents and their tools, you and
 * the workbench, you and your phone; then when and where it happens, and the records. Each group
 * says where its numbers come from. While open it asks again every 15 seconds (not while the page
 * is hidden), so today's numbers move; closed, it costs nothing.
 *
 * A modal <dialog>, as Spotlight is: Esc or a click outside closes it.
 */
import { button, el } from './dom.js';
import { crossIcon, statsIcon } from './icons.js';
import { errorMessage, tildeHome } from './format.js';
import { WEEKDAYS, bars, calendar, card, columns, donut, gauge, punchcard } from '../stats/charts.js';
import { addiction, amount, bytes, counted, dayKey, lastDays, money, percent, span, streaks, whole } from '../stats/derive.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { StatsReport } from '../../daemon/stats.js' */
/** @import { WidgetDef } from '../widgets/registry.js' */

const REFRESH_MS = 15_000;
const TIERS = /** @type {Record<string, string>} */ ({
  Curious: 'Dipping a toe in.',
  Casual: 'You could stop any time. Probably.',
  Regular: 'The agents know your name.',
  Hooked: 'Your agents have agents.',
  'Terminally online': 'Touch grass. Then prompt about it.',
  'Send help': 'The agents are worried about you.',
});

/** @param {number} at */
const shortDate = (at) => {
  const date = new Date(at);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};
/** @param {string} day `YYYY-MM-DD` */
const dayLabel = (day) => new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
/** A model without its provider. @param {string | null} name */
const modelLabel = (name) => (name ?? '').replace(/^[^/]+\//, '');

/**
 * A number and what it counts, a quieter note under it; `since` marks what Cockpit counted
 * itself, since it began to (◦).
 * @param {string} value @param {string} label @param {{ note?: string, since?: boolean }} [options]
 */
function tile(value, label, { note, since = false } = {}) {
  const node = el('div', `stats-kpi${since ? ' is-since' : ''}`);
  node.append(el('span', 'stats-kpi-value', value), el('span', 'stats-kpi-label', label));
  if (note) node.append(el('span', 'stats-kpi-note', note));
  return node;
}

/** @param {...HTMLElement} tiles */
const tiles = (...tiles) => {
  const grid = el('div', 'stats-kpis');
  grid.append(...tiles);
  return grid;
};

/**
 * One group: who acts on whom, what it is, where its numbers come from, then its tiles and charts.
 * `layout`: `wide` spans both columns, `pair` too with its charts two by two.
 * @param {string} relation @param {string} title @param {string} source @param {Array<Element | null | false>} content @param {'' | 'wide' | 'pair'} [layout]
 */
function group(relation, title, source, content, layout = '') {
  const section = el('section', `stats-group${layout ? ' is-wide' : ''}${layout === 'pair' ? ' is-pair' : ''}`);
  const head = el('header', 'stats-group-head');
  head.append(el('span', 'stats-relation', relation), el('h3', 'stats-group-title', title), el('span', 'stats-source', source));
  section.append(head, ...content.filter((node) => node instanceof Element));
  return section;
}

/**
 * @param {{ daemon: DaemonClient, widgets: Readonly<Record<string, WidgetDef>> }} options
 * @returns {{ root: HTMLButtonElement }} the top bar's Stats button
 */
export function createStats({ daemon, widgets }) {
  const open = button('topbar-btn stats-open', undefined, () => toggle());
  open.append(statsIcon());
  open.setAttribute('aria-label', 'Stats');

  const dialog = el('dialog', 'stats');
  dialog.setAttribute('aria-label', 'Stats');
  const titles = el('div', 'stats-titles');
  titles.append(el('h2', 'stats-title', 'Stats'), el('span', 'stats-tagline', 'How hooked are you?'));
  const status = el('span', 'stats-status');
  status.setAttribute('aria-live', 'polite');
  const close = button('stats-close', undefined, () => dialog.close());
  close.append(crossIcon());
  close.setAttribute('aria-label', 'Close');
  const head = el('header', 'stats-head');
  head.append(titles, status, close);
  const body = el('div', 'stats-body');
  dialog.append(head, body);
  document.body.append(dialog);

  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  /** @type {string | null} */
  let home = null;
  let seq = 0;

  function toggle() {
    if (dialog.open) return dialog.close();
    dialog.showModal();
    if (!body.childElementCount) body.append(el('p', 'stats-loading', 'Reading what your agents did… the first look reads every journal, later ones only what is new.'));
    void refresh();
    timer = setInterval(() => document.hidden || void refresh(), REFRESH_MS);
  }

  async function refresh() {
    const mine = ++seq;
    try {
      home ??= (await daemon.config()).home;
      const report = await daemon.stats();
      if (mine !== seq || !dialog.open) return;
      const scroll = body.scrollTop;
      body.replaceChildren(...render(report));
      body.scrollTop = scroll;
      status.textContent = `Live · ${new Date(report.now).toLocaleTimeString()}`;
    } catch (err) {
      if (mine === seq) status.textContent = `Could not read the stats: ${errorMessage(err)}`;
    }
  }

  /** @param {StatsReport} report @returns {HTMLElement[]} */
  function render(report) {
    const { now, counts, journals: j } = report;
    const c = (/** @type {string} */ key) => counts[key] ?? 0;
    /** The sum of every count whose key `test` keeps. @param {(key: string) => boolean} test */
    const sumOf = (test) => Object.entries(counts).reduce((n, [key, value]) => (test(key) && !key.startsWith('max:') ? n + value : n), 0);
    const since = { since: true };
    const byCockpit = `Cockpit · since ${shortDate(report.since)}`;
    const both = `omp journals, all time · ◦ ${byCockpit}`;

    const t = j?.totals;
    const byDay = new Map((j?.days ?? []).map((d) => [d.day, d]));
    const today = byDay.get(dayKey(now));
    const month = lastDays(30, now).map((d) => byDay.get(d));
    const monthPrompts = month.reduce((n, d) => n + (d?.prompts ?? 0), 0);
    const monthCost = month.reduce((n, d) => n + (d?.cost ?? 0), 0);
    const active = (j?.days ?? []).filter((d) => d.prompts > 0);
    const streak = streaks(active.map((d) => d.day), now);
    const hours = j?.hours ?? [];
    const allHours = hours.reduce((a, b) => a + b, 0);
    const night = hours.reduce((n, v, i) => (i % 24 < 5 ? n + v : n), 0);
    const weekend = hours.slice(5 * 24).reduce((a, b) => a + b, 0);
    const score = addiction({ promptsPerDay: monthPrompts / 30, streak: streak.current, monthCost, parallel: c('max:working'), night: allHours ? night / allHours : 0 });

    const hero = el('section', 'stats-hero');
    const verdict = el('div', 'stats-verdict');
    verdict.append(el('span', 'stats-tier', score.tier), el('span', 'stats-roast', TIERS[score.tier]), el('span', 'stats-score-note', 'Addiction score: prompts a day this month, streak, spend, agents at once, nights.'));
    const gaugeBox = gauge(score.score);
    gaugeBox.setAttribute('role', 'img');
    gaugeBox.setAttribute('aria-label', `Addiction score ${score.score} of 100: ${score.tier}`);
    hero.append(
      gaugeBox,
      verdict,
      t
        ? tiles(
            tile(whole(t.prompts + t.steers), 'prompts, ever'),
            tile(money(t.cost), 'spent, estimated'),
            tile(span(t.agentMs), 'agents at work'),
            tile(`${streak.current}d`, 'streak', { note: `longest ${streak.longest}d` }),
            tile(whole(today?.prompts ?? 0), 'prompts today', { note: `${money(today?.cost ?? 0)} · ${span(today?.agentMs ?? 0)} of agent time` }),
          )
        : el('p', 'stats-error', `The journals could not be read: ${report.journalsError ?? 'no answer'}`),
    );

    /** @type {HTMLElement[]} */
    const groups = [];
    if (j && t) {
      const ninety = lastDays(90, now);
      const sixty = lastDays(60, now);
      const tool = (/** @type {string} */ name) => j.tools.find((x) => x.name === name)?.calls ?? 0;
      const tokensIn = t.input + t.cacheRead + t.cacheWrite;
      const top = j.models.slice(0, 5).map((m) => m.name);
      const others = j.models.slice(5);

      groups.push(
        group('You → Agents', 'What you asked', both, [
          tiles(
            tile(whole(t.prompts), 'prompts', { note: `${whole(t.steers)} more as steers, mid-turn` }),
            tile(amount(t.words), 'words typed', { note: `${Math.round(t.words / Math.max(1, t.prompts + t.steers))} a prompt` }),
            tile(whole(t.continues), '“.” to carry on'),
            tile(whole(t.shells), '! shell lines'),
            tile(whole(t.images), 'screenshots sent'),
            tile(whole(j.cockpit.comments), 'comments on replies'),
            tile(whole(j.cockpit.questions + j.cockpit.asides), 'side questions', { note: `${whole(j.cockpit.answers)} answers kept` }),
            tile(whole(c('rpc:branch')), 'rewinds', since),
            tile(whole(c('rpc:abort_and_restore_queue')), 'turns stopped', since),
            tile(whole(c('rpc:slash')), 'slash commands', since),
          ),
          card('Prompts a day', `last 90 days · ${whole(ninety.reduce((n, d) => n + (byDay.get(d)?.prompts ?? 0), 0))}`, (say) =>
            columns(ninety.map((d) => [byDay.get(d)?.prompts ?? 0]), (i) => `${dayLabel(ninety[i])}: ${whole(byDay.get(ninety[i])?.prompts ?? 0)} prompts`, say),
          ),
        ]),
        group('Agents → You', 'What they asked back', both, [
          tiles(
            tile(whole(tool('ask')), 'questions asked', { note: 'with their ask tool' }),
            tile(whole(sumOf((k) => k.startsWith('dialog:'))), 'dialogs opened', { ...since, note: `${whole(c('POST /api/sessions/:id/ui'))} answered` }),
            tile(span(c('asking-ms')), 'waiting on you', since),
            tile(whole(c('read')), 'finished turns read', { ...since, note: c('read') ? `${span(c('read-ms') / c('read'))} after, on average` : undefined }),
            tile(whole(c('max:unread')), 'unread at once, at most', since),
            tile(whole(t.scheduled), 'scheduled prompts ran'),
            tile(whole(j.cockpit.plans), 'plans kept', { note: `${whole(j.cockpit.planDecisions)} decisions logged, ${whole(j.cockpit.planRevisions)} revisions` }),
            tile(whole(j.cockpit.flaggedDecisions), 'decisions flagged', { note: `in ${whole(j.cockpit.reviewedTurns)} reviewed turns` }),
          ),
        ]),
        group('Agents → Models', 'Tokens and money', 'omp journals · all time · costs as omp prices them', [
          tiles(
            tile(money(t.cost), 'spent, estimated', { note: `${money(monthCost)} in 30 days` }),
            tile(money(today?.cost ?? 0), 'today'),
            tile(money(t.cost / Math.max(1, t.prompts + t.steers)), 'a prompt'),
            tile(whole(t.requests), 'model requests', { note: `and ${whole(t.sideRequests)} by omp itself` }),
            tile(amount(tokensIn), 'tokens in', { note: `${amount(t.input)} not cached before` }),
            tile(amount(t.output), 'tokens out'),
            tile(percent(t.cacheRead, tokensIn), 'read from cache'),
            tile(span(t.modelMs), 'waiting on models', { note: `${(t.modelMs / Math.max(1, t.requests) / 1000).toFixed(1)}s a request` }),
          ),
          card('Spend a day', `last 60 days · ${money(sixty.reduce((n, d) => n + (byDay.get(d)?.cost ?? 0), 0))}`, (say) =>
            columns(
              sixty.map((d) => {
                const models = byDay.get(d)?.models ?? {};
                const stack = top.map((m) => models[m] ?? 0);
                return [...stack, 0, Object.entries(models).reduce((n, [m, v]) => (top.includes(m) ? n : n + v), 0)];
              }),
              (i) => {
                const day = byDay.get(sixty[i]);
                const split = Object.entries(day?.models ?? {}).filter(([, v]) => v >= 0.01).sort((a, b) => b[1] - a[1]).map(([m, v]) => `${modelLabel(m)} ${money(v)}`);
                return `${dayLabel(sixty[i])}: ${money(day?.cost ?? 0)}${split.length ? ` · ${split.join(' · ')}` : ''}`;
              },
              say,
            ),
          ),
          card('Models', 'by spend', (say) =>
            donut(
              [...j.models.slice(0, 5).map((m) => ({ label: modelLabel(m.name), value: m.cost })), ...(others.length ? [{ label: `${others.length} more`, value: others.reduce((n, m) => n + m.cost, 0), series: 6 }] : [])],
              money,
              say,
            ),
          ),
          card('Speed', 'output tokens a second, as timed', () =>
            bars(
              j.models.filter((m) => m.ms > 0 && m.requests >= 10).map((m) => ({ label: modelLabel(m.name), value: m.timedOutput / (m.ms / 1000), note: counted(m.requests, 'request') })).sort((a, b) => b.value - a.value),
              (v) => `${Math.round(v)}/s`,
            ),
          ),
          card('Tokens out a day', `last 60 days · ${amount(sixty.reduce((n, d) => n + (byDay.get(d)?.output ?? 0), 0))}`, (say) =>
            columns(sixty.map((d) => [byDay.get(d)?.output ?? 0]), (i) => `${dayLabel(sixty[i])}: ${amount(byDay.get(sixty[i])?.output ?? 0)} tokens out, ${amount((byDay.get(sixty[i])?.cacheRead ?? 0) + (byDay.get(sixty[i])?.input ?? 0) + (byDay.get(sixty[i])?.cacheWrite ?? 0))} in`, say),
          ),
        ], 'pair'),
        group('Agents → Tools', 'What they did', both, [
          tiles(
            tile(whole(t.toolCalls), 'tool calls', { note: `${percent(t.toolErrors, t.toolCalls)} failed` }),
            tile(whole(t.subagents), 'subagents spawned', { note: `${whole(t.subagentRequests)} requests of theirs` }),
            tile(whole(t.turns), 'turns', { note: `${span(t.agentMs / Math.max(1, t.turns))} each, on average` }),
            tile(whole(t.compactions), 'compactions'),
            tile(whole(t.aborted), 'replies cut short'),
            tile(whole(t.errored), 'requests failed', { note: `${whole(c('retry'))} retries seen ◦` }),
            tile(whole(t.thinkingChanges), 'thinking changes', { note: j.thinking[0] ? `${j.thinking[0].name} most` : undefined }),
            tile(whole(tool('edit') + tool('write')), 'edits and writes'),
          ),
          card('Tools', 'calls; the failed share darker', () =>
            bars(j.tools.slice(0, 12).map((x) => ({ label: x.name, value: x.calls, part: x.calls ? x.errors / x.calls : 0, note: x.errors ? `${whole(x.errors)} failed` : undefined })), whole),
          ),
          j.agents.length > 0 && card('Subagents', 'by agent', () => bars(j.agents.slice(0, 8).map((a) => ({ label: a.name, value: a.count })), whole)),
          card('How requests ended', 'every model request', (say) =>
            donut(j.stops.map((s) => ({ label: { toolUse: 'called tools', stop: 'answered', aborted: 'stopped', error: 'failed', length: 'ran out of room' }[s.name] ?? s.name, value: s.count })), whole, say),
          ),
        ], 'wide'),
      );
    }

    const windowsOpened = Object.entries(counts).filter(([k]) => k.startsWith('window:')).map(([k, v]) => ({ label: widgets[k.slice(7)]?.title ?? k.slice(7), value: v })).sort((a, b) => b.value - a.value);
    const thirty = lastDays(30, now);
    const phonePrompts = ['prompt', 'steer', 'followUp', 'continue'].reduce((n, k) => n + c(`phone:rpc:${k}`), 0);
    const allPrompts = ['prompt', 'steer', 'followUp', 'continue'].reduce((n, k) => n + c(`rpc:${k}`), 0);
    groups.push(
      group('You → Cockpit', 'The workbench', byCockpit, [
        tiles(
          tile(whole(c('window:omp')), 'agent windows opened', since),
          tile(whole(windowsOpened.reduce((n, w) => n + w.value, 0)), 'windows opened', { ...since, note: `${whole(c('max:windows'))} at once, at most` }),
          tile(whole(c('launch:new')), 'conversations started', { ...since, note: `${whole(c('launch:wake'))} woken, ${whole(c('launch:fork'))} forked` }),
          tile(whole(c('max:working')), 'agents working at once', { ...since, note: `${whole(c('max:awake'))} awake at most` }),
          tile(span(c('agent-ms')), 'agents working', since),
          tile(whole(c('POST /api/terminals')), 'terminals opened', { ...since, note: `${amount(c('POST /api/terminals/:id/input'))} bursts typed` }),
          tile(whole(c('GET /api/stream') - c('phone:GET /api/stream')), 'page loads', since),
          tile(whole(c('POST /api/ask')), 'Spotlight questions', since),
          tile(whole(c('GET /api/text')), 'files opened', { ...since, note: `${whole(c('PUT /api/text'))} saved here` }),
          tile(whole(c('GET /api/github/pull')), 'pull requests read', { ...since, note: `${whole(c('POST /api/github/bugbot'))} Bugbot runs` }),
          tile(whole(c('PUT /api/scratchpads/:id')), 'note saves', since),
          tile(whole(c('POST /api/attachments')), 'files attached', since),
          tile(whole(c('POST /api/history/archive')), 'archived', { ...since, note: `${whole(c('PUT /api/pins/:id'))} pinned` }),
          tile(whole(c('PUT /api/settings')), 'settings flipped', since),
          tile(whole(c('POST /api/restart') + c('POST /api/update')), 'restarts', since),
          tile(amount(sumOf((k) => / \/api\//.test(k) && !k.startsWith('phone:'))), 'API requests served', since),
        ),
        windowsOpened.length > 0 && card('Windows opened', 'by kind', () => bars(windowsOpened, whole)),
      ]),
      group('You → Phone', 'On the go', byCockpit, [
        tiles(
          tile(whole(c('phone:GET /api/stream')), 'phone connections', since),
          tile(whole(phonePrompts), 'prompts from the phone', { ...since, note: `${percent(phonePrompts, allPrompts)} of all sent` }),
          tile(whole(c('phone:POST /api/sessions/:id/ui')), 'dialogs answered there', since),
          tile(whole(c('phone:rpc:abort_and_restore_queue')), 'turns stopped there', since),
          tile(amount(sumOf((k) => k.startsWith('phone:') && k.includes(' /api/'))), 'phone requests', since),
        ),
        card('Phone connections a day', `last 30 days · ${whole(thirty.reduce((n, d) => n + (report.days[d]?.['phone:GET /api/stream'] ?? 0), 0))}`, (say) =>
          columns(thirty.map((d) => [report.days[d]?.['phone:GET /api/stream'] ?? 0]), (i) => `${dayLabel(thirty[i])}: ${whole(report.days[thirty[i]]?.['phone:GET /api/stream'] ?? 0)} connections`, say),
        ),
      ]),
    );

    if (j && t) {
      const busiest = active.reduce((a, d) => (d.prompts > (a?.prompts ?? 0) ? d : a), /** @type {typeof active[number] | null} */ (null));
      const peak = hours.indexOf(Math.max(...hours));
      const weekday = (new Date(now).getDay() + 6) % 7;
      const weeks = lastDays(25 * 7 + weekday + 1, now);
      const { records } = j;
      /** @param {typeof records.longestTurn} feat */
      const where = (feat) => [modelLabel(feat?.model ?? null), feat?.title, feat ? shortDate(feat.at) : ''].filter(Boolean).join(' · ');
      groups.push(
        group('You ↔ Time', "When you're hooked", 'omp journals · all time · your time zone', [
          tiles(
            tile(whole(active.length), 'active days', { note: t.first ? `since ${shortDate(t.first)}` : undefined }),
            tile(`${streak.current}d`, 'streak', { note: `longest ${streak.longest}d` }),
            tile(whole(busiest?.prompts ?? 0), 'prompts on your busiest day', { note: busiest ? dayLabel(busiest.day) : undefined }),
            tile(whole(Math.round((t.prompts + t.steers) / Math.max(1, active.length))), 'prompts an active day'),
            tile(percent(night, allHours), 'after midnight', { note: 'before 5 a.m.' }),
            tile(percent(weekend, allHours), 'on weekends'),
            tile(peak >= 0 && allHours ? `${WEEKDAYS[Math.floor(peak / 24)]} ${peak % 24}h` : '—', 'busiest hour'),
          ),
          card('Every day', `prompts, last 26 weeks`, (say) =>
            calendar(weeks, (d) => byDay.get(d)?.prompts ?? 0, (i) => `${dayLabel(weeks[i])}: ${whole(byDay.get(weeks[i])?.prompts ?? 0)} prompts, ${money(byDay.get(weeks[i])?.cost ?? 0)}`, say),
          ),
          card('Every hour', 'prompts by weekday and hour', (say) => punchcard(hours, (i) => `${WEEKDAYS[Math.floor(i / 24)]} ${i % 24}:00–${(i % 24) + 1}:00: ${whole(hours[i])} prompts`, say)),
        ], 'pair'),
        group('You → Projects', 'Where', 'omp journals · all time', [
          card('Projects', 'by spend', () =>
            bars(j.projects.slice(0, 10).map((p) => ({ label: tildeHome(p.cwd, home), value: p.cost, note: `${counted(p.prompts, 'prompt')} · ${counted(p.conversations, 'conversation')}` })), money),
          ),
          card('Costliest conversations', 'all time', () =>
            bars(j.conversations.slice(0, 8).map((x) => ({ label: x.title ?? 'Untitled', value: x.cost, note: `${counted(x.prompts, 'prompt')} · ${span(x.agentMs)} at work` })), money),
          ),
        ]),
        group('Hall of fame', 'Records', 'omp journals · all time', [
          tiles(
            tile(money(records.costliestRequest?.value ?? 0), 'costliest request', { note: where(records.costliestRequest) }),
            tile(span(records.longestTurn?.value ?? 0), 'longest turn', { note: where(records.longestTurn) }),
            tile(amount(records.longestReply?.value ?? 0), 'tokens in one reply', { note: where(records.longestReply) }),
            tile(amount(records.biggestContext?.value ?? 0), 'tokens of context', { note: where(records.biggestContext) }),
            tile(span(records.slowestRequest?.value ?? 0), 'slowest request', { note: where(records.slowestRequest) }),
          ),
        ]),
      );
    }

    const grid = el('div', 'stats-groups');
    grid.append(...groups);
    const foot = el('footer', 'stats-foot');
    const scan = j?.scan;
    foot.append(
      el(
        'p',
        'stats-foot-line',
        `${scan ? `Read ${whole(scan.journals)} journals (${bytes(scan.bytes)}) in ${whole(scan.ms)} ms${scan.read ? `, ${bytes(scan.read)} of it new` : ''} · ` : ''}◦ counted by Cockpit since ${shortDate(report.since)} · nothing here leaves this Mac.`,
      ),
    );
    const every = el('details', 'stats-every');
    every.append(el('summary', '', `Every counter (${Object.keys(counts).length})`));
    const list = el('dl', 'stats-every-list');
    for (const [key, value] of Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) list.append(el('dt', '', key), el('dd', '', key.endsWith('-ms') ? span(value) : whole(value)));
    every.append(list);
    foot.append(every);
    return [hero, grid, foot];
  }

  dialog.addEventListener('close', () => clearInterval(timer));
  // A click on the backdrop lands on the dialog itself, outside its box.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  return { root: open };
}
