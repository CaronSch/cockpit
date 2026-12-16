/**
 * Connectors: which MCP servers, skills and omp settings the agents Cockpit launches load, chosen
 * per project (the Connectors window, src/ui/connectors.js), so a session does not pay in context
 * for what its project never uses. omp's own config files are never written: the choice reaches
 * an omp as one more `--config` overlay after the workbench's own (omp-session.js), generated per
 * directory in `<dir>/` and only when it changes something, so a project with no choices launches
 * exactly as before. A running omp keeps what it started with; one idle in the project goes to
 * sleep after a change (hub.js `launchChanged`) and wakes with it.
 *
 * A project is a git repository (projects.js): its worktrees share its choices. Each item is on
 * or off for all projects, and may be set otherwise for one project; effective is the project's
 * choice, else the all-projects choice, else on (a setting: omp's own value). What omp's own
 * config turns off stays off, and cannot be turned on here. In the overlay, MCP servers become
 * `mcp.allowedServers` (the servers left on; while any is off), skills `skills.ignoredSkills`
 * (the directory's own list, which an overlay replaces, and the skills turned off), settings
 * the keys chosen otherwise than omp's value.
 *
 * Every MCP server and skill seen is remembered (`known`). The first time the user level, or a
 * project, is looked at, everything there counts as already present and stays on. One that
 * appears later in a project's own files is on for that project and off for all others; one in
 * the user's files is put down to the project of the conversation that added it (of those active
 * in the last 15 minutes, the one whose tool calls name it: connector-usage.js `addedIn`): on
 * there, off elsewhere; added outside an agent (or no telling which), it is on everywhere, as omp
 * would have it. New ones are noticed as the window shows a project, as an omp is launched, and
 * as the user's MCP file or skills directory changes.
 *
 * The agents get a `connectors` tool (omp's RPC host tools, omp-session.js `HostTools`): `status`
 * says what this project has on and off and why, `enable` turns one on for this project or all
 * of them, as the user answered when asked. And Suggest settings has a one-shot omp read a
 * project's history (how often its agents used each server and skill, as the Stats reader counts
 * them in omp's journals: stats-journals.js) and
 * propose what to turn off or on, each with its reason; nothing changes until the user applies it.
 *
 * `<file>` (state-file.js): `{ version: 1, levels: { '*' | <project>: Level }, known, scanned }`:
 * the choices for all projects (`*`) and per project, each with who made it and when; every item
 * seen, with where first; which levels were looked at once already.
 */
import { createHash } from 'node:crypto';
import { existsSync, watch, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadStateFile } from './state-file.js';
import { projectOf, projectOfSync } from './projects.js';
import { EVERYTHING_OVERLAY, mcpServers, ompSettings, ompSettingsSync, skills } from './omp-catalog.js';
import { addedIn, serverUses } from './connector-usage.js';
import { defuseMentions } from '../src/omp/defuse-mentions.js';
/** @import { CatalogItem, OmpSettings } from './omp-catalog.js' */
/** @import { Usage } from './connector-usage.js' */
/** @import { Stats } from './stats.js' */
/** @import { RunModelHelper } from './model-helper.js' */
/** @import { ConnectorChange, ConnectorChoice, ConnectorItem, ConnectorKind, ConnectorProposal, ConnectorsView, PastSession, SessionMeta } from './wire.js' */
/** @import { HostTools } from './omp-session.js' */

const VERSION = 1;
/** The level holding the choices for all projects. */
const ALL = '*';
/** `mcp.allowedServers` with every server off: a name no source defines, which omp skips. */
const NO_SERVER = 'cockpit-no-mcp-server';
/** How far back a conversation counts as the one that added a user-level item. */
const ADDED_WITHIN_MS = 15 * 60_000;
/** How much of a recent journal is read for the tool calls that added an item. */
const TAIL_BYTES = 1024 * 1024;
/** How long after the user's MCP file or skills change they are looked at: editors write twice. */
const WATCH_SETTLE_MS = 2000;
/** How long the model may take to suggest settings. */
const SUGGEST_TIMEOUT_MS = 120_000;
const KINDS = /** @type {const} */ (['mcp', 'skill', 'setting']);

