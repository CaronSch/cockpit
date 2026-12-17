/**
 * A Telegram bot, through the Bot API with its token alone: the transport telegram.js uses when the user connects a bot.
 * A channel's direct-messages inbox needs each send's topic, taken from the answered message as seen here, else refused: a guess could
 * answer one person in another's topic. The token is in every request URL, so no error quotes the URL.
 */
import { TelegramRefused } from './telegram.js';
/** @import { TelegramMessage, TelegramTransport } from './telegram.js' */

const API = 'https://api.telegram.org';
/** `getUpdates` long-poll wait, in seconds. */
const POLL_S = 50;
const MAX_KEPT = 100;
const MAX_BACKOFF_MS = 5 * 60_000;
const MEDIA = ['photo', 'video', 'voice', 'audio', 'document', 'sticker', 'animation', 'video_note', 'location', 'contact', 'poll'];

/** @param {any} user */
const nameOf = (user) => [user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || user?.title || String(user?.id ?? '?');

/**
 * Original author of a forward, or null.
 * @param {any} origin
 */
const originOf = (origin) => (origin ? (origin.sender_user_name ?? nameOf(origin.sender_user ?? origin.sender_chat ?? origin.chat)) : null);

/**
 * With `sender_chat` (anonymous admins, channel posts), `from` is a shared stand-in.
 * @param {any} msg @param {boolean} own @returns {TelegramMessage}
 */
const message = (msg, own) => ({
  chatId: msg.chat.id,
  chatTitle: msg.chat.title ?? nameOf(msg.chat),
  id: msg.message_id,
  senderId: msg.sender_chat?.id ?? msg.from?.id ?? msg.chat.id,
  senderName: nameOf(msg.sender_chat ?? msg.from ?? msg.chat),
  senderUsername: (msg.sender_chat ?? msg.from ?? msg.chat).username ?? null,
  own,
  asChat: msg.sender_chat !== undefined,
  forwardedFrom: originOf(msg.forward_origin),
  text: msg.text ?? msg.caption ?? '',
  media: MEDIA.find((kind) => msg[kind] !== undefined) ?? null,
  date: msg.date * 1000,
  replyTo: msg.reply_to_message?.message_id ?? null,
  topic: msg.direct_messages_topic?.topic_id ?? null,
});

/**
 * @param {{ token: string, offset: { get(): number, set(offset: number): void }, fetcher?: typeof fetch }} options
 * @returns {Promise<TelegramTransport>}
 */
export async function connectBot({ token, offset, fetcher = fetch }) {
  const abort = new AbortController();

  /** @param {string} method @param {Record<string, unknown>} [params] @returns {Promise<any>} */
  async function call(method, params = {}) {
    /** @type {Response} */
    let res;
    try {
      res = await fetcher(`${API}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: abort.signal,
      });
    } catch (err) {
      if (abort.signal.aborted) throw err;
      throw new Error('Telegram is unreachable: is this Mac online?');
    }
    const body = await res.json().catch(() => null);
    if (body?.ok) return body.result;
    if (res.status === 401 || res.status === 404) throw new TelegramRefused(400, 'Telegram refused the bot token: copy it again from @BotFather');
    throw new Error(`Telegram: ${body?.description ?? `HTTP ${res.status}`}`);
  }

  const me = await call('getMe');
  /** Bots can't read history; this is what it saw, oldest first. @type {Map<number, TelegramMessage[]>} */
  const seen = new Map();
  /** @type {Map<number, boolean>} */
  const inboxes = new Map();
  /** @param {any} msg @param {boolean} own */
  function remember(msg, own) {
    const m = message(msg, own);
    inboxes.set(m.chatId, msg.chat.is_direct_messages === true);
    const kept = seen.get(m.chatId) ?? [];
    kept.push(m);
    if (kept.length > MAX_KEPT) kept.shift();
    seen.set(m.chatId, kept);
    return m;
  }
  /** @param {number} chat */
  async function inbox(chat) {
    const known = inboxes.get(chat);
    if (known !== undefined) return known;
    const info = await call('getChat', { chat_id: chat });
    inboxes.set(info.id, info.is_direct_messages === true);
    return info.is_direct_messages === true;
  }

  return {
    me: { id: me.id, name: nameOf(me), username: me.username ?? null },
    listen(onMessage, onTrouble) {
      void (async () => {
        let backoff = 1000;
        let troubled = false;
        while (!abort.signal.aborted) {
          try {
            const updates = await call('getUpdates', { offset: offset.get(), timeout: POLL_S, allowed_updates: ['message'] });
            if (troubled) onTrouble(null);
            troubled = false;
            backoff = 1000;
            for (const update of updates) {
              if (update.message) onMessage(remember(update.message, false));
            }
            if (updates.length) offset.set(updates[updates.length - 1].update_id + 1);
          } catch (err) {
            if (abort.signal.aborted) return;
            onTrouble(err instanceof Error ? err.message : String(err), err instanceof TelegramRefused);
            troubled = true;
            // A refused token needs the user to reconnect.
            if (err instanceof TelegramRefused) return;
            await Bun.sleep(backoff);
            backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
          }
        }
      })();
    },
    async topicOf(chat, replyTo) {
      const answered = replyTo === null ? undefined : seen.get(chat)?.find((m) => m.id === replyTo);
      if (answered?.topic != null) return answered.topic;
      if (!(await inbox(chat))) return null;
      throw new TelegramRefused(
        400,
        replyTo === null
          ? `chat ${chat} is a channel's direct messages, where each person has a topic of their own: answer one with \`reply_to\` set to their message. Nothing was sent.`
          : answered
            ? `message ${replyTo} carries no direct-messages topic, so whose topic to answer in is unknown. Nothing was sent.`
            : `message ${replyTo} is not one this bot saw in chat ${chat} since Cockpit started, so whose direct-messages topic it is in is unknown: \`read\` lists those it saw. Nothing was sent.`,
      );
    },
    async send(chat, text, replyTo, topic) {
      const sent = await call('sendMessage', {
        chat_id: chat,
        text,
        ...(topic !== null ? { direct_messages_topic_id: topic } : {}),
        ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      });
      remember(sent, true);
      return { id: sent.message_id, chatId: sent.chat.id };
    },
    async history(chat, limit, { before, around } = {}) {
      const kept = seen.get(chat) ?? [];
      if (around !== undefined) {
        const at = kept.findIndex((m) => m.id >= around);
        const from = Math.max(0, (at === -1 ? kept.length : at) - Math.floor(limit / 2));
        return kept.slice(from, from + limit);
      }
      return (before === undefined ? kept : kept.filter((m) => m.id < before)).slice(-limit);
    },
    async stop() {
      abort.abort();
    },
    async forget() {
      abort.abort();
    },
  };
}
