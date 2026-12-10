/**
 * What omp's journals say of MCP servers and skills, for the Connectors window (connectors.js):
 * how often a project's agents used each, and which conversation added a new one. Kept free of
 * I/O so it can be tested: it reads a journal's text.
 *
 * A journal holds the MCP server catalog in its system prompt and in notices, so only an agent's
 * own tool calls count as a use (the shapes omp 19 writes):
 * - an MCP tool called as a command in `bash` (`mcp__dune_searchtables …`, in command position),
 *   in `eval` (`tool.mcp__dune_searchtables(…)`), read or written as an `xd://mcp__…` device, or
 *   called as a tool of that name;
 * - a skill read as `skill://<name>` (`read`'s path, `bash`'s command, `eval`'s code), or the user
 *   invoking it with `/skill:<name>`.
 * Each tool call counts once per server or skill it uses. An MCP tool's command is its server's
 * name with every character but letters and digits made `_`, then `_` and the tool's name.
 */

/** Where a line names an MCP tool or a skill: only those lines are parsed. */
const MARKERS = ['mcp__', 'skill://', '/skill:'];
/** Enough of a message line for its type and role. */
const HEAD_CHARS = 512;
const ROLE = /"role":"(assistant|user)"/;
const MCP_COMMAND = /(?:^|[\n;&|(`]|\$\()\s*(mcp__[A-Za-z0-9_]+)/g;
const MCP_EVAL = /\btool\.(mcp__[A-Za-z0-9_]+)/g;
const MCP_DEVICE = /xd:\/\/(mcp__[A-Za-z0-9_]+)/g;
const SKILL_URI = /skill:\/\/([A-Za-z0-9._-]+)/g;
const SKILL_COMMAND = /^\/skill:([A-Za-z0-9._-]+)/;

/**
 * Uses found: by MCP tool command (`mcp__dune_searchtables`) and by skill name.
 * @typedef {{ mcp: Record<string, number>, skill: Record<string, number> }} Usage
 */

/** @returns {Usage} */
export const noUsage = () => ({ mcp: {}, skill: {} });

/** @param {RegExp} pattern @param {string} text */
const matches = (pattern, text) => [...text.matchAll(pattern)].map((m) => m[1]);

/** @param {unknown} value */
const str = (value) => (typeof value === 'string' ? value : '');

/** @param {any} content @returns {string} */
const textOf = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (p?.type === 'text' ? str(p.text) : '')).join('\n') : '';

/**
 * The message line starting at `start` of `text`, parsed, if it is a user's or an assistant's.
 * @param {string} text @param {number} start @param {number} end @returns {any}
 */
function messageAt(text, start, end) {
  if (!text.startsWith('{"type":"message"', start) || !ROLE.test(text.slice(start, Math.min(end, start + HEAD_CHARS)))) return null;
  try {
    return JSON.parse(text.slice(start, end));
  } catch {
    return null; // a torn last line
  }
}

/** The tool calls of an assistant message. @param {any} message @returns {Array<{ name: string, args: Record<string, any> }>} */
const toolCalls = (message) =>
  Array.isArray(message?.content)
    ? message.content.flatMap((/** @type {any} */ p) =>
        p?.type === 'toolCall' && typeof p.name === 'string' ? [{ name: p.name, args: p.arguments && typeof p.arguments === 'object' ? p.arguments : {} }] : [],
      )
    : [];

/**
 * What one message uses: each tool call's MCP tools and skills, each once.
 * @param {any} message @param {Usage} into
 */
function countMessage(message, into) {
  /** @param {Record<string, number>} counts @param {Iterable<string>} keys */
  const add = (counts, keys) => {
    for (const key of new Set(keys)) counts[key] = (counts[key] ?? 0) + 1;
  };
  if (message.role === 'user') {
    const invoked = SKILL_COMMAND.exec(textOf(message.content).trimStart())?.[1];
    if (invoked) add(into.skill, [invoked]);
    return;
  }
  for (const { name, args } of toolCalls(message)) {
    const path = str(args.path);
    const command = str(args.command);
    const code = str(args.code);
    add(into.mcp, [
      ...(name.startsWith('mcp__') ? [name] : []),
      ...matches(MCP_DEVICE, path),
      ...(name === 'bash' ? matches(MCP_COMMAND, command) : []),
      ...(name === 'eval' ? matches(MCP_EVAL, code) : []),
    ]);
    add(into.skill, [path, command, code].flatMap((text) => matches(SKILL_URI, text)));
  }
}

/**
 * The MCP tools and skills a journal's agent used, added to `into`.
 * @param {string} text the journal @param {Usage} [into] @returns {Usage}
 */
export function usageIn(text, into = noUsage()) {
  /** @type {Map<number, number>} */
  const lines = new Map();
  for (const marker of MARKERS) {
    for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
      const start = text.lastIndexOf('\n', at) + 1;
      const next = text.indexOf('\n', at);
      const end = next === -1 ? text.length : next;
      lines.set(start, end);
      at = end;
    }
  }
  for (const [start, end] of lines) {
    const message = messageAt(text, start, end)?.message;
    if (message) countMessage(message, into);
  }
  return into;
}

/**
 * Uses summed, `b` into `a`.
 * @param {Usage} a @param {Usage} b
 */
export function addUsage(a, b) {
  for (const kind of /** @type {const} */ (['mcp', 'skill'])) for (const [key, n] of Object.entries(b[kind])) a[kind][key] = (a[kind][key] ?? 0) + n;
  return a;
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

/** A pattern finding `name` as a whole name: not inside a longer one. @param {string} name */
const wholeName = (name) => new RegExp(`(?<![A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);

/**
 * Whether the tool calls in journal text `text` name `name`: in a `write` or `edit` (its path
 * or content) or in a `bash` command.
 * @param {string} text @param {string} name
 */
export function callsName(text, name) {
  const pattern = wholeName(name);
  let start = 0;
  while (start < text.length) {
    const next = text.indexOf('\n', start);
    const end = next === -1 ? text.length : next;
    const message = messageAt(text, start, end)?.message;
    if (message?.role === 'assistant') {
      for (const { name: tool, args } of toolCalls(message)) {
        const said = tool === 'bash' ? str(args.command) : tool === 'write' || tool === 'edit' ? JSON.stringify(args) : '';
        if (pattern.test(said)) return true;
      }
    }
    start = end + 1;
  }
  return false;
}

/**
 * The project of the conversation that added user-level item `name`: of `recent` (conversations
 * active lately, each with the end of its journal), the projects of those whose tool calls name
 * it; the project if there is exactly one, else null (added outside an agent, or no telling which).
 * @param {string} name @param {ReadonlyArray<{ project: string, text: string }>} recent
 * @returns {string | null}
 */
export function addedIn(name, recent) {
  const projects = new Set(recent.filter((c) => callsName(c.text, name)).map((c) => c.project));
  return projects.size === 1 ? [...projects][0] : null;
}
