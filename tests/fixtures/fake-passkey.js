/**
 * A passkey on a phone, for the tests: what the browser hands the phone's page when it makes the
 * passkey and when it asks it, as daemon/phone-lock.js checks them. `flags` and `origin` let a
 * test send what a real browser would not (no face or fingerprint asked, another site).
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { purposeHash } from '../../daemon/phone-lock.js';

const ES256 = -7;
const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const ATTESTED_DATA = 0x40;

/** @param {Uint8Array} bytes */
const b64u = (bytes) => Buffer.from(bytes).toString('base64url');

/**
 * A passkey made for `rpId`, asked at `origin`.
 * @param {{ rpId: string, origin: string }} site
 */
export function fakePasskey({ rpId, origin }) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const id = randomBytes(16);

  /** @param {string} type @param {string} nonce @param {Buffer} purpose @param {string} at */
  const clientData = (type, nonce, purpose, at) =>
    Buffer.from(JSON.stringify({ type, challenge: b64u(Buffer.concat([Buffer.from(nonce, 'base64url'), purpose])), origin: at, crossOrigin: false }));
  /** @param {number} flags @param {Buffer} [attested] */
  const authData = (flags, attested = Buffer.alloc(0)) => Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([flags]), Buffer.alloc(4), attested]);

  return {
    id: b64u(id),
    /**
     * What the page posts to register it, answering `nonce` with the QR code's `ticket`.
     * @param {string} nonce @param {string} ticket @param {{ flags?: number }} [options]
     */
    register(nonce, ticket, { flags = USER_PRESENT | USER_VERIFIED | ATTESTED_DATA } = {}) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      return {
        ticket,
        id: b64u(id),
        key: b64u(publicKey.export({ type: 'spki', format: 'der' })),
        algorithm: ES256,
        clientDataJSON: b64u(clientData('webauthn.create', nonce, purposeHash('register'), origin)),
        authenticatorData: b64u(authData(flags, Buffer.concat([Buffer.alloc(16), length, id]))),
      };
    },
    /**
     * Its answer to `nonce`, for `purpose` (and a write's `body`).
     * @param {string} nonce @param {string} purpose @param {{ body?: Uint8Array, flags?: number, origin?: string }} [options]
     */
    answer(nonce, purpose, { body, flags = USER_PRESENT | USER_VERIFIED, origin: at = origin } = {}) {
      const raw = clientData('webauthn.get', nonce, purposeHash(purpose, body), at);
      const data = authData(flags);
      const signature = sign('sha256', Buffer.concat([data, createHash('sha256').update(raw).digest()]), privateKey);
      return { id: b64u(id), clientDataJSON: b64u(raw), authenticatorData: b64u(data), signature: b64u(signature) };
    },
  };
}
