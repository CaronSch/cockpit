/**
 * The files an agent's tool calls named, so a path its replies shorten opens in full
 * (files/file-refs.js `fullPath`): the `path` of omp's file tools (a `;` list, with a read's
 * selector after it, or a hashline header's brackets and tag around it) and the files a hashline
 * `edit` patches (its `[path#TAG]` headers), each made absolute in the conversation's directory as
 * omp resolves them, nearest to one item of the conversation first; kept free of the DOM so they
 * can be tested.
 */
import { isTextPath, placedPath } from '../files/file-refs.js';
/** @import { Item, ToolRun } from './transcript.js' */

/** omp's tools whose `path` names a file (or, for a search, a folder or a pattern: only a text file counts). */
const FILE_TOOLS = new Set(['read', 'write', 'edit', 'grep', 'glob', 'ast_grep', 'ast_edit']);
/** A hashline header, `[path]` or `[path#TAG]`: a section of an `edit` patch, or how a `write` may name its file. */
const HEADER = /^\[(.+?)(?:#[0-9A-Fa-f]{4})?\]$/;
/** What a read takes after its path: a selector (`:50-80`, `:raw`, `:5-16,960-973`) or a query (`?q=`). */
const SELECTOR = /(?::(?:raw|img|conflicts|-?\d[\d,+-]*))+$|\?.*$/;

/**
 * The files the conversation's tool calls named, nearest to item `key` first: those of the item
 * itself and the items before it, the latest first, then those after it, in order (a reply may
 * name a file before the agent reads it).
 * @param {readonly Item[]} items @param {ReadonlyMap<string, ToolRun>} tools
 * @param {string | undefined} key the item a path is in; none (or one not in `items`): the latest
 * @param {string | null} cwd the conversation's directory, where omp reads a relative path
 * @returns {Generator<string>}
 */
export function* toolFiles(items, tools, key, cwd) {
  const at = items.findIndex((item) => item.key === key);
  const end = at < 0 ? items.length - 1 : at;
  for (let i = end; i >= 0; i--) yield* itemFiles(items[i], tools, cwd).reverse();
  for (let i = end + 1; i < items.length; i++) yield* itemFiles(items[i], tools, cwd);
}

/** The files the tool calls of `item` named, in order. @param {Item} item @param {ReadonlyMap<string, ToolRun>} tools @param {string | null} cwd */
function itemFiles(item, tools, cwd) {
  if (item.kind === 'assistant') return item.blocks.flatMap((block) => (block.kind === 'toolCall' ? callFiles(block.name, block.args, cwd) : []));
  // A call seen before its assistant message has a card of its own.
  const run = item.kind === 'tool' ? tools.get(item.toolCallId) : undefined;
  return run ? callFiles(run.name, run.args, cwd) : [];
}

/**
 * The text files one tool call named, in order, absolute (a relative one in `cwd`); never an
 * internal URL (`local://`, `skill://`) or a pattern.
 * @param {string} name @param {unknown} args @param {string | null} cwd @returns {string[]}
 */
export function callFiles(name, args, cwd) {
  if (!FILE_TOOLS.has(name) || !args || typeof args !== 'object') return [];
  const { path, input } = /** @type {Record<string, unknown>} */ (args);
  const named = typeof path === 'string' ? path.split(';') : [];
  if (name === 'edit' && typeof input === 'string') named.push(...input.split('\n').filter((line) => HEADER.test(line.trim())));
  return named.flatMap((entry) => {
    const part = entry.trim();
    const file = (HEADER.exec(part)?.[1] ?? part).replace(SELECTOR, '');
    return file.includes('://') || file.includes('*') || !isTextPath(file) ? [] : [placedPath(file, cwd)];
  });
}
