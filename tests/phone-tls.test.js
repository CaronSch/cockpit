import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, issuePhoneTls, loadPhoneTls } from '../daemon/phone-tls.js';

const ADDRESS = '100.101.102.103';
const OTHER = '100.101.102.104';

/** A directory of the test's own. */
const scratch = () => mkdtemp(join(tmpdir(), 'phone-tls-'));

/**
 * Runs openssl, which checks the CA's name constraints where Bun's TLS client cannot.
 * @param {...string} args @returns {Promise<{ code: number, out: string }>}
 */
async function openssl(...args) {
  const proc = Bun.spawn(['openssl', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out: out + err };
}

describe('the phone’s certificates', () => {
  test('the server certificate verifies under the CA for its address alone, and the CA is limited to that address', async () => {
    const dir = await scratch();
    const tls = issuePhoneTls(ADDRESS);
    await writeFile(join(dir, 'ca.pem'), tls.ca);
    await writeFile(join(dir, 'cert.pem'), tls.cert);
    /** @param {string} address */
    const verify = (address) => openssl('verify', '-CAfile', join(dir, 'ca.pem'), '-purpose', 'sslserver', '-verify_ip', address, join(dir, 'cert.pem'));
    const good = await verify(ADDRESS);
    assert.equal(good.code, 0, good.out);
    assert.notEqual((await verify(OTHER)).code, 0, 'not for another address');
    const ca = (await openssl('x509', '-noout', '-text', '-in', join(dir, 'ca.pem'))).out;
    assert.match(ca, /CA:TRUE, pathlen:0/);
    assert.match(ca, new RegExp(`Permitted:\\s+IP:${ADDRESS.replaceAll('.', '\\.')}/255\\.255\\.255\\.255\\s+DNS:invalid\\s`), 'one address, and no DNS name');
  });

  test('stored owner-only, with the server’s private key and never the CA’s', async () => {
    const file = join(await scratch(), 'phone-tls.json');
    const kept = await (await loadPhoneTls({ file })).for(ADDRESS);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const stored = await Bun.file(file).text();
    assert.equal(stored.match(/BEGIN [A-Z ]*PRIVATE KEY/g)?.length, 1, 'one private key');
    const spki = /** @type {const} */ ({ type: 'spki', format: 'der' });
    assert.deepEqual(createPublicKey(createPrivateKey(kept.key)).export(spki), new X509Certificate(kept.cert).publicKey.export(spki), 'the server certificate’s');
  });

  test('kept for its address across a restart; a new CA for another address, or near its end', async () => {
    const file = join(await scratch(), 'phone-tls.json');
    let now = new Date('2026-12-02T00:00:00Z');
    const first = await (await loadPhoneTls({ file, now: () => now })).for(ADDRESS);
    const store = await loadPhoneTls({ file, now: () => now });
    assert.deepEqual(await store.for(ADDRESS), first, 'the CA on the phone outlives a restart');
    const moved = await store.for(OTHER);
    assert.notEqual(fingerprint(moved.ca), fingerprint(first.ca));
    assert.ok(new X509Certificate(moved.cert).checkIP(OTHER));
    now = new Date(Date.parse(moved.notAfter) - 29 * 24 * 60 * 60 * 1000);
    const renewed = await store.for(OTHER);
    assert.notEqual(fingerprint(renewed.ca), fingerprint(moved.ca));
    assert.ok(Date.parse(renewed.notAfter) > Date.parse(moved.notAfter));
  });

  test('an unreadable file stops the daemon instead of issuing a CA the phone does not have', async () => {
    const file = join(await scratch(), 'phone-tls.json');
    await writeFile(file, `{"address": "${ADDRESS}"`);
    await assert.rejects(loadPhoneTls({ file }), /is not a phone certificate file this daemon can read; fix it or move it away/);
  });
});
