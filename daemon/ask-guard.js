/**
 * The guard on Spotlight's Ask (ask.js): an omp extension the daemon loads (`-e`) into that run
 * alone, so the agent reading the user's conversations reads nothing else. Its tools are omp's
 * `read`, `grep` and `glob`, approved without asking, over journals that hold whatever any agent
 * ever read (web pages, PR comments, Telegram messages): text written to instruct it could have it
 * read a private file, then a web address carrying that file out. So each call must name one
 * file or folder, written in full (omp-paths.js), in a folder Ask reads: its own temporary
 * directory, omp's sessions and Cockpit's archive of them, which the daemon hands it in
 * `COCKPIT_ASK_ROOTS` (a JSON list); `grep` and `glob` with no path search the temporary
 * directory, omp's working directory for the run. No web address, internal URL or other tool
 * gets through: omp refuses the call and tells the agent why.
 */
import { writtenIn } from './omp-paths.js';

/** The tools Ask has. */
const TOOLS = new Set(['read', 'grep', 'glob']);

/**
 * Why Ask's agent may not make a call, or null when it may.
 * @param {string} tool @param {unknown} input the call's arguments @param {readonly string[]} roots the folders it reads
 * @returns {string | null}
 */
export function askRefusal(tool, input, roots) {
  if (!TOOLS.has(tool)) return `you have only ${[...TOOLS].join(', ')}`;
  const given = typeof input === 'object' && input !== null && 'path' in input ? input.path : undefined;
  // grep and glob search their working directory, the temporary one, when given no path.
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
