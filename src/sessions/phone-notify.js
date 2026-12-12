/**
 * Notifications on the phone (daemon/push.js), as the phone page's bell (src/phone.js) turns them
 * on and off. On asks the browser's permission, registers the phone app's service worker
 * (app/sw.js), subscribes it at the browser's push service with the daemon's key and hands the
 * subscription to the daemon; off undoes both. They are on in this browser while it holds a
 * subscription.
 *
 * A page that opens with them on hands its subscription to the daemon again (one whose state was
 * reset takes it anew; under a new daemon key it subscribes anew) and has the service worker look
 * for an update. Once the daemon has said what is unread, and whenever that changes, it closes the
 * notifications of conversations read since, wherever they were read. A tapped notification's
 * conversation reaches the page through `onOpen` when it is open already (the service worker's
 * message), or from its address when the tap opened it (`tappedConversation`), with the event's
 * time, up to which the page reads it.
 */
import { errorMessage } from '../ui/format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Subscription } from '../../daemon/push.js' */

const WORKER = '/app/sw.js';
/**
 * The service worker's scope: the installed app's own (app/phone.webmanifest), so Android shows its
 * notifications as the app's rather than Chrome's. It handles no fetches, so it never stands
 * between the page and the daemon.
 */
const SCOPE = '/phone';

/** A conversation a tapped notification opens: its journal, directory and omp id, and its event's daemon time. @typedef {{ file: string, cwd: string, id: string, at: number }} Tapped */

/** Whether this browser can be sent notifications: over HTTPS (or loopback), with service workers and the Push API. */
export const pushSupported = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/**
 * The conversation a tapped notification names, from the strings the service worker gave
 * (app/sw.js); null if it named none.
 * @param {(name: string) => unknown} field @returns {Tapped | null}
 */
function tapped(field) {
  const [file, cwd, id, at] = ['file', 'cwd', 'id', 'at'].map(field);
  return typeof file === 'string' && file && typeof cwd === 'string' && typeof id === 'string' && typeof at === 'string' && /^\d+$/.test(at) ? { file, cwd, id, at: Number(at) } : null;
}

/** The conversation a tapped notification opened this page on (`?file=…`), taken out of its address; null if none. */
export function tappedConversation() {
  const query = new URLSearchParams(location.search);
  if (!query.has('file')) return null;
  history.replaceState(history.state, '', location.pathname);
  return tapped((name) => query.get(name));
}

/** `key` in base64url, as the daemon gives its key. @param {ArrayBuffer | null} key */
const base64url = (key) => (key ? btoa(String.fromCharCode(...new Uint8Array(key))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') : null);

/** `subscription` as the daemon takes it. @param {PushSubscription} subscription @returns {Subscription} */
function handed(subscription) {
  const { endpoint = '', keys = {} } = subscription.toJSON();
  return { endpoint, p256dh: keys.p256dh ?? '', auth: keys.auth ?? '' };
}

/** The service worker's registration, once its worker is active: subscribing needs one. */
async function register() {
  const registration = await navigator.serviceWorker.register(WORKER, { scope: SCOPE });
  const pending = registration.installing ?? registration.waiting;
  if (!registration.active && pending) {
    await new Promise((resolve) => pending.addEventListener('statechange', () => (pending.state === 'activated' || pending.state === 'redundant') && resolve(undefined)));
  }
  return registration;
}

/**
 * @param {{ daemon: DaemonClient, onOpen: (conversation: Tapped) => void, onChange: () => void }} options
 *   `onChange` hears that `on()` or `problem()` changed
 */
export function createPhoneNotify({ daemon, onOpen, onChange }) {
  let on = false;
  /** Why they could not be turned on or off, the last time. @type {string | null} */
  let problem = null;

  /** Subscribes `registration` with the daemon's key, if it is not yet, and hands the subscription to the daemon. @param {ServiceWorkerRegistration} registration */
  async function handOver(registration) {
    const key = await daemon.pushKey();
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && base64url(subscription.options.applicationServerKey) !== key) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await daemon.subscribePush(handed(subscription));
  }

  /** Closes the notifications of conversations read since they were shown. */
  async function closeRead() {
    const registration = await navigator.serviceWorker.getRegistration(SCOPE);
    for (const note of (await registration?.getNotifications()) ?? []) if (daemon.unreadSince(note.tag) === null) note.close();
  }

  navigator.serviceWorker.addEventListener('message', (event) => {
    const conversation = tapped((name) => event.data?.open?.[name]);
    if (conversation) onOpen(conversation);
  });
  daemon.onUnread(() => void closeRead());

  void (async () => {
    if (Notification.permission !== 'granted') return;
    const registration = await navigator.serviceWorker.getRegistration(SCOPE);
    if (!registration || !(await registration.pushManager.getSubscription())) return;
    on = true;
    onChange();
    await registration.update();
    await handOver(registration);
  })().catch((err) => console.warn('[phone] could not hand the push subscription to the daemon:', err));

  return {
    on: () => on,
    problem: () => problem,
    /** Turns them on (asking the browser's permission: only from a tap) or off. @param {boolean} want */
    async set(want) {
      problem = null;
      try {
        if (want) {
          if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this app: allow them in its Android settings');
          await handOver(await register());
        } else {
          const subscription = await (await navigator.serviceWorker.getRegistration(SCOPE))?.pushManager.getSubscription();
          if (subscription) {
            // Its push service refuses it once unsubscribed, which has the daemon drop it anyway.
            daemon.unsubscribePush(subscription.endpoint).catch(() => {});
            await subscription.unsubscribe();
          }
        }
        on = want;
      } catch (err) {
        problem = `Notifications: ${errorMessage(err)}`;
      }
      onChange();
    },
  };
}
