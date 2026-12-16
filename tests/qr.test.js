/**
 * The Phone access QR code (daemon/qr.js): the spec fixes every module of a symbol, mask choice
 * included, so a slip in the encoder shows here and not first when a phone fails to scan it. The
 * hashes were taken from uqr 0.1.3, the encoder this replaced.
 */
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { qrModules } from '../daemon/qr.js';

/** @param {string} text */
const symbol = (text) => {
  const rows = qrModules(text).map((row) => row.map((on) => (on ? '1' : '0')).join(''));
  return { version: (rows.length - 17) / 4, sha256: new Bun.CryptoHasher('sha256').update(rows.join('\n')).digest('hex') };
};

test('symbols match the reference, across one block, version information and many blocks', () => {
  // A short URL; the sign-in URL's shape (version 7: version information); multi-byte UTF-8 over
  // version 10 (16-bit length, blocks of two lengths).
  assert.deepEqual(symbol('https://cockpit.example'), { version: 2, sha256: '5c7eea397a990b301a79c7be9468898f8fb82b419398bd75cce16770e8e61bd0' });
  const signIn = `https://mac.tail1234.ts.net:4777/phone?token=${'ab'.repeat(32)}&enrol=${'cd'.repeat(16)}`;
  assert.deepEqual(symbol(signIn), { version: 7, sha256: '9bba2d5af434f73894873c3d3b03c67ba828a49baa14a5a1e62f71b848b270c9' });
  assert.deepEqual(symbol('é✓ '.repeat(120)), { version: 19, sha256: 'c8dee2b5b190be5bae856c6f99d5b687a25f09a45706adb1d97923a81c7e7bef' });
});
