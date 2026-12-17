/**
 * Phone setup: a popup over the workbench that takes a phone in while Phone access is on, in two steps.
 * First this Mac's CA certificate, sent over Taildrop, with its SHA-256 fingerprint to check; then the
 * sign-in QR code (an image, never markup), which also makes the phone's passkey (daemon/phone-lock.js),
 * and Forget passkeys for a lost phone (it unlinks Telegram's chats too). It closes when Phone access goes off.
 */
import { button, el } from './dom.js';
import { dialogFrame } from './dialog.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { RemoteState } from '../../daemon/wire.js' */

/** @param {RemoteState | null} remote */
export const remoteText = (remote) => (remote?.state === 'on' ? 'On' : remote?.state === 'error' ? (remote.error ?? 'Phone access failed') : 'Starting…');

/** @type {HTMLDialogElement | null} */
let shown = null;

/** @param {DaemonClient} daemon */
export function openPhoneSetup(daemon) {
  if (shown) return;
  const { dialog, body } = dialogFrame('Set up your phone', { className: 'phone-setup' });
  const before = el(
    'p',
    'phone-setup-detail',
    'On the phone first: the Tailscale app, signed in as you, with Always-on VPN and Block connections without VPN turned on for it in Android’s VPN settings.',
  );
  const stateLine = el('p', 'phone-setup-state');
  const steps = el('div', 'phone-setup-steps');
  body.append(before, stateLine, steps);

  let seenOn = false;
  let asked = false;
  let asking = 0;
  function show() {
    const on = daemon.settings()?.remote ?? false;
    if (on) seenOn = true;
    else if (seenOn) return dialog.close();
    const remote = daemon.remote();
    stateLine.textContent = remoteText(remote);
    stateLine.hidden = remote?.state === 'on';
    stateLine.classList.toggle('is-error', remote?.state === 'error');
    if (!on || remote?.state !== 'on') {
      asked = false;
      asking++;
      steps.replaceChildren();
      return;
    }
    if (asked) return;
    asked = true;
    const mine = ++asking;
    daemon
      .remoteInfo()
      .then((info) => {
        if (mine !== asking || info.state !== 'on' || info.qr === null || info.url === null || info.login === null || info.fingerprint === null) return;
        const qr = el('img', 'phone-setup-qr');
        qr.src = qrSource(info.qr);
        qr.alt = 'QR code: scan it with your phone to sign in';
        const print = el('p', 'phone-setup-fingerprint', info.fingerprint);
        steps.replaceChildren(
          el('h3', 'phone-setup-step', '1. Once: this Mac’s certificate'),
          el(
            'p',
            'phone-setup-detail',
            'Send it to your phone over Tailscale. The first time, the phone’s Tailscale app asks for a folder to keep received files in: open it and pick or create one inside Downloads (Downloads itself is refused). The certificate waits until then.',
          ),
          sendCertificate(daemon, print),
          el(
            'p',
            'phone-setup-detail',
            'Then search the phone’s Settings for “CA certificate” and install cockpit-phone.crt from that folder. Under Trusted credentials → User, its SHA-256 fingerprint must read:',
          ),
          print,
          el('h3', 'phone-setup-step', '2. Sign in'),
          qr,
          el('p', 'phone-setup-url', info.url),
          el(
            'p',
            'phone-setup-detail',
            `Scan it with the phone’s camera and open it in Chrome, within ten minutes: it makes a passkey on the phone, whose fingerprint or face then unlocks Cockpit and confirms what you send. In Chrome’s menu, Add to home screen → Install makes it an app. Only ${info.login}’s devices get in.`,
          ),
          el('p', 'phone-setup-detail phone-setup-warning', 'A certificate warning when it opens means the phone lacks this Mac’s certificate: never go past it.'),
          forgetPasskeys(daemon, info.passkeys, qr),
        );
      })
      .catch(() => {
        if (mine === asking) asked = false;
      });
  }

  const offSettings = daemon.onSettings(show);
  const offRemote = daemon.onRemote(show);
  dialog.addEventListener('close', () => {
    offSettings();
    offRemote();
    dialog.remove();
    shown = null;
  });
  document.body.append(dialog);
  shown = dialog;
  show();
  if (shown === dialog) dialog.showModal();
}

