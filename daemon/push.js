/**
 * Phone notifications: once the phone app (phone.html) turns them on, the daemon tells the owner's
 * phone when an agent is done or asks something (omp/activity.js), as the desktop's notifications
 * do (src/sessions/notify.js), while the owner is away from the Mac.
 *
 * A Chrome app in the background holds no stream: only its push service wakes it (Google's, on
 * Android). So the phone subscribes there and hands the daemon its subscription (an address at the
 * push service, a key and a secret), and the daemon posts each notification to that address,
 * encrypted end to end for the phone (RFC 8291: the push service sees when and how much, never
 * what) and signed with a VAPID key of the daemon's own (RFC 8292), the one the phone subscribed
 * with. The phone's service worker (app/sw.js) shows it. A subscription the push service says is
 * gone (404, 410) is dropped.
 *
 * A notification is for an event the daemon marked the conversation unread for (not a turn of
 * quiet scheduled runs alone). It waits a few seconds, as a window its user is reading reads the
 * conversation at once, and goes if the conversation is still unread, Phone access is on, and the
 * Mac has had no keyboard or mouse input for five minutes (IOKit's HIDIdleTime; a machine whose
 * idle time cannot be read counts as away). A read on the Mac with no input there since the event
 * does not count: an agent window left in front reads what lands under it after its owner has
 * gone, so the notification goes and marks the conversation unread again. A read on the phone
 * drops what waits from before it (`readOnPhone`). While its owner is at the Mac,
 * the newest one of each conversation waits until they have been away five minutes, and goes then
 * if they still have not read it. Waiting ones end with the daemon.
 *
 * `<file>` (state-file.js), owner-only: `{ version: 1, vapid: JsonWebKey | null, subscriptions:
 * Subscription[] }`. The VAPID key, a P-256 private key, is made the first time a phone asks for it.
 */
import { homedir } from 'node:os';
import { loadStateFile } from './state-file.js';
import { daemonNow } from './clock.js';
import { alertOf, alertText, awaitsUser } from '../src/omp/activity.js';
import { tildeHome } from '../src/ui/format.js';
/** @import { Hub } from './hub.js' */
/** @import { UnreadStore } from './unread.js' */
/** @import { SettingsStore } from './settings.js' */

const VERSION = 1;
/** How long a notification waits after its event, so a window being read reads it first. */
const SETTLE_MS = 5_000;
/** How long the Mac must have had no input for its owner to count as away. */
const AWAY_MS = 5 * 60_000;
/** How long the push service keeps a notification for a phone it cannot reach. */
const TTL_S = 12 * 3600;
/** RFC 8292's `sub` claim: who runs the sender, for the push service to contact. */
const SUBJECT = 'https://github.com/CaronSch/cockpit';
/** The record size in the message's header: more than any one notification here, so it is one record (RFC 8291 §4). */
const RECORD_SIZE = 4096;
/** The most characters of a notification's title or text sent: the push service takes 4096 bytes in all. */
const MAX_TEXT = 500;

/** A phone's subscription at its push service: PushSubscription's endpoint and keys (base64url). @typedef {{ endpoint: string, p256dh: string, auth: string }} Subscription */
/**
 * What the phone's service worker shows: the conversation's name and what happened, under its omp
 * id (`tag`: one notification per conversation); the journal and directory a tap opens, and the
 * event's daemon time (`at`), up to which a tap reads the conversation.
 * @typedef {{ tag: string, title: string, body: string, file: string | null, cwd: string, at: number }} PhoneNote
 */
/** @typedef {{ vapid: JsonWebKey | null, subscriptions: Subscription[] }} PushState */

const utf8 = new TextEncoder();
/** @param {Uint8Array | ArrayBuffer} bytes */
const base64url = (bytes) => Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toString('base64url');
/** @param {string} text */
const fromBase64url = (text) => new Uint8Array(Buffer.from(text, 'base64url'));
/** Whether `text` is `bytes` bytes in base64url. @param {unknown} text @param {number} bytes */
const isBase64url = (text, bytes) => typeof text === 'string' && /^[\w-]+$/.test(text) && Buffer.from(text, 'base64url').length === bytes;
/** @param {Uint8Array[]} parts */
const concat = (...parts) => new Uint8Array(Buffer.concat(parts));

/**
 * Whether `value` is a subscription a phone may hand the daemon: an HTTPS address at its push
 * service, its P-256 public key (65 bytes, uncompressed) and its 16-byte secret.
 * @param {any} value parsed untrusted JSON @returns {value is Subscription}
 */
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

/** HKDF-SHA-256 (extract, then expand to `bytes`). @param {Uint8Array<ArrayBuffer>} salt @param {Uint8Array<ArrayBuffer>} ikm @param {Uint8Array<ArrayBuffer>} info @param {number} bytes */
async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/**
 * `plaintext` encrypted for one subscription, as the body of a push message (RFC 8291: aes128gcm,
 * one record, its header carrying the salt and the sender's one-off ECDH public key).
 * @param {Uint8Array<ArrayBuffer>} plaintext @param {Pick<Subscription, 'p256dh' | 'auth'>} subscription
 * @param {{ salt?: Uint8Array<ArrayBuffer>, senderKeys?: CryptoKeyPair }} [fixed] the salt and key pair to use
 *   in place of new random ones: only RFC 8291's worked example fixes them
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
  // The plaintext, then the padding delimiter of the last (and only) record.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cek, concat(plaintext, Uint8Array.of(2))));
  const header = new Uint8Array(21);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = senderPublic.length;
  return concat(header, senderPublic, sealed);
}

/** The VAPID public key (uncompressed P-256 point, base64url), as PushManager.subscribe takes it. @param {JsonWebKey} vapid */
const publicKeyOf = (vapid) => base64url(concat(Uint8Array.of(4), fromBase64url(vapid.x ?? ''), fromBase64url(vapid.y ?? '')));

