import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { createSubagents } from '../daemon/subagents.js';
import { Refused } from '../daemon/refused.js';

describe('createSubagents().journal', () => {
  const subagents = createSubagents({ isConversation: (j) => j === '/s/proj/conv.jsonl', isAwake: () => false });
  /** @param {unknown} file */
  const refused = (file) => assert.throws(() => subagents.journal(file), (err) => err instanceof Refused && err.status === 400);

  test("takes a subagent's journal in a conversation's folder, at any depth", () => {
    assert.deepEqual(subagents.journal('/s/proj/conv/Reviewer.jsonl'), { file: '/s/proj/conv/Reviewer.jsonl', conversation: '/s/proj/conv.jsonl' });
    assert.deepEqual(subagents.journal('/s/proj/conv/Reviewer/Reviewer.Child.jsonl'), { file: '/s/proj/conv/Reviewer/Reviewer.Child.jsonl', conversation: '/s/proj/conv.jsonl' });
  });

  test('refuses the conversation itself, paths out of its folder, lock files and anything not a journal', () => {
    refused('/s/proj/conv.jsonl');
    refused('/s/proj/conv/../other/Reviewer.jsonl');
    refused('/s/proj/other/Reviewer.jsonl');
    refused('/s/proj/conv/.Reviewer.jsonl');
    refused('/s/proj/conv/Reviewer.md');
    refused('');
    refused(null);
  });
});
