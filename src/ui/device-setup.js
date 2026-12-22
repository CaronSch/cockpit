/** Add a device: pick one of the owner's Tailscale devices, then the steps for it alone; picking it starts the Tailscale listener. */
import { button, el } from './dom.js';
import { dialogFrame } from './dialog.js';
import { errorMessage } from './format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Enrolment, SignIn, TailnetDevice } from '../../daemon/wire.js' */
/** @import { DeviceKind } from '../../daemon/device-lock.js' */

/** @typedef {'ios' | 'android' | 'macos' | 'windows' | 'other'} Platform */

/** @param {string} os Tailscale's name for it @returns {Platform} */
function platformOf(os) {
  const name = os.toLowerCase();
  return name === 'ios' || name === 'android' || name === 'macos' || name === 'windows' ? name : 'other';
}

/** @type {Readonly<Record<DeviceKind, string>>} */
const GRANTS = { phone: 'Phone view', computer: 'Full workbench, terminals included' };

const WARNING = 'A certificate warning when it opens means the device lacks this computer’s certificate: never go past it.';

/** @type {Readonly<Record<Platform, string>>} */
const LANDS = {
  ios: 'Send it over Tailscale: it lands in the Files app, under Tailscale.',
  android:
    'Send it over Tailscale. The Tailscale app first asks for a folder to keep received files in: pick or create one inside Downloads (Downloads itself is refused); the certificate waits until then.',
  macos: 'Send it over Tailscale (it lands in Downloads), or copy cockpit-ca.crt across another way you trust.',
  windows: 'Send it over Tailscale (it lands in Downloads), or copy cockpit-ca.crt across another way you trust.',
  other: 'Send it over Tailscale, or copy cockpit-ca.crt across another way you trust.',
};

/** @type {Readonly<Record<Platform, string>>} */
const INSTALL = {
  ios: 'Then install cockpit-ca.crt: open it in Files, install it in Settings → General → VPN & Device Management, then turn it on in Settings → General → About → Certificate Trust Settings.',
  android: 'Then install cockpit-ca.crt: search Settings for “CA certificate” and pick it from that folder.',
  macos: 'Install it as trusted for websites: open it, add it to the login keychain, then in Keychain Access open “Cockpit remote access” and set Trust → When using this certificate → Always Trust.',
  windows: 'Install it as trusted for websites: open it, Install Certificate → Current User → Trusted Root Certification Authorities.',
  other: 'Install it as trusted for websites.',
};

/** @type {Readonly<Partial<Record<Platform, string>>>} */
const ALWAYS_ON = {
  ios: 'On the phone first: the Tailscale app, signed in as you and always on: VPN On Demand in the Tailscale app.',
  android: 'On the phone first: the Tailscale app, signed in as you and always on: Always-on VPN and Block connections without VPN for it in the VPN settings.',
};

/** @type {Readonly<Partial<Record<Platform, string>>>} */
const PHONE_APP = {
  ios: 'open it in Safari, within ten minutes: it makes a passkey on the phone, whose fingerprint or face then unlocks Cockpit and confirms what you send. Only once the passkey is made, Share → Add to Home Screen makes it an app.',
  android: 'open it in Chrome, within ten minutes: it makes a passkey on the phone, whose fingerprint or face then unlocks Cockpit and confirms what you send. Only once the passkey is made, Add to home screen → Install makes it an app.',
};

/** @type {Readonly<Partial<Record<Platform, string>>>} */
const COMPUTER_APP = {
  macos: 'in Safari or Chrome: it makes a passkey there, which Touch ID then uses to unlock Cockpit and confirm what you send.',
  windows: 'in Edge or Chrome: it makes a passkey there, which Windows Hello then uses to unlock Cockpit and confirm what you send.',
};

/** @type {HTMLDialogElement | null} */
let shown = null;

