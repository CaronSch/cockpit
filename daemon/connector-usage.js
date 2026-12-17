/**
 * What omp's journals say of MCP servers and skills, for the Connectors window (connectors.js): which ones a message used, and which
 * conversation added a new one. Only an agent's own tool calls count as a use, since the system prompt and notices also list the MCP catalog.
 */
import { callFiles } from '../src/omp/tool-files.js';

const MCP_COMMAND = /(?:^|[\n;&|(`]|\$\()\s*(mcp__[A-Za-z0-9_]+)/g;
const MCP_EVAL = /\btool\.(mcp__[A-Za-z0-9_]+)/g;
const MCP_DEVICE = /xd:\/\/(mcp__[A-Za-z0-9_]+)/g;
const SKILL_URI = /skill:\/\/([A-Za-z0-9._-]+)/g;
const SKILL_COMMAND = /^\/skill:([A-Za-z0-9._-]+)/;
const CONFIG_COMMAND = /mcp add|mcp\.json|\/skills\/|skill install|skill add/;

/**
 * Uses by MCP tool command and by skill name.
 * @typedef {{ mcp: Record<string, number>, skill: Record<string, number> }} Usage
 */

/** @param {RegExp} pattern @param {string} text */
const matches = (pattern, text) => [...text.matchAll(pattern)].map((m) => m[1]);

/** @param {unknown} value */
const str = (value) => (typeof value === 'string' ? value : '');

/** @param {any} message @returns {Array<{ name: string, args: Record<string, any> }>} */
const toolCalls = (message) =>
  Array.isArray(message?.content)
    ? message.content.flatMap((/** @type {any} */ p) =>
        p?.type === 'toolCall' && typeof p.name === 'string' ? [{ name: p.name, args: p.arguments && typeof p.arguments === 'object' ? p.arguments : {} }] : [],
      )
    : [];

/** @param {string} text */
export const skillInvoked = (text) => SKILL_COMMAND.exec(text.trimStart())?.[1] ?? null;

/**
 * @param {any} message @returns {{ mcp: string[], skill: string[] }}
 */
export function usesOf(message) {
  /** @type {Set<string>} */
  const mcp = new Set();
  /** @type {Set<string>} */
  const skill = new Set();
  for (const { name, args } of toolCalls(message)) {
    const path = str(args.path);
    const command = str(args.command);
    const code = str(args.code);
    for (const used of [
      ...(name.startsWith('mcp__') ? [name] : []),
      ...matches(MCP_DEVICE, path),
      ...(name === 'bash' ? matches(MCP_COMMAND, command) : []),
      ...(name === 'eval' ? matches(MCP_EVAL, code) : []),
    ])
      mcp.add(used);
    for (const text of [path, command, code]) for (const used of matches(SKILL_URI, text)) skill.add(used);
  }
  return { mcp: [...mcp], skill: [...skill] };
}

/** omp names MCP tools `mcp__<server with non-alphanumerics as _>_<tool>`. @param {string} name */
export const mcpPrefix = (name) => `mcp__${name.replace(/[^A-Za-z0-9]/g, '_')}_`;

/**
 * Uses per server; a command belongs to the server with the longest matching prefix.
 * @param {Usage['mcp']} commands @param {readonly string[]} servers @returns {Record<string, number>}
 */
export function serverUses(commands, servers) {
  const prefixes = servers.map((name) => ({ name, prefix: mcpPrefix(name) })).sort((a, b) => b.prefix.length - a.prefix.length);
  /** @type {Record<string, number>} */
  const uses = {};
  for (const [command, n] of Object.entries(commands)) {
    const server = prefixes.find((p) => command.startsWith(p.prefix))?.name;
    if (server) uses[server] = (uses[server] ?? 0) + n;
  }
  return uses;
}

/** @param {Iterable<Usage>} rows @returns {Usage} */
export function sumUses(rows) {
  /** @type {Usage} */
  const sum = { mcp: {}, skill: {} };
  for (const row of rows) for (const kind of /** @type {const} */ (['mcp', 'skill'])) for (const [name, n] of Object.entries(row[kind])) sum[kind][name] = (sum[kind][name] ?? 0) + n;
  return sum;
}

/** @param {string} name */
const wholeName = (name) => new RegExp(`(?<![A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);

/**
 * Whether tool calls at `since` or later changed omp's MCP/skill config naming `name`.
 * @param {string} text @param {string} name @param {number} since epoch ms
 */
export function callsName(text, name, since) {
  const pattern = wholeName(name);
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"type":"message"')) continue;
    /** @type {any} */
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a torn last line
    }
    if (entry?.message?.role !== 'assistant' || !(Date.parse(entry.timestamp) >= since)) continue;
    for (const { name: tool, args } of toolCalls(entry.message)) {
      // A hashline `edit` names its files only in `[path#TAG]` headers (tool-files.js).
      const configFile = callFiles(tool, args, null).some((file) => file.endsWith('mcp.json') || file.includes('/skills/'));
      const changes =
        tool === 'bash' ? pattern.test(str(args.command)) && CONFIG_COMMAND.test(str(args.command)) : (tool === 'write' || tool === 'edit') && configFile && pattern.test(JSON.stringify(args));
      if (changes) return true;
    }
  }
  return false;
}

/**
 * The project of the one recent conversation that added `name`, else null.
 * @param {string} name @param {ReadonlyArray<{ project: string, text: string }>} recent @param {number} since epoch ms
 * @returns {string | null}
 */
export function addedIn(name, recent, since) {
  const projects = new Set(recent.filter((c) => callsName(c.text, name, since)).map((c) => c.project));
  return projects.size === 1 ? [...projects][0] : null;
}
