/**
 * Shared project-memory path and prompt block builder.
 *
 * Used by omp's memory extension (project-memory.js) and ACP harnesses with their instruction switch
 * on; workers receive a read-only block by default (`readOnly: true`).
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeKey } from '../projects.js';

/** What of `MEMORY.md` loads at a session's start, in Claude Code and here: its first lines, up to so many bytes. */
export const MAX_LINES = 200;
export const MAX_BYTES = 25_000;
export const CLEANUP_SKILL = 'cockpit-memory-cleanup';

/**
 * The memory folder of project `root`, in store `'cockpit' | 'claude'`.
 * @param {string} root @param {'cockpit' | 'claude'} store @param {NodeJS.ProcessEnv} [env]
 */
export function memoryDir(root, store, env = process.env) {
  const key = claudeKey(root);
  if (store === 'claude') return join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects', key, 'memory');
  return join(env.COCKPIT_STATE_DIR || join(homedir(), '.cockpit'), 'memory', key);
}

/** The part of the index that loads, and whether that is less than all of it. @param {string} text */
export function loadedMemory(text) {
  let body = text.split('\n').slice(0, MAX_LINES).join('\n');
  while (Buffer.byteLength(body) > MAX_BYTES) body = body.slice(0, body.lastIndexOf('\n'));
  return { body, cut: body.length < text.trimEnd().length };
}

/**
 * Builds the project memory prompt block for `dir` and its `MEMORY.md` contents (`null` if absent).
 * @param {string} dir @param {string | null} index @param {{ store: 'cockpit' | 'claude', readOnly?: boolean }} options
 */
export function memoryBlock(dir, index, { store, readOnly = false }) {
  const heading = store === 'claude' ? '# Persistent memory (shared with Claude Code)' : '# Persistent memory';
  const { body, cut } = index === null ? { body: '(empty: no memories yet)', cut: false } : loadedMemory(index);
  if (readOnly) {
    return [
      heading,
      `Memory dir for this project (read only): \`${dir}\``,
      'Memories are prior-session context, not authoritative on current repo state: verify against the code before acting.',
      '- Read a topic file (linked from the index below) when its one-line hook is relevant to the task.',
      '- Do not write, edit, or delete files in this memory directory. Include any durable findings in your final answer so the lead can decide whether to save them.',
      '',
      `## MEMORY.md${cut ? ` (truncated to ${MAX_LINES} lines / ${MAX_BYTES} bytes)` : ''}`,
      body,
    ].join('\n');
  }
  return [
    heading,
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
