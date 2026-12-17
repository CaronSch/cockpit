/** Tests for the quote check: what counts as a quoted passage being on its page, and as a page read. */
import { expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quoteCheck, refusedUrl } from '../daemon/research/skills/cockpit-research/quote-check.js';

test('only the public web is read: no local, numeric, intranet or credentialed address', () => {
  for (const url of [
    'https://example.org/page',
    'http://sub.example.co.uk/a/b?c=d#e',
    'https://www.ft.com/content/abc',
    'https://example.org./trailing-dot-is-still-public',
  ]) expect(refusedUrl(url)).toBeNull();
  for (const url of [
    'file:///etc/passwd',
    'ftp://example.org/x',
    'http://localhost/x',
    'http://cockpit.localhost/?token=abc',
    'http://printer.local/x',
    'http://db.internal/x',
    'http://intranet/x',
    'http://127.0.0.1/x',
    'http://2130706433/x', // 127.0.0.1 as one number
    'http://0x7f.0.0.1/x',
    'http://0177.0.0.1/x',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.0.1/',
    'http://[::1]/x',
    'http://[::ffff:127.0.0.1]/x',
    'https://example.org:8443/x',
    'https://user:pass@example.org/x',
    'not a url',
  ]) expect(refusedUrl(url)).not.toBeNull();
});

/** @param {[string, string][]} findings @param {import('../daemon/research/skills/cockpit-research/quote-check.js').Read} read */
async function checkRun(findings, read) {
  const dir = await mkdtemp(join(tmpdir(), 'quote-check-test-'));
  try {
    await mkdir(join(dir, 'sources'));
    const notes = findings.map(([url, quote], i) => `### Finding ${i + 1}\n- URL: ${url}\n- Quote: ${quote}\n`);
    await writeFile(join(dir, 'sources', '1-notes.md'), ['# Notes', '', '## Findings', '', ...notes].join('\n'));
    return await quoteCheck(dir, read);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('a URL that is not the public web is never handed to the read tool, and its finding is not citable', async () => {
  /** @type {string[]} */
  const asked = [];
  const out = await checkRun(
    [
      ['https://example.org/page', 'The public page says that the quoted passage is present on it.'],
      ['http://127.0.0.1:4777/api/secret', 'The private page says that the quoted passage is present on it.'],
    ],
    async (path) => {
      asked.push(path);
      return { text: 'The public page says that the quoted passage is present on it.', details: { method: 'native' } };
    },
  );
  expect(asked).toEqual(['https://example.org/page']);
  expect(out).toContain('1 verbatim');
  expect(out).toContain('1 page not fetched');
  expect(out).toContain('not read: the host is an IP address');
});
