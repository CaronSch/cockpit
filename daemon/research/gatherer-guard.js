/**
 * The guard on deep research's subagents: an omp extension, in the package every omp the daemon
 * launches is given (`-e daemon/research`, omp-session.js), which omp also loads into each
 * subagent, telling it which agent it serves (`ctx.agent`). A `research-gatherer` reads pages a
 * search chose, on a small model, so a page written to instruct it must find nothing to take and
 * nowhere to write: its `read` reaches only the public web (quote-check.js `refusedUrl`), the rest
 * of a page it read itself (the `artifact://` its read kept), and files under `~/research/`, where
 * its `write` is kept too. omp refuses any other call and tells the gatherer why. Every other
 * agent, the lead included, is left alone.
 *
 * omp's `read` takes one path as a list (`a;b`, `a,b`, `a b`), drops quotes and a leading `@`, and
 * expands globs, reading each part with no call of its own to judge: so a gatherer names one plain
 * page or file, a file written in full (`/…` or `~/…`). Paths are judged as written (`~` and `..`
 * resolved), not through links: a gatherer can make none.
 */
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { refusedUrl } from './skills/cockpit-research/quote-check.js';

/** The agent kept in: research-gatherer.md, by the name omp gives it (lower case). */
const GATHERER = 'research-gatherer';

/** Where a research run keeps its files (the skill's `~/research/<slug>/`). */
const RESEARCH = resolve(homedir(), 'research');

/** What makes omp read a web address as a list: `;`, white space, quotes. */
const URL_LIST = /[\s;"]/;
/** The same for a file, and a `,` list or glob syntax. */
const PATH_LIST = /[\s;,"*?[\]{}]/;
/** One artifact a read kept, whole or some of its lines (`artifact://7:raw:401-800`). */
const ARTIFACT = /^artifact:\/\/(\d+)(?::[\w.,:-]*)?$/i;

/** A URL or an internal URL (`artifact://…`, `agent://…`, `xd://…`): its scheme, else null. @param {string} path */
const schemeOf = (path) => /^([a-z][a-z\d+.-]*):\/\//i.exec(path)?.[1].toLowerCase() ?? null;

/**
 * Whether `path` is one file, or folder, in folder `root`, written in full (and with no internal
 * URL after it, as in `a.md:conflict://3`, which omp reads as that URL).
 * @param {string} path @param {string} root
 */
function inside(path, root) {
  if (!/^~?\//.test(path) || PATH_LIST.test(path) || path.includes('://')) return false;
  const from = relative(root, resolve(path.replace(/^~/, homedir())));
  return from !== '' && from !== '..' && !from.startsWith('../') && !isAbsolute(from);
}

/**
 * Why a gatherer may not make a `read` or `write` call, or null when it may.
 * @param {string} tool @param {unknown} input the call's arguments
 * @param {{ artifacts: ReadonlySet<string>, root?: string }} where `artifacts`: the ones its reads kept
 * @returns {string | null}
 */
export function refusal(tool, input, { artifacts, root = RESEARCH }) {
  if (tool !== 'read' && tool !== 'write') return null;
  const path = typeof input === 'object' && input !== null && 'path' in input && typeof input.path === 'string' ? input.path.trim() : '';
  const scheme = schemeOf(path);
  if (tool === 'write') return !scheme && inside(path, root) ? null : `a research gatherer writes only its notes, one file named in full under ${root}`;
  if (scheme === 'http' || scheme === 'https') {
    if (URL_LIST.test(path)) return 'a research gatherer reads one web page at a time';
    const why = refusedUrl(path);
    return why && `a research gatherer reads only the public web: ${why}`;
  }
  if (scheme === 'artifact') return artifacts.has(ARTIFACT.exec(path)?.[1] ?? '') ? null : 'a research gatherer reads only the rest of a page it read';
  return !scheme && inside(path, root) ? null : `a research gatherer reads only web pages and files named in full under ${root}`;
}

/** @param {any} pi omp's extension API */
export default function gathererGuard(pi) {
  /** The artifacts this session's reads kept: the rest of each long page. @type {Set<string>} */
  const artifacts = new Set();
  /** @param {any} ctx */
  const gathering = (ctx) => ctx?.agent?.kind === 'sub' && ctx.agent.name === GATHERER;
  pi.on('tool_call', (/** @type {any} */ event, /** @type {any} */ ctx) => {
    if (!gathering(ctx)) return;
    const why = refusal(event.toolName, event.input, { artifacts });
    return why ? { block: true, reason: `Refused: ${why}.` } : undefined;
  });
  pi.on('tool_result', (/** @type {any} */ event, /** @type {any} */ ctx) => {
    const id = event.toolName === 'read' && gathering(ctx) ? event.details?.meta?.truncation?.artifactId : undefined;
    if (id != null) artifacts.add(String(id));
  });
}
