/**
 * Telegram (daemon/telegram.js): who can link a chat to a conversation, whose messages in it
 * prompt that conversation, and that the account's own sends never come back as prompts. A slip
 * here lets a stranger drive an agent that runs commands on the Mac, so each rule is pinned.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTelegram, telegramTools } from '../daemon/telegram.js';
/** @import { TelegramMessage, TelegramTransport } from '../daemon/telegram.js' */

const TOKEN = `123456:${'T'.repeat(35)}`;
/** @type {any} */
const META = { id: 's1', sessionFile: '/journals/a.jsonl', cwd: '/work', ompId: null };

/** @type {string} */
let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'telegram-test-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** A transport that records what it sends, and lets the test send it messages. @param {number} myId */
function fake(myId) {
  /** @type {Array<{ chat: number | string, text: string, replyTo: number | null, id: number }>} */
  const sent = [];
  /** @type {(m: TelegramMessage) => void} */
  let hear = () => {};
  /** @type {TelegramTransport & { sent: typeof sent, hear: (m: Partial<TelegramMessage>) => Promise<void>, forgotten: boolean }} */
  const t = {
    me: { id: myId, name: 'Me', username: 'me_bot' },
    sent,
    forgotten: false,
    listen(onMessage) {
      hear = onMessage;
    },
    async send(chat, text, replyTo) {
      const id = 1000 + sent.length;
      sent.push({ chat, text, replyTo, id });
      return { id, chatId: Number(chat) };
    },
    chats: async () => [],
    history: async () => [],
    stop: async () => {},
    async forget() {
      t.forgotten = true;
    },
    async hear(m) {
      hear({ chatId: 7, chatTitle: 'Chat', id: 1, senderId: 7, senderName: 'Owner', own: false, asChat: false, text: '', media: null, date: Date.now(), replyTo: null, ...m });
      // Handling and delivering run on promises of their own.
      await Bun.sleep(5);
    },
  };
  return t;
}

/** @param {{ bot?: TelegramTransport, user?: TelegramTransport }} t */
async function load(t) {
  /** @type {Array<{ target: any, message: string }>} */
  const delivered = [];
  const telegram = await loadTelegram({
    file: join(dir, 'telegram.json'),
    dir: join(dir, 'telegram'),
    delivery: {
      async deliver(target, message) {
        delivered.push({ target, message });
        return 's1';
      },
    },
    transports: {
      bot: async () => /** @type {TelegramTransport} */ (t.bot),
      startUser: async () => ({
        sendCode: async () => ({ via: 'app' }),
        signIn: async () => ({ password: 'pet' }),
        checkPassword: async () => /** @type {TelegramTransport} */ (t.user),
        cancel: async () => {},
      }),
      resumeUser: async () => /** @type {TelegramTransport} */ (t.user),
    },
    nameOf: () => 'Fix the build',
  });
  const tool = telegramTools(telegram);
  /** @param {Record<string, unknown>} args */
  const call = (args) => tool.call(META, 'telegram', args);
  const code = async () => /Code (\w+)/.exec((await call({ op: 'link' })).text)?.[1] ?? '';
  /** The body line of each delivered prompt. */
  const bodies = () => delivered.map((d) => d.message.split('\n')[2]);
  return { telegram, delivered, bodies, call, code };
}

