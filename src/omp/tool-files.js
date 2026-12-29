/** The files an agent's tool calls named, so a path its replies shorten opens in full (files/file-refs.js `fullPath`). */
import { isTextPath, placedPath } from '../files/file-refs.js';
/** @import { Item, ToolRun } from './transcript.js' */

const FILE_TOOLS = new Set(['read', 'write', 'edit', 'grep', 'glob', 'ast_grep', 'ast_edit']);
const HEADER = /^\[(.+?)(?:#[0-9A-Fa-f]{4})?\]$/;
const SELECTOR = /(?::(?:raw|img|conflicts|-?\d[\d,+-]*))+$|\?.*$/;

/**
 * @param {readonly Item[]} items
 * @param {ReadonlyMap<string, ToolRun>} tools
 * @param {string | undefined} key
 * @param {string | null} cwd
 * @returns {Generator<string>}
 */
export function* toolFiles(items, tools, key, cwd) {
  const at = items.findIndex((item) => item.key === key);
  const end = at < 0 ? items.length - 1 : at;
  for (let i = end; i >= 0; i--) yield* itemFiles(items[i], tools, cwd).reverse();
  for (let i = end + 1; i < items.length; i++) yield* itemFiles(items[i], tools, cwd);
}

/** @param {Item} item @param {ReadonlyMap<string, ToolRun>} tools @param {string | null} cwd */
function itemFiles(item, tools, cwd) {
  if (item.kind === 'assistant') return item.blocks.flatMap((block) => (block.kind === 'toolCall' ? callFiles(block.name, block.args, cwd) : []));
  const run = item.kind === 'tool' ? tools.get(item.toolCallId) : undefined;
  return run ? callFiles(run.name, run.args, cwd) : [];
}

/** The lines naming the files an edit changes. @param {string} input */
export const editedFiles = (input) => input.split('\n').filter((line) => HEADER.test(line.trim()));

/** @param {string} name @param {unknown} args @param {string | null} cwd @returns {string[]} */
export function callFiles(name, args, cwd) {
  if (!FILE_TOOLS.has(name) || !args || typeof args !== 'object') return [];
  const { path, input } = /** @type {Record<string, unknown>} */ (args);
  const named = typeof path === 'string' ? path.split(';') : [];
  if (name === 'edit' && typeof input === 'string') named.push(...editedFiles(input));
  return named.flatMap((entry) => {
    const part = entry.trim();
    const file = (HEADER.exec(part)?.[1] ?? part).replace(SELECTOR, '');
    return file.includes('://') || file.includes('*') || !isTextPath(file) ? [] : [placedPath(file, cwd)];
  });
}
