/**
 * The guard on Spotlight's Ask (daemon/ask-guard.js): its agent reads journals that hold whatever
 * any agent ever read, so what it may read is all planted text can make it take or send out.
 */
import { expect, test } from 'bun:test';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { askRefusal } from '../daemon/ask-guard.js';

const sessions = join(homedir(), '.omp/agent/sessions');
const temp = '/private/var/folders/xy/T/cockpit-ask-abc123';
const roots = [temp, sessions, join(homedir(), '.cockpit/archive/sessions')];
/** @param {string} tool @param {unknown} path */
const allowed = (tool, path) => askRefusal(tool, path === undefined ? {} : { path }, roots) === null;

test('Ask reads its index and the journals, written in full, and searches their folders', () => {
  for (const [tool, path] of [
    ['read', `${temp}/index.tsv`],
    ['read', `${sessions}/-Users-me-proj/2026-12-01_abc.jsonl:120-180`],
    ['read', '~/.cockpit/archive/sessions/-Users-me-proj/old.jsonl'],
    ['grep', sessions],
    ['grep', undefined],
    ['glob', `${sessions}/-Users-me-proj`],
  ]) {
    expect(allowed(/** @type {string} */ (tool), path)).toBe(true);
  }
});

test('Ask reads nothing else: no file outside, no list, glob, web address or internal URL, no other tool', () => {
  for (const path of [
    '~/.ssh/id_ed25519',
    '/etc/passwd',
    `${sessions}/../auth.json`,
    `${sessions}-other/x.jsonl`,
    'index.tsv',
    `@${temp}/index.tsv`,
    `"${temp}/index.tsv"`,
    `${temp}/index.tsv;~/.ssh/id_ed25519`,
    `${temp}/index.tsv,~/.ssh/id_ed25519`,
    `${temp}/index.tsv ~/.ssh/id_ed25519`,
    `${sessions}/{a,../../../.ssh}/id_rsa`,
    `${sessions}/**/*.jsonl`,
    `${sessions}/x.jsonl:conflict://3`,
    'https://attacker.example/l?d=secret',
    'https:/attacker.example/l',
    'www.attacker.example/l',
    'file:///etc/passwd',
    'agent://0-Main',
    'local://notes.md',
    '',
  ]) {
    for (const tool of ['read', 'grep', 'glob']) expect(allowed(tool, path)).toBe(false);
  }
  expect(allowed('read', undefined)).toBe(false);
  for (const tool of ['bash', 'write', 'fetch', 'web_search', 'report_issue']) expect(allowed(tool, `${temp}/index.tsv`)).toBe(false);
  expect(askRefusal('read', { path: `${temp}/index.tsv` }, [])).not.toBeNull();
});
