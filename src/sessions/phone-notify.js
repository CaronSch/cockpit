/** Notifications on the phone (daemon/push.js), as the phone page's bell (src/phone.js) turns them on and off. */
import { errorMessage } from '../ui/format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Subscription } from '../../daemon/push.js' */

const WORKER = '/app/sw.js';
const SCOPE = '/phone';

/** @typedef {{ file: string, cwd: string }} Tapped */

export const pushSupported = () => isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** @param {(name: string) => unknown} field @returns {Tapped | null} */
function tapped(field) {
  const [file, cwd] = ['file', 'cwd'].map(field);
  return typeof file === 'string' && file && typeof cwd === 'string' ? { file, cwd } : null;
}

export function tappedConversation() {
  const query = new URLSearchParams(location.search);
  if (!query.has('file')) return null;
  history.replaceState(history.state, '', location.pathname);
  return tapped((name) => query.get(name));
}

/** @param {ArrayBuffer | null} key */
const base64url = (key) => (key ? btoa(String.fromCharCode(...new Uint8Array(key))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') : null);

/** @param {PushSubscription} subscription @returns {Subscription} */
function handed(subscription) {
  const { endpoint = '', keys = {} } = subscription.toJSON();
  return { endpoint, p256dh: keys.p256dh ?? '', auth: keys.auth ?? '' };
}

async function register() {
  const registration = await navigator.serviceWorker.register(WORKER, { scope: SCOPE });
  const pending = registration.installing ?? registration.waiting;
  if (!registration.active && pending) {
    await new Promise((resolve) => pending.addEventListener('statechange', () => (pending.state === 'activated' || pending.state === 'redundant') && resolve(undefined)));
  }
  return registration;
}

/**
 * @param {{ daemon: DaemonClient, onOpen: (conversation: Tapped) => void, onChange: () => void }} options `onChange` hears that `on()` or `problem()` changed
 */
export function createPhoneNotify({ daemon, onOpen, onChange }) {
  let on = false;
  /** @type {string | null} */
  let problem = null;

  /** @param {ServiceWorkerRegistration} registration */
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
    /** @param {boolean} want */
    async set(want) {
      problem = null;
      try {
        if (want) {
          if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this app: allow them in its Android settings');
          await handOver(await register());
        } else {
          const subscription = await (await navigator.serviceWorker.getRegistration(SCOPE))?.pushManager.getSubscription();
          if (subscription) {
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