/**
 * The `Authorization` a push service takes for `endpoint` (RFC 8292): a JWT for its origin, valid
 * 12 hours, signed with the VAPID key, and that key's public half.
 * @param {string} endpoint @param {JsonWebKey} vapid
 */
async function vapidAuthorization(endpoint, vapid) {
  const part = (/** @type {object} */ value) => base64url(utf8.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SUBJECT })}`;
  const key = await crypto.subtle.importKey('jwk', vapid, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8.encode(unsigned));
  return `vapid t=${unsigned}.${base64url(signature)}, k=${publicKeyOf(vapid)}`;
}

/** A new VAPID key: the private JWK, without what WebCrypto adds about its use. */
async function newVapidKey() {
  const pair = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']));
  const { kty, crv, d, x, y } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { kty, crv, d, x, y };
}

/** How long the Mac has had no keyboard or mouse input, in milliseconds, or null where that cannot be read. */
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
 * Loads the phone subscriptions kept in `file` and sends them notifications from now on.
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

  /** The VAPID key, made the first time it is needed. */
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

  /** Sends `note` to every phone subscribed. @param {PhoneNote} note */
  async function send(note) {
    const { vapid: key, subscriptions } = state.get();
    if (!key) return;
    const payload = utf8.encode(JSON.stringify(note));
    // A notification the push service still holds for a phone it cannot reach gives way to a newer one of the same conversation.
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

  /** The notification of the event the hub's listeners just heard, until the hub marks it unread, at once, or not (a quiet run). @type {PhoneNote | null} */
  let heard = null;
  /** Notifications waiting to go, the newest per conversation (omp id), each with when it may go. @type {Map<string, { note: PhoneNote, dueAt: number }>} */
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

  /** Sends what is due, if its owner is away and has not read it; what is due while they are at the Mac waits until they would be away. */
  async function flush() {
    const due = [...waiting].filter(([, w]) => w.dueAt <= Date.now());
    const sending = settings.all().remote && state.get().subscriptions.length > 0;
    const idle = sending && due.length > 0 ? await macIdleMs() : null;
    const awayIn = idle === null ? 0 : Math.max(0, AWAY_MS - idle);
    const marks = unread.all();
    for (const [id, w] of due) {
      if (waiting.get(id) !== w) continue; // a newer one came while the idle time was read
      // Read on the Mac only if someone was at it since the event (see the module comment).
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
      // Read by a window nobody was at: unread again, so the phone lists it and keeps its notification.
      const at = daemonNow();
      void unread.awaited(id, at);
      void send({ ...w.note, at });
    }
    arm();
  }

  hub.subscribe((event) => {
    if (event.kind !== 'frame' || !awaitsUser(event) || state.get().subscriptions.length === 0) return;
    const meta = hub.get(event.session)?.meta();
    if (!meta?.ompId) return;
    heard = {
      tag: meta.ompId,
      title: clip(hub.activity()[event.session]?.name ?? tildeHome(meta.cwd, home)),
      body: clip(alertText(alertOf(event.frame))),
      file: meta.sessionFile,
      cwd: meta.cwd,
      at: event.at,
    };
  });
  // The hub marks the conversation right after its listeners hear the event, under the event's time.
  unread.subscribe((marks) => {
    if (!heard || marks[heard.tag] !== heard.at) return;
    waiting.set(heard.tag, { note: heard, dueAt: Date.now() + SETTLE_MS });
    heard = null;
    arm();
  });

  /** Whether `subscription` (untrusted) is kept already, its keys too. @param {any} subscription */
  const kept = (subscription) => state.get().subscriptions.some((s) => s.endpoint === subscription?.endpoint && s.p256dh === subscription?.p256dh && s.auth === subscription?.auth);

  return {
    /** The VAPID public key phones subscribe with (base64url). */
    key: async () => publicKeyOf(await vapid()),
    kept,
    /** Keeps a phone's subscription, in place of any other at its address. @param {Subscription} subscription */
    subscribe(subscription) {
      if (kept(subscription)) return Promise.resolve();
      const { subscriptions } = state.get();
      return state.set({ ...state.get(), subscriptions: [...subscriptions.filter((s) => s.endpoint !== subscription.endpoint), subscription] });
    },
    /** Forgets every phone's subscription, as a lost phone's passkeys are. */
    forgetAll: () => state.set({ ...state.get(), subscriptions: [] }),
    /** Forgets the subscription at `endpoint`. */
    unsubscribe,
    /** The phone read conversation `id` (omp id) as it was at `at` (daemon time): nothing older waits to tell it. @param {string} id @param {number} at */
    readOnPhone(id, at) {
      if ((waiting.get(id)?.note.at ?? Infinity) <= at) waiting.delete(id);
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadPush>>} PushStore */
