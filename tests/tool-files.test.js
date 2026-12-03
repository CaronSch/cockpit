import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { createTranscript, seedConversation } from '../src/omp/transcript.js';
import { toolFiles } from '../src/omp/tool-files.js';
import { fullPath } from '../src/files/file-refs.js';
/** @import { Transcript } from '../src/omp/transcript.js' */

// A conversation in `/repo` whose agent also works elsewhere (a worktree beside it), its calls
// as omp's journal keeps them: `arguments` as the model sent them.
const CWD = '/repo';
let calls = 0;
/** @param {string} name @param {Record<string, unknown>} args */
const call = (name, args) => ({ type: 'toolCall', id: `call-${++calls}`, name, arguments: args });
/** @param {any[]} content */
const assistant = (content) => ({ role: 'assistant', content, stopReason: 'toolUse', timestamp: 1 });
/** @param {string} text */
const said = (text) => assistant([{ type: 'text', text }]);

/** @param {any[]} messages @returns {Transcript} */
function conversation(messages) {
  const state = createTranscript();
  seedConversation(state, { messages, title: null, model: null, thinkingLevel: null });
  return state;
}

/**
 * The file `path`, written in the message that says `where` (or at the conversation's end), opens.
 * @param {Transcript} state @param {string} path @param {string} [where]
 */
function opens(state, path, where) {
  const key = where === undefined ? undefined : state.items.find((i) => i.kind === 'assistant' && i.blocks.some((b) => b.kind === 'text' && b.text === where))?.key;
  assert.ok(where === undefined || key, `no message says ${where}`);
  return fullPath(path, CWD, toolFiles(state.items, state.tools, key, CWD));
}

describe('a shortened path opens the file the agent worked on', () => {
  test('the file an edit patched in another checkout, not the same name in the conversation’s directory', () => {
    const state = conversation([assistant([call('edit', { input: '[/repo-wt/src/app.js#1A2B]\nPUT 3.=3:\n+x' })]), said('Changed `src/app.js`.')]);
    assert.equal(opens(state, 'src/app.js'), '/repo-wt/src/app.js');
    assert.equal(opens(state, './app.js'), '/repo-wt/src/app.js');
    // Whole names only: `rc/app.js` and `p.js` are not its ends.
    assert.equal(opens(state, 'rc/app.js'), '/repo/rc/app.js');
    assert.equal(opens(state, 'p.js'), '/repo/p.js');
  });

  test('the call nearest the message: its own and those before it, the latest first, then those after it', () => {
    const state = conversation([
      assistant([call('read', { path: '/a/x.md:1-20' })]),
      said('First x.md.'),
      assistant([call('grep', { pattern: 'x', path: '/a2/x.md' }), call('read', { path: '/b/x.md:raw' })]),
      said('Then x.md, and y.md and z.md.'),
      assistant([call('write', { path: '/c/x.md', content: '' }), call('read', { path: '/e/y.md;/d/z.md' })]),
    ]);
    assert.equal(opens(state, 'x.md', 'First x.md.'), '/a/x.md');
    assert.equal(opens(state, 'x.md', 'Then x.md, and y.md and z.md.'), '/b/x.md');
    assert.equal(opens(state, 'y.md', 'Then x.md, and y.md and z.md.'), '/e/y.md');
    assert.equal(opens(state, 'z.md', 'Then x.md, and y.md and z.md.'), '/d/z.md');
    assert.equal(opens(state, 'x.md'), '/c/x.md');
  });

  test('a path written in full, or up from the directory, opens as written; URLs and patterns name no file', () => {
    const state = conversation([assistant([call('read', { path: 'local://notes.md' }), call('grep', { path: 'src/**/*.md' }), call('read', { path: '/x/up.md' }), call('bash', { command: 'cat /y/run.md', path: '/y/run.md' })])]);
    assert.equal(opens(state, 'notes.md'), '/repo/notes.md');
    assert.equal(opens(state, 'run.md'), '/repo/run.md');
    assert.equal(opens(state, '../up.md'), '/repo/../up.md');
    assert.equal(opens(state, '/z/up.md'), '/z/up.md');
    assert.equal(opens(state, '~/up.md'), '~/up.md');
    assert.equal(opens(state, 'up.md'), '/x/up.md');
  });
});
