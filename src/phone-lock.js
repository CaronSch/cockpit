/**
 * The phone page's lock (the daemon's side: daemon/phone-lock.js): the page opens on a lock
 * screen, and only the phone's passkey, its face or fingerprint asked, unlocks it.
 *
 * Opened from the sign-in QR code on the Mac, whose link carries a one-time ticket (`?enrol=`),
 * the page first makes the passkey. The unlock it gets lives in this page's memory only, so a
 * reload asks again. Every request the page's daemon client makes then carries it, through the
 * `fetch` and `EventSource` this hands that client; a write the daemon wants confirmed is
 * signed by the passkey, over its method, path and body, and sent again. Told it is locked
 * (the page's stream was gone too long), the page reloads to its lock screen.
 */
import { button, el } from './ui/dom.js';
/** @import { ClientEnv } from './daemon/client.js' */

const UNLOCK_HEADER = 'x-cockpit-unlock';
const PASSKEY_HEADER = 'x-cockpit-passkey';
/** COSE's ES256, the only algorithm the daemon checks. */
const ES256 = -7;
/** How long the face or fingerprint is waited for: the daemon's challenge lasts two minutes. */
const ASK_MS = 110_000;

const utf8 = new TextEncoder();

/** @param {ArrayBuffer | Uint8Array} bytes */
const b64u = (bytes) => btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** @param {string} text */
const fromB64u = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** What the daemon says a passkey is for. @typedef {{ challenge: string, rpId: string, passkeys: string[] }} Challenge */

/** Asks the daemon, without the lock; throws its error. @param {string} path @param {unknown} [body] */
async function ask(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(answer?.error ?? `HTTP ${res.status}`), { status: res.status });
  return answer;
}

/**
 * The challenge to sign for `purpose` (and `body`, for a write), as the daemon checks it: the
 * nonce, then the SHA-256 of the two.
 * @param {string} nonce @param {string} purpose @param {Uint8Array} [body]
 */
async function challengeFor(nonce, purpose, body = new Uint8Array()) {
  const text = utf8.encode(purpose);
  const both = new Uint8Array(text.length + body.length);
  both.set(text);
  both.set(body, text.length);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', both));
  const out = new Uint8Array(32 + hash.length);
  out.set(fromB64u(nonce));
  out.set(hash, 32);
  return out;
}

/** The passkey's answer for `purpose`, its face or fingerprint asked. @param {string} purpose @param {Uint8Array} [body] */
async function answer(purpose, body) {
  /** @type {Challenge} */
  const { challenge, rpId, passkeys } = await ask('/api/phone/challenge');
  const credential = /** @type {PublicKeyCredential | null} */ (
    await navigator.credentials.get({
      publicKey: {
        challenge: await challengeFor(challenge, purpose, body),
        rpId,
        allowCredentials: passkeys.map((id) => ({ type: 'public-key', id: fromB64u(id) })),
        userVerification: 'required',
        timeout: ASK_MS,
      },
    })
  );
  if (!credential) throw new Error('no passkey answered');
  const response = /** @type {AuthenticatorAssertionResponse} */ (credential.response);
  return {
    id: credential.id,
    clientDataJSON: b64u(response.clientDataJSON),
    authenticatorData: b64u(response.authenticatorData),
    signature: b64u(response.signature),
  };
}

