/**
 * The guard on deep research's gatherers (daemon/research/gatherer-guard.js): a gatherer reads
 * pages a search chose, so what it may read and write is all a hostile page can make it do.
 */
import { expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { refusal } from '../daemon/research/gatherer-guard.js';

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
