/**
 * Telegram setup: a popup over the workbench that connects Cockpit to Telegram, as a bot or as its
 * user's own account (daemon/telegram.js), and lists the chats linked to conversations: a modal
 * <dialog>, as the phone setup is, opened from the Config menu's Telegram row. A message in a linked
 * chat prompts its conversation, and agents read and send through their `telegram` tool, in the
 * chats linked to their conversation only.
 *
 * Not connected, it offers both ways in: a bot's token from @BotFather, or an account's api_id
 * and api_hash from my.telegram.org with its phone number, then the code Telegram sends (where it
 * went, said) and the two-step password if the account has one; the sign-in's steps are the
 * daemon's, so every page shows the same one. Connected, its heading says how the connection is
 * doing; one Telegram refuses offers the forms again, as the same bot or account keeps its links.
 * Below: how to link a chat (an agent gives the code), the links a bot's `/link` asked for, each
 * with the chat, who sent the code (name and @username), how long ago, whether from the account
 * behind the user's other links, and the conversation it would reach, to Allow or Refuse (anyone
 * who can message a bot can send it a code), then each linked
 * chat, the conversation it reaches (a click shows it in an agent window, closing the popup), who
 * may prompt it (only who linked it, or, after a warning, anyone in the chat: chosen here alone)
 * and Unlink. Done, Esc or a click outside closes it. Secrets go to the daemon in a request body and
 * are cleared from the page once connected.
 */
import { button, el, setText } from './dom.js';
import { errorMessage } from './format.js';
import { showConversation } from '../sessions/running.js';
import { ago } from '../timeline/time.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { TelegramView } from '../../daemon/telegram.js' */

/** Where Telegram sent a sign-in code, by mtcute's `SentCode.type`. @type {Readonly<Record<string, string>>} */
const SENT_VIA = {
  app: 'in the Telegram app on your other devices',
  sms: 'by text message',
  sms_word: 'by text message',
  sms_phrase: 'by text message',
  firebase: 'by text message',
  call: 'by a phone call',
  flash_call: 'as a missed call: the code is the last digits of the number that called',
  missed_call: 'as a missed call: the code is the last digits of the number that called',
  email: 'by email',
  fragment: 'to your number on Fragment',
};

/** @param {...(string | Node)} parts */
function para(...parts) {
  const p = el('p');
  p.append(...parts);
  return p;
}

/**
 * A labelled text box; Enter in it presses its form's button (wired below).
 * @param {string} label @param {{ type?: string, placeholder?: string, inputMode?: string }} [options]
 */
function field(label, { type = 'text', placeholder = '', inputMode = '' } = {}) {
  const root = el('label', 'telegram-field');
  const input = el('input', 'omp-field');
  input.type = type;
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (inputMode) input.inputMode = inputMode;
  root.append(el('span', 'telegram-label', label), input);
  return { root, input };
}

/** Whether anyone but who linked a chat could write in it: not in a bot's private chat. @param {TelegramView['links'][number]} link @param {boolean} isBot */
const shared = (link, isBot) => !isBot || link.chatId < 0;

/**
 * How Telegram is doing, in a few words, for the Config menu's row.
 * @param {TelegramView | null} view
 */
export function telegramText(view) {
  const connection = view?.connection;
  if (view?.login) return 'Signing in…';
  if (!connection) return 'Not connected';
  const as = connection.kind === 'bot' ? `@${connection.me.username ?? connection.me.name}` : connection.me.name;
  const state = { on: 'connected', connecting: 'connecting…', error: 'retrying', refused: 'refused: connect again', off: '' }[view.state];
  const links = view.links.length === 1 ? '1 linked chat' : `${view.links.length} linked chats`;
  const waiting = view.pending.length === 1 ? '; 1 link to allow' : view.pending.length ? `; ${view.pending.length} links to allow` : '';
  return `${as}, ${state}; ${links}${waiting}`;
}

