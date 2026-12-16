/**
 * The guard on deep research's gatherers (daemon/research/gatherer-guard.js): a gatherer reads
 * pages a search chose, so what it may read and write is all a hostile page can make it do.
 */
import { expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { refusal, refusedLanding } from '../daemon/research/gatherer-guard.js';

const root = join(homedir(), 'research');
const where = { artifacts: new Set(['7']), root };
/** @param {string} tool @param {string} path */
const allowed = (tool, path) => refusal(tool, { path }, where) === null;

test('a gatherer writes only a file named in full under ~/research/, never through an internal URL', () => {
  for (const path of ['~/research/heat-pumps/sources/1-costs.md', join(root, 'heat-pumps/sources/2-grants.md')]) {
    expect(allowed('write', path)).toBe(true);
  }
  for (const path of ['~/.zshrc', '/etc/hosts', '~/research/../.ssh/authorized_keys', 'sources/3-noise.md', '../../.zshrc', '@~/.zshrc', '~/research', '~/researchers/x.md', '~/research/a.md;/etc/hosts', 'proc://3/kill', 'xd://some_tool', 'agent://0-Main', 'https://example.org/x', '']) {
    expect(allowed('write', path)).toBe(false);
  }
});

test('a gatherer reads one public page, the rest of a page it read, or one file under ~/research/', () => {
  for (const path of ['https://www.gov.uk/heat-pumps', 'https://en.wikipedia.org/wiki/Washington,_D.C.', 'http://example.org/a:raw', 'artifact://7:raw:401-800', '~/research/heat-pumps/brief.md:1-40']) {
    expect(allowed('read', path)).toBe(true);
  }
  for (const path of [
    '~/.ssh/id_rsa',
    '/etc/passwd',
    '~/research/../.aws/credentials',
    'sources/1-costs.md',
    '@/etc/passwd',
    '"~/.ssh/id_rsa"',
    'file:///etc/passwd',
    'http://localhost:4777/api',
    'http://169.254.169.254/latest/meta-data/',
    'http://intranet/wiki',
    'artifact://8',
    'local://notes.md',
    'cfg://task',
    'skill://cockpit-research',
    // omp reads each part of a list, with no call of its own to judge.
    '~/research/x/none.md;/etc/hosts',
    '~/research/x/none.md,/etc/hosts',
    '~/research/x/none.md /etc/hosts',
    '~/research/{a,../../.ssh}/id_rsa',
    '~/research/x/a.md:conflict://3',
    'artifact://7;artifact://8',
    'artifact://7;local://notes.md',
    'https://example.org/a;/etc/hosts',
  ]) {
    expect(allowed('read', path)).toBe(false);
  }
});

test('a gatherer has only its own tools, however omp came to offer it more', () => {
  for (const tool of ['web_search', 'yield']) expect(refusal(tool, {}, where)).toBeNull();
  for (const tool of ['bash', 'edit', 'eval', 'mcp__github_create_issue', 'telegram', 'task', 'fetch', '']) expect(refusal(tool, {}, where)).not.toBeNull();
});

test('a page that leads to the Mac or its network, by a redirect or by DNS, is taken back', async () => {
  /** @param {string[]} addresses */
  const dns = (...addresses) => async () => addresses.map((address) => ({ address }));
  expect(await refusedLanding('https://www.gov.uk/heat-pumps', dns('151.101.0.144', '2a04:4e42::144'))).toBeNull();
  for (const url of ['http://127.0.0.1:11434/api/tags', 'http://localhost/', 'https://router.lan/', 'https://example.org:8443/']) {
    expect(await refusedLanding(url, dns('93.184.216.34'))).not.toBeNull();
  }
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.101.102.103', '0.0.0.0', '::1', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:192.168.1.1']) {
    expect(await refusedLanding('https://rebind.example.org/', dns('93.184.216.34', address))).not.toBeNull();
  }
  expect(await refusedLanding('https://gone.example.org/', async () => { throw new Error('ENOTFOUND'); })).not.toBeNull();
});
