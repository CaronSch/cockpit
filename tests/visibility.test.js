import { describe, expect, test } from 'bun:test';
import { foldTurns } from '../src/omp/visibility.js';

/** @param {string} key @param {number} at */
const prompt = (key, at) => ({ kind: 'user', key, rev: 0, text: key, images: 0, byAgent: false, continues: false, withAnswer: false, at });
/** @param {string} key @param {number} at @param {'toolUse' | 'stop'} stopReason @param {boolean} [ended] */
const said = (key, at, stopReason, ended = true) => ({ kind: 'assistant', key, rev: 0, blocks: [{ kind: 'text', text: key }], stopReason, errorMessage: null, model: null, ended, at });
/** @param {string} key */
const work = (key) => ({ kind: 'work', key, rev: '', parts: [{ kind: 'tool', key: `${key}:t`, rev: 0, toolCallId: key }] });
/** @param {string} key */
const note = (key) => ({ kind: 'note', key, rev: 0, level: 'info', source: 'async', text: key, detail: null, hidden: false });

/** @param {any[]} items */
const shape = (items) => items.map((i) => (i.kind === 'turn' ? `fold(${i.parts.map((/** @type {any} */ p) => p.key).join(',')};${i.ms};${i.steps})` : i.key));

describe('foldTurns', () => {
  test('folds the work and narration before the response, timed from the prompt to it', () => {
    const items = [prompt('p', 1000), work('w1'), said('n', 2000, 'toolUse'), work('w2'), said('r', 9000, 'stop')];
    expect(shape(foldTurns(/** @type {any} */ (items), false))).toEqual(['p', 'fold(w1,n,w2;8000;2)', 'r']);
  });

  test('an interim response ends a fold: each stretch folds before the response it led to', () => {
    const items = [prompt('p', 0), work('w1'), said('r1', 5000, 'stop'), note('async'), work('w2'), said('r2', 12000, 'stop')];
    expect(shape(foldTurns(/** @type {any} */ (items), false))).toEqual(['p', 'fold(w1;5000;1)', 'r1', 'async', 'fold(w2;7000;1)', 'r2']);
  });

  test('while streaming only the last stretch stays open, a message still coming in with it', () => {
    const items = [prompt('p', 0), work('w1'), said('r1', 5000, 'stop'), work('w2'), said('live', 6000, 'stop', false)];
    expect(shape(foldTurns(/** @type {any} */ (items), true))).toEqual(['p', 'fold(w1;5000;1)', 'r1', 'w2', 'live']);
  });

  test('a turn with no work, or another agent’s prompt, folds nothing of its own', () => {
    const items = [prompt('p', 0), said('r', 1000, 'stop'), { ...prompt('a', 2000), byAgent: true }, said('r2', 3000, 'stop')];
    expect(shape(foldTurns(/** @type {any} */ (items), false))).toEqual(['p', 'r', 'a', 'r2']);
  });

  test('a message steered in mid-turn keeps the turn open while it works; then the turn folds on each side of it, but for the first words after it', () => {
    const steer = { ...prompt('s', 3000), steered: true };
    const items = [prompt('p', 0), work('w1'), said('n1', 2000, 'toolUse'), note('async'), steer, work('w2'), said('n2', 4000, 'toolUse')];
    expect(shape(foldTurns(/** @type {any} */ (items), true))).toEqual(['p', 'w1', 'n1', 'async', 's', 'w2', 'n2']);
    const done = [...items, work('w3'), said('n3', 5000, 'toolUse'), said('r', 9000, 'stop')];
    expect(shape(foldTurns(/** @type {any} */ (done), false))).toEqual(['p', 'fold(w1,n1;2000;1)', 'async', 's', 'fold(w2,w3,n3;6000;2)', 'n2', 'r']);
  });

  test('omp’s own notes after a response are not folded as work', () => {
    const notesOnly = { kind: 'work', key: 'w', rev: '', parts: [note('n')] };
    const items = [prompt('p', 0), work('w1'), said('r', 1000, 'stop'), notesOnly, prompt('p2', 2000)];
    expect(shape(foldTurns(/** @type {any} */ (items), false))).toEqual(['p', 'fold(w1;1000;1)', 'r', 'w', 'p2']);
  });
});
