/**
 * The phone's lock: with Phone access on, the phone listener answers only a page a passkey on the owner's phone unlocked,
 * user verification required every time, so a stolen phone cannot drive the Mac.
 * Registration needs the one-time QR ticket only the Mac's screen shows; with no attestation, the ticket is what vouches for the passkey.
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { NONCE_BYTES, PASSKEY_HEADER, UNLOCK, challengeFor, writePurpose } from '../src/passkey.js';
import { parseCookies } from './guard.js';
import { loadStateFile } from './state-file.js';
/** @import { SettingsStore } from './settings.js' */

const VERSION = 1;
const TICKET_MS = 10 * 60_000;
const CHALLENGE_MS = 2 * 60_000;
/** Viewing stays unlocked this long after the stream closes (a phone waking from sleep reconnects). */
const VIEW_GRACE_MS = 2 * 60_000;
/** Authenticator data flags: user present and verified. */
const PRESENT_AND_VERIFIED = 0x01 | 0x04;

export const UNLOCK_COOKIE = 'ac_unlock';

/** @typedef {{ rpId: string, origin: string }} Site */
/** @typedef {{ id: string, rpId: string, key: string }} Passkey */
/** @typedef {{ status: number, error: string, locked?: true, confirm?: true }} Refusal */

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
 * @param {{ file: string, settings: Pick<SettingsStore, 'all'>, now?: () => number }} options
 */
export async function loadPhoneLock({ file, settings, now = Date.now }) {
  const store = await loadStateFile({ file, what: 'a phone passkey file', initial: /** @type {Passkey[]} */ ([]), read: readPasskeys, write: (passkeys) => ({ version: VERSION, passkeys }) });
  /** @type {{ value: string, until: number } | null} */
  let ticket = null;
  /** Unanswered challenges: nonce → expiry. @type {Map<string, number>} */
  const challenges = new Map();
  /**
   * Unlocked pages by cookie value. The minutes setting is read each time so shortening it holds at once.
   * @type {Map<string, { streams: number, used: number, asked: number }>}
   */
  const unlocks = new Map();

  /**
   * The unlocked page `req` comes from, or null. Navigations are refused: the cookie would ride along on a URL typed into another tab.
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
   * Whether untrusted `credential` is a registered passkey's verified answer to a challenge for `purpose` and `body`. The challenge is spent either way.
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
    ticket() {
      if (!ticket || ticket.until <= now()) ticket = { value: randomBytes(NONCE_BYTES).toString('base64url'), until: now() + TICKET_MS };
      return ticket.value;
    },
    challenge() {
      const at = now();
      for (const [nonce, until] of challenges) if (until <= at) challenges.delete(nonce);
      const nonce = randomBytes(NONCE_BYTES).toString('base64url');
      challenges.set(nonce, at + CHALLENGE_MS);
      return nonce;
    },
    /** @param {string} rpId */
    passkeys: (rpId) => store.get().flatMap((p) => (p.rpId === rpId ? [p.id] : [])),
    /**
     * @param {Site} site @param {any} body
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
     * @param {Site} site @param {any} credential
     */
    async unlock(site, credential) {
      if (!(await answered(site, credential, UNLOCK))) return null;
      const at = now();
      for (const [key, page] of unlocks) if (page.streams === 0 && at - page.used >= VIEW_GRACE_MS) unlocks.delete(key);
      const id = randomBytes(NONCE_BYTES).toString('base64url');
      unlocks.set(id, { streams: 0, used: at, asked: at });
      return id;
    },
    /** Also drops the ticket so one left in a browser's history makes no passkey. */
    async forget() {
      unlocks.clear();
      ticket = null;
      await store.set([]);
    },
    /**
     * `viewing`: the write comes with viewing, so needs no passkey of its own.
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
