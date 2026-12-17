/**
 * The guard on Spotlight's Ask (ask.js): an omp extension confining its agent to read/grep/glob on full paths in `COCKPIT_ASK_ROOTS`.
 */
import { writtenIn } from './omp-paths.js';

const TOOLS = new Set(['read', 'grep', 'glob']);

/** @param {string} tool @param {unknown} input @param {readonly string[]} roots @returns {string | null} */
export function askRefusal(tool, input, roots) {
  if (!TOOLS.has(tool)) return `you have only ${[...TOOLS].join(', ')}`;
  const given = typeof input === 'object' && input !== null && 'path' in input ? input.path : undefined;
  // grep and glob with no path search omp's cwd, Ask's temporary directory.
  if (tool !== 'read' && (given === undefined || given === null)) return null;
  const path = typeof given === 'string' ? given.trim() : '';
  return roots.some((root) => writtenIn(path, root, { orRoot: true }))
    ? null
    : `name one file or folder, its path written in full with no list, glob or URL, inside ${roots.join(' or ')}`;
}

/** @param {any} pi */
export default function askGuard(pi) {
  /** @type {unknown} */
  let listed;
  try {
    listed = JSON.parse(process.env.COCKPIT_ASK_ROOTS ?? '[]');
  } catch {}
  const roots = Array.isArray(listed) ? listed.filter((r) => typeof r === 'string' && r.startsWith('/')) : [];
  pi.on('tool_call', (/** @type {any} */ event) => {
    const why = askRefusal(event.toolName, event.input, roots);
    return why ? { block: true, reason: `Refused: ${why}.` } : undefined;
  });
}
