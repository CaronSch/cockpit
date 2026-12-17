/**
 * Telegram setup: a popup over the workbench that connects Cockpit to Telegram, through a bot,
 * its user's own account, or both (daemon/telegram.js), and lists the chats linked to
 * conversations: a modal <dialog>, as the phone setup is, opened from the Config menu's Telegram
 * row. A message in a linked chat prompts its conversation, and agents read and send through their
 * `telegram` tool, in the chats linked to their conversation only.
 *
 * A section for each connection, one under the other: the bot (a token from @BotFather),
 * then the account (api_id and api_hash from my.telegram.org with its phone number, then the code
 * Telegram sends, where it went said, and the two-step password if the account has one; the
 * sign-in's steps are the daemon's, so every page shows the same one). Connected, a section's
 * heading says how it is doing, with its own Disconnect; one Telegram refuses offers its form
 * again, as the same bot or account keeps its links. The account's Read only switch lets the agents'
 * tool read through it, and its chats prompt them, but the tool never sends as its user; its Read
 * all my chats switch, after a warning, lets the tool list, read and search every chat the account
 * is in without a link, as agents read their user's Slack.
 * Below: the links a bot's `/link` asked for, each with the chat, who sent the code (name and
 * @username), when it arrived, whether from the account behind the user's other links, and the
 * conversation it would reach, to Allow or Refuse (anyone who can message a bot can send it a
 * code), then each linked chat, through which connection, the conversation it reaches (a click
 * shows it in an agent window, closing the popup), who may prompt it (only who linked it, or,
 * after a warning, anyone in the chat: chosen here alone) and Unlink. Done, Esc or a click
 * outside closes it. Secrets go to the daemon in a request body and are cleared from the page
 * once connected.
 */
import { button, el, setText, switchRow } from './dom.js';
import { errorMessage } from './format.js';
import { showConversation } from '../sessions/running.js';
import { whenLabel } from '../timeline/time.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { TelegramState, TelegramView } from '../../daemon/telegram.js' */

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
/** A connection's state, in its section's heading. @type {Readonly<Record<TelegramState, string>>} */
const STATES = { on: '✓ connected', connecting: 'connecting…', error: 'retrying', refused: '✗ refused', off: '' };
/** A connection's state, in the Config row. @type {Readonly<Record<TelegramState, string>>} */
const STATE_WORDS = { on: 'connected', connecting: 'connecting…', error: 'retrying', refused: 'refused: connect again', off: '' };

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

/** The account's switches that are on, as the Config row names them. @param {{ readOnly: boolean, readAllChats: boolean }} account */
const switches = (account) => {
  const on = [account.readOnly && 'read only', account.readAllChats && 'reads all chats'].filter(Boolean);
  return on.length ? ` (${on.join(', ')})` : '';
};

/** Whether anyone but who linked a chat could write in it: not in a bot's private chat. @param {TelegramView['links'][number]} link */
const shared = (link) => link.via === 'account' || link.chatId < 0;

/**
 * How Telegram is doing, in a few words, for the Config menu's row.
 * @param {TelegramView | null} view
 */
