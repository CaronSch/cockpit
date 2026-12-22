/** A remote page's lock: unlocks it with the device's passkey and confirms its writes (daemon/device-lock.js is the daemon's side). */
import { DaemonError } from './daemon/client.js';
import { PASSKEY_HEADER, UNLOCK, challengeFor, fromB64u, writePurpose } from './passkey.js';
import { button, el } from './ui/dom.js';
/** @import { ClientEnv } from './daemon/client.js' */
/** @import { DeviceKind } from '../daemon/device-lock.js' */

const ASK_MS = 110_000;
const RETRY_MS = 1_500;
const ES256 = -7;
/** @param {DeviceKind} kind */
const addThis = (kind) => `on the computer running Cockpit, open Settings → Remote access → Add a ${kind}`;

/** @param {unknown} err */
function why(err) {
  if (!(err instanceof Error)) return String(err);
  return err.name === 'NotAllowedError' && /timed out or was not allowed/.test(err.message) ? 'try again.' : err.message;
}

/** Only the tailnet listener serves HTTPS: plain HTTP is this computer's own screen, on loopback. */
export const onOwnScreen = () => location.protocol !== 'https:';

/** @typedef {{ challenge: string, rpId: string, passkeys: string[] }} Challenge */

/** @param {string} path @param {unknown} [body] */
async function ask(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await res
    .clone()
    .json()
    .catch(() => null);
  if (!res.ok) throw new DaemonError(res.status, answer?.error ?? (await res.text()));
  return answer;
}

/** @param {Challenge} challenge */
const credentials = ({ passkeys }) => passkeys.map((id) => /** @type {const} */ ({ type: 'public-key', id: fromB64u(id) }));

/** @param {string} purpose @param {Uint8Array} [body] */
async function answer(purpose, body) {
  /** @type {Challenge} */
  const given = await ask('/api/device/challenge');
  const credential = await navigator.credentials.get({
    publicKey: { challenge: await challengeFor(given.challenge, purpose, body), rpId: given.rpId, allowCredentials: credentials(given), userVerification: 'required', timeout: ASK_MS },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error('no passkey answered');
  return credential.toJSON();
}

/** @param {Challenge} given @param {string} ticket */
async function register(given, ticket) {
  const credential = await navigator.credentials.create({
    publicKey: {
      rp: { id: given.rpId, name: 'Cockpit' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: given.rpId, displayName: `Cockpit on ${given.rpId.split('.')[0]}` },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [{ type: 'public-key', alg: ES256 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
      attestation: 'none',
      excludeCredentials: credentials(given),
      timeout: ASK_MS,
    },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error('no passkey was made');
  const { id, response } = /** @type {RegistrationResponseJSON} */ (credential.toJSON());
  await ask('/api/device/passkey', { ticket, id, key: response.publicKey });
}

/** @type {ClientEnv['fetch']} */
async function lockedFetch(path, init = {}) {
  const res = await fetch(path, init);
  if (res.status !== 401) return res;
  const refusal = await res
    .clone()
    .json()
    .catch(() => null);
  if (refusal?.locked) location.reload();
  if (!refusal?.confirm) return res;
  const url = new URL(path, location.href);
  const body = init.body == null ? new Uint8Array() : new Uint8Array(await new Response(init.body).arrayBuffer());
  const headers = new Headers(init.headers);
  try {
    headers.set(PASSKEY_HEADER, JSON.stringify(await answer(writePurpose(init.method ?? 'GET', url.pathname + url.search), body)));
  } catch {
    return res;
  }
  return fetch(path, { ...init, headers });
}

/**
 * Resolves with the locked `fetch` once the passkey unlocks the page, or with nothing where no lock applies (loopback).
 * @param {HTMLElement} view @param {DeviceKind} kind @returns {Promise<Partial<ClientEnv>>}
 */
export function unlockDevice(view, kind) {
  const unlocker = kind === 'phone' ? 'its fingerprint or face' : 'Touch ID, Windows Hello or its screen lock';
  const params = new URLSearchParams(location.search);
  const ticket = params.get('enrol');
  if (ticket !== null) {
    params.delete('enrol');
    history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
  }
  const screen = el('section', 'device-lock');
  const detail = el('p', 'device-lock-detail');
  const error = el('p', 'device-lock-error');
  error.setAttribute('role', 'alert');
  const go = button('btn device-lock-go', '');
  go.hidden = true;
  screen.append(el('h2', 'device-lock-title', 'Cockpit is locked'), detail, go, error);
  view.replaceChildren(screen);

  return new Promise((resolve) => {
    /** @param {string} text */
    const stop = (text) => {
      detail.textContent = text;
      go.hidden = true;
    };
    /** @param {Challenge} given */
    const offer = (given) => {
      if (location.hostname !== given.rpId) return stop(`Open Cockpit at ${given.rpId}: ${addThis(kind)} and open its sign-in link again.`);
      let made = ticket === null;
      if (made && given.passkeys.length === 0) return stop(`This ${kind} has no passkey for Cockpit yet: ${addThis(kind)} and open its sign-in link.`);
      detail.textContent = made ? `Unlock Cockpit with ${unlocker}.` : `Make a passkey on this ${kind}: from now on, ${unlocker} unlocks Cockpit, and confirms what you send.`;
      go.textContent = made ? 'Unlock' : 'Make a passkey';
      go.hidden = false;
      go.addEventListener('click', async () => {
        go.disabled = true;
        error.textContent = '';
        try {
          if (!made) {
            await register(given, /** @type {string} */ (ticket)).catch((err) => {
              if (!(err instanceof Error && err.name === 'InvalidStateError')) throw err;
            });
            made = true;
            go.textContent = 'Unlock';
          }
          await ask('/api/device/unlock', await answer(UNLOCK));
          screen.remove();
          resolve({ fetch: lockedFetch });
        } catch (err) {
          error.textContent = `${made ? 'Not unlocked' : 'No passkey made'}: ${why(err)}`;
        } finally {
          go.disabled = false;
        }
      });
    };
    const attempt = () =>
      ask('/api/device/challenge').then(offer, (err) => {
        if (!(err instanceof DaemonError)) {
          stop('Can’t reach the computer running Cockpit: trying again…');
          return setTimeout(attempt, RETRY_MS);
        }
        if (err.status !== 404) return stop(err.status === 401 ? `Signed out: ${addThis(kind)} and open its sign-in link.` : err.message);
        screen.remove();
        resolve({});
      });
    attempt();
  });
}