/** @typedef {Record<ConnectorKind, Record<string, ConnectorChoice>>} Level */
/** Where an item was first seen: a project, or null for the user's own files; `note` how it came. @typedef {{ where: string | null, note?: string }} Known */
/** @typedef {{ levels: Record<string, Level>, known: Record<'mcp' | 'skill', Record<string, Known>>, scanned: string[] }} ConnectorsState */

/** @returns {Level} */
const emptyLevel = () => ({ mcp: {}, skill: {}, setting: {} });

/** @param {any} c parsed untrusted JSON @returns {c is ConnectorChoice} */
const isChoice = (c) => typeof c?.on === 'boolean' && typeof c.by === 'string' && Number.isFinite(c.at);
/** @param {any} o */
const isRecord = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
/**
 * What an omp setting's key looks like (`git.enabled`, `providers.muse-code.storeResponses`): no
 * part of it reaches into an object's prototype as the overlay is built (`setPath`). Whether omp
 * has it is asked as the overlay is built: only a boolean omp lists in the directory goes in.
 */
const SETTING_KEY = /^[A-Za-z][\w-]*(?:\.[A-Za-z][\w-]*)*$/;
/** @param {string} key */
const isSettingKey = (key) => SETTING_KEY.test(key) && !key.split('.').some((part) => part === 'prototype' || part === 'constructor');
/** @param {any} data parsed untrusted JSON @returns {data is { version: 1 } & ConnectorsState} */
const isConnectorsFile = (data) =>
  data?.version === VERSION &&
  isRecord(data.levels) &&
  Object.values(data.levels).every(
    (level) => KINDS.every((kind) => isRecord(level?.[kind]) && Object.values(level[kind]).every(isChoice)) && Object.keys(level.setting).every(isSettingKey),
  ) &&
  isRecord(data.known) &&
  ['mcp', 'skill'].every((kind) => isRecord(data.known[kind]) && Object.values(data.known[kind]).every((k) => k?.where === null || typeof k?.where === 'string')) &&
  Array.isArray(data.scanned) &&
  data.scanned.every((/** @type {unknown} */ s) => typeof s === 'string');

/** What the suggesting model is told it is: its whole system prompt. */
export const SUGGEST_SYSTEM_PROMPT = [
  "You choose which MCP servers and skills a developer's coding agents load in one project. Each one loaded costs context in every session, so load only what the project's work needs.",
  'You are given how many conversations the project has had, then one line per item: its kind (mcp or skill), its name, whether it is on now, how many times its agents used it in those conversations, and its description.',
  'Keep on what was used, and what plainly fits the project from its description even if not used yet. Turn off what was never or almost never used and does not fit. With little history, change little.',
  'Answer with JSON only, no prose and no Markdown fence: {"items":[{"kind":"mcp","name":"…","on":true,"reason":"…"}]}, one entry per item listed, each reason one short sentence on this project.',
].join('\n');

/**
 * The proposals in the model's answer: the JSON object in it, its items as they parse.
 * @param {string} answer @returns {ConnectorProposal[]}
 */
export function parseProposals(answer) {
  const json = answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1);
  /** @type {any} */
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('the model answered without the JSON asked for');
  }
  return (Array.isArray(data?.items) ? data.items : []).flatMap((/** @type {any} */ i) =>
    (i?.kind === 'mcp' || i?.kind === 'skill') && typeof i.name === 'string' && typeof i.on === 'boolean'
      ? [{ kind: i.kind, name: i.name.replaceAll('\u2060', ''), on: i.on, reason: typeof i.reason === 'string' ? i.reason.trim() : '' }]
      : [],
  );
}

