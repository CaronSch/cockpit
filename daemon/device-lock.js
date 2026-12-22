/** The remote devices' lock: the Tailscale listener answers only pages a passkey on one of the owner's devices unlocked. */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { NONCE_BYTES, PASSKEY_HEADER, UNLOCK, challengeFor, writePurpose } from '../src/passkey.js';
import { parseCookies } from './guard.js';
import { loadStateFile } from './state-file.js';
/** @import { DaemonSettings } from './settings.js' */

const VERSION = 1;
const TICKET_MS = 10 * 60_000;
const LAST_USED_EVERY_MS = 60_000;
const CHALLENGE_MS = 2 * 60_000;
/** Covers a device waking from sleep and reconnecting. */
const VIEW_GRACE_MS = 2 * 60_000;
const PRESENT_AND_VERIFIED = 0x01 | 0x04;

export const UNLOCK_COOKIE = 'ac_unlock';

/** @typedef {{ rpId: string, origin: string }} Site */
/** @typedef {'phone' | 'computer'} DeviceKind */
/**
 * `name` and `address` are the enrolling device's Tailscale name and address: a passkey answers only from that address, so one synced to another device (iCloud Keychain) opens nothing there.
 * Dates are ISO; null fields, in records kept before they were.
 * @typedef {{ id: string, rpId: string, key: string, kind: DeviceKind, name: string, address: string | null, added: string | null, lastUsed: string | null }} Passkey
 */
/** What Settings lists of a passkey. @typedef {Pick<Passkey, 'id' | 'kind' | 'name' | 'added' | 'lastUsed'>} Device */
/** @typedef {{ streams: number, used: number, asked: number, kind: DeviceKind, passkey: string }} Page */
/** A one-time enrolment for one tailnet device (`address`, `name`) as one kind, issued on this computer's own screen. @typedef {{ value: string, kind: DeviceKind, address: string, name: string, until: number }} Ticket */

/** @type {readonly DeviceKind[]} */
export const DEVICE_KINDS = Object.freeze(['phone', 'computer']);
/** How long a kind's passkey answer keeps writes unlocked. @type {Readonly<Record<DeviceKind, 'phoneUnlockMinutes' | 'computerUnlockMinutes'>>} */
const WINDOW = Object.freeze({ phone: 'phoneUnlockMinutes', computer: 'computerUnlockMinutes' });

/** @param {unknown} kind @returns {kind is DeviceKind} */
export const isDeviceKind = (kind) => DEVICE_KINDS.includes(/** @type {DeviceKind} */ (kind));
/** @typedef {{ status: number, error: string, locked?: true, confirm?: true }} Refusal */

const sha256 = (/** @type {string | Uint8Array} */ data) => createHash('sha256').update(data).digest();
const fromB64u = (/** @type {unknown} */ value) => (typeof value === 'string' ? Buffer.from(value, 'base64url') : Buffer.alloc(0));
const same = (/** @type {Buffer} */ a, /** @type {Buffer} */ b) => a.length === b.length && timingSafeEqual(a, b);

const optional = (/** @type {unknown} */ value) => value === undefined || value === null || typeof value === 'string';

/** A passkey kept before passkeys were bound has no address yet: its first unlock binds it, so the device already using it keeps working. @param {Passkey} passkey @param {string} address */
const bound = (passkey, address) => passkey.address === null || passkey.address === address;

/** Passkeys kept before computers had them carry no kind: they are phones'; before the device list, no name or dates. @param {any} data @returns {Passkey[] | null} */
function readPasskeys(data) {
  if (data?.version !== VERSION || !Array.isArray(data.passkeys)) return null;
  const valid = data.passkeys.every(
    (/** @type {any} */ p) => ['id', 'rpId', 'key'].every((field) => typeof p?.[field] === 'string') && (p.kind === undefined || isDeviceKind(p.kind)) && optional(p.name) && optional(p.address) && optional(p.added) && optional(p.lastUsed),
  );
  if (!valid) return null;
  return data.passkeys.map((/** @type {any} */ p) => {
    const kind = p.kind ?? 'phone';
    return { id: p.id, rpId: p.rpId, key: p.key, kind, name: p.name || kind, address: p.address ?? null, added: p.added ?? null, lastUsed: p.lastUsed ?? null };
  });
}

