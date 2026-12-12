import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { encryptPush } from '../daemon/push.js';

/** @param {string} text */
const bytes = (text) => new Uint8Array(Buffer.from(text, 'base64url'));

// A push service passes on whatever it is given, and the phone drops a message it cannot decrypt
// without a word: a slip in the key derivation shows up only as notifications that never arrive.
test('a phone notification is encrypted as RFC 8291 works its example', async () => {
  // RFC 8291 §5 and Appendix A: the sender's key pair, the phone's public key and secret, the salt.
  const senderPublic = bytes('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const ecdh = { name: 'ECDH', namedCurve: 'P-256' };
  const jwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: Buffer.from(senderPublic.subarray(1, 33)).toString('base64url'), y: Buffer.from(senderPublic.subarray(33)).toString('base64url') };
  const senderKeys = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, ecdh, true, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('raw', senderPublic, ecdh, true, []),
  };
  const phone = { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' };
  const body = await encryptPush(new TextEncoder().encode('When I grow up, I want to be a watermelon'), phone, { salt: bytes('DGv6ra1nlYgDCS1FRnbzlw'), senderKeys });
  assert.equal(
    Buffer.from(body).toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});
