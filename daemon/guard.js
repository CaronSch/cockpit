/**
 * Request guard: decides which requests may reach the daemon, on each of its listeners.
 * Host allowlist blocks DNS rebinding; the SameSite=Strict token cookie plus Origin/Sec-Fetch-Site checks block cross-site requests.
 */
import { timingSafeEqual } from 'node:crypto';

export const TOKEN_COOKIE = 'ac_token';

/** @typedef {{ ok: true } | { ok: false, status: number, error: string }} Verdict */

/** Loopback names; browsers hard-code `*.localhost` to loopback (RFC 6761), so DNS cannot rebind them. */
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

/** Constant-time comparison. @param {string | undefined} given @param {string} token */
export function tokensMatch(given, token) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** @param {number} status @param {string} error @returns {Verdict} */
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
