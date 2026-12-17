/**
 * Phone access (settings.js `remote`): while on, the daemon also serves the owner's own devices on their tailnet through a second
 * HTTPS listener bound to the Mac's Tailscale IPv4, with the phone routes only, behind a whois gate (owner's untagged devices only).
 */
import { Refused } from './refused.js';
import { qrSvg } from './qr.js';
import { certificateDer, fingerprint } from './phone-tls.js';
/** @import { Server } from 'bun' */
/** @import { Listener } from './server.js' */
/** @import { RemoteInfo, RemoteState, TaildropDevice } from './wire.js' */
/** @import { SettingsStore } from './settings.js' */
/** @import { PhoneTlsStore } from './phone-tls.js' */
/** @import { PhoneLock, Site } from './phone-lock.js' */

const HEALTH_CHECK_MS = 30_000;
const WHOIS_TIMEOUT_MS = 2_000;
const VERDICT_TTL_MS = 60_000;
const STATUS_TIMEOUT_MS = 10_000;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const CERTIFICATE_NAME = 'cockpit-phone.crt';
/** Long: a phone with no folder picked for received files holds the send until one is picked in its Tailscale app. */
const SEND_TIMEOUT_MS = 5 * 60_000;

/**
 * Whether `address` is in 100.64.0.0/10 (Tailscale's IPv4 range): the only peers whois can name.
 * @param {string} address
 */
