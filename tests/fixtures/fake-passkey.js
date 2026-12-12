/**
 * A passkey on a phone, for the tests: what the phone's page sends when it registers the passkey,
 * and the browser's `PublicKeyCredential.toJSON()` when it asks it, built with the page's own
 * challenge (src/passkey.js). `flags` and `origin` let a test send what a real browser would not
 * (no face or fingerprint asked, another site).
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { challengeFor } from '../../src/passkey.js';

const PRESENT_AND_VERIFIED = 0x01 | 0x04;

/** @param {Uint8Array} bytes */
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');

/**
 * A passkey made for `rpId`, asked at `origin`.
 * @param {{ rpId: string, origin: string }} site
 */
export function fakePasskey({ rpId, origin }) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const id = b64u(randomBytes(16));
  return {
    id,
    /** What the page posts to register it with the QR code's `ticket`. @param {string} ticket */
    register: (ticket) => ({ ticket, id, key: b64u(publicKey.export({ type: 'spki', format: 'der' })) }),
    /**
     * Its answer to the daemon's `nonce`, for `purpose` (and a write's `body`).
     * @param {string} nonce @param {string} purpose @param {{ body?: Uint8Array, flags?: number, origin?: string }} [options]
     */
    async answer(nonce, purpose, { body, flags = PRESENT_AND_VERIFIED, origin: at = origin } = {}) {
      const raw = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: b64u(await challengeFor(nonce, purpose, body)), origin: at, crossOrigin: false }));
      const authData = Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([flags]), Buffer.alloc(4)]);
      const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(raw).digest()]), privateKey);
      return { id, type: 'public-key', response: { clientDataJSON: b64u(raw), authenticatorData: b64u(authData), signature: b64u(signature) } };
    },
  };
}