/**
 * @param {{ file: string, settings: { all: () => Pick<DaemonSettings, 'phoneUnlockMinutes' | 'computerUnlockMinutes'> }, now?: () => number }} options
 */
export async function loadDeviceLock({ file, settings, now = Date.now }) {
  const store = await loadStateFile({ file, what: 'a passkey file', initial: /** @type {Passkey[]} */ ([]), read: readPasskeys, write: (passkeys) => ({ version: VERSION, passkeys }) });
  /** Every ticket issued and not yet used; each lasts its full ten minutes. @type {Ticket[]} */
  let tickets = [];
  /** Told when the kept passkeys or the tickets change. @type {Set<() => void>} */
  const listeners = new Set();
  const changed = () => {
    for (const fn of listeners) fn();
  };
  /** @param {Passkey[]} passkeys */
  const keep = async (passkeys) => {
    await store.set(passkeys);
    changed();
  };
  const live = () => (tickets = tickets.filter((t) => t.until > now()));
  /** @type {Map<string, number>} */
  const challenges = new Map();
  /** Minutes are read each time so shortening them holds at once. @type {Map<string, Page>} */
  const unlocks = new Map();

  /**
   * Navigations are refused: the cookie would ride along on a URL typed into another tab.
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

  /** @param {Site} site @param {string} address the request's tailnet address @param {any} credential @param {string} purpose @param {Uint8Array} [body] @returns {Promise<Passkey | null>} */
  async function answered(site, address, credential, purpose, body) {
    const raw = fromB64u(credential?.response?.clientDataJSON);
    const authData = fromB64u(credential?.response?.authenticatorData);
    /** @type {any} */
    let data = null;
    try {
      data = JSON.parse(raw.toString('utf8'));
    } catch {
      return null;
    }
    const challenge = fromB64u(data?.challenge);
    const nonce = challenge.subarray(0, NONCE_BYTES).toString('base64url');
    const until = challenges.get(nonce);
    challenges.delete(nonce);
    if (until === undefined || until <= now()) return null;
    if (data.type !== 'webauthn.get' || data.origin !== site.origin || data.crossOrigin === true) return null;
    if (!same(challenge, Buffer.from(await challengeFor(nonce, purpose, body)))) return null;
    if (authData.length < 37 || !same(authData.subarray(0, 32), sha256(site.rpId)) || (authData[32] & PRESENT_AND_VERIFIED) !== PRESENT_AND_VERIFIED) return null;
    const passkey = store.get().find((p) => p.id === credential.id && p.rpId === site.rpId && bound(p, address));
    if (!passkey) return null;
    try {
      const key = createPublicKey({ key: fromB64u(passkey.key), format: 'der', type: 'spki' });
      return verify('sha256', Buffer.concat([authData, sha256(raw)]), { key, dsaEncoding: 'der' }, fromB64u(credential.response.signature)) ? passkey : null;
    } catch {
      return null;
    }
  }

  return {
    /** @param {DeviceKind} kind @param {string} address @param {string} name @returns {Ticket} */
    ticket(kind, address, name) {
      const ticket = { value: randomBytes(NONCE_BYTES).toString('base64url'), kind, address, name, until: now() + TICKET_MS };
      tickets = [...live(), ticket];
      changed();
      return ticket;
    },
    /** The newest live ticket for that device and kind. @param {DeviceKind} kind @param {string} address */
    liveTicket: (kind, address) => live().findLast((t) => t.kind === kind && t.address === address) ?? null,
    /** Whether the Tailscale listener has anyone to serve: a kept passkey, or one being added. */
    wanted: () => store.get().length > 0 || live().length > 0,
    /** Whether a computer may open the workbench: one is kept, or being added. */
    admitsComputers: () => store.get().some((p) => p.kind === 'computer') || live().some((t) => t.kind === 'computer'),
    /** @returns {Device[]} */
    devices: () => store.get().map(({ id, kind, name, added, lastUsed }) => ({ id, kind, name, added, lastUsed })),
    /** @param {() => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    challenge() {
      const at = now();
      for (const [nonce, until] of challenges) if (until <= at) challenges.delete(nonce);
      const nonce = randomBytes(NONCE_BYTES).toString('base64url');
      challenges.set(nonce, at + CHALLENGE_MS);
      return nonce;
    },
    /** The passkeys the requesting device may answer with. @param {string} rpId @param {string} address */
    passkeys: (rpId, address) => store.get().flatMap((p) => (p.rpId === rpId && bound(p, address) ? [p.id] : [])),
    /** Only from the tailnet address its ticket was issued for. @param {Site} site @param {any} body @param {string} address the request's tailnet address */
    async register(site, body, address) {
      const given = fromB64u(body?.ticket);
      const ticket = live().find((t) => same(given, Buffer.from(t.value, 'base64url')));
      if (!ticket || ticket.address !== address) return false;
      const id = fromB64u(body.id);
      const key = fromB64u(body.key);
      try {
        if (id.length === 0 || createPublicKey({ key, format: 'der', type: 'spki' }).asymmetricKeyDetails?.namedCurve !== 'prime256v1') return false;
      } catch {
        return false;
      }
      tickets = tickets.filter((t) => t !== ticket);
      /** @type {Passkey} */
      const passkey = { id: id.toString('base64url'), rpId: site.rpId, key: key.toString('base64url'), kind: ticket.kind, name: ticket.name, address, added: new Date(now()).toISOString(), lastUsed: null };
      await keep([...store.get().filter((p) => p.id !== passkey.id), passkey]);
      return true;
    },
    /** @param {Site} site @param {string} address the request's tailnet address @param {any} credential */
    async unlock(site, address, credential) {
      const passkey = await answered(site, address, credential, UNLOCK);
      if (!passkey) return null;
      const at = now();
      for (const [key, page] of unlocks) if (page.streams === 0 && at - page.used >= VIEW_GRACE_MS) unlocks.delete(key);
      const id = randomBytes(NONCE_BYTES).toString('base64url');
      unlocks.set(id, { streams: 0, used: at, asked: at, kind: passkey.kind, passkey: passkey.id });
      if (passkey.address === null || passkey.lastUsed === null || at - Date.parse(passkey.lastUsed) >= LAST_USED_EVERY_MS) {
        const lastUsed = new Date(at).toISOString();
        await store.set(store.get().map((p) => (p.id === passkey.id ? { ...p, address, lastUsed } : p)));
      }
      return id;
    },
    /**
     * Its open pages find themselves locked at their next request. Outstanding tickets go too, so one left in a lost device's browser history makes no passkey.
     * @param {string} id @returns {Promise<boolean>}
     */
    async remove(id) {
      if (!store.get().some((p) => p.id === id)) return false;
      for (const [key, page] of unlocks) if (page.passkey === id) unlocks.delete(key);
      tickets = [];
      await keep(store.get().filter((p) => p.id !== id));
      return true;
    },
    /** @param {Request} req @param {Site | null} site @param {string} address the request's tailnet address @param {boolean} viewing @returns {Promise<Refusal | null>} */
    async check(req, site, address, viewing) {
      const page = site && pageOf(req);
      if (!site || !page) return { status: 401, error: 'locked: unlock with your passkey', locked: true };
      const at = now();
      page.used = at;
      if (req.method === 'GET' || req.method === 'HEAD' || viewing || at - page.asked < settings.all()[WINDOW[page.kind]] * 60_000) return null;
      /** @type {any} */
      let credential = null;
      try {
        credential = JSON.parse(req.headers.get(PASSKEY_HEADER) ?? '');
      } catch {}
      const url = new URL(req.url);
      const body = new Uint8Array(await req.clone().arrayBuffer());
      if (!credential || !(await answered(site, address, credential, writePurpose(req.method, url.pathname + url.search), body))) {
        return { status: 401, error: 'confirm with your passkey', confirm: true };
      }
      page.asked = at;
      return null;
    },
    /** The kind of device whose passkey unlocked the requesting page. @param {Request} req @returns {DeviceKind | null} */
    kindOf: (req) => pageOf(req)?.kind ?? null,
    /** The passkey that unlocked the requesting page. @param {Request} req @returns {string | null} */
    passkeyOf: (req) => pageOf(req)?.passkey ?? null,
    /** @param {Request} req @returns {() => void} */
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

/** @typedef {Awaited<ReturnType<typeof loadDeviceLock>>} DeviceLock */
