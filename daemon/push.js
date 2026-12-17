/**
 * Phone notifications: once the phone app (phone.html) turns them on, the daemon tells the owner's
 * phone when an agent is done or asks something, while the owner is away from the Mac.
 * Sent via Web Push (RFC 8291 encryption, RFC 8292 VAPID); a read on the Mac with no input since the event does not count,
 * since an agent window left in front reads what lands under it after its owner has gone.
 */
import { homedir } from 'node:os';
import { loadStateFile } from './state-file.js';
import { daemonNow } from './clock.js';
import { alertOf, alertText, signalOf, waitsOnUser } from '../src/omp/activity.js';
import { tildeHome } from '../src/ui/format.js';
/** @import { Hub } from './hub.js' */
/** @import { UnreadStore } from './unread.js' */
/** @import { SettingsStore } from './settings.js' */

const VERSION = 1;
/** Wait after an event, so a window being read reads it first. */
const SETTLE_MS = 5_000;
const AWAY_MS = 5 * 60_000;
const TTL_S = 12 * 3600;
/** RFC 8292's `sub` claim. */
const SUBJECT = 'https://github.com/CaronSch/cockpit';
/** Larger than any notification, so it is one record (RFC 8291 §4). */
const RECORD_SIZE = 4096;
/** Push services take 4096 bytes in all. */
const MAX_TEXT = 500;

/** @typedef {{ endpoint: string, p256dh: string, auth: string }} Subscription */
/** @typedef {{ tag: string, title: string, body: string, file: string | null, cwd: string, at: number }} PhoneNote */
/** @typedef {{ vapid: JsonWebKey | null, subscriptions: Subscription[] }} PushState */

const utf8 = new TextEncoder();
/** @param {Uint8Array | ArrayBuffer} bytes */
const base64url = (bytes) => Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toString('base64url');
/** @param {string} text */
const fromBase64url = (text) => new Uint8Array(Buffer.from(text, 'base64url'));
/** @param {unknown} text @param {number} bytes */
const isBase64url = (text, bytes) => typeof text === 'string' && /^[\w-]+$/.test(text) && Buffer.from(text, 'base64url').length === bytes;
/** @param {Uint8Array[]} parts */
const concat = (...parts) => new Uint8Array(Buffer.concat(parts));

/** @param {any} value parsed untrusted JSON @returns {value is Subscription} */
export const isSubscription = (value) =>
  value !== null &&
  typeof value === 'object' &&
  typeof value.endpoint === 'string' &&
  URL.canParse(value.endpoint) &&
  new URL(value.endpoint).protocol === 'https:' &&
  isBase64url(value.p256dh, 65) &&
  isBase64url(value.auth, 16);

/** @param {any} key parsed untrusted JSON @returns {key is JsonWebKey} */
const isVapidKey = (key) => key?.kty === 'EC' && key.crv === 'P-256' && isBase64url(key.d, 32) && isBase64url(key.x, 32) && isBase64url(key.y, 32);

/** @param {any} data parsed untrusted JSON @returns {PushState | null} */
const readPushFile = (data) =>
  data?.version === VERSION && (data.vapid === null || isVapidKey(data.vapid)) && Array.isArray(data.subscriptions) && data.subscriptions.every(isSubscription)
    ? { vapid: data.vapid, subscriptions: data.subscriptions }
    : null;

/** @param {Uint8Array<ArrayBuffer>} salt @param {Uint8Array<ArrayBuffer>} ikm @param {Uint8Array<ArrayBuffer>} info @param {number} bytes */
async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/**
 * RFC 8291 aes128gcm body, one record.
 * @param {Uint8Array<ArrayBuffer>} plaintext @param {Pick<Subscription, 'p256dh' | 'auth'>} subscription
 * @param {{ salt?: Uint8Array<ArrayBuffer>, senderKeys?: CryptoKeyPair }} [fixed] only for RFC 8291's worked example
 */
