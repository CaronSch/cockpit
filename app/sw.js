/** The phone app's service worker. */
const worker = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
if (new URL(worker.registration.scope).pathname !== '/phone') void worker.registration.unregister();

/** What the daemon pushes: push.js `PhoneNote`. @typedef {{ tag: string, title: string, body: string, file: string | null, cwd: string, at: number }} PhoneNote */

worker.addEventListener('push', (event) => {
  /** @type {PhoneNote} */
  const note = event.data?.json();
  const options = /** @type {NotificationOptions} */ ({ body: note.body, tag: note.tag, renotify: true, icon: '/app/icon-192.png', data: note });
  event.waitUntil(worker.registration.showNotification(note.title, options));
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(open(/** @type {PhoneNote} */ (event.notification.data)));
});

/** @param {PhoneNote} note */
async function open(note) {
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