/**
 * Asks omp's `smol` model which items to keep on, from `input` (the project's history and items).
 * @param {string} input @param {RunModelHelper} runHelper @returns {Promise<ConnectorProposal[]>}
 */
async function askSuggestions(input, runHelper) {
  const answer = await runHelper('connector-suggestions', input, { systemPrompt: SUGGEST_SYSTEM_PROMPT, timeoutMs: SUGGEST_TIMEOUT_MS });
  return parseProposals(answer);
}

/** Sets dotted `key` (`git.enabled`) in `into`. @param {Record<string, any>} into @param {string} key @param {unknown} value */
function setPath(into, key, value) {
  const parts = key.split('.');
  let at = into;
  for (const part of parts.slice(0, -1)) at = isRecord(at[part]) ? at[part] : (at[part] = {});
  at[/** @type {string} */ (parts.at(-1))] = value;
}

/**
 * Loads the choices kept in `file`; overlays go in `dir`.
 * @param {{
 *   file: string, dir: string, ompPath: string, agentDir: string, runHelper: RunModelHelper,
 *   history: { list(query?: string, options?: { archived?: boolean }): Promise<PastSession[]> }, stats: Pick<Stats, 'report'>,
 * }} options `agentDir`: omp's user directory (`~/.omp/agent`); `stats` counts what the journals say
 */
