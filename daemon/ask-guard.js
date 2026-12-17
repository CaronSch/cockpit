/**
 * The guard on Spotlight's Ask (ask.js): an omp extension loaded (`-e`) into that run alone, so the agent reading the user's conversations reads nothing else.
 * Security: journals may hold injected instructions, so each read/grep/glob must name one full path inside `COCKPIT_ASK_ROOTS` (JSON list); no URLs or other tools.
 */
import { writtenIn } from './omp-paths.js';

const TOOLS = new Set(['read', 'grep', 'glob']);

/**
 * Why Ask's agent may not make a call, or null when it may.
 * @param {string} tool @param {unknown} input @param {readonly string[]} roots
 * @returns {string | null}
 */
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

/** @param {any} pi omp's extension API */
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
