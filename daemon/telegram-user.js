/**
 * The user's own Telegram account, through MTProto (mtcute, `@mtcute/bun`): the transport
 * telegram.js uses when the user connects their account. Signing in takes the api_id and api_hash
 * of an app the user registers at my.telegram.org, then the code Telegram sends to their other
 * devices, then their two-step verification password if they set one. mtcute keeps the session in
 * an SQLite file in `<dir>` (owner-only, as the state directory is), and resuming reads it.
 *
 * mtcute is imported only once an account is connected: a daemon without one never loads it.
 * Updates start from now (mtcute's catch-up is off): messages that came while the daemon was off
 * are not delivered late.
 */
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { TelegramRefused } from './telegram.js';
/** @import { TelegramClient, Message, Peer, SentCode, User } from '@mtcute/bun' */
/** @import { TelegramMessage, TelegramTransport, TelegramUserLogin } from './telegram.js' */

/** What Telegram's errors mean to the user, by their text. @type {Readonly<Record<string, string>>} */
const MEANINGS = {
  API_ID_INVALID: 'Telegram refused the api_id and api_hash: copy them again from my.telegram.org',
  API_ID_PUBLISHED_FLOOD: 'Telegram refuses this api_id: register your own app at my.telegram.org',
  PHONE_NUMBER_INVALID: 'Telegram does not know that phone number: give it in international format, such as +44 7700 900123',
  PHONE_NUMBER_BANNED: 'Telegram has banned that phone number',
  PHONE_CODE_INVALID: 'That code is wrong: check it and try again',
  PHONE_CODE_EXPIRED: 'That code expired: press Cancel and send a new one',
  PHONE_CODE_EMPTY: 'Type the code Telegram sent',
  PASSWORD_HASH_INVALID: 'Wrong password',
  AUTH_KEY_UNREGISTERED: 'Telegram ended this session: sign in to the account again',
  SESSION_REVOKED: 'The session was ended from another device: sign in to the account again',
  USER_DEACTIVATED: 'This account is deactivated',
  USER_DEACTIVATED_BAN: 'This account is banned',
};
const SIGNED_OUT = new Set(['AUTH_KEY_UNREGISTERED', 'SESSION_REVOKED', 'USER_DEACTIVATED', 'USER_DEACTIVATED_BAN']);
/** A chat's kind as the tool names it, by mtcute's peer type or chat type. @type {Readonly<Record<string, string>>} */
const KINDS = {
  user: 'person',
  bot: 'bot',
  self: 'saved messages',
  group: 'group',
  supergroup: 'group',
  gigagroup: 'group',
  community: 'group',
  channel: 'channel',
  monoforum: 'channel direct messages',
};

/** Telegram's error text (`PHONE_CODE_INVALID`), if `err` is one of its errors. @param {unknown} err */
const rpcText = (err) => (err && typeof err === 'object' && 'text' in err && typeof err.text === 'string' ? err.text : null);
/** `err` as the user should read it: Telegram's errors in words, a refusal where it needs them. @param {unknown} err */
function readable(err) {
  const text = rpcText(err);
  if (!text) return err;
  // mtcute keeps a flood wait's seconds apart from its text.
  if (text === 'FLOOD_WAIT_%d') return new TelegramRefused(429, `Telegram asks to wait ${/** @type {any} */ (err).seconds} seconds before trying again`);
  return new TelegramRefused(400, MEANINGS[text] ?? `Telegram: ${text}`);
}

/**
 * A client for the session in `dir`. `hooks.signedOut` hears Telegram end the session while it
 * runs: mtcute's update loop only stops quietly on that, so every request's error is looked at,
 * before mtcute's own middlewares (flood waits, internal errors) as before.
 * @param {{ apiId: number, apiHash: string, dir: string }} options
 */
async function client({ apiId, apiHash, dir }) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const { TelegramClient, networkMiddlewares } = await import('@mtcute/bun');
  const hooks = { signedOut: (/** @type {string} */ text) => {} };
  const signedOut = networkMiddlewares.onRpcError((_ctx, error) => {
    if (SIGNED_OUT.has(error.errorMessage)) hooks.signedOut(error.errorMessage);
  });
  // Errors only: mtcute's own log would fill the daemon's.
  const tg = new TelegramClient({
    apiId,
    apiHash,
    storage: join(dir, 'account.session'),
    logLevel: 1,
    network: { middlewares: [signedOut, ...networkMiddlewares.basic()] },
  });
  return { tg, hooks };
}
/** @typedef {Awaited<ReturnType<typeof client>>} Client */

/** @param {Peer} p */
const peer = (p) => ({ id: p.id, name: p.displayName, username: p.username ?? null });

