/**
 * The phone page's lock (the daemon's side: daemon/phone-lock.js): the page opens on a lock
 * screen, and only the phone's passkey, its face or fingerprint asked, unlocks it.
 *
 * Opened from the sign-in QR code on the Mac, whose link carries a one-time ticket (`?enrol=`),
 * the page first makes the passkey. Its answer gives the browser the unlock as a cookie, which
 * every request then carries. A write the daemon wants confirmed is signed by the passkey, over
 * its method, path and body (src/passkey.js), and sent again, through the `fetch` this hands the
 * page's daemon client. Told it is locked (the page's stream was gone too long, or the passkeys
 * were forgotten on the Mac), the page reloads to its lock screen.
 */
import { DaemonError } from './daemon/client.js';
import { PASSKEY_HEADER, UNLOCK, challengeFor, fromB64u, writePurpose } from './passkey.js';
import { button, el } from './ui/dom.js';
/** @import { ClientEnv } from './daemon/client.js' */

/** How long the face or fingerprint is waited for: the daemon's challenge lasts two minutes. */
const ASK_MS = 110_000;
/** How often the lock screen tries again while the Mac cannot be reached. */
const RETRY_MS = 1_500;
/** COSE's ES256 (ECDSA on P-256 with SHA-256): the only passkey the daemon checks. */
const ES256 = -7;

/**
 * Why the passkey did nothing, in the browser's own words: Chrome refuses a page with a
 * certificate error ("WebAuthn is not supported on sites with TLS certificate errors") with the
 * same NotAllowedError as a cancelled prompt, telling them apart only by its message. A cancel or
 * a timeout just asks to try again.
 * @param {unknown} err
 */
function why(err) {
  if (!(err instanceof Error)) return String(err);
  return err.name === 'NotAllowedError' && /timed out or was not allowed/.test(err.message) ? 'try again.' : err.message;
}

/** What the daemon gives a passkey to answer. @typedef {{ challenge: string, rpId: string, passkeys: string[] }} Challenge */

/** Asks the daemon, without the lock; throws a DaemonError with its reason. @param {string} path @param {unknown} [body] */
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

/** The passkey's answer for `purpose` (and a write's `body`), its face or fingerprint asked. @param {string} purpose @param {Uint8Array} [body] */
async function answer(purpose, body) {
  /** @type {Challenge} */
  const given = await ask('/api/phone/challenge');
  const credential = await navigator.credentials.get({
    publicKey: { challenge: await challengeFor(given.challenge, purpose, body), rpId: given.rpId, allowCredentials: credentials(given), userVerification: 'required', timeout: ASK_MS },
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error('no passkey answered');
  return credential.toJSON();
}

/**
 * Makes the phone's passkey with the QR code's `ticket`. No challenge of the daemon's: the ticket
 * vouches for it, and nothing the browser sends at registration is signed.
 * @param {Challenge} given @param {string} ticket
 */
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
  await ask('/api/phone/passkey', { ticket, id, key: response.publicKey });
}

/**
 * The page's requests: a write the daemon wants confirmed is signed by the passkey and sent again;
 * told it is locked, the page reloads to its lock screen.
 * @type {ClientEnv['fetch']}
 */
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
    // Not confirmed (the face or fingerprint was refused or cancelled): the write fails, saying why.
    return res;
  }
  return fetch(path, { ...init, headers });
}

/**
 * Shows the lock screen in `view` until the phone's passkey unlocks the page (making it first
 * when the page was opened from the QR code); resolves with what the page's daemon client makes
 * its requests through. The Mac's own address has no lock: there it resolves at once.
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
  const detail = el('p', 'phone-lock-detail');
  const error = el('p', 'phone-lock-error');
  error.setAttribute('role', 'alert');
  const go = button('btn phone-lock-go', '');
  go.hidden = true;
  screen.append(el('h2', 'phone-lock-title', 'Cockpit is locked'), detail, go, error);
  view.replaceChildren(screen);

  return new Promise((resolve) => {
    /** @param {string} text */
    const stop = (text) => {
      detail.textContent = text;
      go.hidden = true;
    };
    /** @param {Challenge} given */
    const offer = (given) => {
      if (location.hostname !== given.rpId) return stop(`Open Cockpit at ${given.rpId}: on the Mac, open Settings → Set up a phone and scan its QR code again.`);
      // Opened from the QR code: a passkey is made, unless this phone has one already.
      let made = ticket === null;
      if (made && given.passkeys.length === 0) return stop('This phone has no passkey for Cockpit yet: on the Mac, open Settings → Set up a phone and scan its QR code.');
      detail.textContent = made ? 'Its fingerprint or face unlocks Cockpit.' : 'Make a passkey on this phone: from now on, its fingerprint or face unlocks Cockpit, and confirms what you send.';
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
          await ask('/api/phone/unlock', await answer(UNLOCK));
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
      ask('/api/phone/challenge').then(offer, (err) => {
        if (!(err instanceof DaemonError)) {
          stop('Can’t reach the Mac: trying again…');
          return setTimeout(attempt, RETRY_MS);
        }
        if (err.status !== 404) return stop(err.status === 401 ? 'Signed out: on the Mac, open Settings → Set up a phone and scan its QR code.' : err.message);
        screen.remove();
        resolve({});
      });
    attempt();
  });
}
