import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PASSKEY_HEADER, UNLOCK_HEADER, loadPhoneLock } from '../daemon/phone-lock.js';
import { fakePasskey } from './fixtures/fake-passkey.js';

const SITE = { rpId: 'mac.example.ts.net', origin: 'https://mac.example.ts.net:4777' };
const URL_BASE = `${SITE.origin}`;

/**
 * A lock of the test's own, its clock moved by hand and its minutes set by hand, and the phone's
 * passkey registered.
 * @param {{ minutes?: number }} [options]
 */
async function lockWithPasskey({ minutes = 0 } = {}) {
  const clock = { now: Date.parse('2026-12-12T09:00:00Z') };
  const config = { phoneUnlockMinutes: minutes };
  const lock = await loadPhoneLock({
    file: join(await mkdtemp(join(tmpdir(), 'phone-lock-')), 'phone-passkeys.json'),
    settings: { all: () => /** @type {any} */ (config) },
    now: () => clock.now,
  });
  const passkey = fakePasskey(SITE);
  assert.equal(await lock.register(SITE, passkey.register(lock.challenge(), lock.ticket())), true);
  return { lock, passkey, clock, config };
}

/** @param {Awaited<ReturnType<typeof lockWithPasskey>>} setup */
function unlock({ lock, passkey }) {
  const id = lock.unlock(SITE, passkey.answer(lock.challenge(), 'unlock'));
  assert.ok(id);
  return id;
}

/**
 * A request as the phone's page sends it.
 * @param {string} path @param {{ method?: string, unlock?: string, body?: string, passkey?: object, signal?: AbortSignal }} [options]
 */
function request(path, { method = 'GET', unlock, body, passkey, signal } = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (unlock) headers[UNLOCK_HEADER] = unlock;
  if (passkey) headers[PASSKEY_HEADER] = Buffer.from(JSON.stringify(passkey)).toString('base64url');
  return new Request(`${URL_BASE}${path}`, { method, headers, body, signal });
}

describe('registering the phone’s passkey', () => {
  test('only with the QR code’s ticket, once', async () => {
    const lock = await loadPhoneLock({ file: join(await mkdtemp(join(tmpdir(), 'phone-lock-')), 'phone-passkeys.json'), settings: { all: () => /** @type {any} */ ({ phoneUnlockMinutes: 0 }) } });
    const passkey = fakePasskey(SITE);
    const ticket = lock.ticket();
    assert.equal(await lock.register(SITE, passkey.register(lock.challenge(), 'not-the-ticket')), false, 'the token alone registers nothing');
    assert.equal(await lock.register(SITE, passkey.register(lock.challenge(), ticket, { flags: 0x41 })), false, 'not without the face or fingerprint');
    assert.equal(await lock.register(SITE, passkey.register(lock.challenge(), ticket)), true);
    assert.deepEqual(lock.passkeys(SITE.rpId), [passkey.id]);
    const another = fakePasskey(SITE);
    assert.equal(await lock.register(SITE, another.register(lock.challenge(), ticket)), false, 'the ticket is spent');
    assert.deepEqual(lock.passkeys(SITE.rpId), [passkey.id]);
  });
});

describe('unlocking the page', () => {
  test('a registered passkey’s answer, with the face or fingerprint, for this site, once', async () => {
    const { lock, passkey } = await lockWithPasskey();
    const answer = passkey.answer(lock.challenge(), 'unlock');
    assert.ok(lock.unlock(SITE, answer));
    assert.equal(lock.unlock(SITE, answer), null, 'an answer replayed');
    assert.equal(lock.unlock(SITE, passkey.answer(lock.challenge(), 'unlock', { flags: 0x01 })), null, 'without the face or fingerprint');
    assert.equal(lock.unlock(SITE, passkey.answer(lock.challenge(), 'unlock', { origin: 'https://evil.example' })), null, 'asked by another site');
    assert.equal(lock.unlock(SITE, passkey.answer('A'.repeat(43), 'unlock')), null, 'a challenge never given out');
    assert.equal(lock.unlock(SITE, fakePasskey(SITE).answer(lock.challenge(), 'unlock')), null, 'a passkey never registered');
    assert.equal(lock.unlock(SITE, passkey.answer(lock.challenge(), `POST /api/sessions/x/rpc\n`)), null, 'an answer for something else');
  });

  test('forgotten, the passkey opens nothing, and pages it unlocked are locked', async () => {
    const setup = await lockWithPasskey();
    const id = unlock(setup);
    await setup.lock.forget();
    assert.equal((await setup.lock.check(request('/api/config', { unlock: id }), SITE, false))?.locked, true);
    assert.equal(setup.lock.unlock(SITE, setup.passkey.answer(setup.lock.challenge(), 'unlock')), null);
  });
});