export async function encryptPush(plaintext, { p256dh, auth }, { salt = crypto.getRandomValues(new Uint8Array(16)), senderKeys } = {}) {
  const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
  const keys = senderKeys ?? /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey(ecdh, true, ['deriveBits']));
  const phonePublic = fromBase64url(p256dh);
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const phoneKey = await crypto.subtle.importKey('raw', phonePublic, ecdh, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: phoneKey }, keys.privateKey, 256));
  const ikm = await hkdf(fromBase64url(auth), shared, concat(utf8.encode('WebPush: info\0'), phonePublic, senderPublic), 32);
  const cek = await crypto.subtle.importKey('raw', await hkdf(salt, ikm, utf8.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const nonce = await hkdf(salt, ikm, utf8.encode('Content-Encoding: nonce\0'), 12);
  // 2: padding delimiter of the last record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cek, concat(plaintext, Uint8Array.of(2))));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = senderPublic.length;
  return concat(header, senderPublic, sealed);
}

/** @param {JsonWebKey} vapid */
const publicKeyOf = (vapid) => base64url(concat(Uint8Array.of(4), fromBase64url(vapid.x ?? ''), fromBase64url(vapid.y ?? '')));

/** RFC 8292 Authorization header. @param {string} endpoint @param {JsonWebKey} vapid */
async function vapidAuthorization(endpoint, vapid) {
  const part = (/** @type {object} */ value) => base64url(utf8.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })}`;
  const key = await crypto.subtle.importKey('jwk', vapid, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8.encode(unsigned));
  return `vapid t=${unsigned}.${base64url(signature)}, k=${publicKeyOf(vapid)}`;
}

async function newVapidKey() {
  const pair = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']));
  const { kty, crv, d, x, y } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { kty, crv, d, x, y };
}

/** Mac input idle time in ms (IOKit HIDIdleTime), or null if unreadable. */
async function macIdleMs() {
  try {
    const proc = Bun.spawn(['/usr/sbin/ioreg', '-c', 'IOHIDSystem', '-r', '-d', '1', '-k', 'HIDIdleTime'], { stdout: 'pipe', stderr: 'ignore' });
    const idle = /"HIDIdleTime" = (\d+)/.exec(await new Response(proc.stdout).text());
    return idle ? Number(idle[1]) / 1e6 : null;
  } catch {
    return null; // no ioreg: not a Mac
  }
}

/** @param {string} text */
const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

/**
 * @param {{
 *   file: string, hub: Pick<Hub, 'subscribe' | 'get' | 'activity'>, unread: Pick<UnreadStore, 'all' | 'subscribe' | 'awaited'>,
 *   settings: Pick<SettingsStore, 'all'>,
 * }} options
 */
export async function loadPush({ file, hub, unread, settings }) {
  const state = await loadStateFile({
    file,
    what: 'a push file',
    initial: /** @type {PushState} */ ({ vapid: null, subscriptions: [] }),
    read: readPushFile,
    write: (value) => ({ version: VERSION, ...value }),
  });
  const home = homedir();

  async function vapid() {
    const kept = state.get().vapid;
    if (kept) return kept;
    const key = await newVapidKey();
    await state.set({ ...state.get(), vapid: key });
    return key;
  }

  /** @param {string} endpoint */
  function unsubscribe(endpoint) {
    const { subscriptions } = state.get();
    const rest = subscriptions.filter((s) => s.endpoint !== endpoint);
    return rest.length === subscriptions.length ? Promise.resolve() : state.set({ ...state.get(), subscriptions: rest });
  }

  /** @param {PhoneNote} note */
  async function send(note) {
    const { vapid: key, subscriptions } = state.get();
    if (!key) return;
    const payload = utf8.encode(JSON.stringify(note));
    // Topic: a held undelivered notification is replaced by a newer one of the same conversation.
    const topic = new Bun.CryptoHasher('sha256').update(note.tag).digest('base64url').slice(0, 32);
    await Promise.all(
      subscriptions.map(async (subscription) => {
        try {
          const res = await fetch(subscription.endpoint, {
            method: 'POST',
            headers: {
              authorization: await vapidAuthorization(subscription.endpoint, key),
              'content-encoding': 'aes128gcm',
              'content-type': 'application/octet-stream',
              ttl: String(TTL_S),
              urgency: 'high',
              topic,
            },
            body: await encryptPush(payload, subscription),
          });
          if (res.status === 404 || res.status === 410) await unsubscribe(subscription.endpoint);
          else if (!res.ok) console.error(`[daemon] a push service refused a phone notification (${res.status}): ${(await res.text()).slice(0, 300)}`);
        } catch (err) {
          console.error('[daemon] could not send a phone notification:', err);
        }
      }),
    );
  }

  /** Last heard event's note, until the hub marks it unread (or not, for a quiet run). @type {PhoneNote | null} */
  let heard = null;
  /** Newest per omp id. @type {Map<string, { note: PhoneNote, dueAt: number }>} */
  const waiting = new Map();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  function arm() {
    clearTimeout(timer);
    if (waiting.size === 0) return;
    const next = Math.min(...[...waiting.values()].map((w) => w.dueAt));
    timer = setTimeout(flush, Math.max(0, next - Date.now()));
    timer.unref();
  }

  async function flush() {
    const due = [...waiting].filter(([, w]) => w.dueAt <= Date.now());
    const sending = settings.all().remote && state.get().subscriptions.length > 0;
    const idle = sending && due.length > 0 ? await macIdleMs() : null;
    const awayIn = idle === null ? 0 : Math.max(0, AWAY_MS - idle);
    const marks = unread.all();
    for (const [id, w] of due) {
      if (waiting.get(id) !== w) continue; // a newer one came while the idle time was read
      // A Mac read only counts if someone was at it since the event.
      const stillUnread = (marks[id] ?? -Infinity) >= w.note.at;
      const unseen = stillUnread || (idle !== null && idle >= Date.now() - w.note.at);
      if (sending && unseen && awayIn > 0) {
        w.dueAt = Date.now() + awayIn;
        continue;
      }
      waiting.delete(id);
      if (!sending || !unseen) continue;
      if (stillUnread) {
        void send(w.note);
        continue;
      }
      // Read by an unattended window: mark unread again so the phone lists it.
      const at = daemonNow();
      void unread.awaited(id, at);
      void send({ ...w.note, at });
    }
    arm();
  }

  hub.subscribe((event) => {
    const signal = signalOf(event);
    if (!signal || !waitsOnUser(signal) || state.get().subscriptions.length === 0) return;
    const meta = hub.get(event.session)?.meta();
    if (!meta?.ompId) return;
    heard = {
      tag: meta.ompId,
      title: clip(hub.activity()[event.session]?.name ?? tildeHome(meta.cwd, home)),
      body: clip(alertText(alertOf(signal))),
      file: meta.sessionFile,
      cwd: meta.cwd,
      at: event.at,
    };
  });
  // The hub marks unread right after its listeners hear the event, under the event's time.
  unread.subscribe((marks) => {
    if (!heard || marks[heard.tag] !== heard.at) return;
    waiting.set(heard.tag, { note: heard, dueAt: Date.now() + SETTLE_MS });
    heard = null;
    arm();
  });

  /** @param {any} subscription */
  const kept = (subscription) => state.get().subscriptions.some((s) => s.endpoint === subscription?.endpoint && s.p256dh === subscription?.p256dh && s.auth === subscription?.auth);

  return {
    key: async () => publicKeyOf(await vapid()),
    kept,
    /** @param {Subscription} subscription */
    subscribe(subscription) {
      if (kept(subscription)) return Promise.resolve();
      const { subscriptions } = state.get();
      return state.set({ ...state.get(), subscriptions: [...subscriptions.filter((s) => s.endpoint !== subscription.endpoint), subscription] });
    },
    /** Like a lost phone's passkeys. */
    forgetAll: () => state.set({ ...state.get(), subscriptions: [] }),
    unsubscribe,
    /** Drops what waits from before `at`. @param {string} id @param {number} at */
    readOnPhone(id, at) {
      if ((waiting.get(id)?.note.at ?? Infinity) <= at) waiting.delete(id);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadPush>>} PushStore */