export async function loadConnectors({ file, dir, ompPath, agentDir, history, stats, runHelper }) {
  const store = await loadStateFile({
    file,
    what: 'a connectors file',
    initial: /** @type {ConnectorsState} */ ({ levels: {}, known: { mcp: {}, skill: {} }, scanned: [] }),
    read: (data) => (isConnectorsFile(data) ? { levels: data.levels, known: data.known, scanned: data.scanned } : null),
    write: (state) => ({ version: VERSION, ...state }),
  });
  const everything = join(dir, 'all-skills.yml');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(everything, EVERYTHING_OVERLAY);

  /** omp's settings by directory, as last asked. @type {Map<string, OmpSettings>} */
  const settingsOf = new Map();
  /** The skills found by directory, as last asked. @type {Map<string, CatalogItem[]>} */
  const skillsOf = new Map();
  /** Each overlay's text as last written, by file. @type {Map<string, string>} */
  const written = new Map();
  /** Looks one at a time, so an item new to two of them is added once. @type {Promise<unknown>} */
  let looking = Promise.resolve();

  /** The choice in force for `name` in `project` (null: all projects), and at which level. @param {string | null} project @param {ConnectorKind} kind @param {string} name */
  function choiceOf(project, kind, name) {
    const { levels } = store.get();
    const here = project === null ? null : (levels[project]?.[kind][name] ?? null);
    const all = levels[ALL]?.[kind][name] ?? null;
    return { here, all, choice: here ?? all };
  }

  /**
   * Everything the overlay for directory `cwd` sets, and why, empty when nothing differs from
   * omp's own values.
   * @param {string} cwd @param {string} project
   */
  function overlayOf(cwd, project) {
    /** @type {Record<string, any>} */
    const settings = {};
    const notes = [];
    const servers = mcpServers(cwd, agentDir).filter((s) => !s.ompOff);
    const isOff = (/** @type {string} */ name) => choiceOf(project, 'mcp', name).choice?.on === false;
    if (servers.some((s) => isOff(s.name))) {
      // Every server known to be on in the project, not only those found here: omp skips a name
      // no source defines.
      const on = [...new Set([...Object.keys(store.get().known.mcp), ...servers.map((s) => s.name)])].filter((name) => !isOff(name)).sort();
      settings.mcp = { allowedServers: on.length ? on : [NO_SERVER] };
      notes.push(
        on.length
          ? '# mcp.allowedServers: every MCP server known to be on in this project; omp loads only those, and skips a name no source defines.'
          : `# Every MCP server is off: "${NO_SERVER}" is a name no source defines, which omp skips, and it loads only the servers listed.`,
      );
    }
    const { levels } = store.get();
    const named = (/** @type {'skill' | 'setting'} */ kind) => [...new Set([ALL, project].flatMap((level) => Object.keys(levels[level]?.[kind] ?? {})))];
    const skillsOff = named('skill').filter((name) => choiceOf(project, 'skill', name).choice?.on === false);
    const settingKeys = named('setting');
    if (skillsOff.length || settingKeys.length) {
      // Read at once when never read: rarely, the first launch in a directory with choices to apply.
      const omp = settingsOf.get(cwd) ?? settingsOf.get(project) ?? ompSettingsSync(cwd, { ompPath });
      settingsOf.set(cwd, omp);
      const ignored = omp.ignoredSkills;
      const more = skillsOff.filter((name) => !ignored.includes(name));
      if (more.length) {
        setPath(settings, 'skills.ignoredSkills', [...ignored, ...more]);
        notes.push("# skills.ignoredSkills: the directory's own list, which this replaces, and the skills turned off.");
      }
      const values = new Map(omp.booleans.map((s) => [s.key, s.value]));
      for (const key of settingKeys) {
        const choice = choiceOf(project, 'setting', key).choice;
        if (choice && values.has(key) && choice.on !== values.get(key)) setPath(settings, key, choice.on);
      }
    }
    return { settings, notes };
  }

  /**
   * Looks at what omp finds in `cwd` (and so at the user level): remembers every MCP server and
   * skill, and sets one new since the last look as the header says.
   * @param {string} cwd
   */
  async function lookAt(cwd) {
    if (!existsSync(cwd)) return; // a removed worktree, or a project gone
    const [project, found, settings] = await Promise.all([projectOf(cwd), skills(cwd, { ompPath, everything }), ompSettings(cwd, { ompPath })]);
    skillsOf.set(cwd, found);
    settingsOf.set(cwd, settings);
    const items = [...mcpServers(cwd, agentDir).map((i) => ({ ...i, kind: /** @type {const} */ ('mcp') })), ...found.map((i) => ({ ...i, kind: /** @type {const} */ ('skill') }))];
    const at = Date.now();
    const state = store.get();
    /** @type {ConnectorsState['known']} */
    const known = { mcp: {}, skill: {} };
    /** Items new since the last look, each with the project it is on for. @type {Array<{ kind: 'mcp' | 'skill', name: string, home: string, by: string }>} */
    const added = [];
    /**
     * The project's own items that another project's new one turned off for all (`rule`, not a
     * choice of the user's): on here, at whatever look finds them in this project's files.
     * @type {Array<{ kind: 'mcp' | 'skill', name: string }>}
     */
    const own = [];
    for (const item of items) {
      const isNew = !Object.hasOwn(state.known[item.kind], item.name);
      if (item.level === 'project' && !state.levels[project]?.[item.kind][item.name] && state.levels[ALL]?.[item.kind][item.name]?.rule) {
        own.push({ kind: item.kind, name: item.name });
      }
      if (!isNew || Object.hasOwn(known[item.kind], item.name)) continue;
      const where = item.level === 'project' ? project : null;
      if (!state.scanned.includes(where ?? ALL) || item.ompOff) known[item.kind][item.name] = { where };
      else if (where) {
        known[item.kind][item.name] = { where };
        added.push({ kind: item.kind, name: item.name, home: where, by: 'new in this project' });
      } else {
        const home = await addedBy(item.name);
        known[item.kind][item.name] = home ? { where: home } : { where: null, note: 'added outside an agent' };
        if (home) added.push({ kind: item.kind, name: item.name, home, by: 'added by an agent in this project' });
      }
    }
    const latest = store.get();
    const scanned = [...new Set([...latest.scanned, ALL, project])];
    if (!added.length && !own.length && !Object.keys(known.mcp).length && !Object.keys(known.skill).length && scanned.length === latest.scanned.length) return;
    const levels = { ...latest.levels };
    for (const { kind, name, home, by } of added) {
      const all = levels[ALL] ?? emptyLevel();
      const there = levels[home] ?? emptyLevel();
      levels[ALL] = { ...all, [kind]: { ...all[kind], [name]: { on: false, by: `new in ${home}: on there only`, at, rule: true } } };
      levels[home] = { ...there, [kind]: { ...there[kind], [name]: { on: true, by, at } } };
    }
    for (const { kind, name } of own) {
      const here = levels[project] ?? emptyLevel();
      levels[project] = { ...here, [kind]: { ...here[kind], [name]: { on: true, by: "in this project's own files", at } } };
    }
    await store.set({ levels, known: { mcp: { ...latest.known.mcp, ...known.mcp }, skill: { ...latest.known.skill, ...known.skill } }, scanned });
  }

  /** Looks at `cwd` once the looks before it are done. @param {string} cwd @returns {Promise<void>} */
  function notice(cwd) {
    const look = looking.then(() => lookAt(cwd));
    looking = look.catch(() => {});
    return look;
  }

  /**
   * The project of the conversation that added user-level item `name` lately, if exactly one did.
   * @param {string} name
   */
  async function addedBy(name) {
    const since = Date.now() - ADDED_WITHIN_MS;
    const recent = (await history.list()).filter((s) => s.modifiedAt >= since && s.cwd);
    const read = await Promise.all(
      recent.map(async (s) => {
        const journal = Bun.file(s.file);
        const size = journal.size;
        const text = await journal.slice(Math.max(0, size - TAIL_BYTES)).text();
        return { project: await projectOf(/** @type {string} */ (s.cwd)), text: size > TAIL_BYTES ? text.slice(text.indexOf('\n') + 1) : text };
      }),
    );
    return addedIn(name, read, since);
  }

  /** The projects in the history, live and archived, most recently active first (each directory's asked of git at once), with those that have choices. */
  async function projects() {
    const all = [...(await history.list()), ...(await history.list('', { archived: true }))];
    const dirs = [...new Set(all.flatMap((s) => (s.cwd ? [s.cwd] : [])))];
    const of = new Map(await Promise.all(dirs.map(async (dir) => /** @type {const} */ ([dir, await projectOf(dir)]))));
    /** @type {Map<string, number>} */
    const last = new Map();
    for (const { cwd, modifiedAt } of all) {
      const project = cwd ? of.get(cwd) : undefined;
      if (project) last.set(project, Math.max(last.get(project) ?? 0, modifiedAt));
    }
    for (const level of Object.keys(store.get().levels)) if (level !== ALL && !last.has(level)) last.set(level, 0);
    return [...last].sort((a, b) => b[1] - a[1]).map(([root]) => root);
  }

  /**
   * How many conversations `project` had, and how often its agents (subagents included) used each
   * MCP tool and skill, as the Stats reader counts them per directory (stats-journals.js); null
   * when that reader failed, so the window still shows the items, without counts.
   * @param {string} project
   */
  async function usageOf(project) {
    const journals = (await stats.report()).journals;
    if (!journals) return null;
    const dirs = [...new Set([...journals.projects, ...journals.uses].map((row) => row.cwd))];
    const mine = new Set((await Promise.all(dirs.map(async (dir) => ((await projectOf(dir)) === project ? [dir] : [])))).flat());
    const sessions = journals.projects.reduce((n, p) => (mine.has(p.cwd) ? n + p.conversations : n), 0);
    /** @type {Usage} */
    const usage = { mcp: {}, skill: {} };
    for (const row of journals.uses) {
      if (!mine.has(row.cwd)) continue;
      for (const kind of /** @type {const} */ (['mcp', 'skill'])) for (const [name, n] of Object.entries(row[kind])) usage[kind][name] = (usage[kind][name] ?? 0) + n;
    }
    return { sessions, usage };
  }

  /**
   * Every item for `project` (null: all projects) as found in `cwd`, with its state there.
   * @param {string | null} project @param {string} cwd @param {Usage | null} usage
   * @returns {ConnectorItem[]}
   */
  function itemsOf(project, cwd, usage) {
    const { known } = store.get();
    const servers = mcpServers(cwd, agentDir);
    const serverCounts = usage ? serverUses(usage.mcp, servers.map((s) => s.name)) : {};
    const settings = settingsOf.get(cwd)?.booleans ?? [];
    /** @param {ConnectorKind} kind @param {CatalogItem | null} item @param {string} name @param {string} description @param {boolean} ompOn @returns {ConnectorItem} */
    const row = (kind, item, name, description, ompOn) => {
      const { here, all, choice } = choiceOf(project, kind, name);
      const ompOff = kind !== 'setting' && !ompOn;
      const uses = !usage || kind === 'setting' ? null : kind === 'mcp' ? (serverCounts[name] ?? 0) : (usage.skill[name] ?? 0);
      const k = kind === 'setting' ? undefined : known[kind][name];
      return {
        kind,
        name,
        description,
        level: item?.level ?? null,
        file: item?.file ?? null,
        ompOff,
        all,
        here,
        on: ompOff ? false : (choice?.on ?? ompOn),
        from: ompOff ? 'omp' : here ? 'project' : all ? 'all' : kind === 'setting' ? 'omp' : 'default',
        uses,
        note: k?.note ?? null,
      };
    };
    const found = [
      ...servers.map((s) => row('mcp', s, s.name, s.description, !s.ompOff)),
      ...(skillsOf.get(cwd) ?? []).map((s) => row('skill', s, s.name, s.description, !s.ompOff)),
    ];
    // A server or skill only another project has, chosen at the level shown (a new one's
    // all-projects off), is listed too, so the choice can be seen and taken back.
    const level = store.get().levels[project ?? ALL] ?? emptyLevel();
    const elsewhere = /** @type {const} */ (['mcp', 'skill']).flatMap((kind) =>
      Object.keys(level[kind])
        .filter((name) => !found.some((i) => i.kind === kind && i.name === name))
        .map((name) => {
          const where = known[kind][name]?.where;
          return row(kind, null, name, where ? `Not found here: from ${where}` : 'Not found here', true);
        }),
    );
    return [...found, ...elsewhere, ...settings.map((s) => row('setting', null, s.key, s.description, s.value))];
  }

  /**
   * The window's view of `project` (null: all projects, as omp finds things outside any project),
   * as omp finds things in `cwd` (the project's directory unless given), with how often its
   * agents used each item unless `usage` is false.
   * @param {string | null} project @param {{ cwd?: string, usage?: boolean }} [options] @returns {Promise<ConnectorsView>}
   */
  async function view(project, { cwd = project ?? tmpdir(), usage = true } = {}) {
    await notice(cwd);
    const [list, used] = await Promise.all([projects(), project && usage ? usageOf(project) : null]);
    return { project, projects: list, sessions: used?.sessions ?? null, items: itemsOf(project, cwd, used?.usage ?? null) };
  }

  /**
   * Sets `changes` for `project` (null: all projects), each made `by` someone.
   * @param {string | null} project @param {readonly ConnectorChange[]} changes @param {string} by
   */
  async function change(project, changes, by) {
    const level = project ?? ALL;
    const levels = { ...store.get().levels };
    const next = { ...(levels[level] ?? emptyLevel()) };
    for (const { kind, name, on } of changes) {
      if (kind === 'setting' && !isSettingKey(name)) throw new Error(`not an omp setting: ${name}`);
      const { [name]: _, ...rest } = next[kind];
      next[kind] = on === null ? rest : { ...rest, [name]: { on, by, at: Date.now() } };
    }
    levels[level] = next;
    await store.set({ ...store.get(), levels });
  }

  /** Looks again once the user's MCP file or skills directory has settled after a change. */
  function watchUserFiles() {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let pending;
    const settle = () => {
      clearTimeout(pending);
      pending = setTimeout(() => void notice(tmpdir()).catch((err) => console.error('[connectors] could not look at the new MCP servers and skills:', err)), WATCH_SETTLE_MS);
    };
    const watchers = [agentDir, join(agentDir, 'skills')].flatMap((at) => {
      try {
        return [watch(at, (_type, name) => (at !== agentDir || /^\.?mcp\.json$/.test(String(name)) ? settle() : undefined))];
      } catch {
        return []; // not there: nothing to watch
      }
    });
    return () => {
      clearTimeout(pending);
      for (const w of watchers) w.close();
    };
  }

  return {
    /** Hears every change to the choices. */
    subscribe: store.subscribe,
    notice,
    view,
    change,
    watch: watchUserFiles,
    /**
     * The overlay an omp launched now in `cwd` takes after the workbench's own (written to its
     * file, one per directory, if it changed), or null when the project's choices change nothing.
     * @param {string} cwd @returns {{ file: string, text: string } | null}
     */
    overlay(cwd) {
      const project = projectOfSync(cwd);
      const { settings, notes } = overlayOf(cwd, project);
      if (!Object.keys(settings).length) return null;
      const text = [`# Cockpit's connector choices for ${project} (daemon/connectors.js), over the user's omp config.`, ...notes, Bun.YAML.stringify(settings, null, 2), ''].join('\n');
      const at = join(dir, `${createHash('sha256').update(cwd).digest('hex').slice(0, 16)}.yml`);
      if (written.get(at) !== text) {
        writeFileSync(at, text, { mode: 0o600 });
        written.set(at, text);
      }
      return { file: at, text };
    },
    /**
     * Proposals for `project` from its history: what a model would turn on or off, with why,
     * only where it differs from what is in force.
     * @param {string} project @returns {Promise<ConnectorProposal[]>}
     */
    async suggest(project) {
      await notice(project);
      const used = await usageOf(project);
      if (!used) throw new Error("omp's journals could not be read, so there is no history to suggest from");
      const { sessions, usage } = used;
      const items = itemsOf(project, project, usage).filter((i) => i.kind !== 'setting' && !i.ompOff);
      if (!items.length) return [];
      // Descriptions are MCP commands and URLs, and skill descriptions, from the project's own
      // files: their `@` mentions are defused, as omp would attach the files they name.
      const input = defuseMentions([
        `Project: ${basename(project)} (${project})`,
        `Conversations in its history: ${sessions}`,
        '',
        ...items.map((i) => [i.kind, i.name, i.on ? 'on' : 'off', `used ${i.uses ?? 0}`, i.description.replace(/\s+/g, ' ')].join('\t')),
      ].join('\n'));
      const current = new Map(items.map((i) => [`${i.kind}\0${i.name}`, i.on]));
      return (await askSuggestions(input, runHelper)).filter((p) => current.has(`${p.kind}\0${p.name}`) && current.get(`${p.kind}\0${p.name}`) !== p.on);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadConnectors>>} Connectors */

/**
 * The tool every omp the daemon launches is given. Discoverable rather than essential: it is
 * needed rarely and every session would pay for its whole description, while omp lists a
 * discoverable tool in its catalog by its description's first line, which says when to reach
 * for it, so an agent short of a connector still finds it.
 */
const CONNECTORS_TOOL = Object.freeze({
  name: 'connectors',
  label: 'Connectors',
  description:
    "Which MCP servers and skills this project's agents load: when a task needs one this session lacks, call `status` before saying it is unavailable.\n" +
    'The user chooses which MCP servers and skills agents load, per project. `status` lists this project\'s, each on or off here and for all projects, and why. ' +
    'If one the task needs is off, the user chose not to load it here: before using it in any way (mounting it included), ask the user with the ask tool whether to turn it on for this project or for all projects, then call `enable` with their answer; if they decline, do without it. ' +
    'Once enabled, for an MCP server run `o2ctl mcp mount <name>` to use it in this session; a skill loads from the next session, or read its file (in `status`) to use it now.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['status', 'enable'], description: '`status`: what is on and off here; `enable`: turn one on' },
      kind: { type: 'string', enum: ['mcp', 'skill'], description: 'For `enable`: an MCP server or a skill' },
      name: { type: 'string', description: 'For `enable`: its name, as `status` gives it' },
      scope: { type: 'string', enum: ['project', 'all'], description: 'For `enable`: this project only, or all projects, as the user answered' },
    },
    required: ['action'],
    additionalProperties: false,
  },
  loadMode: 'discoverable',
});

