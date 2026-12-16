import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNLOCK_COOKIE, loadPhoneLock } from '../daemon/phone-lock.js';
import { PASSKEY_HEADER, UNLOCK, writePurpose } from '../src/passkey.js';
import { fakePasskey } from './fixtures/fake-passkey.js';

const SITE = { rpId: 'mac.example.ts.net', origin: 'https://mac.example.ts.net:4777' };
const utf8 = new TextEncoder();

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
  assert.equal(await lock.register(SITE, passkey.register(lock.ticket())), true);
  return { lock, passkey, clock, config };
}

/** @param {Awaited<ReturnType<typeof lockWithPasskey>>} setup */
async function unlock({ lock, passkey }) {
  const id = await lock.unlock(SITE, await passkey.answer(lock.challenge(), UNLOCK));
  assert.ok(id);
  return id;
}

/**
 * A request as the phone's page sends it.
 * @param {string} path @param {{ method?: string, unlock?: string, body?: string, passkey?: object }} [options]
 */
function request(path, { method = 'GET', unlock, body, passkey } = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (unlock) headers.cookie = `ac_token=t; ${UNLOCK_COOKIE}=${unlock}`;
  if (passkey) headers[PASSKEY_HEADER] = JSON.stringify(passkey);
  return new Request(`${SITE.origin}${path}`, { method, headers, body });
}

describe('registering the phone’s passkey', () => {
  test('only with the QR code’s ticket, once', async () => {
    const lock = await loadPhoneLock({ file: join(await mkdtemp(join(tmpdir(), 'phone-lock-')), 'phone-passkeys.json'), settings: { all: () => /** @type {any} */ ({ phoneUnlockMinutes: 0 }) } });
    const passkey = fakePasskey(SITE);
    const ticket = lock.ticket();
    assert.equal(await lock.register(SITE, passkey.register('not-the-ticket')), false, 'the token alone registers nothing');
    assert.equal(await lock.register(SITE, passkey.register(ticket)), true);
    assert.deepEqual(lock.passkeys(SITE.rpId), [passkey.id]);
    const another = fakePasskey(SITE);
    assert.equal(await lock.register(SITE, another.register(ticket)), false, 'the ticket is spent');
    assert.deepEqual(lock.passkeys(SITE.rpId), [passkey.id]);
  });
});

describe('unlocking the page', () => {
  test('a registered passkey’s answer, with the face or fingerprint, for this site, once', async () => {
    const { lock, passkey } = await lockWithPasskey();
    const answer = await passkey.answer(lock.challenge(), UNLOCK);
    assert.ok(await lock.unlock(SITE, answer));
    assert.equal(await lock.unlock(SITE, answer), null, 'an answer replayed');
    assert.equal(await lock.unlock(SITE, await passkey.answer(lock.challenge(), UNLOCK, { flags: 0x01 })), null, 'without the face or fingerprint');
    assert.equal(await lock.unlock(SITE, await passkey.answer(lock.challenge(), UNLOCK, { origin: 'https://evil.example' })), null, 'asked by another site');
    assert.equal(await lock.unlock(SITE, await passkey.answer('A'.repeat(43), UNLOCK)), null, 'a challenge never given out');
    assert.equal(await lock.unlock(SITE, await fakePasskey(SITE).answer(lock.challenge(), UNLOCK)), null, 'a passkey never registered');
    assert.equal(await lock.unlock(SITE, await passkey.answer(lock.challenge(), writePurpose('POST', '/api/sessions/x/rpc'))), null, 'an answer for something else');
  });

  test('forgotten, the passkey opens nothing, pages it unlocked are locked, and a ticket not yet used makes no passkey', async () => {
    const setup = await lockWithPasskey();
    const id = await unlock(setup);
    const ticket = setup.lock.ticket();
    await setup.lock.forget();
    assert.equal((await setup.lock.check(request('/api/config', { unlock: id }), SITE, false))?.locked, true);
    assert.equal(await setup.lock.unlock(SITE, await setup.passkey.answer(setup.lock.challenge(), UNLOCK)), null);
    assert.equal(await setup.lock.register(SITE, fakePasskey(SITE).register(ticket)), false, 'a ticket left in a lost phone’s history');
  });
});