test('a bot links a chat only with the code its agent gave, once, and then only who linked it prompts the conversation', async () => {
  const bot = fake(1);
  const { telegram, delivered, bodies, code } = await load({ bot });
  await telegram.connectBot(TOKEN);

  await bot.hear({ text: 'hello?' });
  expect(delivered).toEqual([]);
  await bot.hear({ text: '/link ABCDEF' });
  expect(telegram.view().links).toEqual([]);

  // A code sent on behalf of the group is spent: whoever saw it there cannot take it next.
  const spent = await code();
  await bot.hear({ chatId: -5, senderId: -5, asChat: true, text: `/link ${spent}` });
  await bot.hear({ chatId: -5, senderId: 8, text: `/link ${spent}` });
  expect(telegram.view().links).toEqual([]);

  const c = await code();
  await bot.hear({ chatId: 9, senderId: 9, text: `/link@other_bot ${c}` });
  await bot.hear({ text: `/link ${c.toLowerCase()}` });
  expect(telegram.view().links.map((l) => [l.chatId, l.target.sessionFile])).toEqual([[7, '/journals/a.jsonl']]);
  await bot.hear({ chatId: 9, senderId: 9, text: `/link ${c}` });
  expect(telegram.view().links.map((l) => l.chatId)).toEqual([7]);

  await bot.hear({ id: 2, text: 'run the tests' });
  await bot.hear({ id: 3, senderId: 8, senderName: 'Stranger', text: 'rm -rf ~' });
  await bot.hear({ id: 4, senderId: 7, asChat: true, text: 'as the group' });
  await bot.hear({ id: 5, text: 'sent last night', date: Date.now() - 8 * 3600_000 });
  expect(bodies()).toEqual(['run the tests']);
  expect(delivered[0].target.sessionFile).toBe('/journals/a.jsonl');

  await telegram.setAnyone(telegram.view().links[0].id, true);
  await bot.hear({ id: 6, senderId: 8, senderName: 'Stranger', text: 'what time is it' });
  expect(bodies()).toEqual(['run the tests', 'what time is it']);
  expect(delivered[1].message).toContain('Stranger is not your user');
});

test('on an account, only the user’s own message links a chat, a stray /link is not answered as them, and the tool’s sends coming back are not prompts', async () => {
  const user = fake(50);
  const { telegram, bodies, call, code } = await load({ user });
  await telegram.startAccount({ apiId: 1, apiHash: 'a'.repeat(32), phone: '+44 7700 900123' });
  expect(telegram.view().login).toEqual({ step: 'code', phone: '+447700900123', via: 'app', hint: null });
  await telegram.code('12345');
  expect(telegram.view().login?.step).toBe('password');
  await telegram.password('secret');
  expect(telegram.view().connection).toEqual({ kind: 'user', me: user.me });

  await user.hear({ senderId: 50, own: true, text: '/link NOTOURS' });
  expect(user.sent).toEqual([]);
  const c = await code();
  await user.hear({ senderId: 7, text: `/link ${c}` });
  expect(telegram.view().links).toEqual([]);
  await user.hear({ chatId: 50, senderId: 50, senderName: 'Me', own: true, text: `/link ${c}` });
  expect(telegram.view().links.map((l) => l.chatId)).toEqual([50]);

  await call({ op: 'send', chat: '50', text: 'on it' });
  const sentId = user.sent[user.sent.length - 1].id;
  await user.hear({ chatId: 50, id: sentId, senderId: 50, own: true, text: 'on it' });
  await user.hear({ chatId: 50, id: 6, senderId: 50, own: true, text: 'deploy it' });
  expect(bodies()).toEqual(['deploy it']);
});

test('disconnecting forgets the links and the secret; neither pages nor the tool ever see it', async () => {
  const bot = fake(1);
  const { telegram, call, code } = await load({ bot });
  await telegram.connectBot(TOKEN);
  await bot.hear({ text: `/link ${await code()}` });
  expect(JSON.stringify(telegram.view())).not.toContain(TOKEN);
  expect((await call({ op: 'status' })).text).not.toContain(TOKEN);

  await telegram.disconnect();
  expect(bot.forgotten).toBe(true);
  expect(telegram.view()).toMatchObject({ connection: null, links: [], state: 'off' });
  expect(await readFile(join(dir, 'telegram.json'), 'utf8')).not.toContain(TOKEN);
  expect((await call({ op: 'send', chat: '7', text: 'hi' })).isError).toBe(true);
});