/** @param {string} svg */
const qrSource = (svg) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** @param {DaemonClient} daemon @param {HTMLElement} print */
function sendCertificate(daemon, print) {
  const root = el('div', 'phone-setup-send');
  const row = el('div', 'phone-setup-devices');
  const said = el('p', 'phone-setup-detail');
  root.append(row, said);
  /** @param {unknown} err */
  const fail = (err) => (said.textContent = errorMessage(err));
  const renew = button('btn', 'New certificate', () => {
    renew.disabled = true;
    said.textContent = 'Making a new certificate…';
    daemon
      .renewCertificate()
      .then(() => daemon.remoteInfo())
      .then((info) => {
        if (info.fingerprint) print.textContent = info.fingerprint;
        said.textContent = 'New certificate made: the phone trusts this Mac again once it installs it. Remove the old Cockpit certificate from the phone, then send this one and install it.';
      }, fail)
      .finally(() => (renew.disabled = false));
  });
  row.append(renew);
  daemon.phoneDevices().then((devices) => {
    if (devices.length === 0) said.textContent = 'Tailscale lists none of your devices to send it to: sign the phone in to Tailscale as you.';
    for (const device of devices) {
      const send = button('btn', `Send to ${device.name}`, () => {
        send.disabled = true;
        said.textContent = `Sending to ${device.name}… If it waits, open the Tailscale app on the phone.`;
        daemon
          .sendCertificate(device.address)
          .then(() => (said.textContent = `Sent to ${device.name}.`), fail)
          .finally(() => (send.disabled = false));
      });
      send.disabled = !device.online;
      if (!device.online) send.title = 'Offline in Tailscale: open the Tailscale app on it';
      renew.before(send);
    }
  }, fail);
  return root;
}

/** @param {DaemonClient} daemon @param {number} count @param {HTMLImageElement} qr */
function forgetPasskeys(daemon, count, qr) {
  const root = el('div', 'phone-setup-passkeys');
  const chats = daemon.telegram()?.links.length ?? 0;
  const unlinked = chats === 0 ? '' : chats === 1 ? ', and Cockpit’s linked Telegram chat is unlinked (relink it from its agent)' : `, and Cockpit’s ${chats} linked Telegram chats are unlinked (relink each from its agent)`;
  const line = el('p', 'phone-setup-detail', count === 0 ? 'No phone has a passkey yet.' : `${count === 1 ? 'One passkey' : `${count} passkeys`} can unlock Cockpit. A phone lost? Forget them: it opens nothing any more, gets no notifications${unlinked}.`);
  root.append(line);
  if (count > 0) {
    const forget = button('btn', 'Forget passkeys', () => {
      forget.disabled = true;
      daemon.forgetPasskeys().then(
        async () => {
          forget.remove();
          line.textContent = `${chats === 0 ? 'Forgotten' : `Forgotten, and Telegram ${chats === 1 ? 'chat' : 'chats'} unlinked`}: no phone opens Cockpit until one scans the QR code again.`;
          // The code shown signs nobody in once its passkeys are forgotten.
          qr.hidden = true;
          try {
            const info = await daemon.remoteInfo();
            if (info.qr === null) throw new Error('Phone access is not on');
            qr.src = qrSource(info.qr);
            qr.hidden = false;
          } catch {
            qr.replaceWith(el('p', 'phone-setup-detail', 'Reopen Set up a phone for a new QR code.'));
          }
        },
        (err) => {
          forget.disabled = false;
          line.textContent = `Not forgotten: ${errorMessage(err)}`;
        },
      );
    });
    root.append(forget);
  }
  return root;
}