/** The popup while it is open: asked again, it stays the one. @type {HTMLDialogElement | null} */
let shown = null;

/**
 * Opens the Telegram setup, unless it is open already. `show` shows a conversation in an agent window.
 * @param {DaemonClient} daemon @param {(params: LeafParams) => void} show
 */
export function openTelegramSetup(daemon, show) {
  if (shown) return;
  const dialog = /** @type {HTMLDialogElement} */ (el('dialog', 'phone-setup telegram-setup'));
  dialog.setAttribute('aria-label', 'Telegram');
  const body = el('div', 'phone-setup-body');
  const head = el('div', 'phone-setup-head');
  head.append(el('h2', 'phone-setup-title', 'Telegram'), button('btn', 'Done', () => dialog.close()));
  body.append(head);
  dialog.append(body);
  // The dialog itself is hit only outside its body: on the backdrop.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  const root = el('div', 'setup telegram');
  const failure = el('p', 'telegram-error');
  failure.setAttribute('role', 'alert');

  /** Whether the next sign-in step drawn should take focus: this popup asked for it. */
  let focusStep = false;

  /**
   * Runs `fn`, the popup's controls off meanwhile; a refusal is said under the form. `step`: it
   * leads to a sign-in step, whose box then takes focus here, in the page that asked.
   * @param {() => Promise<void>} fn @param {boolean} [step]
   */
  async function act(fn, step = false) {
    setText(failure, '');
    focusStep = step;
    root.toggleAttribute('data-busy', true);
    draw();
    try {
      await fn();
    } catch (err) {
      focusStep = false;
      setText(failure, errorMessage(err));
    } finally {
      root.removeAttribute('data-busy');
      draw();
    }
  }

  // Connected: how it is doing, and what to do with it.
  const connected = el('section', 'setup-step');
  const state = el('span', 'setup-state');
  state.setAttribute('aria-live', 'polite');
  const connectedTitle = el('h3', 'setup-step-title', 'Connection');
  connectedTitle.append(' ', state);
  const who = el('p', 'telegram-status');
  const trouble = el('p', 'telegram-trouble');
  const howTo = el('p', 'setup-about');
  const disconnect = button('btn btn-danger', 'Disconnect', () => {
    const what = daemon.telegram()?.connection?.kind === 'user' ? 'Log Cockpit out of your account and forget every linked chat?' : 'Disconnect the bot and forget every linked chat?';
    if (window.confirm(what)) void act(() => daemon.disconnectTelegram());
  });
  const disconnectRow = el('div', 'setup-actions');
  disconnectRow.append(disconnect);
  connected.append(connectedTitle, who, trouble, howTo, disconnectRow);

  // Not connected, or refused: which way in.
  const choose = el('fieldset', 'setup-step telegram-choose');
  const legend = el('legend', 'setup-step-title');
  const choice = el('div', 'telegram-choice');
  const group = `telegram-way-${crypto.randomUUID()}`;
  /** @param {string} label @param {string} detail */
  const option = (label, detail) => {
    const row = el('label', 'config-setting');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = group;
    radio.addEventListener('change', () => {
      setText(failure, '');
      draw();
    });
    row.append(radio, el('span', '', label), el('span', 'config-detail', detail));
    return { row, radio };
  };
  const botWay = option('A bot', 'Only chats with the bot reach your agents; nothing of your account is shared. The simplest.');
  const userWay = option('Your own account', 'Agents read and send as you, only in the chats you link to them, and in Saved Messages. Needs an app of your own from my.telegram.org.');
  botWay.radio.checked = true;
  choice.append(botWay.row, userWay.row);

  const botForm = el('div', 'setup-todo');
  const token = field('Bot token', { type: 'password', placeholder: '123456:ABC-DEF…' });
  const connectBot = button('btn btn-accent', 'Connect bot', () => void act(() => daemon.connectTelegramBot(token.input.value)));
  const botActions = el('div', 'setup-actions');
  botActions.append(connectBot);
  // A new bot comes from /newbot; a refused one's token, again, from /mybots.
  const newBot = para('In Telegram, message ', el('code', 'setup-command', '@BotFather'), ', send ', el('code', 'setup-command', '/newbot'), ', and paste the token it gives here.');
  const sameBot = para('In Telegram, message ', el('code', 'setup-command', '@BotFather'), ', send ', el('code', 'setup-command', '/mybots'), ', pick the bot, then API Token, and paste it here (Revoke gives a new one).');
  botForm.append(newBot, sameBot, token.root, botActions);

  const userForm = el('div', 'setup-todo');
  const apiId = field('api_id', { inputMode: 'numeric' });
  const apiHash = field('api_hash', { type: 'password' });
  const phone = field('Phone number', { type: 'tel', placeholder: '+44 7700 900123' });
  const sendCode = button('btn btn-accent', 'Send code', () =>
    void act(() => daemon.startTelegramAccount({ apiId: Number(apiId.input.value.trim()), apiHash: apiHash.input.value.trim(), phone: phone.input.value }), true),
  );
  const userActions = el('div', 'setup-actions');
  userActions.append(sendCode);
  userForm.append(
    para('Sign in at ', el('code', 'setup-command', 'https://my.telegram.org'), ', open API development tools, create an app (any name and platform), and copy its api_id and api_hash here.'),
    apiId.root,
    apiHash.root,
    phone.root,
    userActions,
  );
  choose.append(legend, choice, botForm, userForm);

  // An account's sign-in under way.
  const signIn = el('section', 'setup-step');
  const signInAbout = el('p', 'setup-about');
  const code = field('Code');
  const password = field('Two-step verification password', { type: 'password' });
  const submit = button('btn btn-accent', 'Sign in', () =>
    void act(() => (daemon.telegram()?.login?.step === 'password' ? daemon.telegramPassword(password.input.value) : daemon.telegramCode(code.input.value)), true),
  );
  const cancel = button('btn', 'Cancel', () => void act(() => daemon.cancelTelegramLogin()));
  const signInActions = el('div', 'setup-actions');
  signInActions.append(submit, cancel);
  signIn.append(el('h3', 'setup-step-title', 'Sign in'), signInAbout, code.root, password.root, signInActions);

  const waiting = el('section', 'setup-step');
  const requestList = el('ul', 'telegram-links');
  waiting.append(el('h3', 'setup-step-title', 'Needs your approval'), requestList);

  const linked = el('section', 'setup-step');
  const linkList = el('ul', 'telegram-links');
  linked.append(el('h3', 'setup-step-title', 'Linked chats'), linkList);

  root.append(connected, choose, signIn, failure, waiting, linked);
  body.append(root);

  for (const [input, target] of /** @type {const} */ ([[token.input, connectBot], [apiId.input, sendCode], [apiHash.input, sendCode], [phone.input, sendCode], [code.input, submit], [password.input, submit]])) {
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !target.disabled) target.click();
    });
  }

  /**
   * The head of a link's row: its chat, then the conversation it reaches, as a link-like button
   * that shows it in an agent window.
   * @param {TelegramView['links'][number] | TelegramView['pending'][number]} link
   */
  function linkHead(link) {
    const head = el('div', 'telegram-link-head');
    const arrow = el('span', 'telegram-arrow', ' → ');
    arrow.setAttribute('aria-hidden', 'true');
    const conversation = button('telegram-conversation', link.conversation ?? 'its conversation', () => {
      show(showConversation({ file: link.target.sessionFile, meta: null, cwd: link.target.cwd, name: link.conversation }));
      dialog.close();
    });
    head.append(el('strong', '', link.chatTitle), arrow, conversation);
    return head;
  }

  /**
   * A link a bot's `/link` asked for: who sent the code, to Allow or Refuse.
   * @param {TelegramView['pending'][number]} request @param {TelegramView['links']} links
   */
  function requestRow(request, links) {
    const row = el('li', 'telegram-link telegram-request');
    const sender = `${request.senderName}${request.senderUsername ? ` (@${request.senderUsername})` : ''}`;
    const where = request.chatId < 0 ? 'in this group' : 'in a private chat with the bot';
    const account = request.knownSender ? 'the account behind your other links' : 'an account none of your links has';
    const replaced = links.find((l) => l.chatId === request.chatId);
    const age = Date.now() - request.createdAt;
    const about = el('p', 'setup-about', `${sender} sent the code ${age < 60_000 ? 'just now' : `${ago(age)} ago`} ${where}, from ${account}.`);
    const warning = el('p', 'setup-about', 'Allow only if you sent this code. Only their messages in this chat will prompt the agent, which can run commands on this Mac.');
    if (replaced) warning.append(` It replaces this chat’s link to ${replaced.conversation ? `“${replaced.conversation}”` : 'another conversation'}.`);
    const controls = el('div', 'setup-actions');
    const allow = button('btn btn-accent', 'Allow', () => void act(() => daemon.decideTelegramLink(request.id, true)));
    allow.setAttribute('aria-label', `Allow linking ${request.chatTitle}`);
    const refuse = button('btn', 'Refuse', () => void act(() => daemon.decideTelegramLink(request.id, false)));
    refuse.setAttribute('aria-label', `Refuse linking ${request.chatTitle}`);
    controls.append(allow, refuse);
    row.append(linkHead(request), about, warning, controls);
    return row;
  }

  /** @param {TelegramView['links'][number]} link @param {boolean} isBot */
  function linkRow(link, isBot) {
    const row = el('li', 'telegram-link');
    const controls = el('div', 'setup-actions telegram-link-actions');
    const warning = isBot
      ? 'Anyone who can message the bot in this chat can then make the agent run commands on this Mac. Their messages are marked as a third party’s, but that is not a defence.'
      : 'Anyone who writes in this chat can then make the agent run commands on this Mac and send as you. Their messages are marked as a third party’s, but that is not a defence.';
    if (shared(link, isBot)) {
      const pick = el('label', 'telegram-pick');
      const select = el('select', 'omp-field telegram-who');
      select.setAttribute('aria-label', `Who can prompt the agent from ${link.chatTitle}`);
      for (const [value, label] of [['only', `Only ${link.ownerName}`], ['anyone', 'Anyone in the chat']]) {
        const opt = el('option', '', label);
        opt.value = value;
        select.append(opt);
      }
      select.value = link.anyone ? 'anyone' : 'only';
      select.addEventListener('change', () => {
        const anyone = select.value === 'anyone';
        // It shows what the daemon keeps until the daemon says otherwise.
        select.value = link.anyone ? 'anyone' : 'only';
        if (anyone && !window.confirm(`${warning}\n\nLet anyone in ${link.chatTitle} prompt the agent?`)) return;
        void act(() => daemon.setTelegramAnyone(link.id, anyone));
      });
      pick.append(el('span', 'telegram-label', 'Who can prompt the agent'), select);
      controls.append(pick);
    } else {
      controls.append(el('span', 'setup-about', `Only ${link.ownerName} writes here.`));
    }
    const unlink = button('btn', 'Unlink', () => void act(() => daemon.unlinkTelegram(link.id)));
    unlink.setAttribute('aria-label', `Unlink ${link.chatTitle}`);
    controls.append(unlink);
    row.append(linkHead(link), controls);
    if (link.anyone) row.append(el('p', 'telegram-warning', warning));
    return row;
  }

  /** The links and requests last drawn, so a change elsewhere in the view leaves the rows (and their focus) alone. */
  let drawnLinks = '';
  /** The sign-in step last drawn, so focus moves to a new step's box once. */
  let drawnStep = '';
  /** Whether the refused connection's way in was chosen for its user yet. */
  let preselected = false;

  function draw() {
    const view = daemon.telegram();
    const busy = root.hasAttribute('data-busy');
    const connection = view?.connection ?? null;
    const login = view?.login ?? null;
    const refused = view?.state === 'refused';
    connected.hidden = !connection;
    linked.hidden = !connection;
    waiting.hidden = !connection || !view?.pending.length;
    choose.hidden = Boolean(login) || (Boolean(connection) && !refused);
    legend.textContent = 'Connect';
    if (refused && connection && !preselected) (connection.kind === 'bot' ? botWay : userWay).radio.checked = true;
    preselected = refused;
    botForm.hidden = !botWay.radio.checked;
    userForm.hidden = !userWay.radio.checked;
    newBot.hidden = refused && connection?.kind === 'bot';
    sameBot.hidden = !newBot.hidden;
    signIn.hidden = !login;
    // A sign-in replacing a refused connection is finished or cancelled before it is disconnected.
    disconnect.hidden = Boolean(login);

    if (login) {
      signInAbout.textContent =
        login.step === 'code'
          ? `Telegram sent a code to ${login.phone} ${SENT_VIA[login.via] ?? `(${login.via})`}. Type it here.`
          : `This account has a two-step verification password${login.hint ? ` (hint: ${login.hint})` : ''}.`;
      code.root.hidden = login.step !== 'code';
      password.root.hidden = login.step !== 'password';
      if (login.step !== drawnStep && focusStep) {
        focusStep = false;
        (login.step === 'code' ? code.input : password.input).focus();
      }
    }
    drawnStep = login?.step ?? '';

    if (connection) {
      const me = connection.me;
      const isBot = connection.kind === 'bot';
      const states = { on: '✓ connected', connecting: 'connecting…', error: 'retrying', refused: '✗ refused', off: '' };
      state.textContent = states[view?.state ?? 'off'];
      connected.dataset.state = view?.state === 'on' ? 'ok' : refused ? 'missing' : '';
      who.textContent = isBot ? `As the bot @${me.username ?? me.name}.` : `As your account, ${me.name}${me.username ? ` (@${me.username})` : ''}.`;
      trouble.textContent = view?.error ?? '';
      trouble.dataset.refused = String(refused);
      howTo.hidden = refused;
      howTo.textContent = isBot
        ? `To link a chat, ask an agent to link its conversation to Telegram: it gives a code, which you send as /link CODE to @${me.username ?? me.name}, then allow the link here. In a group, send /link@${me.username ?? me.name} CODE; the bot sees the group’s other messages only once it is an admin, or its privacy mode is off in @BotFather (/setprivacy).`
        : 'To link a chat, ask an agent to link its conversation to Telegram: it gives a code, which you send as /link CODE in the chat, from this account. Saved Messages makes a private line to the agent. Cockpit sends its own confirmations and errors only there; an agent reads and replies as you only in the chats linked to its conversation, and Saved Messages.';
      if (refused) legend.textContent = isBot ? 'Connect again: the same bot keeps its linked chats' : 'Connect again: the same account keeps its linked chats';
      const links = view?.links ?? [];
      const pending = view?.pending ?? [];
      const key = JSON.stringify([links, pending, isBot]);
      if (key !== drawnLinks) {
        drawnLinks = key;
        requestList.replaceChildren(...pending.map((request) => requestRow(request, links)));
        linkList.replaceChildren(...(links.length ? links.map((link) => linkRow(link, isBot)) : [el('li', 'setup-about', 'None yet.')]));
      }
    } else drawnLinks = '';

    for (const control of root.querySelectorAll('button, select')) /** @type {HTMLButtonElement | HTMLSelectElement} */ (control).disabled = busy;
    // Secrets are not kept in the page once sent.
    if (connection && !refused) token.input.value = apiHash.input.value = '';
    if (!login) code.input.value = password.input.value = '';
  }

  const off = daemon.onTelegram(draw);
  draw();
  dialog.addEventListener('close', () => {
    off();
    dialog.remove();
    shown = null;
  });
  document.body.append(dialog);
  shown = dialog;
  dialog.showModal();
}