/** Why an item is on or off. @param {ConnectorItem} i */
const why = (i) =>
  i.ompOff ? "off in omp's config" : i.here ? `${i.on ? 'on' : 'off'} for this project` : i.all ? `${i.on ? 'on' : 'off'} for all projects` : 'on by default';

/**
 * The daemon's tools for the omps it launches: the connectors tool, run by `connectors`;
 * `nameOf` names a session's conversation, for the record of who changed what.
 * @param {Connectors} connectors @param {(meta: SessionMeta) => string | null} nameOf @returns {HostTools}
 */
export const connectorTools = (connectors, nameOf) => ({
  tools: [CONNECTORS_TOOL],
  async call(meta, name, args) {
    if (name !== CONNECTORS_TOOL.name) return { text: `No such tool: ${name}.`, isError: true };
    const project = await projectOf(meta.cwd);
    const { items } = await connectors.view(project, { cwd: meta.cwd, usage: false });
    const listed = items.filter((i) => i.kind !== 'setting');
    if (args.action === 'status') {
      /** @param {'mcp' | 'skill'} kind @param {string} title */
      const section = (kind, title) => [
        `${title}:`,
        ...listed
          .filter((i) => i.kind === kind)
          .map((i) => `- ${i.name}: ${i.on ? 'on' : 'off'} here (${why(i)}); for all projects ${i.ompOff ? 'off' : (i.all?.on ?? true) ? 'on' : 'off'}${kind === 'skill' && i.file ? `; file ${i.file}` : ''}`),
      ];
      return {
        text: [
          `Project ${project}. This session runs with what was on when it started.`,
          ...section('mcp', 'MCP servers'),
          ...section('skill', 'Skills'),
          'To use one that is off: ask the user (ask tool) whether to turn it on for this project or for all projects; call `connectors enable` with their answer; then, for an MCP server, `o2ctl mcp mount <name>`. Never mount or use it before they answer.',
        ].join('\n'),
      };
    }
    if (args.action !== 'enable') return { text: '`action` must be `status` or `enable`.', isError: true };
    const { kind, scope } = args;
    const item = listed.find((i) => i.kind === kind && i.name === args.name);
    if ((kind !== 'mcp' && kind !== 'skill') || (scope !== 'project' && scope !== 'all')) return { text: '`enable` needs `kind` (mcp or skill), `name` and `scope` (project or all).', isError: true };
    if (!item) return { text: `This project has no ${kind === 'mcp' ? 'MCP server' : 'skill'} named ${String(args.name)}: call \`status\` for the names.`, isError: true };
    if (item.ompOff) return { text: `${item.name} is off in omp's own config, which only the user can change.`, isError: true };
    const by = `enabled by an agent in “${nameOf(meta) ?? meta.ompId ?? meta.id}”`;
    if (scope === 'project') await connectors.change(project, [{ kind, name: item.name, on: true }], by);
    else {
      await connectors.change(null, [{ kind, name: item.name, on: true }], by);
      if (item.here?.on === false) await connectors.change(project, [{ kind, name: item.name, on: null }], by);
    }
    const now = kind === 'mcp' ? `Run \`o2ctl mcp mount ${item.name}\` to use it in this session.` : `It loads from the next session; to use it now, read ${item.file ?? `skill://${item.name}`}.`;
    return { text: `${item.name} is on ${scope === 'project' ? 'for this project' : 'for all projects'}. ${now}` };
  },
});
