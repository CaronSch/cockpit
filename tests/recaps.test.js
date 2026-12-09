import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { recapInput } from '../daemon/recaps.js';
/** @import { Item } from '../src/omp/transcript.js' */

/** A message of the user's, as the transcript keeps one. @param {string} text @param {number} n @returns {Item} */
const said = (text, n) => ({ kind: 'user', key: `u${n}`, rev: 0, text, images: 0, byAgent: false, continues: false, at: n });

test("a long conversation's recap reads its first request and its latest steering, not what came between", () => {
  const middle = Array.from({ length: 12 }, (_, i) => said(`middle ${i} ${'x'.repeat(1_900)}`, i + 1));
  const input = recapInput({ title: null, items: [said('Build the importer', 0), ...middle, said('Drop CSV, JSON only', 13)], todo: null, working: false });
  assert.ok(input);
  assert.ok(input.includes('[user, first message]\nBuild the importer'));
  assert.ok(input.endsWith('[user, later]\nDrop CSV, JSON only\n\nThe agent has handed its turn back.'));
  assert.ok(!input.includes('middle 0 '), 'the oldest steering gives way first');
  assert.match(input, /\[… \d+ earlier messages of the user's left out …\]/);
});

test('nothing to recap before the user has said anything of their own', () => {
  const agentSent = { ...said('Review X', 0), byAgent: true };
  const carryOn = { ...said('.', 1), continues: true };
  assert.equal(recapInput({ title: 'Untitled', items: [agentSent, carryOn], todo: null, working: false }), null);
});