/** @param {DaemonClient} daemon */
export function openDeviceSetup(daemon) {
  if (shown) return;
  const { dialog, body } = dialogFrame('Add a device', { className: 'device-setup' });
  const list = el('div', 'device-setup-devices');
  const failed = el('p', 'device-setup-state is-error');
  const steps = el('div', 'device-setup-steps');
  failed.hidden = true;
  body.append(el('p', 'device-setup-detail', 'Which of your Tailscale devices?'), list, failed, steps);

  let asking = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let renew;
  /** @type {Map<string, HTMLButtonElement>} */
  const picks = new Map();

  /** @param {string} why */
  function fail(why) {
    failed.textContent = why;
    failed.hidden = false;
    steps.replaceChildren();
  }

  /** Issues a ticket for this device and kind, which starts the listener; a new one once the shown one runs out. @param {TailnetDevice} device @param {DeviceKind} kind */
  function pick(device, kind) {
    clearTimeout(renew);
    for (const [address, node] of picks) node.classList.toggle('btn-accent', address === device.address);
    const mine = ++asking;
    daemon.enrol(kind, device.address).then(
      (enrolment) => {
        if (mine !== asking) return;
        const { signIn } = enrolment;
        if (!signIn) return fail(enrolment.error ?? 'Remote access did not start');
        failed.hidden = true;
        renew = setTimeout(() => pick(device, kind), Math.max(0, Date.parse(signIn.until) - Date.now()));
        const choice = el('div', 'device-setup-devices');
        for (const k of /** @type {DeviceKind[]} */ (['phone', 'computer'])) {
          const option = button(k === kind ? 'btn btn-accent' : 'btn', GRANTS[k], () => k !== kind && pick(device, k));
          choice.append(option);
        }
        steps.replaceChildren(choice, ...deviceSteps(daemon, device, kind, enrolment, signIn));
      },
      (err) => mine === asking && fail(errorMessage(err)),
    );
  }

  Promise.all([daemon.tailnetDevices(), daemon.remoteInfo()]).then(([devices, info]) => {
    if (devices.length === 0) return fail('Tailscale lists no other device of yours: sign one in to Tailscale as you.');
    const added = new Set(info.list.map((d) => d.name));
    for (const device of devices) {
      const platform = platformOf(device.os);
      const text = [device.name, device.os || 'unknown system', device.online ? 'online' : 'offline', ...(added.has(device.name) ? ['added'] : [])].join(' · ');
      const node = button('btn', text, () => pick(device, platform === 'ios' || platform === 'android' ? 'phone' : 'computer'));
      picks.set(device.address, node);
      list.append(node);
    }
  }, (err) => fail(errorMessage(err)));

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

/** @param {DaemonClient} daemon @param {TailnetDevice} device @param {DeviceKind} kind @param {Enrolment} info @param {SignIn} signIn */
function deviceSteps(daemon, device, kind, info, signIn) {
  const platform = platformOf(device.os);
  const print = el('p', 'device-setup-fingerprint', info.fingerprint ?? '');
  const intro =
    kind === 'computer'
      ? `This computer’s whole workbench opens there, terminals included: add only a computer of yours that locks its screen, with Tailscale signed in as ${info.login}.`
      : ALWAYS_ON[platform];
  return [
    ...(intro ? [el('p', 'device-setup-detail', intro)] : []),
    el('h3', 'device-setup-step', '1. Once: this computer’s certificate'),
    el('p', 'device-setup-detail', LANDS[platform]),
    sendCertificate(daemon, device, print),
    el('p', 'device-setup-detail', `${INSTALL[platform]} Its SHA-256 fingerprint must read:`),
    print,
    el('h3', 'device-setup-step', '2. Sign in'),
    ...(kind === 'phone' ? phoneSignIn(info, signIn, platform) : computerSignIn(daemon, device, signIn, platform)),
    el('p', 'device-setup-detail device-setup-warning', WARNING),
  ];
}

/** @param {Enrolment} info @param {SignIn} signIn @param {Platform} platform */
function phoneSignIn(info, signIn, platform) {
  const qr = el('img', 'device-setup-qr');
  qr.src = qrSource(signIn.qr);
  qr.alt = 'QR code: scan it with your phone to sign in';
  const open = PHONE_APP[platform] ?? 'open it within ten minutes: it makes a passkey on the phone, whose fingerprint or face then unlocks Cockpit and confirms what you send.';
  return [qr, el('p', 'device-setup-url', `${info.url}/phone`), el('p', 'device-setup-detail', `Scan it with the phone’s camera and ${open}`)];
}

/** @param {DaemonClient} daemon @param {TailnetDevice} device @param {SignIn} signIn @param {Platform} platform */
function computerSignIn(daemon, device, signIn, platform) {
  const said = el('p', 'device-setup-detail');
  const send = button('btn', `Send sign-in link to ${device.name}`, () => {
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
  const copy = button('btn', 'Copy link', async () => {
    try {
      await navigator.clipboard.writeText(signIn.link);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy failed';
    }
  });
  const row = el('div', 'device-setup-devices');
  row.append(send, copy);
  return [
    el('p', 'device-setup-detail', `Open the sign-in link on that computer within ten minutes, ${COMPUTER_APP[platform] ?? 'in its browser: it makes a passkey there, which its screen lock then uses to unlock Cockpit and confirm what you send.'}`),
    row,
    said,
  ];
}

/** @param {DaemonClient} daemon @param {TailnetDevice} device @param {HTMLElement} print */
function sendCertificate(daemon, device, print) {
  const root = el('div', 'device-setup-send');
  const row = el('div', 'device-setup-devices');
  const said = el('p', 'device-setup-detail');
  root.append(row, said);
  /** @param {unknown} err */
  const fail = (err) => (said.textContent = errorMessage(err));
  const send = button('btn', `Send certificate to ${device.name}`, () => {
    send.disabled = true;
    said.textContent = `Sending to ${device.name}… If it waits, open the Tailscale app on it.`;
    daemon
      .sendCertificate(device.address)
      .then(() => (said.textContent = `Sent to ${device.name}.`), fail)
      .finally(() => (send.disabled = false));
  });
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
  row.append(send, renew);
  return root;
}
