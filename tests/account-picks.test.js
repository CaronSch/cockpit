import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAccountPicks } from '../daemon/account-picks.js';
import { pickPolicies, selectorOfKey } from '../daemon/accounts.js';
/** @import { SessionMeta } from '../daemon/wire.js' */

const A = '01a1cacf-44ec-7483-a118-e5d911a16e50';
const B = '01a1cacf-44ec-7483-a118-e5d911a16e51';
const BLINK = { email: 'ben@example.com', orgId: 'org-blink' };
const PERSONAL = { email: 'ben@example.com', orgId: 'org-personal' };

describe('a conversation’s account', () => {
  test('the picked account leads its provider’s order and can take the conversation back from its pin', () => {
    const policies = pickPolicies({ anthropic: { mode: 'fallback', order: [BLINK, PERSONAL] } }, [['anthropic', PERSONAL]], [], 10);
    assert.deepEqual(policies, [
      { provider: 'anthropic', account: PERSONAL, priority: 20, reclaimAbovePct: 11 },
      { provider: 'anthropic', account: BLINK, priority: 10 },
    ]);
  });

  test('a pick leaves other providers’ order and the user’s own policies for them alone', () => {
    const own = { provider: 'openai-codex', account: { email: 'me@example.com' }, priority: 5 };
    const policies = pickPolicies(
      { anthropic: { mode: 'balance', order: [BLINK, PERSONAL] }, 'google-gemini-cli': { mode: 'fallback', order: [{ email: 'g@example.com' }] } },
      [['anthropic', BLINK]],
      [own, { provider: 'anthropic', account: PERSONAL, priority: 99 }],
      100,
    );
    assert.deepEqual(policies, [
      own,
      { provider: 'google-gemini-cli', account: { email: 'g@example.com' }, priority: 10 },
      // Balance has no order to keep, and a reserve of 100% leaves no room to reclaim above (omp would refuse).
      { provider: 'anthropic', account: BLINK, priority: 10 },
    ]);
  });

  test('only keys made from a selector name an account to prefer', () => {
    assert.deepEqual(selectorOfKey('anthropic', 'anthropic|email:ben@example.com|orgId:org-blink'), BLINK);
    assert.equal(selectorOfKey('anthropic', 'anthropic|credential:3'), null, 'an account no selector names');
    assert.equal(selectorOfKey('openai-codex', 'anthropic|email:ben@example.com'), null, 'another provider’s');
    assert.equal(selectorOfKey('anthropic', 'anthropic|orgId:org-blink'), null, 'omp matches policies by email');
  });

  test('picks are kept on disk, follow a new conversation once omp names it, and a rewind', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'ac-account-picks-')), 'account-picks.json');
    const picks = await loadAccountPicks({ file });
    /** @param {string | null} ompId @returns {any} */
    const event = (ompId) => {
      /** @type {SessionMeta} */
      const meta = { id: 's1', cwd: '/', resume: null, fork: null, sessionFile: null, status: 'ready', pid: 1, exitCode: null, error: null, startedAt: 0, ompId, harness: 'omp' };
      return { kind: 'session', meta, seq: 1, at: 0, session: 's1' };
    };
    picks.expect('s1', { anthropic: 'anthropic|email:ben@example.com|orgId:org-personal' });
    picks.heard(event(null));
    assert.deepEqual(picks.all(), {}, 'not until omp says which conversation it is');
    picks.heard(event(A));
    // A fork's own pick for one provider keeps what it inherited for the others.
    await picks.choose(B, 'openai-codex', null, { anthropic: 'anthropic|email:ben@example.com|orgId:org-blink' });
    await picks.moved(A, '01a1cacf-44ec-7483-a118-e5d911a16e52');
    const again = await loadAccountPicks({ file });
    assert.deepEqual(again.all(), {
      [B]: { anthropic: 'anthropic|email:ben@example.com|orgId:org-blink', 'openai-codex': null },
      '01a1cacf-44ec-7483-a118-e5d911a16e52': { anthropic: 'anthropic|email:ben@example.com|orgId:org-personal' },
    });
  });
});
