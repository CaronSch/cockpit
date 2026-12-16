/**
 * The phone's lock: with Phone access on (remote.js), the phone listener answers only a page that
 * a passkey on the owner's phone unlocked, its face or fingerprint asked for every time (WebAuthn,
 * user verification required), so a stolen phone, unlocked or not, cannot drive the Mac.
 *
 * - A passkey is registered only with the one-time ticket in the sign-in QR code, which only the
 *   Mac's own screen shows (`ticket`, valid ten minutes): with the token alone, someone holding the
 *   phone could register a passkey of their own. The ticket is what vouches for it: with no
 *   attestation, nothing else the browser sends at registration is signed, so nothing else is read.
 * - Opening the page asks for the passkey (`unlock`), whose answer gives the browser an unlock
 *   cookie (`ac_unlock`, HttpOnly, for the session), which every request then carries, the images
 *   and chart data in replies included. It holds while the page keeps its event stream open, and
 *   two minutes past (a phone waking from sleep reconnects); the page asks again on every load.
 * - Each write (any method but GET and HEAD) asks for the passkey again, signed over the request's
 *   method, path and body (src/passkey.js), unless the last ask was within `phoneUnlockMinutes`
 *   (settings.js; 0: every write asks). A write that comes with viewing (recording what was seen,
 *   watching, reading omp's state, waking a conversation: `view`, server.js) needs the unlocked
 *   page only.
 *
 * Checking a passkey's signature needs no dependency: `node:crypto` verifies ES256, the only
 * algorithm asked for. A signature counter is not kept: passkeys that sync report none.
 *
 * `<file>` (state-file.js): `{ version: 1, passkeys: [{ id, rpId, key }] }`: each passkey's
 * credential id, the name it was made for, and its public key (SPKI, base64url).
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { NONCE_BYTES, PASSKEY_HEADER, UNLOCK, challengeFor, writePurpose } from '../src/passkey.js';
import { parseCookies } from './guard.js';
import { loadStateFile } from './state-file.js';
/** @import { SettingsStore } from './settings.js' */

const VERSION = 1;
/** How long the sign-in QR code's ticket registers a passkey. */
const TICKET_MS = 10 * 60_000;
/** How long a challenge waits for the face or fingerprint. */
const CHALLENGE_MS = 2 * 60_000;
/** How long viewing stays unlocked once the page's stream has closed. */
const VIEW_GRACE_MS = 2 * 60_000;
/** The authenticator data's flags: the user was present, and verified (face, fingerprint or screen lock). */
const PRESENT_AND_VERIFIED = 0x01 | 0x04;

/** The cookie a page's unlock travels in. */
export const UNLOCK_COOKIE = 'ac_unlock';

/** The name and origin a passkey is checked against: the Mac's MagicDNS name, and the phone page's origin. @typedef {{ rpId: string, origin: string }} Site */
/** One registered passkey. @typedef {{ id: string, rpId: string, key: string }} Passkey */
/** Why a request is refused: `locked` (unlock the page) or `confirm` (ask the passkey for this write). @typedef {{ status: number, error: string, locked?: true, confirm?: true }} Refusal */

const sha256 = (/** @type {string | Uint8Array} */ data) => createHash('sha256').update(data).digest();
const fromB64u = (/** @type {unknown} */ value) => (typeof value === 'string' ? Buffer.from(value, 'base64url') : Buffer.alloc(0));
const same = (/** @type {Buffer} */ a, /** @type {Buffer} */ b) => a.length === b.length && timingSafeEqual(a, b);

/** @param {any} data @returns {Passkey[] | null} */
function readPasskeys(data) {
  if (data?.version !== VERSION || !Array.isArray(data.passkeys)) return null;
  const valid = data.passkeys.every((/** @type {any} */ p) => ['id', 'rpId', 'key'].every((field) => typeof p?.[field] === 'string'));
  return valid ? data.passkeys : null;
}

/**
 * The lock, its passkeys kept in `file`. `settings` says how long a passkey keeps writes unlocked.
 * @param {{ file: string, settings: Pick<SettingsStore, 'all'>, now?: () => number }} options
 */
