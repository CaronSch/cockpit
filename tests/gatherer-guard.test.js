/**
 * The guard on deep research's gatherers (daemon/research/gatherer-guard.js): a gatherer reads
 * pages a search chose, so what it may read and write is all a hostile page can make it do.
 */
import { expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { refusal } from '../daemon/research/gatherer-guard.js';

const root = join(homedir(), 'research');
const where = { cwd: join(root, 'heat-pumps'), artifacts: new Set(['7']), root };
/** @param {string} tool @param {string} path */
const allowed = (tool, path) => refusal(tool, { path }, where) === null;

test('a gatherer writes only under ~/research/, and never through an internal URL', () => {
  for (const path of ['~/research/heat-pumps/sources/1-costs.md', join(root, 'heat-pumps/sources/2-grants.md'), 'sources/3-noise.md']) {
    expect(allowed('write', path)).toBe(true);
  }
  for (const path of ['~/.zshrc', '/etc/hosts', '~/research/../.ssh/authorized_keys', '../../.zshrc', '~/research', '~/researchers/x.md', 'proc://3/kill', 'xd://some_tool', 'agent://0-Main', 'https://example.org/x', '']) {
    expect(allowed('write', path)).toBe(false);
  }
});

test('a gatherer reads the public web, the rest of a page it read, and the files under ~/research/', () => {
  for (const path of ['https://www.gov.uk/heat-pumps', 'http://example.org/a:raw', 'artifact://7:raw:401-800', '~/research/heat-pumps/brief.md:1-40', 'sources/1-costs.md']) {
    expect(allowed('read', path)).toBe(true);
  }
  for (const path of ['~/.ssh/id_rsa', '/etc/passwd', '~/research/../.aws/credentials', 'file:///etc/passwd', 'http://localhost:4777/api', 'http://169.254.169.254/latest/meta-data/', 'http://intranet/wiki', 'artifact://8', 'local://notes.md', 'cfg://task', 'issue://12', 'skill://cockpit-research']) {
    expect(allowed('read', path)).toBe(false);
  }
});
