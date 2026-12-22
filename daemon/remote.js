/** Remote access: serves the owner's phones and computers over HTTPS on this computer's Tailscale IPv4, behind a whois gate. */
import { Refused } from './refused.js';
import { qrSvg } from './qr.js';
import { certificateDer, fingerprint } from './remote-tls.js';
/** @import { Server } from 'bun' */
/** @import { Listener } from './server.js' */
/** @import { Enrolment, RemoteInfo, RemoteState, TailnetDevice } from './wire.js' */
/** @import { RemoteTlsStore } from './remote-tls.js' */
/** @import { DeviceKind, DeviceLock, Site } from './device-lock.js' */

const HEALTH_CHECK_MS = 30_000;
const WHOIS_TIMEOUT_MS = 2_000;
const VERDICT_TTL_MS = 60_000;
const STATUS_TIMEOUT_MS = 10_000;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const CERTIFICATE_NAME = 'cockpit-ca.crt';
const SIGN_IN_NAME = 'cockpit-sign-in.html';
// Long: a phone with no folder picked for received files holds the send until one is picked in its Tailscale app.
const SEND_TIMEOUT_MS = 5 * 60_000;

/** Tailscale's 100.64.0.0/10: the only peers whois can name. @param {string} address */
export function isTailnetAddress(address) {
  if (!IPV4.test(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ ipv4: string, dnsName: string, login: string }} Tailnet */

/**
 * Own process group, killed whole on timeout: `tailscale` may be a script spawning the real CLI, leaving output open forever.
 * @param {string[]} argv @param {Env} env @param {number} timeoutMs @param {Uint8Array} [stdin]
 * @returns {Promise<{ out: string, err: string, code: number, timedOut: boolean } | null>}
 */
async function run(argv, env, timeoutMs, stdin) {
  let timedOut = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    const proc = Bun.spawn(argv, { env, stdin: stdin ?? 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true });
    timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-proc.pid, 'SIGKILL');
      } catch {
      }
    }, timeoutMs);
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, err, code, timedOut };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** @param {{ out: string, err: string } | null} result */
const said = (result) => (result ? (result.err || result.out).trim() : 'it could not be started');

/** @param {unknown} tags */
const tagged = (tags) => !(tags === undefined || tags === null || (Array.isArray(tags) && tags.length === 0));

/** @param {string} tailscale @param {Env} env @returns {Promise<any>} */
async function readStatus(tailscale, env) {
  const result = await run([tailscale, 'status', '--json'], env, STATUS_TIMEOUT_MS);
  if (!result) throw new Error(`Tailscale's CLI is not installed (no ${tailscale})`);
  /** @type {any} */
  let status = null;
  try {
    status = JSON.parse(result.out);
  } catch {}
  if (status?.BackendState !== 'Running') {
    const reason = typeof status?.BackendState === 'string' ? status.BackendState : result.err.trim().split('\n')[0] || `exit ${result.code}`;
    throw new Error(`Tailscale is not connected (${reason})`);
  }
  return status;
}

/** The owner's other devices: peers of this computer's login, untagged, by MagicDNS name (as Taildrop names them). @param {any} status @returns {TailnetDevice[]} */
export function ownDevices(status) {
  const owner = status?.Self?.UserID;
  return Object.values(status?.Peer ?? {}).flatMap((/** @type {any} */ peer) => {
    const address = Array.isArray(peer?.TailscaleIPs) ? peer.TailscaleIPs.find((/** @type {unknown} */ ip) => typeof ip === 'string' && IPV4.test(ip)) : undefined;
    if (owner === undefined || peer.UserID !== owner || tagged(peer.Tags) || !address) return [];
    const name = (typeof peer.DNSName === 'string' && peer.DNSName.split('.')[0]) || (typeof peer.HostName === 'string' && peer.HostName) || address;
    return [{ address, name, os: typeof peer.OS === 'string' ? peer.OS : '', online: peer.Online === true }];
  });
}

/** @param {string} tailscale @param {Env} env @returns {Promise<Tailnet>} */
export async function readTailnet(tailscale, env) {
  const status = await readStatus(tailscale, env);
  const self = status.Self;
  if (!Array.isArray(self?.TailscaleIPs)) throw new Error('Tailscale gave no address for this computer');
  if (tagged(self.Tags)) {
    throw new Error('This computer is a tagged Tailscale node: it has no owner whose devices could be let in');
  }
  const ipv4 = self.TailscaleIPs.find((/** @type {unknown} */ ip) => typeof ip === 'string' && IPV4.test(ip));
  if (!ipv4) throw new Error('Tailscale gave this computer no IPv4 address');
  const login = status.User?.[String(self.UserID)]?.LoginName;
  if (typeof login !== 'string' || !login) throw new Error('Tailscale names no owner for this computer');
  // Passkeys need a name (WebAuthn rpId), never an address.
  const dnsName = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '';
  if (!dnsName || status.CurrentTailnet?.MagicDNSEnabled === false) throw new Error('Turn MagicDNS on in Tailscale: a device’s passkey needs this computer’s Tailscale name');
  return { ipv4, dnsName, login };
}

