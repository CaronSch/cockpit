/**
 * The phone's lock: with Phone access on (remote.js), the phone listener answers only a page that
 * a passkey on the owner's phone unlocked, its face or fingerprint asked for every time (WebAuthn,
 * user verification required), so a stolen phone, unlocked or not, cannot drive the Mac.
 *
 * - A passkey is registered only with the one-time ticket in the sign-in QR code, which only the
 *   Mac's own screen shows (`ticket`, valid ten minutes): with the token alone, someone holding the
 *   phone could register a passkey of their own.
 * - Opening the page asks for the passkey once (`unlock`): the unlock it gives lives in that page's
 *   memory, never a cookie, so a reload or a new tab asks again. It lets the page read for as long
 *   as it keeps its event stream open, and two minutes past (a phone waking from sleep reconnects).
 * - Each write (any method but GET and HEAD) asks for the passkey again, signed over the request's
 *   method, path and body, unless the last ask was within `phoneUnlockMinutes` (settings.js; 0:
 *   every write asks). A write that comes with viewing (recording what was seen, watching, waking
 *   a conversation: `view`, server.js) needs the unlocked page only.
 *
 * Checking a passkey's signature needs no dependency: `node:crypto` verifies ES256, the only
 * algorithm asked for. A signature counter is not kept: passkeys that sync report none.
 *
 * `<file>` (state-file.js): `{ version: 1, passkeys: [{ id, rpId, key, added }] }`: each passkey's
 * credential id, the name it was made for, its public key (SPKI, base64url) and when.
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { loadStateFile } from './state-file.js';
/** @import { SettingsStore } from './settings.js' */

const VERSION = 1;
/** How long the sign-in QR code's ticket registers a passkey. */
const TICKET_MS = 10 * 60_000;
/** How long a challenge waits for the face or fingerprint. */
const CHALLENGE_MS = 2 * 60_000;
/** How long viewing stays unlocked once the page's stream has closed. */
const VIEW_GRACE_MS = 2 * 60_000;
const NONCE_BYTES = 32;
/** COSE's ES256: ECDSA on P-256 with SHA-256. */
const ES256 = -7;
const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const ATTESTED_DATA = 0x40;

/** The name and origin a passkey is checked against: the Mac's MagicDNS name, and the phone page's origin. @typedef {{ rpId: string, origin: string }} Site */
/** One registered passkey. @typedef {{ id: string, rpId: string, key: string, added: string }} Passkey */
/** A passkey's answer, each field base64url as the browser gave it. @typedef {{ id: string, clientDataJSON: string, authenticatorData: string, signature: string }} Assertion */
/** Why a request is refused: `locked` (unlock the page) or `confirm` (ask the passkey for this write). @typedef {{ status: number, error: string, locked?: true, confirm?: true }} Refusal */

/** The header a page's unlock travels in (the event stream: its `unlock` query parameter). */
export const UNLOCK_HEADER = 'x-cockpit-unlock';
/** The header a write's own passkey answer travels in: base64url JSON of an `Assertion`. */
export const PASSKEY_HEADER = 'x-cockpit-passkey';

const sha256 = (/** @type {string | Uint8Array} */ data) => createHash('sha256').update(data).digest();
const fromB64u = (/** @type {unknown} */ value) => (typeof value === 'string' ? Buffer.from(value, 'base64url') : Buffer.alloc(0));
const same = (/** @type {Buffer} */ a, /** @type {Buffer} */ b) => a.length === b.length && timingSafeEqual(a, b);

/**
 * What a challenge asks the passkey to sign for, after its nonce: `register`, `unlock`, or a write
 * (`<METHOD> <path and query>\n` and the body's bytes), hashed. The page computes the same.
 * @param {string} purpose @param {Uint8Array} [body]
 */
export const purposeHash = (purpose, body) => createHash('sha256').update(purpose).update(body ?? new Uint8Array()).digest();

