/** A fake phone passkey for tests: its registration payload and `PublicKeyCredential.toJSON()` answers. */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { challengeFor } from '../../src/passkey.js';

const PRESENT_AND_VERIFIED = 0x01 | 0x04;

/** @param {Uint8Array} bytes */
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');

/** @param {{ rpId: string, origin: string }} site */
export function fakePasskey({ rpId, origin }) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const id = b64u(randomBytes(16));
  return {
    id,
    /** @param {string} ticket */
    register: (ticket) => ({ ticket, id, key: b64u(publicKey.export({ type: 'spki', format: 'der' })) }),
    /** @param {string} nonce @param {string} purpose @param {{ body?: Uint8Array, flags?: number, origin?: string }} [options] */
    async answer(nonce, purpose, { body, flags = PRESENT_AND_VERIFIED, origin: at = origin } = {}) {
      const raw = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: b64u(await challengeFor(nonce, purpose, body)), origin: at, crossOrigin: false }));
      const authData = Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([flags]), Buffer.alloc(4)]);
      const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(raw).digest()]), privateKey);
      return { id, type: 'public-key', response: { clientDataJSON: b64u(raw), authenticatorData: b64u(authData), signature: b64u(signature) } };
    },
  };
}
