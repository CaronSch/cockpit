import { expect, test } from 'bun:test';
import { fileRefOf, splitFileRefs } from '../src/files/file-refs.js';

/** @param {string} text */
const refs = (text) => splitFileRefs(text).flatMap((run) => ('path' in run ? [`${run.folder ? 'dir' : 'file'}:${run.path}`] : []));

test('folders named the way people name them are taken, beside files', () => {
  expect(refs('Pull it into ~/cockpit and see src/omp/ and /tmp/omp-src/README.md.')).toEqual(['dir:~/cockpit', 'dir:src/omp/', 'file:/tmp/omp-src/README.md']);
  expect(refs('in /tmp. Also ./a, ../b/, .github/ and ~/.config')).toEqual(['dir:/tmp', 'dir:./a', 'dir:../b/', 'dir:.github/', 'dir:~/.config']);
  expect(fileRefOf('~/cockpit')?.folder).toBe(true);
});

test('slashes in prose, routes, repos and URLs are not folders', () => {
  expect(refs('GET /api/files and/or CaronSch/cockpit 1/2 2026/12/18 https://x.y/z/ w/ the ~ 3 . ..')).toEqual([]);
  expect(refs('/Users/ben/x.png')).toEqual([]);
  expect(fileRefOf('/api/files')).toBeNull();
});
