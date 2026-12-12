#!/usr/bin/env bun
/**
 * Scripted stand-in for Tailscale's CLI (`tailscale`), for daemon and browser tests of Phone
 * access (daemon/remote.js): it answers `status --json`, `whois --json <address>` and Taildrop's
 * `file cp` in the shapes of Tailscale 1.104, in the fields the daemon reads.
 *
 * - `status --json` prints `$FAKE_TAILSCALE_STATUS_FILE`'s contents (re-read on every call, so a
 *   test can stop and start "Tailscale"), else `$FAKE_TAILSCALE_STATUS`, else a running node
 *   at 127.0.0.1 named mac.example.ts.net, owned by owner@example.com.
 * - `whois --json <address>` looks the address up in `$FAKE_TAILSCALE_PEERS` (JSON:
 *   `{ "<address>": { "login": string, "tags"?: string[] } }`, by default 127.0.0.1 is the
 *   owner's) and prints who it is; an address not there fails as the real CLI does, with
 *   `peer not found` and exit 1. `$FAKE_TAILSCALE_WHOIS_DELAY_MS` makes it answer that late.
 * - `file cp --targets` prints `$FAKE_TAILSCALE_FILE_TARGETS`, else an online `phone` at
 *   100.64.0.2 and an offline `tablet` at 100.64.0.3, one `<address>\t<name>[\t<why>]` line each.
 *   `file cp --name <name> - <address>:` writes what it reads to
 *   `$FAKE_TAILSCALE_FILES/<address>/<name>`; an address not among the targets fails.
 * - `$FAKE_TAILSCALE_LOG`, when set, names a file each call appends its arguments to, one line
 *   per call, so a test can count the lookups.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
if (process.env.FAKE_TAILSCALE_LOG) appendFileSync(process.env.FAKE_TAILSCALE_LOG, `${args.join(' ')}\n`);

const DEFAULT_STATUS = {
  BackendState: 'Running',
  Self: { TailscaleIPs: ['127.0.0.1', 'fd7a::1'], DNSName: 'mac.example.ts.net.', UserID: 1 },
  CurrentTailnet: { MagicDNSEnabled: true },
  User: { 1: { LoginName: 'owner@example.com', DisplayName: 'Owner' } },
};
const DEFAULT_PEERS = { '127.0.0.1': { login: 'owner@example.com' } };
const FILE_TARGETS = process.env.FAKE_TAILSCALE_FILE_TARGETS ?? '100.64.0.2\tphone\n100.64.0.3\ttablet\toffline; last seen 5m0s ago\n';

/** @param {string} message @returns {never} */
function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

if (args[0] === 'status' && args[1] === '--json') {
  const file = process.env.FAKE_TAILSCALE_STATUS_FILE;
  process.stdout.write(file ? readFileSync(file, 'utf8') : (process.env.FAKE_TAILSCALE_STATUS ?? JSON.stringify(DEFAULT_STATUS)));
} else if (args[0] === 'whois' && args[1] === '--json' && args[2]) {
  const delay = Number(process.env.FAKE_TAILSCALE_WHOIS_DELAY_MS);
  if (delay > 0) await Bun.sleep(delay);
  /** @type {Record<string, { login: string, tags?: string[] }>} */
  const peers = process.env.FAKE_TAILSCALE_PEERS ? JSON.parse(process.env.FAKE_TAILSCALE_PEERS) : DEFAULT_PEERS;
  const peer = peers[args[2]] ?? fail('peer not found');
  const node = { Name: `${peer.login.split('@')[0]}-device.example.ts.net.`, ...(peer.tags ? { Tags: peer.tags } : {}) };
  process.stdout.write(JSON.stringify({ Node: node, UserProfile: { LoginName: peer.login, DisplayName: peer.login.split('@')[0] } }));
} else if (args[0] === 'file' && args[1] === 'cp' && args[2] === '--targets') {
  process.stdout.write(FILE_TARGETS);
} else if (args[0] === 'file' && args[1] === 'cp' && args[2] === '--name' && args[3] && args[4] === '-' && args[5]?.endsWith(':')) {
  const address = args[5].slice(0, -1);
  if (!FILE_TARGETS.split('\n').some((line) => line.split('\t')[0] === address)) fail(`invalid target ${address}`);
  const dir = join(process.env.FAKE_TAILSCALE_FILES ?? fail('fake tailscale: FAKE_TAILSCALE_FILES is not set'), address);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, args[3]), Buffer.from(await Bun.stdin.arrayBuffer()));
} else {
  fail(`fake tailscale: unknown command: ${args.join(' ')}`);
}
