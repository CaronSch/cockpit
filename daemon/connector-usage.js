/**
 * What omp's journals say of MCP servers and skills, for the Connectors window (connectors.js):
 * which ones a message used (counted by the Stats reader, stats-journals.js), and which
 * conversation added a new one. Kept free of I/O so it can be tested: it reads messages and
 * journal text.
 *
 * A journal holds the MCP server catalog in its system prompt and in notices, so only an agent's
 * own tool calls count as a use (the shapes omp 19 writes):
 * - an MCP tool called as a command in `bash` (`mcp__dune_searchtables …`, in command position),
 *   in `eval` (`tool.mcp__dune_searchtables(…)`), read or written as an `xd://mcp__…` device, or
 *   called as a tool of that name;
 * - a skill read as `skill://<name>` (`read`'s path, `bash`'s command, `eval`'s code), or the user
 *   invoking it with `/skill:<name>`.
 * An MCP tool's command is its server's name with every character but letters and digits made
 * `_`, then `_` and the tool's name.
 */
import { callFiles } from '../src/omp/tool-files.js';

const MCP_COMMAND = /(?:^|[\n;&|(`]|\$\()\s*(mcp__[A-Za-z0-9_]+)/g;
const MCP_EVAL = /\btool\.(mcp__[A-Za-z0-9_]+)/g;
const MCP_DEVICE = /xd:\/\/(mcp__[A-Za-z0-9_]+)/g;
const SKILL_URI = /skill:\/\/([A-Za-z0-9._-]+)/g;
const SKILL_COMMAND = /^\/skill:([A-Za-z0-9._-]+)/;
/** What a bash command changing omp's MCP or skill config holds. */
const CONFIG_COMMAND = /mcp add|mcp\.json|\/skills\/|skill install|skill add/;

/**
 * Uses found: by MCP tool command (`mcp__dune_searchtables`) and by skill name.
 * @typedef {{ mcp: Record<string, number>, skill: Record<string, number> }} Usage
 */

/** @param {RegExp} pattern @param {string} text */
const matches = (pattern, text) => [...text.matchAll(pattern)].map((m) => m[1]);

/** @param {unknown} value */
const str = (value) => (typeof value === 'string' ? value : '');

/** The tool calls of an assistant message. @param {any} message @returns {Array<{ name: string, args: Record<string, any> }>} */
const toolCalls = (message) =>
  Array.isArray(message?.content)
    ? message.content.flatMap((/** @type {any} */ p) =>
        p?.type === 'toolCall' && typeof p.name === 'string' ? [{ name: p.name, args: p.arguments && typeof p.arguments === 'object' ? p.arguments : {} }] : [],
      )
    : [];

/** The skill the user invoked with `/skill:<name>` at the start of their message, if any. @param {string} text */
export const skillInvoked = (text) => SKILL_COMMAND.exec(text.trimStart())?.[1] ?? null;

/**
 * The MCP tools (by command) and skills an assistant message's tool calls use, each once.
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

/** The command prefix of MCP server `name`'s tools. @param {string} name */
export const mcpPrefix = (name) => `mcp__${name.replace(/[^A-Za-z0-9]/g, '_')}_`;

/**
 * How often each of `servers` was used, from uses by MCP tool command: a command is its server's
 * whose prefix is the longest that fits.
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

/** The uses of every row summed, by MCP tool command and by skill. @param {Iterable<Usage>} rows @returns {Usage} */
export function sumUses(rows) {
  /** @type {Usage} */
  const sum = { mcp: {}, skill: {} };
  for (const row of rows) for (const kind of /** @type {const} */ (['mcp', 'skill'])) for (const [name, n] of Object.entries(row[kind])) sum[kind][name] = (sum[kind][name] ?? 0) + n;
  return sum;
}

/** A pattern finding `name` as a whole name: not inside a longer one. @param {string} name */
const wholeName = (name) => new RegExp(`(?<![A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);

/**
 * Whether the tool calls in journal text `text` made at `since` or later change omp's MCP or
 * skill config and name `name`: a `write` or `edit` of an MCP file (`mcp.json`, `.mcp.json`) or
 * of something under a `skills/` directory, its path or content naming it; or a `bash` command
 * naming it that also adds a server or installs a skill.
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
      // The files a `write` or `edit` changes, as omp names them: a hashline `edit` has them only
      // in its `[path#TAG]` headers (tool-files.js).
      const configFile = callFiles(tool, args, null).some((file) => file.endsWith('mcp.json') || file.includes('/skills/'));
      const changes =
        tool === 'bash' ? pattern.test(str(args.command)) && CONFIG_COMMAND.test(str(args.command)) : (tool === 'write' || tool === 'edit') && configFile && pattern.test(JSON.stringify(args));
      if (changes) return true;
    }
  }
  return false;
}

/**
 * The project of the conversation that added user-level item `name`: of `recent` (conversations
 * active since `since`, each with the end of its journal), the projects of those whose tool calls
 * since then changed omp's config naming it; the project if there is exactly one, else null
 * (added outside an agent, or no telling which).
 * @param {string} name @param {ReadonlyArray<{ project: string, text: string }>} recent @param {number} since epoch ms
 * @returns {string | null}
 */
export function addedIn(name, recent, since) {
  const projects = new Set(recent.filter((c) => callsName(c.text, name, since)).map((c) => c.project));
  return projects.size === 1 ? [...projects][0] : null;
}
