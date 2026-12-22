/** Add a device: a popup over the workbench that takes in a phone or a computer, in two steps; asking for one starts the Tailscale listener. */
import { button, el } from './dom.js';
import { dialogFrame } from './dialog.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { RemoteInfo, SignIn, TaildropDevice } from '../../daemon/wire.js' */
/** @import { DeviceKind } from '../../daemon/device-lock.js' */

/** Asks for a new ticket this long before the shown one runs out: the daemon replaces one with less left. */
const RENEW_BEFORE_MS = 2 * 60_000 - 5_000;

/** @type {HTMLDialogElement | null} */
let shown = null;

/** @param {DaemonClient} daemon */
export function openDeviceSetup(daemon) {
  if (shown) return;
  const { dialog, body } = dialogFrame('Add a device', { className: 'device-setup' });
  const failed = el('p', 'device-setup-state is-error');
  const pick = el('div', 'device-setup-kinds');
  const steps = el('div', 'device-setup-steps');
  /** @type {Record<DeviceKind, HTMLButtonElement>} */
  const kinds = {
    phone: button('btn', 'A phone', () => ask('phone')),
    computer: button('btn', 'A computer', () => ask('computer')),
  };
  pick.append(kinds.phone, kinds.computer);
  body.append(el('p', 'device-setup-detail', 'Which device? Both need Tailscale, signed in as you.'), pick, failed, steps);
  failed.hidden = true;

  let asking = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let renew;

  /** Issues the kind's ticket, which starts the Tailscale listener if nothing kept it up; asked again before it runs out. @param {DeviceKind} kind */
  function ask(kind) {
    clearTimeout(renew);
    for (const k of /** @type {DeviceKind[]} */ (['phone', 'computer'])) kinds[k].classList.toggle('btn-accent', kind === k);
    const mine = ++asking;
    /** @param {string} why */
    const fail = (why) => {
      failed.textContent = why;
      failed.hidden = false;
      steps.replaceChildren();
    };
    daemon.enrol(kind).then((enrolment) => {
      if (mine !== asking) return;
      const { signIn } = enrolment;
      if (!signIn) return fail(enrolment.error ?? 'Remote access did not start');
      failed.hidden = true;
      renew = setTimeout(() => ask(kind), Math.max(0, Date.parse(signIn.until) - Date.now() - RENEW_BEFORE_MS));
      steps.replaceChildren(...(kind === 'phone' ? phoneSteps(daemon, enrolment, signIn) : computerSteps(daemon, enrolment, signIn)));
    }, (err) => mine === asking && fail(errorMessage(err)));
  }

  dialog.addEventListener('close', () => {
    clearTimeout(renew);
    dialog.remove();
    shown = null;
  });
  document.body.append(dialog);
  shown = dialog;
  dialog.showModal();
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
      'On the phone first: the Tailscale app, signed in as you and always on: on Android, Always-on VPN and Block connections without VPN for it in the VPN settings; on an iPhone, VPN On Demand in the Tailscale app.',
    ),
    el('h3', 'device-setup-step', '1. Once: this computer’s certificate'),
    el(
      'p',
      'device-setup-detail',
      'Send it to your phone over Tailscale. On an iPhone it lands in the Files app, under Tailscale. On Android, the Tailscale app first asks for a folder to keep received files in: pick or create one inside Downloads (Downloads itself is refused); the certificate waits until then.',
    ),
    sendCertificate(daemon, print),
    el(
      'p',
      'device-setup-detail',
      'Then install cockpit-ca.crt. iPhone: open it in Files, install it in Settings → General → VPN & Device Management, then turn it on in Settings → General → About → Certificate Trust Settings. Android: search Settings for “CA certificate” and pick it from that folder. Its SHA-256 fingerprint must read:',
    ),
    print,
    el('h3', 'device-setup-step', '2. Sign in'),
    qrImage(signIn, 'QR code: scan it with your phone to sign in'),
    el('p', 'device-setup-url', `${info.url}/phone`),
    el(
      'p',
      'device-setup-detail',
      `Scan it with the phone’s camera and open it in Safari (iPhone) or Chrome (Android), within ten minutes: it makes a passkey on the phone, whose fingerprint or face then unlocks Cockpit and confirms what you send. Share → Add to Home Screen (Safari) or Add to home screen → Install (Chrome) makes it an app. Only ${info.login}’s devices get in.`,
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
