import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { isTailnetAddress, ownDevices } from '../daemon/remote.js';

describe('isTailnetAddress', () => {
  test('100.64.0.0/10, end to end, is the tailnet: whois is asked about these only', () => {
    for (const address of ['100.64.0.0', '100.64.0.1', '100.100.100.100', '100.127.255.255']) assert.equal(isTailnetAddress(address), true, address);
  });

  test('just outside it, and anything not an IPv4, is not', () => {
    for (const address of ['100.63.255.255', '100.128.0.0', '10.0.0.5', '192.168.1.20', '127.0.0.1', 'fd7a::1', '::ffff:100.64.0.1', '100.64.0']) {
      assert.equal(isTailnetAddress(address), false, address);
    }
  });
});

describe('ownDevices', () => {
  test('lists only the peers of this computer’s owner that carry no tag, never this computer, by MagicDNS name', () => {
    const peer = (/** @type {object} */ given) => ({ TailscaleIPs: ['100.64.0.9', 'fd7a::9'], DNSName: 'x.example.ts.net.', OS: 'linux', Online: true, UserID: 1, ...given });
    const status = {
      Self: { UserID: 1, TailscaleIPs: ['100.64.0.1'], DNSName: 'mac.example.ts.net.' },
      Peer: {
        a: peer({ TailscaleIPs: ['100.64.0.2'], DNSName: 'iphone-13.example.ts.net.', HostName: 'localhost', OS: 'iOS' }),
        b: peer({ TailscaleIPs: ['100.64.0.3'], DNSName: 'macbook-air-10.example.ts.net.', OS: 'macOS', Online: false }),
        c: peer({ UserID: 2 }),
        d: peer({ Tags: ['tag:server'] }),
        e: peer({ TailscaleIPs: ['fd7a::5'] }),
      },
    };
    assert.deepEqual(ownDevices(status), [
      { address: '100.64.0.2', name: 'iphone-13', os: 'iOS', online: true },
      { address: '100.64.0.3', name: 'macbook-air-10', os: 'macOS', online: false },
    ]);
  });
});