export function isTailnetAddress(address) {
  if (!IPV4.test(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {{ ipv4: string, dnsName: string, login: string }} Tailnet */

/**
 * Runs the Tailscale CLI; null if it cannot be started. Runs in its own process group, killed whole on timeout: `tailscale`
 * may be a script spawning the real CLI (Mac app's), and killing only the script leaves output open forever.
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
        // Already ended.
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

/**
 * The owner's devices Taildrop can send to.
 * @param {string} tailscale @param {Env} env @returns {Promise<TaildropDevice[]>}
 */
async function fileTargets(tailscale, env) {
  const result = await run([tailscale, 'file', 'cp', '--targets'], env, STATUS_TIMEOUT_MS);
  if (!result || result.code !== 0) throw new Refused(502, `Tailscale could not list your devices: ${said(result)}`);
  return result.out
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      // `<address>\t<name>`, then `\t<why>` when not known to be online.
      const [address, name, detail] = line.split('\t');
      return { address, name: name || address, online: detail === undefined };
    });
}

/**
 * The Mac on its tailnet; throws, saying why, when Phone access cannot be served.
 * @param {string} tailscale @param {Env} env @returns {Promise<Tailnet>}
 */
export async function readTailnet(tailscale, env) {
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
  const self = status.Self;
  if (!Array.isArray(self?.TailscaleIPs)) throw new Error('Tailscale gave no address for this Mac');
  if (self.Tags !== undefined && self.Tags !== null && !(Array.isArray(self.Tags) && self.Tags.length === 0)) {
    throw new Error('This Mac is a tagged Tailscale node: it has no owner whose devices could be let in');
  }
  const ipv4 = self.TailscaleIPs.find((/** @type {unknown} */ ip) => typeof ip === 'string' && IPV4.test(ip));
  if (!ipv4) throw new Error('Tailscale gave this Mac no IPv4 address');
  const login = status.User?.[String(self.UserID)]?.LoginName;
  if (typeof login !== 'string' || !login) throw new Error('Tailscale names no owner for this Mac');
  // Passkeys need a name (WebAuthn rpId), never an address.
  const dnsName = typeof self.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : '';
  if (!dnsName || status.CurrentTailnet?.MagicDNSEnabled === false) throw new Error('Turn MagicDNS on in Tailscale: the phone’s passkey needs this Mac’s Tailscale name');
  return { ipv4, dnsName, login };
}

/** @param {Tailnet} a @param {Tailnet} b */
const sameTailnet = (a, b) => a.ipv4 === b.ipv4 && a.dnsName === b.dnsName && a.login === b.login;

/** @param {Tailnet} tailnet */
const hostsOf = ({ ipv4, dnsName }) => [...new Set([ipv4, dnsName, dnsName.split('.')[0]].filter(Boolean))];

/**
 * Who a tailnet address belongs to, or null if whois does not say.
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
    return { login, tagged: !(tags === undefined || tags === null || (Array.isArray(tags) && tags.length === 0)) };
  } catch {
    return null;
  }
}

/**
 * Phone access, following the `remote` setting.
 * @param {{
 *   tailscale: string, port: number, token: string, settings: Pick<SettingsStore, 'all' | 'subscribe'>,
 *   phoneTls: PhoneTlsStore, lock: Pick<PhoneLock, 'ticket' | 'passkeys'>, serve: (listener: Listener) => Server<undefined>, env?: Env, checkEveryMs?: number,
 *   whoisTimeoutMs?: number, now?: () => number,
 * }} options
 */
export function createRemoteAccess({ tailscale, port, token, settings, phoneTls, lock, serve, env = process.env, checkEveryMs = HEALTH_CHECK_MS, whoisTimeoutMs = WHOIS_TIMEOUT_MS, now = Date.now }) {
  let on = false;
  /** @type {RemoteState} */
  let state = { state: 'off', error: null };
  /**
   * @type {{ server: Server<undefined>, tailnet: Tailnet, ca: string } | null}
   */
  let live = null;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  /** @type {Promise<void>} */
  let queue = Promise.resolve();
  /** @type {Map<string, { at: number, allowed: Promise<boolean> }>} */
  const verdicts = new Map();
  /** @type {Set<(state: RemoteState) => void>} */
  const listeners = new Set();

  /** @param {RemoteState['state']} next @param {string | null} [error] */
  function setState(next, error = null) {
    if (state.state === next && state.error === error) return;
    state = { state: next, error };
    for (const fn of listeners) fn(state);
  }

  function close() {
    if (!live) return;
    const stopped = live.server.stop(true);
    live = null;
    verdicts.clear();
    return stopped;
  }

  /**
   * Security gate: only the owner's own untagged devices get in.
   * @param {Request} req @param {Server<undefined>} server @returns {Promise<boolean>}
   */
  function admit(req, server) {
    const address = server.requestIP(req)?.address;
    if (!address || !live) return Promise.resolve(false);
    // Non-tailnet peers (e.g. LAN hosts routing here) are refused without a lookup or cache entry.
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
    const tls = await phoneTls.for(tailnet.ipv4, tailnet.dnsName);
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

  const unsubscribe = settings.subscribe((all) => void set(all.remote));
  void set(settings.all().remote);

  return {
    /** @returns {RemoteState} */
    state: () => state,
    /** @param {(state: RemoteState) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /**
     * @returns {RemoteInfo}
     */
    info() {
      if (state.state !== 'on' || !live) return { ...state, url: null, login: null, qr: null, fingerprint: null, passkeys: 0 };
      const { dnsName, login } = live.tailnet;
      const url = `https://${dnsName}:${live.server.port}/phone`;
      return { ...state, url, login, qr: qrSvg(`${url}?token=${token}&enrol=${lock.ticket()}`), fingerprint: fingerprint(live.ca), passkeys: lock.passkeys(dnsName).length };
    },
    /** @returns {Site | null} */
    site() {
      if (!live) return null;
      return { rpId: live.tailnet.dnsName, origin: new URL(`https://${live.tailnet.dnsName}:${live.server.port}`).origin };
    },
    async reopen() {
      if (!live) return;
      await close();
      return recheck();
    },
    async renewCertificate() {
      if (!live) throw new Refused(409, 'Phone access is not on');
      await phoneTls.renew();
      await close();
      return recheck();
    },
    devices: () => fileTargets(tailscale, env),
    /**
     * Sends the CA over Taildrop (end-to-end between the owner's devices, so nothing on the way can swap it).
     * @param {string} address @returns {Promise<void>}
     */
    async sendCertificate(address) {
      if (!live) throw new Refused(409, 'Phone access is not on');
      const der = certificateDer(live.ca);
      if (!(await fileTargets(tailscale, env)).some((device) => device.address === address && device.online)) {
        throw new Refused(400, `${address} is not one of your devices online in Tailscale`);
      }
      const result = await run([tailscale, 'file', 'cp', '--name', CERTIFICATE_NAME, '-', `${address}:`], env, SEND_TIMEOUT_MS, der);
      if (result?.timedOut) {
        throw new Refused(502, 'The phone did not take the certificate in 5 minutes: open the Tailscale app on it, pick a folder for received files if it asks, then send again');
      }
      if (!result || result.code !== 0) throw new Refused(502, `Tailscale could not send the certificate: ${said(result)}`);
    },
    settled: () => queue,
    stop() {
      unsubscribe();
      return set(false);
    },
  };
}

/** @typedef {ReturnType<typeof createRemoteAccess>} RemoteAccess */
