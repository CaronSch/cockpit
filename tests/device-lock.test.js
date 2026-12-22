import { describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNLOCK_COOKIE, loadDeviceLock } from '../daemon/device-lock.js';
import { moveStateFile } from '../daemon/state-file.js';
import { PASSKEY_HEADER, UNLOCK, writePurpose } from '../src/passkey.js';
import { fakePasskey } from './fixtures/fake-passkey.js';

const SITE = { rpId: 'mac.example.ts.net', origin: 'https://mac.example.ts.net:4777' };
/** The tailnet address a ticket is issued for, and the one registering from it. */
const PHONE = '100.64.0.2';
const utf8 = new TextEncoder();

/** @param {Partial<{ phoneUnlockMinutes: number, computerUnlockMinutes: number }>} [given] */
const access = (given) => ({ phoneUnlockMinutes: 0, computerUnlockMinutes: 0, ...given });

/** @param {{ minutes?: number, kind?: 'phone' | 'computer' }} [options] */
async function lockWithPasskey({ minutes = 0, kind = 'phone' } = {}) {
  const clock = { now: Date.parse('2026-12-12T09:00:00Z') };
  const config = access({ phoneUnlockMinutes: minutes, computerUnlockMinutes: minutes });
  const lock = await loadDeviceLock({
    file: join(await mkdtemp(join(tmpdir(), 'device-lock-')), 'passkeys.json'),
    settings: { all: () => /** @type {any} */ (config) },
    now: () => clock.now,
  });
  const passkey = fakePasskey(SITE);
  assert.equal(await lock.register(SITE, passkey.register(lock.ticket(kind, PHONE, 'pixel').value), PHONE), true);
  return { lock, passkey, clock, config };
}

/** @param {Awaited<ReturnType<typeof lockWithPasskey>>} setup */
async function unlock({ lock, passkey }) {
  const id = await lock.unlock(SITE, await passkey.answer(lock.challenge(), UNLOCK));
  assert.ok(id);
  return id;
}

/** @param {string} path @param {{ method?: string, unlock?: string, body?: string, passkey?: object }} [options] */
function request(path, { method = 'GET', unlock, body, passkey } = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (unlock) headers.cookie = `ac_token=t; ${UNLOCK_COOKIE}=${unlock}`;
  if (passkey) headers[PASSKEY_HEADER] = JSON.stringify(passkey);
  return new Request(`${SITE.origin}${path}`, { method, headers, body });
}