/** An open, signed-in client as telegram.js takes it. @param {Client} c @param {User} me @param {string} dir @returns {TelegramTransport} */
function transport({ tg, hooks }, me, dir) {
  /** @param {Peer} chat */
  const title = (chat) => (chat.id === me.id ? 'Saved Messages' : chat.displayName);
  /**
   * Who first wrote a forwarded message: mtcute names a user who hides their account, and throws
   * where Telegram names no one. Null if it is not a forward.
   * @param {Message} m
   */
  const origin = (m) => {
    if (!m.forward) return null;
    try {
      return m.forward.sender.displayName;
    } catch {
      return 'someone Telegram does not name';
    }
  };
  /**
   * The user's own messages are `own` by their sender: mtcute counts Saved Messages as incoming.
   * @param {Message} m @returns {TelegramMessage}
   */
  const message = (m) => ({
    chatId: m.chat.id,
    chatTitle: title(m.chat),
    id: m.id,
    senderId: m.sender.id,
    senderName: m.sender.displayName,
    senderUsername: m.sender.username ?? null,
    own: m.sender.id === me.id,
    asChat: m.sender.type === 'chat',
    forwardedFrom: origin(m),
    text: m.text,
    media: m.media?.type ?? (m.isService ? (m.action?.type ?? 'service message') : null),
    date: m.date.getTime(),
    replyTo: m.replyToMessage?.id ?? null,
    // mtcute 0.32.9 knows nothing of channels' direct-messages topics.
    topic: null,
  });
  /** @template T @param {() => Promise<T>} fn */
  const asked = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      throw readable(err);
    }
  };
  return {
    me: peer(me),
    listen(onMessage, onTrouble) {
      // A scheduled message is not sent yet; a service message (a join, a pin) says nothing.
      tg.onNewMessage.add((m) => {
        if (!m.isScheduled && !m.isService) onMessage(message(m));
      });
      hooks.signedOut = (text) => onTrouble(MEANINGS[text], true);
      tg.onError.add((err) => console.error('[telegram]', err));
    },
    topicOf: async () => null,
    send: (chat, text, replyTo, _topic, signal) =>
      asked(async () => {
        const sent = await tg.sendText(chat, text, { ...(replyTo ? { replyTo } : {}), abortSignal: signal });
        return { id: sent.id, chatId: sent.chat.id };
      }),
    history: (chat, limit, { before, around } = {}) =>
      asked(async () => {
        // Older than `before`, or the messages either side of `around` with it, else the newest.
        const at = around ?? before;
        const page = at === undefined ? {} : { offset: { id: around === undefined ? at : at + 1, date: 0 }, ...(around === undefined ? {} : { addOffset: -Math.floor(limit / 2) }) };
        // Service messages (a join, a pin) stay, named by their action: dropping them could leave
        // a page empty, with no id to page back from.
        return [...(await tg.getHistory(chat, { limit, ...page }))].reverse().map(message);
      }),
    chats: (limit, query) =>
      asked(async () => {
        const wanted = query?.toLowerCase();
        const chats = [];
        // Every chat when looking one up by name, else only as many as asked for.
        for await (const dialog of tg.iterDialogs({ archived: 'keep', ...(wanted ? {} : { limit }) })) {
          const p = dialog.peer;
          const found = { id: p.id, name: title(p), username: p.username ?? null, kind: KINDS[p.type === 'chat' ? p.chatType : p.id === me.id ? 'self' : p.isBot ? 'bot' : 'user'], unread: dialog.unreadCount };
          if (wanted && !found.name.toLowerCase().includes(wanted) && !found.username?.toLowerCase().includes(wanted)) continue;
          chats.push(found);
          if (chats.length >= limit) break;
        }
        return chats;
      }),
    search: (query, chat, limit) =>
      asked(async () => (await (chat === null ? tg.searchGlobal({ query, limit }) : tg.searchMessages({ chatId: chat, query, limit }))).filter((m) => !m.isService).map(message)),
    stop: () => tg.destroy(),
    async forget() {
      await tg.logOut().catch((err) => console.error('[telegram] could not log the account out:', err));
      await tg.destroy();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Starts signing in from nothing: any session kept in `dir` is deleted first.
 * @param {{ apiId: number, apiHash: string, dir: string }} options @returns {Promise<TelegramUserLogin>}
 */
export async function startUserLogin({ apiId, apiHash, dir }) {
  await rm(dir, { recursive: true, force: true });
  const c = await client({ apiId, apiHash, dir });
  const { tg } = c;
  let phone = '';
  let phoneCodeHash = '';
  return {
    async sendCode(number) {
      phone = number;
      try {
        // A fresh session is never signed in already, so Telegram sends a code.
        const sent = /** @type {SentCode} */ (await tg.sendCode({ phone }));
        if (sent.type === 'email_required') throw new TelegramRefused(400, 'Telegram wants an email address set up for this account first: sign in once in a Telegram app, then try again');
        phoneCodeHash = sent.phoneCodeHash;
        return { via: sent.type };
      } catch (err) {
        throw readable(err);
      }
    },
    async signIn(code) {
      try {
        return transport(c, await tg.signIn({ phone, phoneCodeHash, phoneCode: code }), dir);
      } catch (err) {
        if (rpcText(err) !== 'SESSION_PASSWORD_NEEDED') throw readable(err);
        return { password: await tg.getPasswordHint().catch(() => null) };
      }
    },
    async checkPassword(password) {
      try {
        return transport(c, await tg.checkPassword(password), dir);
      } catch (err) {
        throw readable(err);
      }
    },
    async cancel() {
      await tg.destroy();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Opens the session kept in `dir`, signed in as it was.
 * @param {{ apiId: number, apiHash: string, dir: string }} options @returns {Promise<TelegramTransport>}
 */
export async function resumeUser({ apiId, apiHash, dir }) {
  const c = await client({ apiId, apiHash, dir });
  try {
    await c.tg.connect();
    const me = await c.tg.getMe();
    // Starts the updates loop, as signing in does.
    await c.tg.notifyLoggedIn(me.raw);
    return transport(c, me, dir);
  } catch (err) {
    await c.tg.destroy().catch(() => {});
    // Only an ended session or a refused app needs its user; anything else is tried again.
    const text = rpcText(err);
    if (text && !SIGNED_OUT.has(text) && !text.startsWith('API_ID_') && text !== 'FLOOD_WAIT_%d') throw new Error(`Telegram: ${text}`);
    throw readable(err);
  }
}
