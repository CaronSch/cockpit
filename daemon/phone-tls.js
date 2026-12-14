/**
 * The phone's HTTPS (remote.js): a certificate for the Mac's tailnet address and its MagicDNS
 * name, signed by a certificate authority of this Mac's own, which the phone installs once.
 * Nothing is public: Tailscale's own certificates would put the Mac's name in Certificate
 * Transparency logs. The name is what the phone's page is opened at: its passkey (phone-lock.js)
 * cannot be made for an address.
 *
 * The CA's private key lives only in `issuePhoneTls` while it signs: it is never written,
 * returned or kept, so the CA can vouch for nothing but the one certificate it signed, whatever
 * the client does with the CA's name constraints (one IPv4 address and the one MagicDNS name).
 * Keeping it, to renew without a reinstall say,
 * would make the phone trust whatever it signs later: renewing issues a new CA. The server's own
 * key is kept, owner-only, with the certificates in `phone-tls.json` in the state directory; a new
 * tailnet address or name gets a new CA, which the phone installs again.
 *
 * Certificates are DER-encoded here (X.509 v3, ECDSA P-256 with SHA-256), as node:crypto makes
 * keys and signatures but no certificates.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { loadStateFile } from './state-file.js';
/** @import { KeyObject } from 'node:crypto' */

/** How long a certificate is valid: renewing means installing a new CA on the phone. */
const VALID_MS = 10 * 365 * 24 * 60 * 60 * 1000;
/** Issued again this long before it ends. */
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;
/** A little before now, for a phone whose clock runs behind. */
const BACKDATE_MS = 24 * 60 * 60 * 1000;

/**
 * The phone's certificates for `address` and `dnsName` (empty in a file kept before the name was certified): the CA
 * certificate the phone installs, and the server's certificate and private key (PEM), valid until
 * `notAfter` (ISO).
 * @typedef {{ address: string, dnsName: string, ca: string, cert: string, key: string, notAfter: string }} PhoneTls
 */

