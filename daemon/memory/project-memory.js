/**
 * Memory: what agents learn about each project, for the next agent there — an omp extension that gives the main agent's system prompt
 * the project's memory folder (Claude Code's format and key), how to keep it, and its `MEMORY.md` index.
 */
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeKey, projectOf } from '../projects.js';

/** Claude Code's load limits for `MEMORY.md`. */
const MAX_LINES = 200;
const MAX_BYTES = 25_000;
const NEAR = 0.8;

/** Whether memory is Claude Code's own, shared live with it. */
const CLAUDE = process.env.COCKPIT_MEMORY === 'claude';
const HEADING = CLAUDE ? '# Persistent memory (shared with Claude Code)' : '# Persistent memory';
const CLEANUP_SKILL = 'cockpit-memory-cleanup';

/** @param {string} root */
function memoryDir(root) {
  const key = claudeKey(root);
  if (CLAUDE) return join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', key, 'memory');
  return join(process.env.COCKPIT_STATE_DIR || join(homedir(), '.cockpit'), 'memory', key);
}

/** @param {string} text */
function loaded(text) {
  let body = text.split('\n').slice(0, MAX_LINES).join('\n');
  while (Buffer.byteLength(body) > MAX_BYTES) body = body.slice(0, body.lastIndexOf('\n'));
  return { body, cut: body.length < text.trimEnd().length };
}

/**
 * Note for an agent that changed the index, or null while well within limits.
 * @param {string} text the index
 */
function indexNote(text) {
  const lines = text.trimEnd().split('\n').length;
  const bytes = Buffer.byteLength(text);
  const over = lines > MAX_LINES || bytes > MAX_BYTES;
  if (!over && lines <= MAX_LINES * NEAR && bytes <= MAX_BYTES * NEAR) return null;
  const size = `MEMORY.md is now ${lines} lines and ${bytes} bytes; a session loads only its first ${MAX_LINES} lines, up to ${MAX_BYTES} bytes.`;
  if (!over) return `${size} It is close to that: keep one line per memory, merge entries on one subject into one topic file, and drop only an entry you checked no longer holds.`;
  if (lines <= MAX_LINES * 1.1 && bytes <= MAX_BYTES * 1.1) {
    return `${size} The entries past that are not loaded. Before you finish, bring it under: merge entries on one subject into one topic file, and drop only an entry you checked no longer holds.`;
  }
  return `${size} The entries past that are not loaded, and it is too far over to fix in passing. Tell your user, and offer to run the ${CLEANUP_SKILL} skill, which consolidates the memory on a copy for them to approve.`;
}

/** @param {string} dir @param {string | null} index */
function block(dir, index) {
  const { body, cut } = index === null ? { body: '(empty: no memories yet)', cut: false } : loaded(index);
  return [
    HEADING,
    `Memory dir for this project: \`${dir}\``,
    'Memories are prior-session context, not authoritative on current repo state: verify against the code before acting, and treat a memory that conflicts with the repo or the user as stale (fix or delete it).',
    '- Read a topic file (linked from the index below) when its one-line hook is relevant to the task.',
    '- Save a memory when you learn something durable that a future session would need and could not cheaply re-derive: a user preference or correction, a non-obvious constraint, a verdict from an investigation. Not for task state or anything the repo already records.',
    "- A preference that holds in every project is not this project's: propose it as a line for the user's global instructions file, and add it there only on their yes.",
    '- To save: write `<dir>/<kebab-slug>.md` with frontmatter (`name: <slug>`, `description: "<one line>"`, `metadata:` → `type: user|feedback|project|reference`), then a body; feedback/project memories state the rule, then `**Why:**` and `**How to apply:**`. Add one line to MEMORY.md: `- [Title](slug.md) — <hook>`. Update an existing file rather than duplicating it.',
    '- Remove a memory by deleting its file and its MEMORY.md line.',
    '',
    `## MEMORY.md${cut ? ` (truncated to ${MAX_LINES} lines / ${MAX_BYTES} bytes: entries past that are not loaded; the ${CLEANUP_SKILL} skill consolidates the memory)` : ''}`,
    body,
  ].join('\n');
}

/** @param {string} index */
const markOf = (index) => stat(index).then((s) => `${s.size}:${s.mtimeMs}`, () => null);

/** @param {any} pi omp's extension API */
export default function projectMemory(pi) {
  /** Snapshotted once per session so mid-session edits leave the prompt cache alone. @type {Promise<{ index: string, block: string }> | undefined} */
  let memory;
  /** Index mark before each call naming it, so another conversation's write earns no note. @type {Map<string, string | null>} */
  const before = new Map();
  const reset = () => (memory = undefined);
  pi.on('session_switch', reset);

  pi.on('before_agent_start', async (/** @type {{ systemPrompt: string[] }} */ event, /** @type {any} */ ctx) => {
    if (ctx?.agent?.kind === 'sub') return;
    memory ??= (async () => {
      const dir = memoryDir(await projectOf(ctx.cwd));
      const index = join(dir, 'MEMORY.md');
      const text = await Bun.file(index).text().catch(() => null);
      return { index, block: block(dir, text) };
    })();
    const { block: text } = await memory;
    return { systemPrompt: [...event.systemPrompt, text] };
  });

  pi.on('tool_call', async (/** @type {{ toolCallId: string, input: unknown }} */ event, /** @type {any} */ ctx) => {
    if (ctx?.agent?.kind === 'sub' || !memory || !JSON.stringify(event.input ?? null).includes('MEMORY.md')) return;
    before.set(event.toolCallId, await markOf((await memory).index));
  });

  pi.on('tool_result', async (/** @type {{ toolCallId: string }} */ event) => {
    if (!before.has(event.toolCallId) || !memory) return;
    const was = before.get(event.toolCallId);
    before.delete(event.toolCallId);
    const { index } = await memory;
    const now = await markOf(index);
    if (now === null || now === was) return;
    const note = indexNote(await Bun.file(index).text());
    return note ? { additionalContext: note } : undefined;
  });
}
