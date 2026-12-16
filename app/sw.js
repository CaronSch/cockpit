/**
 * The phone app's service worker: shows the notifications the daemon pushes (daemon/push.js) and
 * opens a tapped one's conversation in the phone page (src/phone.js). The page registers it only
 * once its user turns notifications on (src/sessions/phone-notify.js), with the installed app's
 * scope, `/phone`. It handles no fetches, so it never stands between the page and the daemon.
 *
 * A tap shows the conversation in the phone page open already, brought to the front and told by
 * message (`{ open }`), else in a new one (`/phone?file=…&cwd=…`); it stays unread until its user
 * comes into it. Without a journal yet, a tap shows the list.
 *
 * Registered for any other scope (by an impostor that once held the daemon's address, for the
 * whole origin), it unregisters itself: the daemon lets it replace such a worker (server.js).
 */
const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
if (new URL(worker.registration.scope).pathname !== '/phone') void worker.registration.unregister();

/** What the daemon pushes: push.js `PhoneNote`. @typedef {{ tag: string, title: string, body: string, file: string | null, cwd: string, at: number }} PhoneNote */

worker.addEventListener('push', (event) => {
  /** @type {PhoneNote} */
  const note = event.data?.json();
  // `renotify`: a newer notification of the same conversation alerts again rather than replacing the old one silently.
  const options = /** @type {NotificationOptions} */ ({ body: note.body, tag: note.tag, renotify: true, icon: '/app/icon-192.png', data: note });
  event.waitUntil(worker.registration.showNotification(note.title, options));
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(open(/** @type {PhoneNote} */ (event.notification.data)));
});

/** Shows `note`'s conversation in the phone page. @param {PhoneNote} note */
async function open(note) {
  // Strings alike in a message and in an address: the page reads both one way (phone-notify.js `tapped`).
  const conversation = note.file ? { file: note.file, cwd: note.cwd } : null;
  const pages = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const page = pages.find((client) => new URL(client.url).pathname === '/phone');
  if (page) {
    await page.focus();
    if (conversation) page.postMessage({ open: conversation });
    return;
  }
  await worker.clients.openWindow(conversation ? `/phone?${new URLSearchParams(conversation)}` : '/phone');
}