/** DER length octets. @param {number} n */
function length(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
/** @param {number} tag @param {...Buffer} parts */
function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}
/** @param {...Buffer} parts */
const sequence = (...parts) => tlv(0x30, ...parts);
/** A non-negative INTEGER from its big-endian bytes. @param {Buffer} bytes */
const integer = (bytes) => tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
/** @param {string} dotted */
function oid(dotted) {
  const [first, second, ...rest] = dotted.split('.').map(Number);
  const out = [40 * first + second];
  for (const n of rest) {
    const groups = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) groups.unshift(0x80 | (v & 0x7f));
    out.push(...groups);
  }
  return tlv(0x06, Buffer.from(out));
}
/** A BIT STRING of whole bytes (keys, signatures). @param {Buffer} bytes */
const bitString = (bytes) => tlv(0x03, Buffer.from([0]), bytes);
/** A named-bit BIT STRING of one byte, its trailing zero bits unused, as DER wants. @param {number} byte */
const namedBits = (byte) => tlv(0x03, Buffer.from([Math.min(7, 31 - Math.clz32(byte & -byte)), byte]));
/** @param {Buffer} bytes */
const octetString = (bytes) => tlv(0x04, bytes);
/** UTCTime until 2049, GeneralizedTime after, as RFC 5280 says. @param {Date} date */
function time(date) {
  const digits = date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${digits.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${digits}Z`));
}
/** A Name of an organisation and a common name. @param {string} commonName */
const name = (commonName) =>
  sequence(
    tlv(0x31, sequence(oid('2.5.4.10'), tlv(0x0c, Buffer.from('Cockpit')))),
    tlv(0x31, sequence(oid('2.5.4.3'), tlv(0x0c, Buffer.from(commonName)))),
  );
/** @param {string} id @param {boolean} critical @param {Buffer} value */
const extension = (id, critical, value) => sequence(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), octetString(value));
/** @param {string} address dotted IPv4 */
const ipv4Bytes = (address) => Buffer.from(address.split('.').map(Number));

const ECDSA_SHA256 = sequence(oid('1.2.840.10045.4.3.2'));
const KEY_USAGE_DIGITAL_SIGNATURE = 0x80;
const KEY_USAGE_CERT_AND_CRL_SIGN = 0x06;

/**
 * A certificate, signed with `signer`.
 * @param {{ issuer: Buffer, subject: Buffer, publicKey: KeyObject, signer: KeyObject, notBefore: Date, notAfter: Date, extensions: Buffer[] }} fields
 */
function certificate({ issuer, subject, publicKey, signer, notBefore, notAfter, extensions }) {
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40; // positive, and no leading zero byte
  const tbs = sequence(
    tlv(0xa0, integer(Buffer.from([2]))),
    integer(serial),
    ECDSA_SHA256,
    issuer,
    sequence(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, sequence(...extensions)),
  );
  return sequence(tbs, ECDSA_SHA256, bitString(sign('sha256', tbs, signer)));
}

/** @param {KeyObject} publicKey */
const keyId = (publicKey) => createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest().subarray(0, 20);
/** @param {Buffer} der */
const pem = (der) => `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{64}/g, '$&\n').replace(/\n$/, '')}\n-----END CERTIFICATE-----\n`;

/**
 * New certificates for `address` and `dnsName`, from a CA made for them and then dropped.
 * @param {string} address the Mac's tailnet IPv4 @param {string} dnsName its MagicDNS name
 * @param {Date} [now] @returns {PhoneTls}
 */
export function issuePhoneTls(address, dnsName, now = new Date()) {
  const notBefore = new Date(now.getTime() - BACKDATE_MS);
  const notAfter = new Date(now.getTime() + VALID_MS);
  const ca = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const server = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const caName = name('Cockpit phone access');
  const caCert = certificate({
    issuer: caName,
    subject: caName,
    publicKey: ca.publicKey,
    signer: ca.privateKey,
    notBefore,
    notAfter,
    extensions: [
      extension('2.5.29.19', true, sequence(tlv(0x01, Buffer.from([0xff])), integer(Buffer.from([0])))),
      extension('2.5.29.15', true, namedBits(KEY_USAGE_CERT_AND_CRL_SIGN)),
      // Permitted: this address alone (address, then mask), and the MagicDNS name.
      extension(
        '2.5.29.30',
        true,
        sequence(tlv(0xa0, sequence(tlv(0x87, ipv4Bytes(address), Buffer.from([255, 255, 255, 255]))), sequence(tlv(0x82, Buffer.from(dnsName))))),
      ),
      extension('2.5.29.14', false, octetString(keyId(ca.publicKey))),
    ],
  });
  const serverCert = certificate({
    issuer: caName,
    // Not a hostname: some verifiers (LibreSSL) hold a host-like common name to the DNS constraint.
    subject: name('Cockpit phone'),
    publicKey: server.publicKey,
    signer: ca.privateKey,
    notBefore,
    notAfter,
    extensions: [
      extension('2.5.29.19', true, sequence()),
      extension('2.5.29.15', true, namedBits(KEY_USAGE_DIGITAL_SIGNATURE)),
      extension('2.5.29.37', false, sequence(oid('1.3.6.1.5.5.7.3.1'))),
      extension('2.5.29.17', false, sequence(tlv(0x87, ipv4Bytes(address)), tlv(0x82, Buffer.from(dnsName)))),
      extension('2.5.29.35', false, sequence(tlv(0x80, keyId(ca.publicKey)))),
    ],
  });
  return {
    address,
    dnsName,
    ca: pem(caCert),
    cert: pem(serverCert),
    key: String(server.privateKey.export({ type: 'pkcs8', format: 'pem' })),
    notAfter: notAfter.toISOString(),
  };
}

/** A PEM certificate's DER bytes. @param {string} certPem */
export const certificateDer = (certPem) => Buffer.from(certPem.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64');

/** A certificate's SHA-256 fingerprint as Android shows it: colon-separated uppercase hex. @param {string} certPem */
export const fingerprint = (certPem) =>
  createHash('sha256')
    .update(certificateDer(certPem))
    .digest('hex')
    .toUpperCase()
    .replace(/..(?!$)/g, '$&:');

/** @param {any} data @returns {PhoneTls | null} */
function readPhoneTls(data) {
  // A file from before the name was certified has no `dnsName`: issued for none.
  const { address, dnsName = '', ca, cert, key, notAfter } = data ?? {};
  const isCert = (/** @type {unknown} */ v) => typeof v === 'string' && v.startsWith('-----BEGIN CERTIFICATE-----');
  if (typeof address !== 'string' || typeof dnsName !== 'string' || !isCert(ca) || !isCert(cert) || typeof key !== 'string' || !key.startsWith('-----BEGIN PRIVATE KEY-----')) return null;
  if (typeof notAfter !== 'string' || Number.isNaN(Date.parse(notAfter))) return null;
  return { address, dnsName, ca, cert, key, notAfter };
}

/**
 * The phone's certificates, kept in `file`: those for an address and name are issued once and
 * kept until either changes or they near their end. An unreadable file stops the daemon, as every
 * state file does (state-file.js), rather than being replaced by a CA the phone does not have.
 * @param {{ file: string, now?: () => Date }} options
 */
export async function loadPhoneTls({ file, now = () => new Date() }) {
  const store = await loadStateFile({ file, what: 'a phone certificate file', initial: /** @type {PhoneTls | null} */ (null), read: readPhoneTls, write: (value) => value ?? {} });
  return {
    /**
     * The certificates for `address` and `dnsName`, issued and kept first if there are none for them yet.
     * @param {string} address @param {string} dnsName @returns {Promise<PhoneTls>}
     */
    async for(address, dnsName) {
      const kept = store.get();
      if (kept && kept.address === address && kept.dnsName === dnsName && Date.parse(kept.notAfter) - now().getTime() > RENEW_BEFORE_MS) return kept;
      const issued = issuePhoneTls(address, dnsName, now());
      await store.set(issued);
      return issued;
    },
    /**
     * New certificates, from a new CA, for the address and name kept: a phone that went past a
     * certificate warning, or lost the CA, installs this one. Throws while none are kept.
     * @returns {Promise<PhoneTls>}
     */
    async renew() {
      const kept = store.get();
      if (!kept) throw new Error('no phone certificate to renew');
      const issued = issuePhoneTls(kept.address, kept.dnsName, now());
      await store.set(issued);
      return issued;
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadPhoneTls>>} PhoneTlsStore */
