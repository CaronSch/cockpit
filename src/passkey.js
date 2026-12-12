/**
 * What the phone's passkey signs, shared by the daemon that checks it and the phone's page that
 * asks it (daemon/phone-lock.js, src/phone-lock.js), so the two cannot drift apart: a challenge is the
 * daemon's one-time nonce, then the SHA-256 of its purpose (`unlock`, or a write's method, path
 * and query) and, for a write, its body. Free of the DOM: Bun and the browser both have WebCrypto.
 */

/** The header a write's passkey answer travels in: the JSON of `PublicKeyCredential.toJSON()`. */
export const PASSKEY_HEADER = 'x-cockpit-passkey';
/** How long a nonce is, in bytes. */
export const NONCE_BYTES = 32;

/** What unlocking the page signs for. */
export const UNLOCK = 'unlock';

/** What a write signs for, with its body. @param {string} method @param {string} pathAndQuery */
export const writePurpose = (method, pathAndQuery) => `${method.toUpperCase()} ${pathAndQuery}\n`;

/** @param {string} text */
export const fromB64u = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/**
 * The challenge a passkey signs for `purpose` (and a write's `body`) after the daemon's `nonce`
 * (base64url).
 * @param {string} nonce @param {string} purpose @param {Uint8Array} [body]
 */
export async function challengeFor(nonce, purpose, body = new Uint8Array()) {
  const text = new TextEncoder().encode(purpose);
  const both = new Uint8Array(text.length + body.length);
  both.set(text);
  both.set(body, text.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', both));
  const out = new Uint8Array(NONCE_BYTES + hash.length);
  out.set(fromB64u(nonce));
  out.set(hash, NONCE_BYTES);
  return out;
}
