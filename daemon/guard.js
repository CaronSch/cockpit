/** Request guard: decides which requests may reach the daemon, on each of its listeners. */
import { timingSafeEqual } from 'node:crypto';

export const TOKEN_COOKIE = 'ac_token';

/** @typedef {{ ok: true } | { ok: false, status: number, error: string }} Verdict */

/** Browsers hard-code `*.localhost` to loopback (RFC 6761), so DNS cannot rebind them. */
export const LOOPBACK_HOSTS = Object.freeze(['127.0.0.1', 'localhost', 'cockpit.localhost']);

/** @param {string | null} host @param {readonly string[]} names */
export const isAllowedHost = (host, names) => host !== null && names.includes(host);

/** @param {string | null} header @returns {Map<string, string>} */
export function parseCookies(header) {
  const cookies = new Map();
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) cookies.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return cookies;
}

/** @param {string | undefined} given @param {string} token */
export function tokensMatch(given, token) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** @param {number} status @param {string} error @returns {{ ok: false, status: number, error: string }} */
const deny = (status, error) => ({ ok: false, status, error });

/**
 * @param {{ method: string, headers: Headers, names: readonly string[], scheme: 'http' | 'https', token: string }} request
 * @returns {Verdict}
 */
export function checkApiRequest({ method, headers, names, scheme, token }) {
  if (!isAllowedHost(headers.get('host'), names)) return deny(403, 'unexpected Host header');
  const origin = headers.get('origin');
  if (origin !== null && !names.some((name) => origin === `${scheme}://${name}`)) return deny(403, 'cross-origin request refused');
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin' && site !== 'none') return deny(403, 'cross-site request refused');
  if (method !== 'GET' && method !== 'HEAD' && origin === null) return deny(403, 'missing Origin header');
  if (!tokensMatch(parseCookies(headers.get('cookie')).get(TOKEN_COOKIE), token)) {
    return deny(401, 'not authenticated: open the URL the daemon printed');
  }
  return { ok: true };
}

/**
 * Request guard for Cockpit's loopback-only Streamable HTTP MCP endpoint (`/mcp`):
 * Host must be loopback, any `Origin` header is refused, any `Sec-Fetch-Site` other than absent or
 * `'none'` is refused, and `Authorization: Bearer <secret>` must match an active session secret.
 * @param {{ headers: Headers, names: readonly string[], verifyBearer: (token: string) => string | null }} request
 * @returns {{ ok: true, sessionId: string } | { ok: false, status: number, error: string }}
 */
export function checkMcpRequest({ headers, names, verifyBearer }) {
  if (!isAllowedHost(headers.get('host'), names)) return deny(403, 'unexpected Host header');
  if (headers.get('origin') !== null) return deny(403, 'Origin header is refused on /mcp');
  const site = headers.get('sec-fetch-site');
  if (site !== null && site !== 'none') return deny(403, 'browser fetch is refused on /mcp');
  const auth = headers.get('authorization') ?? '';
  const m = /^Bearer\s+(\S+)$/.exec(auth.trim());
  const sessionId = m ? verifyBearer(m[1]) : null;
  if (!sessionId) return deny(401, 'missing or invalid MCP bearer token');
  return { ok: true, sessionId };
}
