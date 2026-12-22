/** Bootstrap: starts the app and shows a visible error if it cannot. */
import { createApp } from './app.js';
import { useDaemon } from './daemon/client.js';
import { onOwnScreen, unlockDevice } from './device-lock.js';
import { startScheme } from './ui/scheme.js';
import { startZoom } from './ui/zoom.js';

startScheme();
startZoom();
try {
  // Over the tailnet the workbench is a computer's page: nothing reaches the daemon before its passkey unlocks it.
  if (!onOwnScreen()) {
    const app = /** @type {HTMLElement} */ (document.querySelector('.app'));
    const view = document.createElement('main');
    app.hidden = true;
    document.body.prepend(view);
    useDaemon(await unlockDevice(view, 'computer'));
    view.remove();
    app.hidden = false;
  }
  await createApp(document);
} catch (err) {
  console.error('[cockpit] failed to start', err);
  const message = document.createElement('p');
  message.className = 'boot-error';
  message.setAttribute('role', 'alert');
  message.textContent = 'Cockpit failed to start. See the browser console for details.';
  document.body.prepend(message);
}