/** @param {any} data @returns {Passkey[] | null} */
function readPasskeys(data) {
  if (data?.version !== VERSION || !Array.isArray(data.passkeys)) return null;
  const valid = data.passkeys.every((/** @type {any} */ p) => ['id', 'rpId', 'key', 'added'].every((field) => typeof p?.[field] === 'string'));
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
   * Unlocked pages, by unlock: event streams they hold open, when last used, when the passkey last
   * answered (writes within the minutes set since need no passkey; the setting read each time, so
   * shortening it holds at once).
   * @type {Map<string, { streams: number, used: number, asked: number }>}
   */
  const unlocks = new Map();

  /** @param {Map<string, number>} map */
  const prune = (map) => {
    const at = now();
    for (const [key, until] of map) if (until <= at) map.delete(key);
  };

  /**
   * The browser's `clientDataJSON` for `site`, of `type`, if its challenge is one given out and
   * signs for `purpose`; the challenge is spent either way.
   * @param {Site} site @param {Buffer} raw @param {string} type @param {Buffer} purpose
   */
  function clientData(site, raw, type, purpose) {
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
    return data.type === type && data.origin === site.origin && data.crossOrigin !== true && same(challenge.subarray(NONCE_BYTES), purpose);
  }

  /** Whether `authData` is for `site` and the face or fingerprint was asked for. @param {Site} site @param {Buffer} authData */
  const verified = (site, authData) => authData.length >= 37 && same(authData.subarray(0, 32), sha256(site.rpId)) && (authData[32] & (USER_PRESENT | USER_VERIFIED)) === (USER_PRESENT | USER_VERIFIED);

  /**
   * Whether `assertion` is a registered passkey's answer to a challenge given out, for `purpose`.
   * @param {Site} site @param {any} assertion untrusted @param {Buffer} purpose
   */
  function answered(site, assertion, purpose) {
    const passkey = store.get().find((p) => p.id === assertion?.id && p.rpId === site.rpId);
    const raw = fromB64u(assertion?.clientDataJSON);
    const authData = fromB64u(assertion?.authenticatorData);
    if (!clientData(site, raw, 'webauthn.get', purpose) || !passkey || !verified(site, authData)) return false;
    try {
      const key = createPublicKey({ key: fromB64u(passkey.key), format: 'der', type: 'spki' });
      return verify('sha256', Buffer.concat([authData, sha256(raw)]), { key, dsaEncoding: 'der' }, fromB64u(assertion.signature));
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
      prune(challenges);
      const nonce = randomBytes(NONCE_BYTES).toString('base64url');
      challenges.set(nonce, now() + CHALLENGE_MS);
      return nonce;
    },
    /** The ids of the passkeys registered for `rpId`. @param {string} rpId */
    passkeys: (rpId) => store.get().flatMap((p) => (p.rpId === rpId ? [p.id] : [])),
    /**
     * Registers the passkey a page made with the QR code's ticket; whether it was taken.
     * @param {Site} site @param {any} body untrusted: `{ ticket, id, key, algorithm, clientDataJSON, authenticatorData }`
     */
    async register(site, body) {
      if (!ticket || ticket.until <= now() || !same(fromB64u(body?.ticket), Buffer.from(ticket.value, 'base64url'))) return false;
      if (body.algorithm !== ES256 || typeof body.id !== 'string' || !body.id) return false;
      const id = fromB64u(body.id);
      const authData = fromB64u(body.authenticatorData);
      if (!clientData(site, fromB64u(body.clientDataJSON), 'webauthn.create', purposeHash('register')) || !verified(site, authData)) return false;
      // The credential the authenticator data attests is the one registered.
      if (!(authData[32] & ATTESTED_DATA) || authData.length < 55 || !same(authData.subarray(55, 55 + authData.readUInt16BE(53)), id)) return false;
      try {
        const key = createPublicKey({ key: fromB64u(body.key), format: 'der', type: 'spki' });
        if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
      } catch {
        return false;
      }
      ticket = null;
      const passkey = { id: id.toString('base64url'), rpId: site.rpId, key: fromB64u(body.key).toString('base64url'), added: new Date(now()).toISOString() };
      await store.set([...store.get().filter((p) => p.id !== passkey.id), passkey]);
      return true;
    },
    /**
     * An unlock for the page whose passkey answered an `unlock` challenge, or null.
     * @param {Site} site @param {any} assertion untrusted
     */
    unlock(site, assertion) {
      if (!answered(site, assertion, purposeHash('unlock'))) return null;
      const at = now();
      for (const [key, page] of unlocks) if (page.streams === 0 && at - page.used >= VIEW_GRACE_MS) unlocks.delete(key);
      const id = randomBytes(NONCE_BYTES).toString('base64url');
      unlocks.set(id, { streams: 0, used: at, asked: at });
      return id;
    },
    /** Forgets every passkey and unlock: a lost phone opens nothing any more. */
    async forget() {
      unlocks.clear();
      await store.set([]);
    },
    /**
     * Whether a request on the phone listener may go on: null, or why not. `viewing`: its write
     * comes with viewing, so it needs no passkey of its own.
     * @param {Request} req @param {Site | null} site @param {boolean} viewing
     * @returns {Promise<Refusal | null>}
     */
    async check(req, site, viewing) {
      if (!site) return { status: 403, error: 'The phone’s passkey needs the Mac’s Tailscale name: turn MagicDNS on in Tailscale' };
      const url = new URL(req.url);
      const id = req.headers.get(UNLOCK_HEADER) ?? url.searchParams.get('unlock') ?? '';
      const page = unlocks.get(id);
      const at = now();
      if (!page || (page.streams === 0 && at - page.used >= VIEW_GRACE_MS)) {
        unlocks.delete(id);
        return { status: 401, error: 'locked: unlock with your passkey', locked: true };
      }
      page.used = at;
      if (url.pathname === '/api/stream') {
        page.streams++;
        req.signal.addEventListener('abort', () => {
          page.streams--;
          page.used = now();
        });
      }
      if (req.method === 'GET' || req.method === 'HEAD' || viewing || at - page.asked < settings.all().phoneUnlockMinutes * 60_000) return null;
      /** @type {any} */
      let assertion = null;
      try {
        assertion = JSON.parse(fromB64u(req.headers.get(PASSKEY_HEADER)).toString('utf8'));
      } catch {}
      const body = new Uint8Array(await req.clone().arrayBuffer());
      if (!assertion || !answered(site, assertion, purposeHash(`${req.method} ${url.pathname}${url.search}\n`, body))) {
        return { status: 401, error: 'confirm with your passkey', confirm: true };
      }
      page.asked = at;
      return null;
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadPhoneLock>>} PhoneLock */
