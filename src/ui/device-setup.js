/** Add a device: a popup over the workbench that takes in a phone or a computer while its kind is let in, in two steps. */
import { button, el } from './dom.js';
import { dialogFrame } from './dialog.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { RemoteInfo, RemoteState, SignIn, TaildropDevice } from '../../daemon/wire.js' */
/** @import { DeviceKind } from '../../daemon/device-lock.js' */

/** @param {RemoteState | null} remote */
export const remoteText = (remote) => (remote?.state === 'on' ? 'On' : remote?.state === 'error' ? (remote.error ?? 'Remote access failed') : 'Starting…');

/** @type {Readonly<Record<DeviceKind, 'phones' | 'computers'>>} */
const SWITCH = { phone: 'phones', computer: 'computers' };

/** @type {HTMLDialogElement | null} */
let shown = null;

/** @param {DaemonClient} daemon */
export function openDeviceSetup(daemon) {
  if (shown) return;
  const { dialog, body } = dialogFrame('Add a device', { className: 'device-setup' });
  const stateLine = el('p', 'device-setup-state');
  const pick = el('div', 'device-setup-kinds');
  const steps = el('div', 'device-setup-steps');
  /** @type {Record<DeviceKind, HTMLButtonElement>} */
  const kinds = {
    phone: button('btn', 'A phone', () => choose('phone')),
    computer: button('btn', 'A computer', () => choose('computer')),
  };
  pick.append(kinds.phone, kinds.computer);
  const off = el('p', 'device-setup-detail');
  body.append(el('p', 'device-setup-detail', 'Which device? Both need Tailscale, signed in as you.'), pick, off, stateLine, steps);

  /** @type {DeviceKind | null} */
  let kind = null;
  let seenOn = false;
  let asked = false;
  let asking = 0;

  /** @param {DeviceKind} next */
  function choose(next) {
    kind = next;
    asked = false;
    show();
  }

  function show() {
    const all = daemon.settings();
    const on = Boolean(all?.phones || all?.computers);
    if (on) seenOn = true;
    else if (seenOn) return dialog.close();
    for (const k of /** @type {DeviceKind[]} */ (['phone', 'computer'])) {
      kinds[k].disabled = !all?.[SWITCH[k]];
      kinds[k].classList.toggle('btn-accent', kind === k);
    }
    if (kind && !all?.[SWITCH[kind]]) kind = null;
    const notLetIn = all?.phones ? (all.computers ? null : 'Computers') : 'Phones';
    off.textContent = notLetIn ? `${notLetIn} are off in Settings → Remote access.` : '';
    off.hidden = !notLetIn;
    const remote = daemon.remote();
    stateLine.textContent = remoteText(remote);
    stateLine.hidden = remote?.state === 'on';
    stateLine.classList.toggle('is-error', remote?.state === 'error');
    if (!kind || remote?.state !== 'on') {
      asked = false;
      asking++;
      steps.replaceChildren();
      return;
    }
    if (asked) return;
    asked = true;
    const mine = ++asking;
    const chosen = kind;
    daemon
      .remoteInfo()
      .then((info) => {
        const signIn = info[chosen];
        if (mine !== asking || info.state !== 'on' || info.url === null || info.login === null || info.fingerprint === null || signIn === null) return;
        steps.replaceChildren(...(chosen === 'phone' ? phoneSteps(daemon, info, signIn) : computerSteps(daemon, info, signIn)));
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

/** @param {SignIn} signIn @param {string} alt */
function qrImage(signIn, alt) {
  const qr = el('img', 'device-setup-qr');
  qr.src = qrSource(signIn.qr);
  qr.alt = alt;
  return qr;
}

const WARNING = 'A certificate warning when it opens means the device lacks this computer’s certificate: never go past it.';

/** @param {DaemonClient} daemon @param {RemoteInfo} info @param {SignIn} signIn */
function phoneSteps(daemon, info, signIn) {
  const print = el('p', 'device-setup-fingerprint', info.fingerprint ?? '');
  return [
    el(
      'p',
      'device-setup-detail',
      'On the phone first: the Tailscale app, signed in as you, with Always-on VPN and Block connections without VPN turned on for it in Android’s VPN settings.',
    ),
    el('h3', 'device-setup-step', '1. Once: this computer’s certificate'),
    el(
      'p',
      'device-setup-detail',
      'Send it to your phone over Tailscale. The first time, the phone’s Tailscale app asks for a folder to keep received files in: open it and pick or create one inside Downloads (Downloads itself is refused). The certificate waits until then.',
    ),
    sendCertificate(daemon, print),
    el(
      'p',
      'device-setup-detail',
      'Then search the phone’s Settings for “CA certificate” and install cockpit-ca.crt from that folder. Under Trusted credentials → User, its SHA-256 fingerprint must read:',
    ),
    print,
    el('h3', 'device-setup-step', '2. Sign in'),
    qrImage(signIn, 'QR code: scan it with your phone to sign in'),
    el('p', 'device-setup-url', `${info.url}/phone`),
    el(
      'p',
      'device-setup-detail',
      `Scan it with the phone’s camera and open it in Chrome, within ten minutes: it makes a passkey on the phone, whose fingerprint or face then unlocks Cockpit and confirms what you send. In Chrome’s menu, Add to home screen → Install makes it an app. Only ${info.login}’s devices get in.`,
    ),
    el('p', 'device-setup-detail device-setup-warning', WARNING),
  ];
}

/** @param {DaemonClient} daemon @param {RemoteInfo} info @param {SignIn} signIn */
function computerSteps(daemon, info, signIn) {
  const print = el('p', 'device-setup-fingerprint', info.fingerprint ?? '');
  const link = el('input', 'field device-setup-link');
  link.readOnly = true;
  link.value = signIn.link;
  link.setAttribute('aria-label', 'Sign-in link');
  link.addEventListener('focus', () => link.select());
  const copy = button('btn', 'Copy', async () => {
    try {
      await navigator.clipboard.writeText(signIn.link);
      copy.textContent = 'Copied';
    } catch {
      link.select();
      copy.textContent = 'Copy manually';
    }
  });
  const linkRow = el('div', 'device-setup-devices');
  linkRow.append(link, copy);
  return [
    el('p', 'device-setup-detail', `This computer’s whole workbench opens there, terminals included: add only a computer of yours that locks its screen. Only ${info.login}’s devices get in.`),
    el('h3', 'device-setup-step', '1. Once: this computer’s certificate'),
    el('p', 'device-setup-detail', 'Send it over Tailscale (it lands in Downloads), or copy cockpit-ca.crt across another way you trust.'),
    sendCertificate(daemon, print),
    el(
      'p',
      'device-setup-detail',
      'Install it as trusted for websites. On a Mac: open it, add it to the login keychain, then in Keychain Access open “Cockpit remote access” and set Trust → When using this certificate → Always Trust. On Windows: open it, Install Certificate → Current User → Trusted Root Certification Authorities. Its SHA-256 fingerprint must read:',
    ),
    print,
    el('h3', 'device-setup-step', '2. Sign in'),
    el('p', 'device-setup-detail', 'Open this link on that computer within ten minutes, in Chrome, Edge or Safari: it makes a passkey there, which Touch ID, Windows Hello or its screen lock then uses to unlock Cockpit and confirm what you send.'),
    linkRow,
    sendLink(daemon),
    qrImage(signIn, 'QR code of the sign-in link'),
    el('p', 'device-setup-detail device-setup-warning', WARNING),
  ];
}

/** @param {DaemonClient} daemon @param {(device: TaildropDevice, said: HTMLElement) => HTMLButtonElement} sender @param {HTMLElement} row @param {HTMLElement} said @param {Node | null} before */
function deviceButtons(daemon, sender, row, said, before) {
  daemon.tailnetDevices().then(
    (devices) => {
      if (devices.length === 0) said.textContent = 'Tailscale lists none of your devices to send it to: sign the device in to Tailscale as you.';
      for (const device of devices) {
        const send = sender(device, said);
        send.disabled = !device.online;
        if (!device.online) send.title = 'Offline in Tailscale: open the Tailscale app on it';
        row.insertBefore(send, before);
      }
    },
    (err) => (said.textContent = errorMessage(err)),
  );
}

/** @param {DaemonClient} daemon @param {HTMLElement} print */
function sendCertificate(daemon, print) {
  const root = el('div', 'device-setup-send');
  const row = el('div', 'device-setup-devices');
  const said = el('p', 'device-setup-detail');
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
        said.textContent = 'New certificate made: each device trusts this computer again once it installs it. Remove the old Cockpit certificate from each, then send this one and install it.';
      }, fail)
      .finally(() => (renew.disabled = false));
  });
  row.append(renew);
  deviceButtons(
    daemon,
    (device) => {
      const send = button('btn', `Send to ${device.name}`, () => {
        send.disabled = true;
        said.textContent = `Sending to ${device.name}… If it waits, open the Tailscale app on it.`;
        daemon
          .sendCertificate(device.address)
          .then(() => (said.textContent = `Sent to ${device.name}.`), fail)
          .finally(() => (send.disabled = false));
      });
      return send;
    },
    row,
    said,
    renew,
  );
  return root;
}

/** @param {DaemonClient} daemon */
function sendLink(daemon) {
  const root = el('div', 'device-setup-send');
  const row = el('div', 'device-setup-devices');
  const said = el('p', 'device-setup-detail', 'Or send it with Taildrop, as cockpit-sign-in.html, and open that file there:');
  root.append(said, row);
  deviceButtons(
    daemon,
    (device) => {
      const send = button('btn', `Send link to ${device.name}`, () => {
        send.disabled = true;
        said.textContent = `Sending to ${device.name}…`;
        daemon
          .sendSignIn(device.address)
          .then(
            () => (said.textContent = `Sent to ${device.name}: open cockpit-sign-in.html from its Downloads within ten minutes.`),
            (err) => (said.textContent = errorMessage(err)),
          )
          .finally(() => (send.disabled = false));
      });
      return send;
    },
    row,
    said,
    null,
  );
  return root;
}