describe('the phone listener’s requests', () => {
  test('locked without the page’s unlock, or when the unlock comes with a URL typed in another tab', async () => {
    const setup = await lockWithPasskey();
    assert.equal((await setup.lock.check(request('/api/config'), SITE, false))?.status, 401);
    assert.equal((await setup.lock.check(request('/api/config', { unlock: 'guessed' }), SITE, false))?.locked, true);
    const id = await unlock(setup);
    const typed = request('/api/text?path=~/.ssh/id_ed25519', { unlock: id });
    typed.headers.set('sec-fetch-mode', 'navigate');
    assert.equal((await setup.lock.check(typed, SITE, false))?.locked, true);
    assert.equal(await setup.lock.check(request('/api/config', { unlock: id }), SITE, false), null, 'the page’s own requests still pass');
  });

  test('a write needs the passkey’s answer for that very request, unless it comes with viewing', async () => {
    const setup = await lockWithPasskey();
    const { lock, passkey } = setup;
    const id = await unlock(setup);
    const path = '/api/sessions/abc/rpc';
    const body = JSON.stringify({ type: 'prompt', message: 'rm -rf ~' });
    const purpose = writePurpose('POST', path);
    assert.equal(await lock.check(request(path, { unlock: id }), SITE, false), null, 'reading needs no more');
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body }), SITE, false))?.confirm, true);
    const forOther = await passkey.answer(lock.challenge(), purpose, { body: utf8.encode('{"type":"prompt","message":"hi"}') });
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: forOther }), SITE, false))?.confirm, true, 'signed over another body');
    const forOtherPath = await passkey.answer(lock.challenge(), writePurpose('POST', '/api/sessions/xyz/rpc'), { body: utf8.encode(body) });
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: forOtherPath }), SITE, false))?.confirm, true, 'signed for another path');
    const signed = await passkey.answer(lock.challenge(), purpose, { body: utf8.encode(body) });
    assert.equal(await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: signed }), SITE, false), null);
    assert.equal((await lock.check(request(path, { method: 'POST', unlock: id, body, passkey: signed }), SITE, false))?.confirm, true, 'that answer, replayed');
    assert.equal(await lock.check(request('/api/sessions/abc/seen', { method: 'POST', unlock: id }), SITE, true), null, 'what was seen');
  });

  test('a passkey answer keeps writes unlocked for the minutes set, read each time', async () => {
    const setup = await lockWithPasskey({ minutes: 5 });
    const { lock, clock, config } = setup;
    const id = await unlock(setup);
    // The page holds its stream open throughout, as it does while shown.
    lock.streaming(request('/api/stream', { unlock: id }));
    const write = () => lock.check(request('/api/sessions/abc/rpc', { method: 'POST', unlock: id, body: '{}' }), SITE, false);
    assert.equal(await write(), null);
    clock.now += 4 * 60_000;
    assert.equal(await write(), null);
    clock.now += 60_000;
    assert.equal((await write())?.confirm, true);
    config.phoneUnlockMinutes = 60;
    assert.equal(await write(), null);
    config.phoneUnlockMinutes = 0;
    assert.equal((await write())?.confirm, true, 'a lost phone: the minutes set to 0 on the Mac hold at once');
  });

  test('viewing stays unlocked while the page holds its stream open, and two minutes past', async () => {
    const setup = await lockWithPasskey();
    const { lock, clock } = setup;
    const id = await unlock(setup);
    const read = () => lock.check(request('/api/config', { unlock: id }), SITE, false);
    const ended = lock.streaming(request('/api/stream', { unlock: id }));
    clock.now += 60 * 60_000;
    assert.equal(await read(), null, 'an hour on, the stream still open');
    ended();
    clock.now += 119_000;
    assert.equal(await read(), null, 'the phone waking within two minutes');
    clock.now += 120_000;
    assert.equal((await read())?.locked, true, 'two minutes without the page');
  });
});