/** @param {Tailnet} a @param {Tailnet} b */
const sameTailnet = (a, b) => a.ipv4 === b.ipv4 && a.dnsName === b.dnsName && a.login === b.login;

/** @param {Tailnet} tailnet */
const hostsOf = ({ ipv4, dnsName }) => [...new Set([ipv4, dnsName, dnsName.split('.')[0]].filter(Boolean))];

/**
 * @param {string} tailscale @param {Env} env @param {string} address @param {number} timeoutMs
 * @returns {Promise<{ login: string, tagged: boolean } | null>}
 */
async function whois(tailscale, env, address, timeoutMs) {
  const result = await run([tailscale, 'whois', '--json', address], env, timeoutMs);
  if (!result || result.code !== 0) return null;
  try {
    const found = JSON.parse(result.out);
    const login = found?.UserProfile?.LoginName;
    const tags = found?.Node?.Tags;
    if (typeof login !== 'string') return null;
    return { login, tagged: tagged(tags) };
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   tailscale: string, port: number, token: string,
 *   remoteTls: RemoteTlsStore, lock: Pick<DeviceLock, 'ticket' | 'liveTicket' | 'wanted' | 'devices' | 'subscribe'>, serve: (listener: Listener) => Server<undefined>, env?: Env, checkEveryMs?: number,
 *   whoisTimeoutMs?: number, now?: () => number,
 * }} options
 */
