import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { addedIn } from '../daemon/connector-usage.js';

/** A journal line of an agent's turn calling `name` with `args`, as omp writes it. @param {string} name @param {Record<string, unknown>} args */
const call = (name, args) =>
  JSON.stringify({ type: 'message', id: crypto.randomUUID().slice(0, 8), timestamp: '2026-12-10T10:00:00.000Z', message: { role: 'assistant', content: [{ type: 'toolCall', id: 't1', name, arguments: args }] } });
/** A line of the user's. @param {string} text */
const said = (text) => JSON.stringify({ type: 'message', id: 'u1', timestamp: '2026-12-10T10:00:00.000Z', message: { role: 'user', content: [{ type: 'text', text }] } });
/** @param {...string} lines */
const journal = (...lines) => `${lines.join('\n')}\n`;

/** Before the fixture's calls: they all count as recent. */
const SINCE = Date.parse('2026-12-10T09:00:00.000Z');

test('a user-level skill or server is put down to the one project whose agent added it', () => {
  const recent = [
    { project: '/r/a', text: journal(said('install the pdf skill'), call('bash', { command: 'omp skill install @alice/pdf-tools && omp skill list' })) },
    { project: '/r/b', text: journal(call('read', { path: '/r/b/src/pdf-tools-notes.md' }), call('bash', { command: 'ls' })) },
    { project: '/r/c', text: journal(call('write', { path: '/Users/me/.omp/agent/mcp.json', content: '{"mcpServers":{"dune":{"type":"http","url":"https://api.dune.com/mcp"}}}' })) },
    { project: '/r/d', text: journal(call('bash', { command: 'gh pr view https://github.com/o/r/pull/1' })) },
  ];
  assert.equal(addedIn('pdf-tools', recent, SINCE), '/r/a', 'a bash command naming it; a read of a file that names it does not count');
  assert.equal(addedIn('dune', recent, SINCE), '/r/c', 'written into the MCP file');
  assert.equal(addedIn('github', recent, SINCE), null, 'a command that names it without changing the config does not count');
});

test('no project when none of their tool calls name it, or several projects do', () => {
  const recent = [
    { project: '/r/a', text: journal(said('add the dune server please'), call('edit', { input: '[/r/a/notes.md#1A2B]\n- 4:dune-analytics stays' })) },
    { project: '/r/b', text: journal(call('bash', { command: 'omp skill install linear-ticket' })) },
    // omp's default `edit` names its file only in a hashline header.
    { project: '/r/c', text: journal(call('edit', { input: '[/Users/me/.omp/agent/skills/linear-ticket/SKILL.md#3C4D]\nPUT 2.=2:\n+name: linear-ticket' })) },
  ];
  assert.equal(addedIn('dune', recent, SINCE), null, "the user's words, and a longer name holding it, are not the agent adding it");
  assert.equal(addedIn('linear-ticket', recent, SINCE), null, 'two projects: no telling which');
  assert.equal(addedIn('linear-ticket', recent.slice(0, 2), SINCE), '/r/b');
});
