/** Memory: what agents learn about each project, injected into the main agent's system prompt (read-only for workers when `COCKPIT_MEMORY_READONLY=1`). */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { projectOf } from '../projects.js';
import { CLEANUP_SKILL, MAX_BYTES, MAX_LINES, memoryBlock, memoryDir } from './shared.js';

const NEAR = 0.8;
const STORE = process.env.COCKPIT_MEMORY === 'claude' ? 'claude' : 'cockpit';
const READ_ONLY = process.env.COCKPIT_MEMORY_READONLY === '1';

/** @param {string} text */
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

/** @param {string} index */
const markOf = (index) => stat(index).then((s) => `${s.size}:${s.mtimeMs}`, () => null);

/** @param {any} pi */
export default function projectMemory(pi) {
  /** Snapshotted once per session so mid-session edits leave the prompt cache alone. @type {Promise<{ index: string, block: string }> | undefined} */
  let memory;
  /** Keyed by tool call so another conversation's write earns no note. @type {Map<string, string | null>} */
  const before = new Map();
  const reset = () => (memory = undefined);
  pi.on('session_switch', reset);

  pi.on('before_agent_start', async (/** @type {{ systemPrompt: string[] }} */ event, /** @type {any} */ ctx) => {
    if (ctx?.agent?.kind === 'sub') return;
    memory ??= (async () => {
      const dir = memoryDir(await projectOf(ctx.cwd), STORE);
      const index = join(dir, 'MEMORY.md');
      const text = await Bun.file(index).text().catch(() => null);
      return { index, block: memoryBlock(dir, text, { store: STORE, readOnly: READ_ONLY }) };
    })();
    const { block: text } = await memory;
    return { systemPrompt: [...event.systemPrompt, text] };
  });

  pi.on('tool_call', async (/** @type {{ toolCallId: string, input: unknown }} */ event, /** @type {any} */ ctx) => {
    if (READ_ONLY || ctx?.agent?.kind === 'sub' || !memory || !JSON.stringify(event.input ?? null).includes('MEMORY.md')) return;
    before.set(event.toolCallId, await markOf((await memory).index));
  });

  pi.on('tool_result', async (/** @type {{ toolCallId: string }} */ event) => {
    if (READ_ONLY || !before.has(event.toolCallId) || !memory) return;
    const was = before.get(event.toolCallId);
    before.delete(event.toolCallId);
    const { index } = await memory;
    const now = await markOf(index);
    if (now === null || now === was) return;
    const note = indexNote(await Bun.file(index).text());
    return note ? { additionalContext: note } : undefined;
  });
}
