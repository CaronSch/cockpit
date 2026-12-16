/**
 * Shared memory: Claude Code's memory for Cockpit's agents. An omp extension in the
 * package the daemon gives every omp while the *Shared memory* setting is on (`-e daemon/memory`,
 * settings.js `memory`): the main agent's system prompt gets the project's memory folder, how to
 * keep it, and its `MEMORY.md` index, so what an agent learns about a project reaches the next
 * one, on any model, and Claude Code's sessions read and write the same files. Subagents get none
 * of it.
 *
 * The folder is Claude Code's: `<config>/projects/<key>/memory/`, `<config>` being
 * `CLAUDE_CONFIG_DIR` or `~/.claude`, `<key>` the repository's main checkout (worktrees share it)
 * with every character but letters and digits made `-` (Claude Code also shortens a key past 200
 * characters, which this does not). Only the index's first 200 lines or 25,000 bytes load, as in
 * Claude Code, snapshotted once per session so an edit mid-session leaves the prompt cache alone.
 *
 * Its size check is Claude Code's too: when a tool call that names `MEMORY.md` changed it (it is
 * measured just before the call and after it, so another conversation's write earns this one
 * nothing), an index near or past what loads earns the agent a note beside that call's result
 * (omp's `tool_result` `additionalContext`) asking it to tidy the index, or past it by much, to
 * offer its user the cleanup skill beside this file (`skills/cockpit-memory-cleanup/`). A session
 * that starts past the limit is told so in its prompt, the skill named.
 *
 * A system prompt that already holds the block (a memory extension of the user's own, loaded
 * first) does not get it twice.
 */
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { projectOf } from '../projects.js';

/** What of `MEMORY.md` loads at a session's start, in Claude Code and here: its first lines, up to so many bytes. */
export const MAX_LINES = 200;
export const MAX_BYTES = 25_000;
/** Past this share of either limit, the index is near it. */
const NEAR = 0.8;

const HEADING = '# Persistent memory (shared with Claude Code)';
const CLEANUP_SKILL = 'cockpit-memory-cleanup';

/** The memory folder Claude Code keeps for project `root`. @param {string} root */
export const memoryDir = (root) =>
  join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');

/** The part of the index that loads, and whether that is less than all of it. @param {string} text */
function loaded(text) {
  let body = text.split('\n').slice(0, MAX_LINES).join('\n');
  while (Buffer.byteLength(body) > MAX_BYTES) body = body.slice(0, body.lastIndexOf('\n'));
  return { body, cut: body.length < text.trimEnd().length };
}

/**
 * What an agent that just changed the index is told, or null while it is well within what loads.
 * @param {string} text the index
 */
export function indexNote(text) {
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

/** The block the main agent's system prompt gets. @param {string} dir @param {string | null} index */
function block(dir, index) {
  const { body, cut } = index === null ? { body: '(empty: no memories yet)', cut: false } : loaded(index);
  return [
    HEADING,
    `Memory dir for this project: \`${dir}\``,
    'Memories are prior-session context, not authoritative on current repo state: verify against the code before acting, and treat a memory that conflicts with the repo or the user as stale (fix or delete it).',
    '- Read a topic file (linked from the index below) when its one-line hook is relevant to the task.',
    '- Save a memory when you learn something durable that a future session would need and could not cheaply re-derive: a user preference or correction, a non-obvious constraint, a verdict from an investigation. Not for task state or anything the repo already records.',
    '- To save: write `<dir>/<kebab-slug>.md` with frontmatter (`name: <slug>`, `description: "<one line>"`, `metadata:` → `type: user|feedback|project|reference`), then a body; feedback/project memories state the rule, then `**Why:**` and `**How to apply:**`. Add one line to MEMORY.md: `- [Title](slug.md) — <hook>`. Update an existing file rather than duplicating it.',
    '- Remove a memory by deleting its file and its MEMORY.md line.',
    '',
    `## MEMORY.md${cut ? ` (truncated to ${MAX_LINES} lines / ${MAX_BYTES} bytes: entries past that are not loaded; the ${CLEANUP_SKILL} skill consolidates the memory)` : ''}`,
    body,
  ].join('\n');
}

/** How the index stands now, to tell a change from none; null while there is none. @param {string} index */
const markOf = (index) => stat(index).then((s) => `${s.size}:${s.mtimeMs}`, () => null);

/** @param {any} pi omp's extension API */
export default function sharedMemory(pi) {
  /** This session's memory: the index and the block its prompt got. @type {Promise<{ index: string, block: string }> | undefined} */
  let memory;
  /** How the index stood just before each call that names it, by call. @type {Map<string, string | null>} */
  const before = new Map();
  const reset = () => (memory = undefined);
  pi.on('session_start', reset);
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
    if (event.systemPrompt.some((part) => part.startsWith(HEADING))) return;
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
