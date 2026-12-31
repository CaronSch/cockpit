/** The messages a conversation's agent asks to send as the user in Telegram chats not linked to it, each sent only once approved. */
import { onOwnScreen } from '../device-lock.js';
import { button, el } from '../ui/dom.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { TelegramDraft } from '../../daemon/telegram.js' */

/** After a click, or once the cards moved, none takes a click for this long: a double click never approves the next message. */
const SETTLE_MS = 600;

/** @param {{ daemon: DaemonClient, file: () => string | null, onError: (err: unknown) => void }} o */
export function createTelegramDrafts({ daemon, file, onError }) {
  const root = el('div', 'telegram-drafts');
  root.hidden = true;
  let drawn = '[]';
  let settledAt = -Infinity;

  const now = () => (daemon.telegram()?.drafts ?? []).filter((d) => d.sessionFile === file());

  /** @param {TelegramDraft} draft */
  function card(draft) {
    const node = el('section', 'omp-dialog telegram-draft');
    node.setAttribute('role', 'group');
    node.setAttribute('aria-label', `Telegram message to ${draft.chatTitle}`);
    const said = el('div', 'omp-dialog-said');
    const unsure = draft.state === 'unsure';
    const title = el('div', 'omp-dialog-title', unsure ? 'May have been sent to ' : 'Send as you on Telegram to ');
    title.append(el('bdi', '', draft.chatTitle));
    const who = [draft.username && `@${draft.username}`, draft.kind, `chat ${draft.chatId}`].filter(Boolean).join(' · ');
    said.append(el('span', 'omp-dialog-kicker', unsure ? 'Check the chat' : 'Needs your approval'), title, el('div', 'omp-muted', who));
    node.append(said);
    if (draft.replyTo) {
      const quote = el('blockquote', 'telegram-draft-reply');
      quote.append('Replying to ', el('bdi', '', draft.replyTo.senderName), ': ', el('bdi', '', draft.replyTo.text));
      node.append(quote);
    }
    const text = el('pre', 'omp-pre telegram-draft-text', draft.text);
    text.dir = 'auto';
    node.append(text);
    if (draft.error) node.append(el('p', 'omp-error', unsure ? `Telegram did not say whether it went: ${draft.error}` : `Not sent. ${draft.error}`));

    if (!onOwnScreen()) {
      node.append(el('p', 'omp-muted', 'Approve or discard it on the computer running Cockpit.'));
      return node;
    }
    const decide = (/** @type {boolean} */ approve) => () => {
      if (performance.now() < settledAt) return;
      settle();
      daemon.decideTelegramDraft(draft.id, approve).catch(onError);
    };
    const actions = el('div', 'omp-dialog-actions');
    const sending = draft.state === 'sending';
    if (!unsure) actions.append(button('btn btn-accent', sending ? 'Sending…' : draft.error ? 'Send again' : 'Send', decide(true)));
    actions.append(button('btn', unsure ? 'Dismiss' : 'Discard', decide(false)));
    for (const control of actions.querySelectorAll('button')) control.disabled = sending;
    node.append(actions);
    return node;
  }

  const settle = () => (settledAt = performance.now() + SETTLE_MS);

  return {
    root,
    /** For what else moves these cards. */
    settle,
    changed: () => JSON.stringify(now()) !== drawn,
    draw() {
      const drafts = now();
      const key = JSON.stringify(drafts);
      if (key === drawn) return;
      drawn = key;
      settle();
      root.replaceChildren(...drafts.map(card));
      root.hidden = drafts.length === 0;
    },
  };
}