/** Makes the phone's passkey with the QR code's `ticket`. @param {Challenge} challenge @param {string} ticket */
async function register({ challenge, rpId, passkeys }, ticket) {
  const credential = /** @type {PublicKeyCredential | null} */ (
    await navigator.credentials.create({
      publicKey: {
        rp: { id: rpId, name: 'Cockpit' },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: rpId, displayName: `Cockpit on ${rpId.split('.')[0]}` },
        challenge: await challengeFor(challenge, 'register'),
        pubKeyCredParams: [{ type: 'public-key', alg: ES256 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        excludeCredentials: passkeys.map((id) => ({ type: 'public-key', id: fromB64u(id) })),
        timeout: ASK_MS,
      },
    })
  );
  if (!credential) throw new Error('no passkey was made');
  const response = /** @type {AuthenticatorAttestationResponse} */ (credential.response);
  const key = response.getPublicKey();
  if (!key) throw new Error('this phone made a passkey of a kind Cockpit cannot check');
  await ask('/api/phone/passkey', {
    ticket,
    id: credential.id,
    key: b64u(key),
    algorithm: response.getPublicKeyAlgorithm(),
    clientDataJSON: b64u(response.clientDataJSON),
    authenticatorData: b64u(response.getAuthenticatorData()),
  });
}

/**
 * The page's requests, unlocked by `unlock`: a write the daemon wants confirmed is signed by the
 * passkey and sent again; told it is locked, the page reloads to its lock screen.
 * @param {string} unlock @returns {Partial<ClientEnv>}
 */
function unlocked(unlock) {
  /** @type {ClientEnv['fetch']} */
  const lockedFetch = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set(UNLOCK_HEADER, unlock);
    const res = await fetch(input, { ...init, headers });
    if (res.status !== 401) return res;
    const refusal = await res
      .clone()
      .json()
      .catch(() => null);
    if (refusal?.locked) location.reload();
    if (!refusal?.confirm) return res;
    const url = new URL(input, location.href);
    const body = init.body == null ? new Uint8Array() : new Uint8Array(await new Response(init.body).arrayBuffer());
    try {
      const signed = await answer(`${(init.method ?? 'GET').toUpperCase()} ${url.pathname}${url.search}\n`, body);
      headers.set(PASSKEY_HEADER, b64u(utf8.encode(JSON.stringify(signed))));
    } catch {
      // Not confirmed (the face or fingerprint was refused or cancelled): the write fails, saying why.
      return res;
    }
    return fetch(input, { ...init, headers });
  };
  class LockedSource extends EventSource {
    /** @param {string | URL} url @param {EventSourceInit} [init] */
    constructor(url, init) {
      const at = new URL(String(url), location.href);
      at.searchParams.set('unlock', unlock);
      super(at, init);
    }
  }
  return { fetch: lockedFetch, EventSource: LockedSource };
}

/**
 * Shows the lock screen in `view` until the phone's passkey unlocks the page (making it first
 * when the page was opened from the QR code); resolves with what the page's daemon client makes
 * its requests through.
 * @param {HTMLElement} view @returns {Promise<Partial<ClientEnv>>}
 */
export function unlockPhone(view) {
  const params = new URLSearchParams(location.search);
  const ticket = params.get('enrol');
  if (ticket !== null) {
    params.delete('enrol');
    history.replaceState(history.state, '', `${location.pathname}${params.size ? `?${params}` : ''}`);
  }
  const screen = el('section', 'phone-lock');
  const title = el('h2', 'phone-lock-title', 'Cockpit is locked');
  const detail = el('p', 'phone-lock-detail');
  const error = el('p', 'phone-lock-error');
  error.setAttribute('role', 'alert');
  const go = button('btn phone-lock-go', '');
  go.hidden = true;
  screen.append(title, detail, go, error);
  view.replaceChildren(screen);

  return new Promise((resolve) => {
    /** @param {string} text */
    const stop = (text) => {
      detail.textContent = text;
      go.hidden = true;
    };
    ask('/api/phone/challenge').then(
      (/** @type {Challenge} */ challenge) => {
        if (location.hostname !== challenge.rpId) return stop(`Open Cockpit at ${challenge.rpId}: on the Mac, open Config → Set up a phone and scan its QR code again.`);
        // Opened from the QR code: a passkey is made, unless this phone has one already.
        const making = ticket !== null;
        if (!making && challenge.passkeys.length === 0) return stop('This phone has no passkey for Cockpit yet: on the Mac, open Config → Set up a phone and scan its QR code.');
        detail.textContent = making
          ? 'Make a passkey on this phone: from now on, its fingerprint or face unlocks Cockpit, and confirms what you send.'
          : 'Its fingerprint or face unlocks Cockpit.';
        go.textContent = making ? 'Make a passkey' : 'Unlock';
        go.hidden = false;
        let made = !making;
        go.addEventListener('click', async () => {
          go.disabled = true;
          error.textContent = '';
          try {
            if (!made) {
              await register(await ask('/api/phone/challenge'), /** @type {string} */ (ticket)).catch((err) => {
                if (!(err instanceof Error && err.name === 'InvalidStateError')) throw err;
              });
              made = true;
              go.textContent = 'Unlock';
            }
            const { unlock } = await ask('/api/phone/unlock', await answer('unlock'));
            screen.remove();
            resolve(unlocked(unlock));
          } catch (err) {
            error.textContent = err instanceof Error && err.name !== 'NotAllowedError' ? err.message : 'Not unlocked: try again.';
          } finally {
            go.disabled = false;
          }
        });
      },
      (err) => {
        // The Mac's own address has no lock (the daemon's is the phone listener's).
        if (err?.status === 404) {
          screen.remove();
          return resolve({});
        }
        stop(err?.status === 401 ? 'Signed out: on the Mac, open Config → Set up a phone and scan its QR code.' : (err?.message ?? 'Cockpit cannot be reached'));
      },
    );
  });
}
