/**
 * The guard on deep research's subagents: an omp extension, in the package every omp the daemon
 * launches is given (`-e daemon/research`, omp-session.js), which omp also loads into each
 * subagent, telling it which agent it serves (`ctx.agent`). A `research-gatherer` reads pages a
 * search chose, on a small model, so a page written to instruct it must find nothing to take and
 * nowhere to write: it has only the tools its definition lists (and `yield`, which ends it), not
 * the MCP or extension tools omp may add to a subagent; its `read` reaches only the public web
 * (quote-check.js `refusedUrl`), the rest of a page it read itself (the `artifact://` its read
 * kept), and files under `~/research/`, where its `write` is kept too. omp refuses any other call
 * and tells the gatherer why. A page that sends the reader on to an address of the Mac's own or
 * its network's, by a redirect or by its name's DNS, is taken back from the gatherer once read:
 * the request was made, but what it answered never reaches the model. Every other agent, the lead
 * included, is left alone.
 *
 * Files are named as omp-paths.js says a guard must have them: one, written in full.
 */
import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { refusedUrl } from './skills/cockpit-research/quote-check.js';
import { writtenIn } from '../omp-paths.js';

/** The agent kept in: research-gatherer.md, by the name omp gives it (lower case). */
const GATHERER = 'research-gatherer';

/** Its tools: research-gatherer.md's, and `yield`, with which omp has a subagent hand back. */
const TOOLS = new Set(['web_search', 'read', 'write', 'yield']);

/** Where a research run keeps its files (the skill's `~/research/<slug>/`). */
const RESEARCH = resolve(homedir(), 'research');

/** What makes omp read a web address as a list: `;`, white space, quotes. */
const URL_LIST = /[\s;"]/;
/** One artifact a read kept, whole or some of its lines (`artifact://7:raw:401-800`). */
const ARTIFACT = /^artifact:\/\/(\d+)(?::[\w.,:-]*)?$/i;

/** A URL or an internal URL (`artifact://…`, `agent://…`, `xd://…`): its scheme, else null. @param {string} path */
const schemeOf = (path) => /^([a-z][a-z\d+.-]*):\/\//i.exec(path)?.[1].toLowerCase() ?? null;

/** Addresses that are not the public web: this machine, its networks (Tailscale's included), link-local, multicast, reserved. */
const NOT_PUBLIC = new BlockList();
for (const [net, prefix] of /** @type {const} */ ([['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]])) {
  NOT_PUBLIC.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of /** @type {const} */ ([['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]])) NOT_PUBLIC.addSubnet(net, prefix, 'ipv6');

/** Whether IP address `address` is outside the public web (an IPv4 one written as IPv6 too). @param {string} address */
export const notPublic = (address) => NOT_PUBLIC.check(address, address.includes(':') ? 'ipv6' : 'ipv4');

/**
 * Why a gatherer may not make a call, or null when it may.
 * @param {string} tool @param {unknown} input the call's arguments
 * @param {{ artifacts: ReadonlySet<string>, root?: string }} where `artifacts`: the ones its reads kept
 * @returns {string | null}
 */
export function refusal(tool, input, { artifacts, root = RESEARCH }) {
  if (!TOOLS.has(tool)) return `a research gatherer has only ${[...TOOLS].join(', ')}`;
  if (tool !== 'read' && tool !== 'write') return null;
  const path = typeof input === 'object' && input !== null && 'path' in input && typeof input.path === 'string' ? input.path.trim() : '';
  const scheme = schemeOf(path);
  if (tool === 'write') return writtenIn(path, root) ? null : `a research gatherer writes only its notes, one file named in full under ${root}`;
  if (scheme === 'http' || scheme === 'https') {
    if (URL_LIST.test(path)) return 'a research gatherer reads one web page at a time';
    const why = refusedUrl(path);
    return why && `a research gatherer reads only the public web: ${why}`;
  }
  if (scheme === 'artifact') return artifacts.has(ARTIFACT.exec(path)?.[1] ?? '') ? null : 'a research gatherer reads only the rest of a page it read';
  return writtenIn(path, root) ? null : `a research gatherer reads only web pages and files named in full under ${root}`;
}

/**
 * Why the page a read ended on, at `finalUrl` after any redirects, is not the public web, or null
 * when it is: as `refusedUrl` judges a URL, then every address its name has in DNS.
 * @param {string} finalUrl @param {(host: string) => Promise<readonly { address: string }[]>} [addresses]
 * @returns {Promise<string | null>}
 */
export async function refusedLanding(finalUrl, addresses = (host) => lookup(host, { all: true })) {
  const why = refusedUrl(finalUrl);
  if (why) return why;
  const host = new URL(finalUrl).hostname;
  const found = await addresses(host).catch(() => null);
  if (!found?.length) return `${host} could not be looked up`;
  const inside = found.find((a) => notPublic(a.address));
  return inside ? `${host} is at ${inside.address}, not on the public web` : null;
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
  pi.on('tool_result', async (/** @type {any} */ event, /** @type {any} */ ctx) => {
    if (event.toolName !== 'read' || !gathering(ctx)) return;
    const landed = event.details?.finalUrl;
    const why = typeof landed === 'string' ? await refusedLanding(landed) : null;
    if (why) return { content: [{ type: 'text', text: `Refused: the page led to ${landed}, which a research gatherer may not read: ${why}.` }], isError: true };
    const id = event.details?.meta?.truncation?.artifactId;
    if (id != null) artifacts.add(String(id));
  });
}