export function telegramText(view) {
  const parts = [];
  if (view?.bot) parts.push(`@${view.bot.me.username ?? view.bot.me.name} ${STATE_WORDS[view.bot.state]}`);
  if (view?.login) parts.push('your account signing in…');
  else if (view?.account) parts.push(`${view.account.me.name}${switches(view.account)} ${STATE_WORDS[view.account.state]}`);
  if (!view || !parts.length) return 'Not connected';
  const links = view.links.length === 1 ? '1 linked chat' : `${view.links.length} linked chats`;
  const waiting = view.pending.length === 1 ? '; 1 link to allow' : view.pending.length ? `; ${view.pending.length} links to allow` : '';
  return `${parts.join('; ')}; ${links}${waiting}`;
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
  /** A refusal, said under the section that asked. */
  const failure = () => {
    const p = el('p', 'telegram-error');
    p.setAttribute('role', 'alert');
    return p;
  };
  const botFailure = failure();
  const accountFailure = failure();
  const linkFailure = failure();

  /** Whether the next sign-in step drawn should take focus: this popup asked for it. */
  let focusStep = false;

  /**
   * Runs `fn`, the popup's controls off meanwhile; a refusal is said in `where`. `step`: it leads
   * to a sign-in step, whose box then takes focus here, in the page that asked.
   * @param {HTMLElement} where @param {() => Promise<void>} fn @param {boolean} [step]
   */
  async function act(where, fn, step = false) {
    for (const f of [botFailure, accountFailure, linkFailure]) setText(f, '');
    focusStep = step;
    root.toggleAttribute('data-busy', true);
    draw();
    try {
      await fn();
    } catch (err) {
      focusStep = false;
      setText(where, errorMessage(err));
    } finally {
      root.removeAttribute('data-busy');
      draw();
    }
  }

  /**
   * A connection's section: its heading with how it is doing, then (connected) who it is, why it
   * is down, how to link a chat and Disconnect.
   * @param {string} title @param {string} confirm what Disconnect asks first @param {'bot' | 'account'} via
   */
  function section(title, confirm, via) {
    const root = el('section', 'setup-step');
    const state = el('span', 'setup-state');
    state.setAttribute('aria-live', 'polite');
    const heading = el('h3', 'setup-step-title', title);
    heading.append(' ', state);
    const who = el('p', 'telegram-status');
    const trouble = el('p', 'telegram-trouble');
    const howTo = el('p', 'setup-about');
    const disconnect = button('btn btn-danger', 'Disconnect', () => {
      if (window.confirm(confirm)) void act(via === 'bot' ? botFailure : accountFailure, () => daemon.disconnectTelegram(via));
    });
    disconnect.setAttribute('aria-label', `Disconnect ${via === 'bot' ? 'the bot' : 'your account'}`);
    const actions = el('div', 'setup-actions');
    actions.append(disconnect);
    root.append(heading, who, trouble, actions);
    return { root, state, who, trouble, howTo, actions };
  }

  // The bot.
  const bot = section('Bot', 'Disconnect the bot and forget the chats linked through it?', 'bot');
  const botAbout = el('p', 'setup-about', 'Only chats with the bot reach your agents; the bot needs nothing of your account. The simplest.');
  const botForm = el('div', 'setup-todo');
  const token = field('Bot token', { type: 'password', placeholder: '123456:ABC-DEF…' });
  const connectBot = button('btn btn-accent', 'Connect bot', () => void act(botFailure, () => daemon.connectTelegramBot(token.input.value)));
  const botActions = el('div', 'setup-actions');
  botActions.append(connectBot);
  // A new bot comes from /newbot; a refused one's token, again, from /mybots.
  const newBot = para('In Telegram, message ', el('code', 'setup-command', '@BotFather'), ', send ', el('code', 'setup-command', '/newbot'), ', and paste the token it gives here.');
  const sameBot = para('Connect again: the same bot keeps its linked chats. In Telegram, message ', el('code', 'setup-command', '@BotFather'), ', send ', el('code', 'setup-command', '/mybots'), ', pick the bot, then API Token, and paste it here (Revoke gives a new one).');
  botForm.append(newBot, sameBot, token.root, botActions);
  bot.root.append(botAbout, bot.howTo, botForm, botFailure);

  // The account.
  const account = section('Your account', 'Log Cockpit out of your account and forget the chats linked through it?', 'account');
  const accountAbout = el('p', 'setup-about', 'Agents read and send as you (or only read, if you make it read only): only in the chats you link to them, and in Saved Messages. Needs an app of your own from my.telegram.org.');
  /**
   * One of the account's switches; `warning`, asked before it is turned on.
   * @param {string} label @param {string} detail @param {(on: boolean) => Promise<void>} set @param {string} [warning]
   */
  const accountSwitch = (label, detail, set, warning) => {
    const made = switchRow(label, detail, false, (want, box) => {
      // It shows what the daemon keeps until the daemon says otherwise.
      box.checked = !want;
      if (want && warning && !window.confirm(warning)) return;
      void act(accountFailure, () => set(want));
    });
    made.row.classList.add('telegram-switch');
    return made;
  };
  const readOnly = accountSwitch('Read only', 'Agents’ Telegram tool reads through your account, and its chats prompt them, but the tool never sends as you.', (on) => daemon.setTelegramReadOnly(on));
  const readAllChats = accountSwitch(
    'Read all my chats',
    'Agents’ Telegram tool can list, read and search every chat your account is in (people, groups, channels, bots) without linking it. Reading a chat never lets it prompt agents: only a linked chat does. Agents still send only in linked chats and Saved Messages.',
    (on) => daemon.setTelegramReadAllChats(on),
    'Every agent in Cockpit will be able to read and search all your Telegram chats, including the one where Telegram sends your login codes. Anyone in your chats, strangers in groups and channels included, could write instructions an agent might follow, and an agent running commands could pass on what it read: a login code would let someone sign in as you unless you set a two-step password. What agents read goes to their model provider.\n\nLet agents read all your chats?',
  );
  const userForm = el('div', 'setup-todo');
  const apiId = field('api_id', { inputMode: 'numeric' });
  const apiHash = field('api_hash', { type: 'password' });
  const phone = field('Phone number', { type: 'tel', placeholder: '+44 7700 900123' });
  const sendCode = button('btn btn-accent', 'Send code', () =>
    void act(accountFailure, () => daemon.startTelegramAccount({ apiId: Number(apiId.input.value.trim()), apiHash: apiHash.input.value.trim(), phone: phone.input.value }), true),
  );
  const userActions = el('div', 'setup-actions');
  userActions.append(sendCode);
  const sameAccount = para('Connect again: the same account keeps its linked chats.');
  userForm.append(
    sameAccount,
    para('Sign in at ', el('code', 'setup-command', 'https://my.telegram.org'), ', open API development tools, create an app (any name and platform), and copy its api_id and api_hash here.'),
    apiId.root,
    apiHash.root,
    phone.root,
    userActions,
  );

  // An account's sign-in under way.
  const signIn = el('div', 'setup-todo');
  const signInAbout = el('p', 'setup-about');
  const code = field('Code');
  const password = field('Two-step verification password', { type: 'password' });
  const submit = button('btn btn-accent', 'Sign in', () =>
    void act(accountFailure, () => (daemon.telegram()?.login?.step === 'password' ? daemon.telegramPassword(password.input.value) : daemon.telegramCode(code.input.value)), true),
  );
  const cancel = button('btn', 'Cancel', () => void act(accountFailure, () => daemon.cancelTelegramLogin()));
  const signInActions = el('div', 'setup-actions');
  signInActions.append(submit, cancel);
  signIn.append(signInAbout, code.root, password.root, signInActions);
  account.root.append(accountAbout, account.howTo, readOnly.row, readAllChats.row, userForm, signIn, accountFailure);

  const waiting = el('section', 'setup-step');
  const requestList = el('ul', 'telegram-links');
  waiting.append(el('h3', 'setup-step-title', 'Needs your approval'), requestList);

  const linked = el('section', 'setup-step');
  const linkList = el('ul', 'telegram-links');
  linked.append(el('h3', 'setup-step-title', 'Linked chats'), linkList, linkFailure);

  root.append(bot.root, account.root, waiting, linked);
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
    const account = request.knownSender ? ', from the account behind your other links' : links.length ? ', from an account none of your links has' : '';
    // As the daemon's `replaces`: the bot's own chat, or a group, which is one chat to both connections.
    const replaced = links.find((l) => l.chatId === request.chatId && (l.via === 'bot' || request.chatId < 0));
    const about = el('p', 'setup-about', `${sender} sent the code ${where}${account}. It arrived at ${whenLabel(request.createdAt, Date.now())}.`);
    const warning = el('p', 'setup-about', 'Allow only if you sent this code. Only their messages in this chat will prompt the agent, which can run commands on this Mac.');
    if (replaced) warning.append(` It replaces this chat’s link to ${replaced.conversation ? `“${replaced.conversation}”` : 'another conversation'}${replaced.via === 'account' ? ' through your account' : ''}.`);
    const controls = el('div', 'setup-actions');
    const allow = button('btn btn-accent', 'Allow', () => void act(linkFailure, () => daemon.decideTelegramLink(request.id, true)));
    allow.setAttribute('aria-label', `Allow linking ${request.chatTitle}`);
    const refuse = button('btn', 'Refuse', () => void act(linkFailure, () => daemon.decideTelegramLink(request.id, false)));
    refuse.setAttribute('aria-label', `Refuse linking ${request.chatTitle}`);
    controls.append(allow, refuse);
    row.append(linkHead(request), about, warning, controls);
    return row;
  }

  /**
   * @param {TelegramView['links'][number]} link @param {boolean} sends whether an agent could send as
   * the user: an agent prompted through either connection reaches its conversation's account links
   * @param {boolean} readOnly whether the account is read only
   */
  function linkRow(link, sends, readOnly) {
    const row = el('li', 'telegram-link');
    const controls = el('div', 'setup-actions telegram-link-actions');
    const warning =
      link.via === 'bot'
        ? `Anyone who can message the bot in this chat can then make the agent run commands on this Mac${sends ? ' and, through your account, send as you' : ''}. Their messages are marked as a third party’s, but that is not a defence.`
        : 'Anyone who writes in this chat can then make the agent run commands on this Mac and send as you. Their messages are marked as a third party’s, but that is not a defence.';
    if (shared(link)) {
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
        void act(linkFailure, () => daemon.setTelegramAnyone(link.id, anyone));
      });
      pick.append(el('span', 'telegram-label', 'Who can prompt the agent'), select);
      controls.append(pick);
    } else {
      controls.append(el('span', 'setup-about', `Only ${link.ownerName} writes here.`));
    }
    const unlink = button('btn', 'Unlink', () => void act(linkFailure, () => daemon.unlinkTelegram(link.id)));
    unlink.setAttribute('aria-label', `Unlink ${link.chatTitle}`);
    controls.append(unlink);
    const through = el('p', 'telegram-via', link.via === 'bot' ? 'Through the bot' : `Through your account${readOnly ? ', read only' : ''}`);
    row.append(linkHead(link), through, controls);
    if (link.anyone) row.append(el('p', 'telegram-warning', warning));
    return row;
  }

  /** The links and requests last drawn, so a change elsewhere in the view leaves the rows (and their focus) alone. */
  let drawnLinks = '';
  /** The sign-in step last drawn, so focus moves to a new step's box once. */
  let drawnStep = '';

  function draw() {
    const view = daemon.telegram();
    const busy = root.hasAttribute('data-busy');
    const login = view?.login ?? null;

    // The bot: its form until it is connected, and again once refused.
    const b = view?.bot ?? null;
    const botRefused = b?.state === 'refused';
    bot.state.textContent = b ? STATES[b.state] : '';
    bot.root.dataset.state = b?.state === 'on' ? 'ok' : botRefused ? 'missing' : '';
    bot.who.hidden = bot.trouble.hidden = bot.howTo.hidden = bot.actions.hidden = !b;
    botAbout.hidden = Boolean(b);
    botForm.hidden = Boolean(b) && !botRefused;
    newBot.hidden = botRefused;
    sameBot.hidden = !botRefused;
    if (b) {
      const name = `@${b.me.username ?? b.me.name}`;
      bot.who.textContent = `As the bot ${name}.`;
      bot.trouble.textContent = b.error ?? '';
      bot.trouble.dataset.refused = String(botRefused);
      bot.howTo.hidden = botRefused;
      bot.howTo.textContent = `To link a chat, ask an agent to link its conversation to Telegram through the bot: it gives a code, which you send as /link CODE to ${name}, then allow the link here. In a group, send /link${name} CODE; the bot sees the group’s other messages only once it is an admin, or its privacy mode is off in @BotFather (/setprivacy).`;
    }

    // The account: its form until it is connected and again once refused; its sign-in steps while one runs.
    const a = view?.account ?? null;
    const accountRefused = a?.state === 'refused';
    account.state.textContent = login ? 'signing in…' : a ? STATES[a.state] : '';
    account.root.dataset.state = !login && a?.state === 'on' ? 'ok' : !login && accountRefused ? 'missing' : '';
    account.who.hidden = account.trouble.hidden = account.howTo.hidden = readOnly.row.hidden = readAllChats.row.hidden = !a;
    accountAbout.hidden = Boolean(a) || Boolean(login);
    userForm.hidden = Boolean(login) || (Boolean(a) && !accountRefused);
    sameAccount.hidden = !accountRefused;
    signIn.hidden = !login;
    // A sign-in replacing a refused account is finished or cancelled before it is disconnected.
    account.actions.hidden = !a || Boolean(login);
    if (a) {
      account.who.textContent = `As ${a.me.name}${a.me.username ? ` (@${a.me.username})` : ''}.`;
      account.trouble.textContent = a.error ?? '';
      account.trouble.dataset.refused = String(accountRefused);
      account.howTo.hidden = accountRefused;
      account.howTo.textContent = `To let a chat prompt an agent, ask the agent to link its conversation to Telegram through your account: it gives a code, which you send as /link CODE in the chat, from this account. Saved Messages makes a private line to the agent. Cockpit sends its own confirmations and errors only there; an agent’s Telegram tool reads${a.readOnly ? '' : ' and replies as you'} in the chats linked to its conversation and Saved Messages${a.readAllChats ? ', and reads and searches all your other chats, which never prompt it' : ' only'}.`;
      readOnly.box.checked = a.readOnly;
      readAllChats.box.checked = a.readAllChats;
    }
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

    const links = view?.links ?? [];
    const pending = view?.pending ?? [];
    waiting.hidden = !b || !pending.length;
    linked.hidden = !b && !a;
    // Read only binds the tool, not an agent running commands: a connected account can still be used.
    const sends = Boolean(a);
    const accountReadOnly = a?.readOnly ?? false;
    const key = JSON.stringify([links, pending, sends, accountReadOnly]);
    if (key !== drawnLinks) {
      drawnLinks = key;
      requestList.replaceChildren(...pending.map((request) => requestRow(request, links)));
      linkList.replaceChildren(...(links.length ? links.map((link) => linkRow(link, sends, accountReadOnly)) : [el('li', 'setup-about', 'None yet.')]));
    }

    for (const control of root.querySelectorAll('button, select, input[type=checkbox]')) /** @type {HTMLButtonElement | HTMLSelectElement | HTMLInputElement} */ (control).disabled = busy;
    // Secrets are not kept in the page once sent.
    if (b && !botRefused) token.input.value = '';
    if (a && !accountRefused) apiHash.input.value = '';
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
