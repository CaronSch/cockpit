import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, issueRemoteTls, loadRemoteTls } from '../daemon/remote-tls.js';

const ADDRESS = '100.101.102.103';
const OTHER = '100.101.102.104';
const NAME = 'mac.example.ts.net';

const scratch = () => mkdtemp(join(tmpdir(), 'remote-tls-'));

/** Uses openssl because Bun's TLS client cannot check name constraints. @param {...string} args @returns {Promise<{ code: number, out: string }>} */
async function openssl(...args) {
  const proc = Bun.spawn(['openssl', ...args], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out: out + err };
}

describe('the phone’s certificates', () => {
  test('the server certificate verifies under the CA for its address and name alone, and the CA is limited to those', async () => {
    const dir = await scratch();
    const tls = issueRemoteTls(ADDRESS, NAME);
    await writeFile(join(dir, 'ca.pem'), tls.ca);
    await writeFile(join(dir, 'cert.pem'), tls.cert);
    /** @param {string} flag @param {string} value */
    const verify = (flag, value) => openssl('verify', '-CAfile', join(dir, 'ca.pem'), '-purpose', 'sslserver', flag, value, join(dir, 'cert.pem'));
    for (const [flag, value] of [['-verify_ip', ADDRESS], ['-verify_hostname', NAME]]) {
      const good = await verify(flag, value);
      assert.equal(good.code, 0, `${value}: ${good.out}`);
    }
    assert.notEqual((await verify('-verify_ip', OTHER)).code, 0, 'not for another address');
    assert.notEqual((await verify('-verify_hostname', 'other.example.ts.net')).code, 0, 'not for another name');
    const ca = (await openssl('x509', '-noout', '-text', '-in', join(dir, 'ca.pem'))).out;
    assert.match(ca, /CA:TRUE, pathlen:0/);
    assert.match(ca, new RegExp(`Permitted:\\s+IP:${ADDRESS.replaceAll('.', '\\.')}/255\\.255\\.255\\.255\\s+DNS:${NAME.replaceAll('.', '\\.')}\\s`), 'one address, one name');
  });

  test('the server certificate is valid for at most 825 days, past which Apple devices refuse it', () => {
    const cert = new X509Certificate(issueRemoteTls(ADDRESS, NAME).cert);
    assert.ok(Date.parse(cert.validTo) - Date.parse(cert.validFrom) <= 825 * 24 * 60 * 60 * 1000, `${cert.validFrom} to ${cert.validTo}`);
  });

  test('stored owner-only, with the server’s private key and never the CA’s', async () => {
    const file = join(await scratch(), 'remote-tls.json');
    const kept = await (await loadRemoteTls({ file })).for(ADDRESS, NAME);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const stored = await Bun.file(file).text();
    assert.equal(stored.match(/BEGIN [A-Z ]*PRIVATE KEY/g)?.length, 1, 'one private key');
    const spki = /** @type {const} */ ({ type: 'spki', format: 'der' });
    assert.deepEqual(createPublicKey(createPrivateKey(kept.key)).export(spki), new X509Certificate(kept.cert).publicKey.export(spki), 'the server certificate’s');
  });

  test('kept for its address and name across a restart; a new CA for another address or name, or near its end', async () => {
    const file = join(await scratch(), 'remote-tls.json');
    let now = new Date('2026-12-02T00:00:00Z');
    const first = await (await loadRemoteTls({ file, now: () => now })).for(ADDRESS, NAME);
    const store = await loadRemoteTls({ file, now: () => now });
    assert.deepEqual(await store.for(ADDRESS, NAME), first, 'the CA on the phone outlives a restart');
    const renamed = await store.for(ADDRESS, 'other.example.ts.net');
    assert.notEqual(fingerprint(renamed.ca), fingerprint(first.ca));
    assert.ok(new X509Certificate(renamed.cert).checkHost('other.example.ts.net'));
    const moved = await store.for(OTHER, NAME);
    assert.notEqual(fingerprint(moved.ca), fingerprint(renamed.ca));
    assert.ok(new X509Certificate(moved.cert).checkIP(OTHER));
    now = new Date(Date.parse(moved.notAfter) - 29 * 24 * 60 * 60 * 1000);
    const renewed = await store.for(OTHER, NAME);
    assert.notEqual(fingerprint(renewed.ca), fingerprint(moved.ca));
    assert.ok(Date.parse(renewed.notAfter) > Date.parse(moved.notAfter));
  });

  test('a file kept before the name was certified is read, and its address gets a new CA for the name', async () => {
    const file = join(await scratch(), 'remote-tls.json');
    const { dnsName, ...before } = issueRemoteTls(ADDRESS, NAME);
    await writeFile(file, JSON.stringify(before));
    const store = await loadRemoteTls({ file });
    assert.deepEqual(await store.for(ADDRESS, ''), { ...before, dnsName: '' }, 'read, as issued for no name');
    const named = await store.for(ADDRESS, NAME);
    assert.notEqual(fingerprint(named.ca), fingerprint(before.ca));
    assert.ok(new X509Certificate(named.cert).checkHost(NAME));
  });

  test('an unreadable file stops the daemon instead of issuing a CA the phone does not have', async () => {
    const file = join(await scratch(), 'remote-tls.json');
    await writeFile(file, `{"address": "${ADDRESS}"`);
    await assert.rejects(loadRemoteTls({ file }), /is not a remote access certificate file this daemon can read; fix it or move it away/);
  });
});