describe('the phone listener’s requests', () => {
  test('locked without the page’s unlock, or without a Tailscale name to check a passkey against', async () => {
    const setup = await lockWithPasskey();
    assert.equal((await setup.lock.check(request('/api/config'), SITE, false))?.status, 401);
    assert.equal((await setup.lock.check(request('/api/config', { unlock: 'guessed' }), SITE, false))?.locked, true);
    assert.equal((await setup.lock.check(request('/api/config', { unlock: unlock(setup) }), null, false))?.status, 403);
  });

  test('a write needs the passkey’s answer for that very request, unless it only records what was seen', async () => {
    const setup = await lockWithPasskey();
    const { lock, passkey } = setup;
    const id = unlock(setup);
    const path = '/api/sessions/abc/rpc';
    const body = JSON.stringify({ type: 'prompt', message: 'rm -rf ~' });
    assert.equal(await lock.check(request(path, { unlock: id }), SITE, false), null, 'reading needs no more');
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body }), SITE, false))?.confirm, true);
    const forOther = passkey.answer(lock.challenge(), `POST ${path}\n`, { body: new TextEncoder().encode('{"type":"prompt","message":"hi"}') });
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: forOther }), SITE, false))?.confirm, true, 'signed over another body');
    const forOtherPath = passkey.answer(lock.challenge(), `POST /api/sessions/xyz/rpc\n`, { body: new TextEncoder().encode(body) });
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: forOtherPath }), SITE, false))?.confirm, true, 'signed for another path');
    const signed = passkey.answer(lock.challenge(), `POST ${path}\n`, { body: new TextEncoder().encode(body) });
    assert.equal(await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: signed }), SITE, false), null);
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: signed }), SITE, false))?.confirm, true, 'that answer, replayed');
    assert.equal(await lock.check(request('/api/sessions/abc/seen', { method: 'POST', unlock: id }), SITE, true), null, 'what was seen');
  });

  test('a passkey answer keeps writes unlocked for the minutes set, then asks again', async () => {
    const setup = await lockWithPasskey({ minutes: 5 });
    const { lock, clock } = setup;
    const id = unlock(setup);
    // The page holds its stream open throughout, as it does while shown.
    assert.equal(await lock.check(request('/api/stream', { unlock: id }), SITE, false), null);
    const write = () => lock.check(request('/api/sessions/abc/rpc', { method: 'POST', unlock: id, body: '{}' }), SITE, false);
    assert.equal(await write(), null);
    clock.now += 4 * 60_000;
    assert.equal(await write(), null);
    clock.now += 60_000;
    assert.equal((await write())?.confirm, true);
  });

  test('shortening the minutes holds at once, for pages unlocked before', async () => {
    const setup = await lockWithPasskey({ minutes: 60 });
    const { lock, config } = setup;
    const id = unlock(setup);
    const write = () => lock.check(request('/api/sessions/abc/rpc', { method: 'POST', unlock: id, body: '{}' }), SITE, false);
    assert.equal(await write(), null);
    config.phoneUnlockMinutes = 0;
    assert.equal((await write())?.confirm, true, 'a lost phone: the minutes set to 0 on the Mac');
  });

  test('viewing stays unlocked while the page holds its stream open, and two minutes past', async () => {
    const setup = await lockWithPasskey();
    const { lock, clock } = setup;
    const id = unlock(setup);
    const read = () => lock.check(request('/api/config', { unlock: id }), SITE, false);
    const open = new AbortController();
    assert.equal(await lock.check(request('/api/stream', { unlock: id, signal: open.signal }), SITE, false), null);
    clock.now += 60 * 60_000;
    assert.equal(await read(), null, 'an hour on, the stream still open');
    open.abort();
    clock.now += 119_000;
    assert.equal(await read(), null, 'the phone waking within two minutes');
    clock.now += 120_000;
    assert.equal((await read())?.locked, true, 'two minutes without the page');
  });
});