describe('registering the phone’s passkey', () => {
  test('only with the QR code’s ticket, once', async () => {
    const lock = await loadDeviceLock({ file: join(await mkdtemp(join(tmpdir(), 'device-lock-')), 'passkeys.json'), settings: { all: () => access() } });
    const passkey = fakePasskey(SITE);
    const ticket = lock.ticket('phone', PHONE, 'pixel').value;
    assert.equal(await lock.register(SITE, passkey.register('not-the-ticket'), PHONE), false, 'the token alone registers nothing');
    assert.equal(await lock.register(SITE, passkey.register(ticket), PHONE), true);
    assert.deepEqual(lock.passkeys(SITE.rpId), [passkey.id]);
    const another = fakePasskey(SITE);
    assert.equal(await lock.register(SITE, another.register(ticket), PHONE), false, 'the ticket is spent');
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

  test('removed, the passkey opens nothing, pages it unlocked are locked, and a ticket not yet used makes no passkey', async () => {
    const setup = await lockWithPasskey();
    const id = await unlock(setup);
    const ticket = setup.lock.ticket('phone', PHONE, 'pixel').value;
    assert.equal(await setup.lock.remove(setup.passkey.id), true);
    assert.equal((await setup.lock.check(request('/api/config', { unlock: id }), SITE, false))?.locked, true);
    assert.equal(await setup.lock.unlock(SITE, await setup.passkey.answer(setup.lock.challenge(), UNLOCK)), null);
    assert.equal(await setup.lock.register(SITE, fakePasskey(SITE).register(ticket), PHONE), false, 'a ticket left in a lost phone’s history');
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

describe('phones and computers', () => {
  test('a ticket makes a passkey of its own kind, and the page it unlocks is that kind’s', async () => {
    const config = access();
    const lock = await loadDeviceLock({ file: join(await mkdtemp(join(tmpdir(), 'device-lock-')), 'passkeys.json'), settings: { all: () => config } });
    const phone = fakePasskey(SITE);
    const computer = fakePasskey(SITE);
    const forPhone = lock.ticket('phone', PHONE, 'pixel').value;
    assert.equal(await lock.register(SITE, computer.register(lock.ticket('computer', PHONE, 'pixel').value), PHONE), true);
    assert.equal(await lock.register(SITE, phone.register(forPhone), PHONE), true);
    const phonePage = await lock.unlock(SITE, await phone.answer(lock.challenge(), UNLOCK));
    const computerPage = await lock.unlock(SITE, await computer.answer(lock.challenge(), UNLOCK));
    assert.ok(phonePage && computerPage);
    assert.equal(lock.kindOf(request('/api/config', { unlock: phonePage })), 'phone');
    assert.equal(lock.kindOf(request('/api/config', { unlock: computerPage })), 'computer');
  });

  test('removing a device locks only the pages it unlocked, and its passkey opens nothing more', async () => {
    const lock = await loadDeviceLock({ file: join(await mkdtemp(join(tmpdir(), 'device-lock-')), 'passkeys.json'), settings: { all: () => access() } });
    const kept = fakePasskey(SITE);
    const removed = fakePasskey(SITE);
    assert.equal(await lock.register(SITE, kept.register(lock.ticket('phone', PHONE, 'pixel').value), PHONE), true);
    assert.equal(await lock.register(SITE, removed.register(lock.ticket('computer', PHONE, 'macbook-air-10').value), PHONE), true);
    const keptPage = await lock.unlock(SITE, await kept.answer(lock.challenge(), UNLOCK));
    const removedPage = await lock.unlock(SITE, await removed.answer(lock.challenge(), UNLOCK));
    assert.ok(keptPage && removedPage);
    assert.equal(lock.passkeyOf(request('/api/config', { unlock: removedPage })), removed.id);
    assert.equal(await lock.remove(removed.id), true);
    assert.equal((await lock.check(request('/api/config', { unlock: removedPage }), SITE, false))?.locked, true);
    assert.equal(await lock.check(request('/api/config', { unlock: keptPage }), SITE, false), null, 'the other device’s page');
    assert.equal(await lock.unlock(SITE, await removed.answer(lock.challenge(), UNLOCK)), null);
    assert.deepEqual(lock.devices().map((d) => [d.name, d.kind]), [['pixel', 'phone']]);
    assert.equal(await lock.remove(removed.id), false, 'already gone');
  });

  test('a ticket registers a passkey only from the tailnet device it was issued for', async () => {
    const lock = await loadDeviceLock({ file: join(await mkdtemp(join(tmpdir(), 'device-lock-')), 'passkeys.json'), settings: { all: () => access() } });
    const ticket = lock.ticket('computer', PHONE, 'pixel').value;
    assert.equal(await lock.register(SITE, fakePasskey(SITE).register(ticket), '100.64.0.9'), false, 'from another device');
    assert.equal(await lock.register(SITE, fakePasskey(SITE).register(ticket), PHONE), true, 'still good from its own');
  });

  test('every ticket lasts its own ten minutes and is good once, however many are live', async () => {
    const clock = { now: Date.parse('2026-12-12T09:00:00Z') };
    const lock = await loadDeviceLock({ file: join(await mkdtemp(join(tmpdir(), 'device-lock-')), 'passkeys.json'), settings: { all: () => access() }, now: () => clock.now });
    assert.equal(lock.wanted(), false);
    const first = lock.ticket('computer', PHONE, 'pixel').value;
    assert.equal(lock.admitsComputers(), true, 'a computer being added opens the workbench to sign in');
    clock.now += 9 * 60_000;
    const second = lock.ticket('computer', PHONE, 'pixel').value;
    const third = lock.ticket('phone', PHONE, 'pixel').value;
    assert.equal(await lock.register(SITE, fakePasskey(SITE).register(first), PHONE), true, 'an earlier one stays good until used');
    assert.equal(await lock.register(SITE, fakePasskey(SITE).register(first), PHONE), false, 'once');
    assert.equal(await lock.register(SITE, fakePasskey(SITE).register(second), PHONE), true, 'and so does the later one');
    clock.now += 11 * 60_000;
    assert.equal(await lock.register(SITE, fakePasskey(SITE).register(third), PHONE), false, 'run out');
    assert.deepEqual(lock.devices().map((d) => d.kind), ['computer', 'computer']);
    for (const { id } of lock.devices()) await lock.remove(id);
    assert.equal(lock.wanted(), false, 'no passkey, no live ticket');
    assert.equal(lock.admitsComputers(), false);
  });

  test('a device keeps its ticket’s name, when it was added and, at most once a minute, when it last unlocked', async () => {
    const clock = { now: Date.parse('2026-12-12T09:00:00Z') };
    const dir = await mkdtemp(join(tmpdir(), 'device-lock-'));
    const file = join(dir, 'passkeys.json');
    const lock = await loadDeviceLock({ file, settings: { all: () => access() }, now: () => clock.now });
    const passkey = fakePasskey(SITE);
    assert.equal(await lock.register(SITE, passkey.register(lock.ticket('computer', PHONE, 'macbook-air-10').value), PHONE), true);
    const unlockAt = async (/** @type {number} */ at) => {
      clock.now = at;
      assert.ok(await lock.unlock(SITE, await passkey.answer(lock.challenge(), UNLOCK)));
      return (await Bun.file(file).json()).passkeys[0];
    };
    const t0 = clock.now;
    assert.equal((await unlockAt(t0 + 5_000)).lastUsed, new Date(t0 + 5_000).toISOString());
    assert.equal((await unlockAt(t0 + 30_000)).lastUsed, new Date(t0 + 5_000).toISOString(), 'not written again within the minute');
    const saved = await unlockAt(t0 + 70_000);
    assert.deepEqual({ name: saved.name, kind: saved.kind, added: saved.added, lastUsed: saved.lastUsed }, { name: 'macbook-air-10', kind: 'computer', added: new Date(t0).toISOString(), lastUsed: new Date(t0 + 70_000).toISOString() });
  });

  test('each kind’s writes stay unlocked for its own minutes', async () => {
    const setup = await lockWithPasskey({ kind: 'computer', minutes: 5 });
    const { lock, clock, config } = setup;
    const id = await unlock(setup);
    lock.streaming(request('/api/stream', { unlock: id }));
    const write = () => lock.check(request('/api/sessions/abc/rpc', { method: 'POST', unlock: id, body: '{}' }), SITE, false);
    config.phoneUnlockMinutes = 0;
    clock.now += 60_000;
    assert.equal(await write(), null, 'the phones’ minutes do not bind a computer');
    config.computerUnlockMinutes = 0;
    assert.equal((await write())?.confirm, true);
  });

  test('passkeys kept under the old file name move to the new one, and those kept before kinds, names or dates existed load as phones', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'device-lock-'));
    const old = join(dir, 'phone-passkeys.json');
    const file = join(dir, 'passkeys.json');
    const passkey = fakePasskey(SITE);
    const { key } = passkey.register('');
    await writeFile(old, JSON.stringify({ version: 1, passkeys: [{ id: passkey.id, rpId: SITE.rpId, key }] }));
    await moveStateFile(old, file);
    assert.equal(await Bun.file(old).exists(), false);
    const config = access();
    const lock = await loadDeviceLock({ file, settings: { all: () => config } });
    assert.deepEqual(lock.passkeys(SITE.rpId), [passkey.id]);
    assert.deepEqual(lock.devices(), [{ id: passkey.id, kind: 'phone', name: 'phone', added: null, lastUsed: null }], 'kept before the device list: named by its kind, dates unknown');
    const id = await lock.unlock(SITE, await passkey.answer(lock.challenge(), UNLOCK));
    assert.equal(lock.kindOf(request('/api/config', { unlock: id ?? '' })), 'phone');
    await writeFile(old, '{"version":1,"passkeys":[]}');
    await moveStateFile(old, file);
    assert.equal(await Bun.file(old).exists(), true, 'never over a file already under the new name');
    assert.deepEqual((await loadDeviceLock({ file, settings: { all: () => config } })).passkeys(SITE.rpId), [passkey.id]);
  });
});
