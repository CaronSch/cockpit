/**
 * Phone setup: a popup over the workbench (a modal <dialog>, as Spotlight is) that takes a phone
 * in while Phone access is on, in two steps. First this Mac's CA certificate, sent over Taildrop
 * to one of the owner's devices (a button each, as Tailscale lists them, and New certificate for a
 * phone that no longer trusts it), with its SHA-256
 * fingerprint to check once installed. Then the sign-in QR code (an image, never markup), which
 * also makes the phone's passkey (daemon/phone-lock.js), its address and whose devices get in,
 * and Forget passkeys, for a lost phone (it unlinks Telegram's chats too). Turning Phone access on (settings.js `phoneAccess`, in
 * Config and Setup) opens it, and so does Set up a phone while it is on. Done, Esc or a click
 * outside closes it, and so does Phone access going off. What it shows is asked of the daemon
 * each time Phone access comes on (the Mac's address may change).
 */
import { button, el } from './dom.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { RemoteState } from '../../daemon/wire.js' */

/** How Phone access is doing: on, coming on, or why it is not. @param {RemoteState | null} remote */
export const remoteText = (remote) => (remote?.state === 'on' ? 'On' : remote?.state === 'error' ? (remote.error ?? 'Phone access failed') : 'Starting…');

/** The popup while it is open: asked again, it stays the one. @type {HTMLDialogElement | null} */
let shown = null;

/** Opens the phone setup, unless it is open already. @param {DaemonClient} daemon */
export function openPhoneSetup(daemon) {
  if (shown) return;
  const dialog = /** @type {HTMLDialogElement} */ (el('dialog', 'phone-setup'));
  dialog.setAttribute('aria-label', 'Set up your phone');
  const body = el('div', 'phone-setup-body');
  const head = el('div', 'phone-setup-head');
  head.append(el('h2', 'phone-setup-title', 'Set up your phone'), button('btn', 'Done', () => dialog.close()));
  const before = el(
    'p',
    'phone-setup-detail',
    'On the phone first: the Tailscale app, signed in as you, with Always-on VPN and Block connections without VPN turned on for it in Android’s VPN settings.',
  );
  const stateLine = el('p', 'phone-setup-state');
  const steps = el('div', 'phone-setup-steps');
  body.append(head, before, stateLine, steps);
  dialog.append(body);
  // The dialog itself is hit only outside its body: on the backdrop.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  /** Whether Phone access was seen on: the switch opens this before the daemon says so. */
  let seenOn = false;
  /** Whether the steps were asked for since Phone access last came on. */
  let asked = false;
  /** Which asking is current: an answer to an older one is stale. */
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
        // Asked again on the next change.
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
  // `show` may have closed it already: Phone access went off as it opened.
  if (shown === dialog) dialog.showModal();
}

/** The sign-in QR code (an SVG) as an image's source. @param {string} svg */
const qrSource = (svg) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/**
 * A button per device of the owner's that Tailscale lists (an offline one disabled), sending it
 * this Mac's CA certificate over Taildrop, then New certificate, which makes another CA (for a
 * phone that went past a certificate warning, or lost it) and shows its fingerprint in `print`;
 * and a line saying how that went.
 * @param {DaemonClient} daemon @param {HTMLElement} print
 */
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

/**
 * How many passkeys can unlock the phone's page, and Forget them, for a lost phone: it opens
 * nothing any more, and a phone kept gets a new one from the QR code, drawn afresh in `qr` (the
 * one shown signs nobody in once forgotten: it is hidden at once). Every Telegram chat linked to a
 * conversation is unlinked with them, as Telegram on the phone prompts agents without a passkey;
 * the text says so, with how many, when there are any.
 * @param {DaemonClient} daemon @param {number} count @param {HTMLImageElement} qr
 */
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
