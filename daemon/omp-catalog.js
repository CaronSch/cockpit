/**
 * What omp would load in a directory, for the Connectors window (connectors.js): its MCP servers, its skills and its boolean settings,
 * each with whether omp's own config turns it off.
 * omp has no command listing MCP servers without connecting them, so they are read from the files omp://mcp-config.md lists, first definition wins.
 */
import { readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { BROWSER_SETTINGS } from './browser.js';

const LIST_TIMEOUT_MS = 30_000;
const MAX_DESCRIPTION_CHARS = 400;

/**
 * @typedef {{ name: string, description: string, level: 'project' | 'user', ompOff: boolean, file?: string }} CatalogItem
 */
/** @typedef {{ key: string, value: boolean, description: string }} OmpSetting */
/** @typedef {{ booleans: OmpSetting[], ignoredSkills: string[] }} OmpSettings */

/** @param {string} text */
const clip = (text) => (text.length > MAX_DESCRIPTION_CHARS ? `${text.slice(0, MAX_DESCRIPTION_CHARS)}…` : text);

/** @param {string} file @returns {any} */
function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** @param {unknown} list @returns {string[]} */
const names = (list) => (Array.isArray(list) ? list.filter((n) => typeof n === 'string') : []);

/**
 * Synchronous: an omp being launched waits on it.
 * @param {string} dir @param {string} agentDir omp's user directory (`~/.omp/agent`)
 * @returns {CatalogItem[]}
 */
export function mcpServers(dir, agentDir) {
  /** @type {Array<{ file: string, level: 'project' | 'user' }>} */
  const sources = [
    { file: join(dir, '.omp', 'mcp.json'), level: 'project' },
    { file: join(dir, '.omp', '.mcp.json'), level: 'project' },
    { file: join(agentDir, 'mcp.json'), level: 'user' },
    { file: join(agentDir, '.mcp.json'), level: 'user' },
    { file: join(dir, '.claude', '.mcp.json'), level: 'project' },
    { file: join(dir, '.claude', 'mcp.json'), level: 'project' },
    { file: join(dir, 'mcp.json'), level: 'project' },
    { file: join(dir, '.mcp.json'), level: 'project' },
  ];
  const read = sources.map((s) => ({ ...s, data: readJson(s.file) }));
  const user = read.filter((s) => s.level === 'user');
  const disabled = new Set(user.flatMap((s) => names(s.data?.disabledServers)));
  const enabled = new Set(user.flatMap((s) => names(s.data?.enabledServers)));
  /** @type {Map<string, CatalogItem>} */
  const found = new Map();
  for (const { level, data } of read) {
    const servers = data?.mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) continue;
    for (const [name, entry] of Object.entries(servers)) {
      if (found.has(name) || !entry || typeof entry !== 'object') continue;
      const elsewhere = Array.isArray(entry.platforms) && !entry.platforms.includes(process.platform);
      const off = disabled.has(name) || ((entry.enabled === false || elsewhere) && !enabled.has(name));
      const what = typeof entry.url === 'string' ? entry.url : [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])].filter((a) => typeof a === 'string').join(' ');
      found.set(name, { name, description: clip(what), level, ompOff: off });
    }
  }
  return [...found.values()];
}

/**
 * @param {string} ompPath @param {string[]} args @param {string} cwd @param {Record<string, string>} [env] @returns {Promise<any>}
 */
async function ompJson(ompPath, args, cwd, env = {}) {
  const proc = Bun.spawn([ompPath, ...args], { cwd, env: { ...process.env, ...env }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: LIST_TIMEOUT_MS });
  const [out, errors, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`omp ${args.join(' ')}: ${errors.trim().split('\n').at(-1) || `exited with ${code}`}`);
  return JSON.parse(out);
}

/**
 * Lists skills twice: as configured, and with an overlay turning none off, so disabled skills show too.
 * @param {string} dir @param {{ ompPath: string, everything: string }} options
 * @returns {Promise<CatalogItem[]>}
 */
export async function skills(dir, { ompPath, everything }) {
  const overlays = [process.env.PI_CONFIG_FILES, everything].filter(Boolean).join(delimiter);
  const [loaded, all] = await Promise.all([
    ompJson(ompPath, ['skill', 'list', '--json'], dir),
    ompJson(ompPath, ['skill', 'list', '--json'], dir, { PI_CONFIG_FILES: overlays }),
  ]);
  const on = new Set((Array.isArray(loaded?.skills) ? loaded.skills : []).map((/** @type {any} */ s) => s?.name));
  return (Array.isArray(all?.skills) ? all.skills : []).flatMap((/** @type {any} */ s) =>
    typeof s?.name === 'string'
      ? [
          {
            name: s.name,
            description: clip(typeof s.description === 'string' ? s.description : ''),
            // omp names a source `<provider>:<level>` (`native:user`, `claude:project`).
            level: /** @type {'project' | 'user'} */ (String(s.source).endsWith(':project') ? 'project' : 'user'),
            ompOff: !on.has(s.name),
            ...(typeof s.filePath === 'string' ? { file: s.filePath } : {}),
          },
        ]
      : [],
  );
}

export const EVERYTHING_OVERLAY = 'disabledExtensions: []\nskills:\n  ignoredSkills: []\n';

/** Skips browser settings the daemon sets through the environment. @param {any} list @returns {OmpSettings} */
function settingsFrom(list) {
  /** @type {OmpSetting[]} */
  const booleans = [];
  for (const [key, entry] of Object.entries(list && typeof list === 'object' ? list : {})) {
    if (entry?.type !== 'boolean' || BROWSER_SETTINGS.includes(key)) continue;
    booleans.push({ key, value: entry.value === true, description: clip(typeof entry.description === 'string' ? entry.description : '') });
  }
  return { booleans, ignoredSkills: names(list?.['skills.ignoredSkills']?.value) };
}

/**
 * @param {string} dir @param {{ ompPath: string }} options @returns {Promise<OmpSettings>}
 */
export async function ompSettings(dir, { ompPath }) {
  return settingsFrom(await ompJson(ompPath, ['config', 'list', '--json'], dir));
}

/**
 * For an omp being launched in a directory never looked at.
 * @param {string} dir @param {{ ompPath: string }} options @returns {OmpSettings}
 */
export function ompSettingsSync(dir, { ompPath }) {
  const proc = Bun.spawnSync([ompPath, 'config', 'list', '--json'], { cwd: dir, stdout: 'pipe', stderr: 'ignore', timeout: LIST_TIMEOUT_MS });
  if (!proc.success) throw new Error(`omp config list failed in ${dir}`);
  return settingsFrom(JSON.parse(proc.stdout.toString()));
}