export async function loadPhoneLock({ file, settings, now = Date.now }) {
  const store = await loadStateFile({ file, what: 'a phone passkey file', initial: /** @type {Passkey[]} */ ([]), read: readPasskeys, write: (passkeys) => ({ version: VERSION, passkeys }) });
  /** The sign-in QR code's ticket. @type {{ value: string, until: number } | null} */
  let ticket = null;
  /** Challenges given out and not yet answered, by nonce (base64url), until when. @type {Map<string, number>} */
  const challenges = new Map();
  /**
   * Unlocked pages, by the unlock in their cookie: event streams they hold open, when last used,
   * and when the passkey last answered (writes within the minutes set since need no passkey; the
   * setting is read each time, so shortening it holds at once).
   * @type {Map<string, { streams: number, used: number, asked: number }>}
   */
  const unlocks = new Map();

  /**
   * The unlocked page `req` comes from, or null: none, gone past its grace, or not a page's own
   * request: the cookie is the browser's, so a URL typed into another tab carries it too.
   * @param {Request} req
   */
  function pageOf(req) {
    if (req.headers.get('sec-fetch-mode') === 'navigate') return null;
    const id = parseCookies(req.headers.get('cookie')).get(UNLOCK_COOKIE) ?? '';
    const page = unlocks.get(id);
    if (page && (page.streams > 0 || now() - page.used < VIEW_GRACE_MS)) return page;
    unlocks.delete(id);
    return null;
  }

  /**
   * Whether `credential` (untrusted: a `PublicKeyCredential.toJSON()` of the browser's `get`) is a
   * registered passkey's answer, for `site`, with the face or fingerprint, to a challenge given out
   * for `purpose` and `body`. The challenge is spent either way.
   * @param {Site} site @param {any} credential @param {string} purpose @param {Uint8Array} [body]
   */
  async function answered(site, credential, purpose, body) {
    const raw = fromB64u(credential?.response?.clientDataJSON);
    const authData = fromB64u(credential?.response?.authenticatorData);
    /** @type {any} */
    let data = null;
    try {
      data = JSON.parse(raw.toString('utf8'));
    } catch {
      return false;
    }
    const challenge = fromB64u(data?.challenge);
    const nonce = challenge.subarray(0, NONCE_BYTES).toString('base64url');
    const until = challenges.get(nonce);
    challenges.delete(nonce);
    if (until === undefined || until <= now()) return false;
    if (data.type !== 'webauthn.get' || data.origin !== site.origin || data.crossOrigin === true) return false;
    if (!same(challenge, Buffer.from(await challengeFor(nonce, purpose, body)))) return false;
    if (authData.length < 37 || !same(authData.subarray(0, 32), sha256(site.rpId)) || (authData[32] & PRESENT_AND_VERIFIED) !== PRESENT_AND_VERIFIED) return false;
    const passkey = store.get().find((p) => p.id === credential.id && p.rpId === site.rpId);
    if (!passkey) return false;
    try {
      const key = createPublicKey({ key: fromB64u(passkey.key), format: 'der', type: 'spki' });
      return verify('sha256', Buffer.concat([authData, sha256(raw)]), { key, dsaEncoding: 'der' }, fromB64u(credential.response.signature));
    } catch {
      return false;
    }
  }

  return {
    /** The sign-in QR code's ticket: the current one, or a new one once it is used or old. */
    ticket() {
      if (!ticket || ticket.until <= now()) ticket = { value: randomBytes(NONCE_BYTES).toString('base64url'), until: now() + TICKET_MS };
      return ticket.value;
    },
    /** A challenge's nonce (base64url) for the page to sign for a purpose, usable once. */
    challenge() {
      const at = now();
      for (const [nonce, until] of challenges) if (until <= at) challenges.delete(nonce);
      const nonce = randomBytes(NONCE_BYTES).toString('base64url');
      challenges.set(nonce, at + CHALLENGE_MS);
      return nonce;
    },
    /** The ids of the passkeys registered for `rpId`. @param {string} rpId */
    passkeys: (rpId) => store.get().flatMap((p) => (p.rpId === rpId ? [p.id] : [])),
    /**
     * Registers the passkey a page made with the QR code's ticket; whether it was taken.
     * @param {Site} site @param {any} body untrusted: `{ ticket, id, key }`, the key a P-256 SPKI
     */
    async register(site, body) {
      if (!ticket || ticket.until <= now() || !same(fromB64u(body?.ticket), Buffer.from(ticket.value, 'base64url'))) return false;
      const id = fromB64u(body.id);
      const key = fromB64u(body.key);
      try {
        if (id.length === 0 || createPublicKey({ key, format: 'der', type: 'spki' }).asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
      } catch {
        return false;
      }
      ticket = null;
      const passkey = { id: id.toString('base64url'), rpId: site.rpId, key: key.toString('base64url') };
      await store.set([...store.get().filter((p) => p.id !== passkey.id), passkey]);
      return true;
    },
    /**
     * An unlock for the page whose passkey answered an `unlock` challenge, or null.
     * @param {Site} site @param {any} credential untrusted
     */
    async unlock(site, credential) {
      if (!(await answered(site, credential, UNLOCK))) return null;
      const at = now();
      for (const [key, page] of unlocks) if (page.streams === 0 && at - page.used >= VIEW_GRACE_MS) unlocks.delete(key);
      const id = randomBytes(NONCE_BYTES).toString('base64url');
      unlocks.set(id, { streams: 0, used: at, asked: at });
      return id;
    },
    /**
     * Forgets every passkey and unlock, and the QR code's ticket: a lost phone opens nothing any
     * more, and a ticket still in its browser's history makes no passkey.
     */
    async forget() {
      unlocks.clear();
      ticket = null;
      await store.set([]);
    },
    /**
     * Whether a request on the phone listener may go on: null, or why not. `viewing`: its write
     * comes with viewing, so it needs no passkey of its own.
     * @param {Request} req @param {Site | null} site @param {boolean} viewing
     * @returns {Promise<Refusal | null>}
     */
    async check(req, site, viewing) {
      const page = site && pageOf(req);
      if (!site || !page) return { status: 401, error: 'locked: unlock with your passkey', locked: true };
      const at = now();
      page.used = at;
      if (req.method === 'GET' || req.method === 'HEAD' || viewing || at - page.asked < settings.all().phoneUnlockMinutes * 60_000) return null;
      /** @type {any} */
      let credential = null;
      try {
        credential = JSON.parse(req.headers.get(PASSKEY_HEADER) ?? '');
      } catch {}
      const url = new URL(req.url);
      const body = new Uint8Array(await req.clone().arrayBuffer());
      if (!credential || !(await answered(site, credential, writePurpose(req.method, url.pathname + url.search), body))) {
        return { status: 401, error: 'confirm with your passkey', confirm: true };
      }
      page.asked = at;
      return null;
    },
    /**
     * Keeps the page `req` comes from unlocked while its event stream is open; what it returns is
     * called once the stream ends.
     * @param {Request} req @returns {() => void}
     */
    streaming(req) {
      const page = pageOf(req);
      if (!page) return () => {};
      page.streams++;
      return () => {
        page.streams--;
        page.used = now();
      };
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadPhoneLock>>} PhoneLock */