export function createRemoteAccess({ tailscale, port, token, remoteTls, lock, serve, env = process.env, checkEveryMs = HEALTH_CHECK_MS, whoisTimeoutMs = WHOIS_TIMEOUT_MS, now = Date.now }) {
  let on = false;
  /** @type {RemoteState} */
  let state = { state: 'off', error: null, devices: lock.devices().length };
  /** @type {{ server: Server<undefined>, tailnet: Tailnet, ca: string } | null} */
  let live = null;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  /** @type {Promise<void>} */
  let queue = Promise.resolve();
  /** @type {Map<string, { at: number, allowed: Promise<boolean> }>} */
  const verdicts = new Map();
  /** @type {Set<(state: RemoteState) => void>} */
  const listeners = new Set();

  /** The device count rides along so Settings hears a device added or removed. @param {RemoteState['state']} next @param {string | null} [error] */
  function setState(next, error = null) {
    const devices = lock.devices().length;
    if (state.state === next && state.error === error && state.devices === devices) return;
    state = { state: next, error, devices };
    for (const fn of listeners) fn(state);
  }

  function close() {
    if (!live) return;
    const stopped = live.server.stop(true);
    live = null;
    verdicts.clear();
    return stopped;
  }

  /** Security gate: only the owner's own untagged devices get in. @param {Request} req @param {Server<undefined>} server @returns {Promise<boolean>} */
  function admit(req, server) {
    const address = server.requestIP(req)?.address;
    if (!address || !live) return Promise.resolve(false);
    // Non-tailnet peers (e.g. LAN hosts routing here) are refused without a lookup.
    if (address !== live.tailnet.ipv4 && !isTailnetAddress(address)) return Promise.resolve(false);
    const owner = live.tailnet.login;
    const at = now();
    const known = verdicts.get(address);
    if (known && at - known.at < VERDICT_TTL_MS) return known.allowed;
    for (const [key, old] of verdicts) if (at - old.at >= VERDICT_TTL_MS) verdicts.delete(key);
    const allowed = whois(tailscale, env, address, whoisTimeoutMs).then((peer) => peer !== null && peer.login === owner && !peer.tagged);
    verdicts.set(address, { at, allowed });
    return allowed;
  }

  async function check() {
    if (!on) return;
    // An enrolment ticket left unused runs out here: the health check is the only clock while the listener is up.
    if (!lock.wanted()) return void set(false);
    /** @type {Tailnet} */
    let tailnet;
    try {
      tailnet = await readTailnet(tailscale, env);
    } catch (err) {
      if (!on) return;
      close();
      return setState('error', err instanceof Error ? err.message : String(err));
    }
    if (!on) return;
    if (live && sameTailnet(live.tailnet, tailnet)) return setState('on');
    close();
    const tls = await remoteTls.for(tailnet.ipv4, tailnet.dnsName);
    if (!on) return;
    try {
      live = { server: serve({ hostname: tailnet.ipv4, port, hosts: hostsOf(tailnet), admit, remote: true, tls: { cert: tls.cert, key: tls.key } }), tailnet, ca: tls.ca };
      setState('on');
    } catch (err) {
      setState('error', `Could not listen on ${tailnet.ipv4}:${port}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const recheck = () => (queue = queue.then(check));

  /** @param {boolean} value */
  function set(value) {
    if (value === on) return queue;
    on = value;
    if (on) {
      setState('starting');
      timer = setInterval(recheck, checkEveryMs);
      return recheck();
    }
    clearInterval(timer);
    timer = undefined;
    close();
    setState('off');
    return queue;
  }

  /** Up while a passkey is kept or one is being added; nobody to serve, nothing listens. */
  const unsubscribe = lock.subscribe(() => {
    void set(lock.wanted());
    setState(state.state, state.error);
  });
  void set(lock.wanted());

  const reopen = () =>
    (queue = queue.then(async () => {
      if (!live) return;
      await close();
      setState('starting');
      return check();
    }));

  /** @returns {Promise<TailnetDevice[]>} */
  const devices = () =>
    readStatus(tailscale, env).then(ownDevices, (err) => {
      throw new Refused(502, err instanceof Error ? err.message : String(err));
    });

  /** @param {string} address */
  async function device(address) {
    const found = (await devices()).find((d) => d.address === address);
    if (!found) throw new Refused(400, `${address} is not one of your devices in Tailscale`);
    return found;
  }

  /** @param {string} address @param {string} name @param {Uint8Array} bytes @param {string} what */
  async function send(address, name, bytes, what) {
    const target = await device(address);
    if (!target.online) throw new Refused(409, `${target.name} is offline in Tailscale: wake it, open the Tailscale app on it, then send again`);
    const result = await run([tailscale, 'file', 'cp', '--name', name, '-', `${address}:`], env, SEND_TIMEOUT_MS, bytes);
    if (result?.timedOut) {
      throw new Refused(502, `The device did not take ${what} in 5 minutes: open the Tailscale app on it, pick a folder for received files if it asks, then send again`);
    }
    if (!result || result.code !== 0) throw new Refused(502, `Tailscale could not send ${what}: ${said(result)}`);
  }

  /** @param {DeviceKind} kind @param {string} ticket */
  const signInLink = (kind, ticket) => (live ? `https://${live.tailnet.dnsName}:${live.server.port}${kind === 'phone' ? '/phone' : '/'}?token=${token}&enrol=${ticket}` : null);

  /** @returns {RemoteInfo} */
  function info() {
    const devices = lock.devices();
    if (state.state !== 'on' || !live) return { ...state, url: null, login: null, fingerprint: null, list: devices };
    return { ...state, url: `https://${live.tailnet.dnsName}:${live.server.port}`, login: live.tailnet.login, fingerprint: fingerprint(live.ca), list: devices };
  }

  return {
    /** @returns {RemoteState} */
    state: () => state,
    /** @param {(state: RemoteState) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    info,
    /** The owner's devices Add a device offers. */
    devices,
    /**
     * Adding a device starts the listener: a ticket for that device and kind is issued, and the sign-in link carries it with the token, so only this computer's own screen is told it.
     * @param {DeviceKind} kind @param {string} address @returns {Promise<Enrolment>}
     */
    async enrol(kind, address) {
      const { name } = await device(address);
      const ticket = lock.ticket(kind, address, name);
      await queue;
      const link = signInLink(kind, ticket.value);
      return { ...info(), signIn: link ? { link, qr: qrSvg(link), until: new Date(ticket.until).toISOString() } : null };
    },
    /** @returns {Site | null} */
    site() {
      if (!live) return null;
      return { rpId: live.tailnet.dnsName, origin: new URL(`https://${live.tailnet.dnsName}:${live.server.port}`).origin };
    },
    reopen,
    async renewCertificate() {
      if (!live) throw new Refused(409, 'Remote access is not on');
      await remoteTls.renew();
      await close();
      return recheck();
    },
    /** Taildrop is end-to-end between the owner's devices, so nothing on the way can swap the CA. @param {string} address @returns {Promise<void>} */
    async sendCertificate(address) {
      if (!live) throw new Refused(409, 'Remote access is not on');
      await send(address, CERTIFICATE_NAME, certificateDer(live.ca), 'the certificate');
    },
    /** A page linking to the computer's sign-in, with the newest ticket issued for it; that ticket lasts its ten minutes. @param {string} address @returns {Promise<void>} */
    async sendSignIn(address) {
      const ticket = lock.liveTicket('computer', address);
      const link = ticket && signInLink('computer', ticket.value);
      if (!link) throw new Refused(409, 'Pick this computer in Add a device first');
      const href = Bun.escapeHTML(link);
      const page = `<!doctype html>\n<meta charset="utf-8">\n<meta http-equiv="refresh" content="0; url=${href}">\n<title>Sign in to Cockpit</title>\n<p><a href="${href}">Sign in to Cockpit</a> within ten minutes of when it was sent.</p>\n`;
      await send(address, SIGN_IN_NAME, new TextEncoder().encode(page), 'the sign-in link');
    },
    settled: () => queue,
    stop() {
      unsubscribe();
      return set(false);
    },
  };
}

/** @typedef {ReturnType<typeof createRemoteAccess>} RemoteAccess */
