/**
 * Accounts: the account order as omp's policies, which omp refuses to start on if two of them
 * name one account (daemon/accounts.js), and omp login's provider list read from its output
 * (daemon/setup.js), which a pick answers by number.
 */
import { describe, expect, test } from 'bun:test';
import { accountPolicies, completeOrder, unambiguous } from '../daemon/accounts.js';
import { loginAsk } from '../daemon/setup.js';

describe('accountPolicies', () => {
  test('a provider on Fallback gets its order as falling priorities; one on Balance gets none', () => {
    const work = { email: 'a@example.com', orgId: 'org-work' };
    const home = { email: 'a@example.com', orgId: 'org-home' };
    expect(
      accountPolicies({
        anthropic: { mode: 'fallback', order: [home, work] },
        'openai-codex': { mode: 'balance', order: [{ email: 'b@example.com' }] },
      }),
    ).toEqual([
      { provider: 'anthropic', account: home, priority: 20 },
      { provider: 'anthropic', account: work, priority: 10 },
    ]);
  });

  test("omp's own policies stay for providers not on Fallback here, and give way for those that are", () => {
    const own = [
      { provider: 'openai-codex', account: { email: 'b@example.com' }, priority: 5 },
      { provider: 'anthropic', account: { email: 'old@example.com' }, priority: 99 },
    ];
    expect(accountPolicies({ anthropic: { mode: 'fallback', order: [{ email: 'a@example.com' }] } }, own)).toEqual([
      own[0],
      { provider: 'anthropic', account: { email: 'a@example.com' }, priority: 10 },
    ]);
  });
});

describe('unambiguous', () => {
  const work = { email: 'a@example.com', orgId: 'org-work' };
  const home = { email: 'a@example.com', orgId: 'org-home' };

  test('one email in two organisations is two accounts, each named by its organisation', () => {
    expect(unambiguous([work, home], [home, work])).toEqual([work, home]);
  });

  test('a selector matching both accounts is dropped, the one naming its account kept', () => {
    const loose = { email: 'a@example.com' };
    expect(unambiguous([loose, work], [home, work])).toEqual([work]);
  });

  test('a second selector naming an account already named is dropped', () => {
    expect(unambiguous([work, { orgId: 'org-work', email: 'a@example.com' }], [work, home])).toEqual([work]);
  });

  test('a selector naming no account omp lists now stays: omp ignores it', () => {
    const gone = { email: 'gone@example.com' };
    expect(unambiguous([gone, work], [work])).toEqual([gone, work]);
  });
});

describe('completeOrder', () => {
  const a = { email: 'a@example.com', orgId: 'org-a' };
  const b = { email: 'b@example.com', orgId: 'org-b' };
  const c = { email: 'c@example.com', orgId: 'org-c' };

  test('accounts signed in after the order was chosen follow it, so each place shown is a priority omp follows', () => {
    expect(completeOrder([b, a], [a, b, c], [a, b, c])).toEqual([b, a, c]);
  });

  test('an account a loose selector can no longer tell apart is put back by its own selector, at the end', () => {
    const twin = { email: 'a@example.com', orgId: 'org-a2' };
    expect(completeOrder([{ email: 'a@example.com' }, b], [a, b, twin], [a, b, twin])).toEqual([b, a, twin]);
  });

  test('accounts that cannot be ordered still make a kept selector ambiguous, as omp checks it against them all', () => {
    // One email in two workspaces omp's usage does not tell apart: neither can be ordered, and
    // the selector kept for the first now names both.
    const work = { email: 'a@example.com', accountId: 'acc-work' };
    const team = { email: 'a@example.com', accountId: 'acc-team' };
    expect(completeOrder([{ email: 'a@example.com' }, b], [b], [work, team, b])).toEqual([b]);
  });
});

describe('loginAsk', () => {
  const list = 'Select a provider:\n\n  1. ChatGPT Plus/Pro (Codex Subscription)\n  2. Anthropic (Claude Pro/Max)\n  10. Moonshot (Kimi API)\n\n';

  test("omp's numbered list waiting on its prompt is a pick, answered by each choice's number", () => {
    expect(loginAsk(`${list}Enter number (1-10): `)).toEqual({
      kind: 'pick',
      title: 'Select a provider:',
      choices: [
        { number: '1', label: 'ChatGPT Plus/Pro (Codex Subscription)' },
        { number: '2', label: 'Anthropic (Claude Pro/Max)' },
        { number: '10', label: 'Moonshot (Kimi API)' },
      ],
    });
  });

  test('once answered, omp no longer waits on the list', () => {
    expect(loginAsk(`${list}Enter number (1-10): 2\n\nOpen this URL in your browser:\nhttps://example.com/x\n\n`)).toBeNull();
  });

  test('a question omp asks is a line to answer', () => {
    expect(loginAsk('Open this URL in your browser:\nhttps://example.com/x\n\nPaste the authorization code (or full redirect URL): ')).toEqual({
      kind: 'line',
      prompt: 'Paste the authorization code (or full redirect URL):',
    });
  });

  test('a list that does not read as omp’s leaves the number to type, rather than nothing to answer', () => {
    expect(loginAsk('Providers\n1) ChatGPT\nEnter number (1-1): ')).toEqual({ kind: 'line', prompt: 'Enter number (1-1):' });
  });

  test('output still coming, without a question, waits on nothing', () => {
    expect(loginAsk('Waiting for the browser to come back')).toBeNull();
  });
});
