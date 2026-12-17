/**
 * Wire contract between the daemon and the browser: session metadata, stream events and
 * HTTP payloads.
 *
 * Routes (all same-origin, authenticated by the `ac_token` cookie; see `guard.js`), served on the
 * loopback listener; the remote one Phone access opens on the tailnet (`remote.js`) serves only
 * those the phone's page uses (`PHONE_ROUTES` in `server.js`) and answers 404 for the rest:
 *
 *   GET    /api/config                 → DaemonConfig
 *   POST   /api/backup/:action         → loopback only: inventory, export, upload, inspect, preview, compare, restore or discard
 *   PUT    /api/backup/upload/:id       → append a chunk at ?offset=; GET /api/backup/download/:id downloads the age file
 *   GET    /api/ui                     → { version }: the UI files' version now (see `ui-files.js`)
 *   GET    /api/stats                  → StatsReport: what the daemon counted, and what omp's journals say,
 *                                      read by a worker (`stats.js`; the first read of many takes seconds)
 *   GET    /api/history?q=words&archived=1 → { sessions: PastSession[] } (unordered; with `q`, the
 *                                      ones it finds, best first, each with its `match`: see
 *                                      `search.js`; `archived=1` lists the archived sessions instead)
 *   POST   /api/ask                    { question } → { answer, sessions: PastSession[] }: an agent
 *                                      reads the conversations and answers, naming those that do
 *                                      (`ask.js`)
 *   POST   /api/reply-suggestion       { prompts, reply } → { text: string | null }: the message the user
 *                                      may send next, after their latest prompts (oldest first) and
 *                                      the agent's turn; null when there is no guess (`reply-suggestion.js`)
 *   POST   /api/history/archive        { file } → { file }: the journal (with its folder) moved from omp's
 *                                      sessions into the archive; a session writing it goes to sleep
 *                                      first, 409 while its agent works
 *   POST   /api/history/restore        { file } → { file }: an archived journal moved back where it was,
 *                                      409 if something is there now; both are 400 for a path that is
 *                                      not a journal they list, 404 for one that is gone
 *   GET    /api/conversation?file=path → Conversation: the journal's conversation (one `history` lists,
 *                                      archived or not, or one this daemon's sessions wrote), 400/404
 *                                      for any other path
 *   GET    /api/subagent?file=path&from=n → SubagentView: a subagent's state and its conversation's
 *                                      messages from the n-th on (0 when not given), read from its journal
 *                                      (`subagents.js`): one in the folder of a conversation `history` lists
 *                                      or this daemon's sessions wrote, at any depth; 404 before omp has
 *                                      written it, 400 for any other path or a bad `from`
 *   PUT    /api/subagent/watchers/:stream?file=path → 204: the event stream whose `hello` named it
 *                                      `stream` hears a `subagent` event at once, and again each time the
 *                                      journal changes, until the stream closes or
 *   DELETE /api/subagent/watchers/:stream?file=path → 204 stops it. PUT is 404 for a stream not open,
 *                                      both 400 for a path that is not a subagent's journal
 *   PUT    /api/unread/:ompId          → 204: the user marked the conversation unread (see `unread.js`)
 *   POST   /api/unread/:ompId/read     { at } → 204: the user read it as it was at `at` (daemon
 *                                      time: the `since` they were shown); a mark made after
 *                                      `at` stays. Both are 404 for an id that is not one
 *   PUT    /api/pins/:ompId            → 204: the conversation is pinned to the top of the Sessions list
 *   DELETE /api/pins/:ompId            → 204: it is not (see `pins.js`); both 404 for an id that is not one
 *   GET    /api/decisions/:ompId       → { reviews: Reviews }: the conversation's decision reviews, those
 *                                      under way included (see `decisions.js`); 404 for an id that is not one
 *   GET    /api/asides/:ompId          → { asides: Aside[] }: the conversation's `/btw` side questions, kept
 *                                      once answered (see `asides.js`); 404 for an id that is not one
 *   POST   /api/recaps/:ompId          { file } → 204: the conversation, read from its journal `file`, is being
 *                                      recapped (see `recaps.js`; a `recap` event says when it is done); 400 for
 *                                      a journal of another conversation, 409 for one with no message of the user's yet
 *   GET    /api/plans                  → { plans: PlanSummary[] }: every conversation's plan, most recently
 *                                      changed first (see `plans.js`; agents keep them with their `plan` tool)
 *   GET    /api/plans/:ompId           → { plan: Plan | null }: the conversation's plan, null for none; 404
 *                                      for an id that is not one
 *   GET    /api/annotations/:ompId     → { annotations: Annotation[] }: the comments and questions left on
 *                                      the conversation's replies, oldest first (see `annotations.js`)
 *   POST   /api/annotations/:ompId     NewAnnotation → 201 { annotation: Annotation }: one kept, with its id
 *   PATCH  /api/annotations/:ompId/:id { comment } | { thread } → { annotation: Annotation }: a comment's
 *                                      text or a question's thread changed; 400 for anything else
 *   DELETE /api/annotations/:ompId/:id → 204: forgotten. All are 404 for an id that is not one, the
 *                                      last two for an annotation the conversation does not have
 *   PUT    /api/settings               Partial<DaemonSettings> → DaemonSettings: the daemon's settings
 *                                      changed (see `settings.js`); 400 for anything but known keys
 *                                      with values they may take
 *   GET    /api/harnesses              → { harnesses: HarnessInfo[] }: built-in and user ACP profiles
 *   POST   /api/harnesses              { name, command, base, id? } → 201 { harness: HarnessInfo }
 *   PUT    /api/harnesses/:id          { name, command, base } → { harness: HarnessInfo }
 *   DELETE /api/harnesses/:id          → 204: removes a user ACP profile (its conversations stay readable)
 *   GET    /api/setup                  → SetupStatus: whether omp runs, has a model provider signed
 *                                      in, and `gh` is signed in (see `setup.js`; takes seconds)
 *   POST   /api/setup/login            { provider? } → 202 { login: LoginState }: `omp login` started,
 *                                      for that provider or to pick one; 409 while one runs
 *   POST   /api/setup/login/input      { line } → 204: the line typed at the login's prompt (the
 *                                      number of a choice while it waits on a pick); 409 when
 *                                      none runs
 *   DELETE /api/setup/login            → 204: the running login, if any, ended
 *   GET    /api/sessions               → { sessions: SessionMeta[] }
 *   POST   /api/sessions               { cwd, resume? | fork?, prompt?, workspace? } → 201 { session: SessionMeta }
 *                                      (`cwd` relative to home, `~/…` or absolute; `resume`
 *                                      continues a journal, `fork` starts a new session from a
 *                                      copy of one, as of its last completed response while its
 *                                      agent is working, and sends it `prompt` once it is ready
 *                                      (see `forks.js`); either must be an existing file). Resuming
 *                                      a journal a running session writes answers 200 with that
 *                                      session instead: two omps never write one journal; an
 *                                      archived one is refused (409), as it is only to read. A new
 *                                      one or a fork is noted as started in `workspace` (see `origins.js`)
 *   DELETE /api/sessions/:id           → 204: the session goes to sleep now (closes omp's stdin,
 *                                      kills it if it lingers), as it does by itself once idle
 *                                      and unused (see `sleep.js`), or when the daemon exits
 *   POST   /api/sessions/:id/seen      → 204: a window is being used on the session: it stays awake
 *   POST   /api/sessions/:id/prompt    { message, behavior? } → PromptResult, once the agent took it
 *   POST   /api/sessions/:id/stop      → StopResult: the turn stopped, its queued messages given back
 *   POST   /api/sessions/:id/option    { configId, value } → PromptResult: sets an ACP config option
 *   POST   /api/sessions/:id/mode      { modeId } → PromptResult: sets an ACP mode
 *   POST   /api/sessions/:id/rpc       omp command without `id` (not `prompt` or
 *                                      `abort_and_restore_queue`: the two above) → 202 { id }: the id the daemon gave
 *                                      the command; omp's response frame, carrying it, arrives on
 *                                      the stream. A `btw` with `guess: true` is a shell's progress
 *                                      guess (the flag never reaches omp): any other `btw` cancels
 *                                      it first, and it is refused (409) while another side question
 *                                      is on its way or answered (omp-session.js `sideQuestion`)
 *   POST   /api/sessions/:id/ui        omp `extension_ui_response` → 204
 *   GET    /api/files?dir=path         → DirListing: the folder `dir` names (relative to home,
 *                                      `~/…` or absolute, as `cwd` above), or 404. On the phone listener
 *                                      too, for the message box's `@` suggestions, as the two
 *                                      `/api/github/pulls` and `/api/github/repos` below are for `#`
 *   GET    /api/file?path=path         → a file an agent's reply shows: an image (png, jpeg, gif, webp,
 *                                      avif) or a chart's data (json, csv, tsv), by extension; path
 *                                      as `dir` above; else 404. On the phone listener, images only
 *   GET    /api/text?path=path         → TextFile: a text file for the file window (Markdown, JSON, plain
 *                                      text, common code: src/files/file-refs.js), by extension; path as
 *                                      `dir` above; 404 for any other file, or none
 *   PUT    /api/text                   { path, text, base } → TextFile: `text` saved over that file (as
 *                                      GET, already there and `editable`), or 409 { error, current:
 *                                      TextFile } when it is no longer at version `base`; 422 when the
 *                                      file, or `text`, cannot be saved
 *   GET    /api/wiki?target=t&from=dir → { path }: the file Obsidian wiki link `[[t]]` names, from text
 *                                      in folder `dir` (path as `dir` above), in the vault `dir` is in
 *                                      (vaults.js); 404 when `dir` is in no vault, or it has no such file
 *   GET    /api/scratchpads            → { pads: ScratchpadSummary[] } (most recently changed first)
 *   GET    /api/scratchpads/:id        → Scratchpad (empty text for a pad never written)
 *   PUT    /api/scratchpads/:id        { text, base } → { rev }, or 409 { error, current: Scratchpad }
 *                                      when the pad is no longer at version `base`
 *   DELETE /api/scratchpads/:id        → 204 (the pad and its files)
 *   POST   /api/scratchpads/:id/assets raw file body, `x-file-name` header (URI-encoded)
 *                                      → 201 { path } for the pad's Markdown, e.g. `<id>.assets/<name>`
 *   GET    /api/scratchpads/:id/assets/:name → the file (images inline, anything else as a download)
 *   POST   /api/attachments            raw file body, `x-file-name` header (URI-encoded)
 *                                      → 201 { path }: where omp can read it, for an `@"<path>"` mention
 *   GET    /api/workspaces             → { workspaces: Workspace[] }, in order (also in `hello`, and `workspaces` events)
 *   POST   /api/workspaces { name? }   → 201 Workspace: a new, empty one after the others
 *   PATCH  /api/workspaces/:id { name } → 204
 *   PUT    /api/workspaces/:id { tree, base } → { rev }, or 409 { error, current: Workspace | null }
 *                                      when the workspace is no longer at rev `base`
 *   DELETE /api/workspaces/:id         → 204 (its windows with it: their shells end); 409 for the last one
 *   POST   /api/workspaces/:id/windows { leaf } → 204: a window moved there from another workspace
 *   POST   /api/deliver                { target: ConversationTarget, message } → 202 { session }: the
 *                                      message sent to the conversation as a prompt, woken first if
 *                                      it is asleep, queued after the turn if its agent works (see
 *                                      `deliver.js`); 404 when no session holds it and it has no
 *                                      journal, 409 when it is archived
 *   POST   /api/restart                → 202: the daemon restarts in a moment, as it was started, and
 *                                      wakes the agents it cut short (`restart.js`; `bun run restart`)
 *   GET    /api/update                 → { update: UpdateState | null }: whether Cockpit's checkout is
 *                                      behind `origin/main`, counted again from what was fetched last
 *   POST   /api/update                 → 202 { update }: fast-forwards the checkout to `origin/main` and
 *                                      restarts as POST /api/restart does; 409 when there is no update
 *                                      or it is `blocked`, 500 when git failed (`updates.js`)
 *   PUT    /api/update/scheduled       → { update }: takes the update the first time no agent has been
 *                                      at work for a few seconds (409 as POST); DELETE → { update }
 *                                      cancels that
 *   POST   /api/risks/dismissed        → 204: the risk notices shown stay away until what each measured
 *                                      moves on (a newer version, another model…; `risks.js`)
 *   POST   /api/improvements/:id       { action: 'taken' | 'later' | 'never' } → 204: what the user did
 *                                      with an improvement hint (`improvements.js`); 404 for an id the
 *                                      catalog does not hold
 *   PATCH  /api/schedule/:id           { prompt?, dueAt?, notify? } → ScheduledTask: the user changed a
 *                                      scheduled prompt (its text, its time in epoch ms, whether its run
 *                                      notifies; it is no longer missed); 400 for an empty prompt or a
 *                                      time past
 *   DELETE /api/schedule/:id           → 204: the user deleted it; both 404 for one that is not
 *                                      scheduled, 409 while it is being sent (see `schedule.js`; agents
 *                                      schedule them with their `schedule` tool)
 *   GET    /api/schedule/runs?sessionFile= → { runs: ScheduledRun[] }: the scheduled runs of that conversation
 *                                      (without `sessionFile`: of all of them), oldest first
 *   POST   /api/schedule/runs/seen     { sessionFile: string | null } → 204: the user looked at the
 *                                      scheduled runs of that conversation (null: of all of them)
 *   PUT    /api/schedule/main-chat     { sessionFile, on } → 204: that conversation's scheduled runs
 *                                      all show in its main chat (`on`), or quiet ones stay out of it
 *   DELETE /api/problems/:id           → 204: the user dismissed a problem an agent reported (see
 *                                      `problems.js`); 404 for one that is not kept
 *   POST   /api/telegram/bot           { token } → 204: Telegram connected as that bot (see
 *                                      `telegram.js`); 400 for a token Telegram refuses, 409 while a working bot is connected or
 *                                      another change is under way
 *   POST   /api/telegram/account       { apiId, apiHash, phone } → 204: signing in to that account
 *                                      began, Telegram sent a code (the view's `login` waits on it)
 *   PATCH  /api/telegram/account       { readOnly } or { readAllChats } → 204: whether the agents' tool may only
 *                                      read through it, and whether it may read all its chats
 *   DELETE /api/telegram/account       → 204: that sign-in given up
 *   POST   /api/telegram/account/code  { code } → 204: the code, which connects or asks for the password
 *   POST   /api/telegram/account/password { password } → 204: the two-step password, which connects
 *   DELETE /api/telegram/connections/:via → 204: the bot or the account disconnected, the links made
 *                                      through it forgotten, an account logged out
 *   PATCH  /api/telegram/links/:id     { anyone } → 204: whether anyone in a linked chat prompts its
 *                                      conversation, or only who linked it
 *   DELETE /api/telegram/links/:id     → 204: that chat unlinked
 *   POST   /api/telegram/pending/:id   { allow } → 204: a bot's pending `/link` allowed or refused
 *   GET    /api/connectors?project=dir → ConnectorsView: the MCP servers, skills and omp settings agents
 *                                      in that project load (a git repository's main checkout, or a
 *                                      directory), with how often its agents used each; without
 *                                      `project`, for all projects (`connectors.js`; takes seconds
 *                                      the first time a project's journals are read)
 *   PUT    /api/connectors             { project, changes: ConnectorChange[], suggested? } → 204:
 *                                      the user's choices for the project (null: all projects);
 *                                      `suggested` when they apply a suggestion; 400 when malformed.
 *                                      Every page then hears `connectors` and reads its view again
 *   POST   /api/connectors/suggest     { project } → { proposals: ConnectorProposal[] }: what
 *                                      a model would change, from the project's history (a one-shot
 *                                      omp; up to two minutes); nothing is applied
 *   GET    /api/accounts               → AccountsView: the accounts omp is signed in to, by provider,
 *                                      with each provider's mode and order, each account's plan,
 *                                      limits and nickname (`accounts.js`; takes a second or two)
 *   PUT    /api/accounts/names         { key, name } → 204: an account's nickname ('' forgets it)
 *   PUT    /api/accounts/:provider     { mode: 'balance' | 'fallback', order?: string[] } → 204: how
 *                                      omp spreads the provider's conversations, and its accounts'
 *                                      order by key, first first (without it, the order kept);
 *                                      404 for a key not one of its accounts with an identity,
 *                                      400 for an order omp refuses to start with
 *   DELETE /api/accounts/:provider/:credentialId → { warning: string | null }: omp signed out of
 *                                      that account, which is forgotten here (`warning`: the
 *                                      provider did not confirm); 404 for one omp does not hold.
 *                                      Every page hears `accounts` after each change and reads
 *                                      its view again
 *   GET    /api/github/pulls?cwd=dir, or ?repo=owner/name → PullList: the pull requests of the
 *                                      GitHub repository `dir` (as `cwd` above) is in, or of the one
 *                                      named, newest first, or why there are none to list (`gh`
 *                                      missing or signed out, not a GitHub repository)
 *   GET    /api/github/repos?cwd=dir   → RepoList: the repository `dir` is in and its owner's other
 *                                      repositories, most recently pushed first, or why not
 *   GET    /api/github/pull?repo=owner/name&number=n, or ?cwd=dir&number=n → Pull: pull request `n` of
 *                                      the repository named, or of the one `dir` is in; 502 with `gh`'s
 *                                      reason when it cannot be read
 *   POST   /api/github/bugbot          { repo, number, target: ConversationTarget } → 201 BugbotWatch:
 *                                      `bugbot go` commented on the pull request, and its review,
 *                                      once Bugbot posts it, sent to the conversation (see `bugbot.js`)
 *   GET    /api/remote                 → RemoteInfo: Phone access, with the phone's URL and sign-in QR
 *                                      code
 *   GET    /api/remote/devices         → { devices: TaildropDevice[] }: the owner's devices Taildrop can
 *                                      send the CA certificate to; 502 with Tailscale's reason
 *   POST   /api/remote/certificate     { to } → 204 once the CA certificate the phone installs was sent
 *                                      over Taildrop to the device at address `to`; 409 while Phone
 *                                      access is off, 400 for a device not listed online, 502 with
 *                                      Tailscale's reason (see `remote.js`)
 *   POST   /api/remote/certificate/renew → 204 once a new CA and certificate serve the phone: it must
 *                                      install the new CA (`fingerprint` in GET /api/remote changes);
 *                                      409 while Phone access is off
 *   DELETE /api/remote/passkeys        → 204: every passkey of the phone's forgotten, every unlock, the
 *                                      sign-in QR code's ticket, every push subscription, and every
 *                                      Telegram link (see `phone-lock.js`, `telegram.js`)
 *   GET    /api/phone/challenge        → { challenge, rpId, passkeys }: a nonce for the phone's passkey
 *                                      to sign once, the name it is made for and those registered
 *                                      (the phone listener only, as the two below, which need no unlock)
 *   POST   /api/phone/passkey          { ticket, id, key } → 201 once the passkey made with the QR
 *                                      code's ticket is kept (`key`: its public key, P-256 SPKI)
 *   POST   /api/phone/unlock           the passkey's answer (`PublicKeyCredential.toJSON()`) → 200 with
 *                                      the page's unlock in the `ac_unlock` cookie. Every other request
 *                                      on the phone listener needs it, and a write the passkey's own
 *                                      answer for it (`x-cockpit-passkey`, src/passkey.js) once
 *                                      `phoneUnlockMinutes` has passed; else 401 `{ locked }` or `{ confirm }`
 *   GET    /api/push                   → { key }: the VAPID public key (base64url) a phone subscribes to
 *                                      notifications with (see `push.js`)
 *   PUT    /api/push                   { endpoint, p256dh, auth } → 204: a phone's push subscription is
 *                                      kept, and sent notifications from now on; 400 for one that is not
 *   DELETE /api/push                   { endpoint } → 204: the subscription at `endpoint` is not
 *   POST   /api/terminals              { cwd?, cols, rows } → 201 { terminal: TerminalInfo }: the user's login
 *                                      shell started in a pseudo-terminal of that size, in `cwd` (as
 *                                      above; home when not given); see `terminals.js`
 *   DELETE /api/terminals/:id          → 204 once its shell has exited: hung up on, killed if it lingers
 *   POST   /api/terminals/:id/input    { data, binary? } → 204: typed into it (`binary`: each character
 *                                      is a byte); a page sends one at a time, so they arrive in order
 *   POST   /api/terminals/:id/size     { cols, rows } → 204: its size now
 *   PUT    /api/terminals/:id/watchers/:stream → 204: the event stream whose `hello` named it `stream`
 *                                      gets the terminal's scrollback (`replay`), then its output as it
 *                                      comes, until the stream closes or
 *   DELETE /api/terminals/:id/watchers/:stream → 204 stops it. The others are 404 for a terminal not
 *                                      running (its shell exited, or the daemon restarted), PUT also
 *                                      for a stream not open; a size is 1 to 1000 columns and rows (400)
 *   GET    /api/stream                 Server-Sent Events, one StreamEvent per message
 *   GET    /api/stream?follow=<id>:<seq>,…  the same, scoped to the sessions named (none for an empty
 *                                      `follow`): only their events with a seq above their cursor (or
 *                                      Last-Event-ID's, the larger) are replayed, and only their events
 *                                      sent live, bar every session's `session` events; 400 when malformed
 *   GET    /api/events/:seq            → SessionEvent: one the stream sent as a `large` stub; 404 once the
 *                                      log no longer keeps it (its session ended)
 *
 * JSON answers of 64 KiB or more are gzipped for a request that accepts it (the stream never is).
 *
 * Errors are `{ error: string }` with a 4xx/5xx status. The stream's SSE ids are
 * `<bootId>:<seq>`, so a reconnect resumes after the last event it saw; the first message
 * on every connection is a `hello` carrying the current boot id, the newest event's seq (the
 * events up to it that follow are a replay), how many events that replay holds (`replay`, so a
 * page can draw once it has them all), session list, unread conversations, forks, settings, Bugbot watches,
 * scheduled prompts, problems agents reported, Telegram (no secrets), the Setup window's login, UI version, awake sessions' activity, Phone access, the
 * terminals running, every conversation's recap and the connection's own `stream` id; on the phone listener, no Telegram (null), login or
 * terminals, and no `scratchpad`, `telegram`, `login` or `terminals` events after it. A session event of 64 KiB or more (a
 * resumed conversation's history) comes as a `large` stub with its id, session and seq, read
 * whole from GET /api/events/:seq: a page delivers it, and the session's events after it, once it is in.
 * `scratchpad`, `history`, `unread`, `pins`, `forks`, `decisions`, `recap`, `plan`, `annotations`, `settings`,
 * `bugbot`, `schedule`, `problems`, `telegram`, `connectors`, `accounts`, `login`, `activity`, `remote`, `terminals`, `terminal` and `subagent` events carry no id and are not replayed: a reconnecting page reads GET /api/scratchpads/:id,
 * GET /api/history, GET /api/decisions/:ompId, GET /api/plans/:ompId and GET /api/annotations/:ompId instead, its `hello` carries the rest, and it
 * watches its terminals and subagents again (their scrollback, or the journal read again, is their replay).
 */
/** @import { GridNode } from '../src/layout/grid-model.js' */
/** @import { Unread } from './unread.js' */
/** @import { Pinned } from './pins.js' */
/** @import { Origins } from './origins.js' */
/** @import { Forks } from './forks.js' */
/** @import { DaemonSettings } from './settings.js' */
/** @import { LoginState } from './setup.js' */
/** @import { Reviews } from '../src/omp/decisions.js' */
/** @import { Aside } from './asides.js' */
/** @import { RecapState, Recaps } from './recaps.js' */
/** @import { ModelRateBook } from './model-rates.js' */
/** @import { Plan } from './plans.js' */
/** @import { Annotation } from './annotations.js' */
/** @import { TelegramView } from './telegram.js' */
/** @import { AcpProfileHint, Capability } from '../src/acp/profile.js' */
/** @import { HarnessInfo } from './harnesses.js' */

/** @typedef {'starting' | 'ready' | 'exited' | 'failed'} SessionStatus */

/** The harness profile running a conversation's agent (`omp`, `agy`, or a user ACP profile id). @typedef {string} Harness */

/**
 * One agent process the daemon launched (omp, or an ACP profile for `harness !== 'omp'`), started
 * from the journal `resume` (continuing it) or `fork` (a new session copied from it, omp only), or
 * from nothing. `sessionFile` is the journal it writes, learned from omp's `get_state` answers
 * (the resumed file until then; ACP's as its conversation starts); it changes on /new or /fork.
 * `ompId` is the conversation's id (`PastSession.id`), which names it in unread marks, pins and
 * recaps; null until the harness has started. `capabilities` lists what the session offers (from
 * its profile, narrowed by `initialize` once awake).
 * @typedef {{
 *   id: string,
 *   cwd: string,
 *   resume: string | null,
 *   fork: string | null,
 *   sessionFile: string | null,
 *   status: SessionStatus,
 *   pid: number | null,
 *   exitCode: number | null,
 *   error: string | null,
 *   startedAt: number,
 *   ompId: string | null,
 *   harness: Harness,
 *   capabilities: readonly Capability[],
 *   acp?: AcpProfileHint,
 * }} SessionMeta
 */

/**
 * A past omp conversation, summarised from its journal. `firstPrompt` is a one-line
 * preview; times are epoch milliseconds. Found by a search, `match` holds the passage that
 * matched best and the conversation's words the query matched.
 * @typedef {{
 *   file: string,
 *   id: string,
 *   title: string | null,
 *   cwd: string | null,
 *   createdAt: number | null,
 *   modifiedAt: number,
 *   prompts: number,
 *   firstPrompt: string | null,
 *   match?: { snippet: string, terms: string[] },
 * }} PastSession
 */

/**
 * A conversation as its journal has it, for a window to show while no session holds it (see
 * `conversation.js`), `archived` when its journal is in the archive: `messages` as omp's
 * `get_messages` answers once it is resumed, `model` (`provider/id`) and `thinkingLevel` as the
 * journal last recorded them, `id` as PastSession's. An ACP conversation (`harness !== 'omp'`)
 * carries its journaled ACP and `cockpit` traffic (`entries`) instead, plus its profile's
 * capabilities and reducer hint (`acp`); `unsupportedVersion` flags a journal format newer than
 * this Cockpit understands.
 * @typedef {{
 *   file: string,
 *   id: string,
 *   cwd: string | null,
 *   title: string | null,
 *   model: string | null,
 *   thinkingLevel: string | null,
 *   messages: Record<string, any>[],
 *   archived?: boolean,
 *   harness?: Harness,
 *   capabilities?: readonly Capability[],
 *   acp?: AcpProfileHint,
 *   entries?: AcpJournalEntry[],
 *   unsupportedVersion?: number,
 * }} Conversation
 */

/**
 * One ACP message as an ACP conversation's journal keeps it (acp-session.js): when, which way
 * (`in` from the agent, `out` to it), for a reply the method of the request it answers, `more`
 * when another queued prompt immediately follows a `session/prompt` answer, and `step` tagging
 * live streamed chunks that a closing `cockpit` `step` event will spend.
 * @typedef {{ type: 'acp', at: number, dir: 'in' | 'out', message: Record<string, any>, answers?: string, more?: true, step?: string }} AcpEntry
 */

/**
 * One event emitted by the daemon itself in a conversation: an assembled reply step (`step`),
 * live queue state (`queue`), a mode change (`mode`), or a daemon note (`note`).
 * @typedef {(
 *   | { event: 'step', step: string, messageId: string | null, blocks: Array<{ kind: 'text', text: string } | { kind: 'thinking', text: string, redacted: boolean }> }
 *   | { event: 'queue', queue: Array<{ id: string, from: string, text: string }> }
 *   | { event: 'mode', modeId: string, userSet: boolean }
 *   | { event: 'note', level: 'info' | 'warning' | 'error' | 'muted', source: string, text: string }
 * )} CockpitEventBody
 */

/** A `cockpit` event as an ACP journal keeps it in order with `acp` entries. @typedef {({ type: 'cockpit', at: number } & CockpitEventBody)} CockpitEntry */

/** One entry in an ACP journal (known `acp` / `cockpit`, or an unknown record shown as unrecognised). @typedef {AcpEntry | CockpitEntry | ({ type: string, at?: number } & Record<string, any>)} AcpJournalEntry */

/**
 * How a subagent stands, from its journal (`subagents.js`): `id`, what its parent named it; `agent`,
 * which kind of agent it is (`task`, a reviewer…); `status`, `running` while it works, `done` once
 * its run ended in an answer or omp ended it, `stopped` when its conversation's omp went first; when it started and
 * ended (epoch ms; null while running); how many tool calls it made, the tokens its requests
 * worked through; and the tool calls under way (none unless running).
 * @typedef {{
 *   id: string,
 *   agent: string | null,
 *   status: 'running' | 'done' | 'stopped',
 *   startedAt: number | null,
 *   endedAt: number | null,
 *   tools: number,
 *   tokens: number,
 *   running: Array<{ toolCallId: string, toolName: string, intent: string | null, startedAt: number | null }>,
 * }} SubagentState
 */
/**
 * A subagent's conversation as GET /api/subagent answers: `conversation.messages` are those from
 * the `from`-th on, of `count` in all; `root` is the journal of the conversation it works in (its
 * parent's, or its parent's parent's, and so on), whose agent a window asks about it.
 * @typedef {{ subagent: SubagentState, root: string, from: number, count: number, conversation: Conversation }} SubagentView
 */

/**
 * Everything the daemon observed or did for a session, in order. `frame` is an omp stdout
 * frame exactly as omp sent it (after protocol-v2 chunk reassembly), responses included;
 * `sent` is a frame the daemon wrote to omp's stdin, its own setup commands included;
 * `garbled` is stdout the daemon could not decode (not JSON, or a broken chunk sequence),
 * kept verbatim (truncated to 64 KiB) rather than dropped. `acp` is an ACP message to or from
 * agy (`dir`, `answers` as AcpEntry says); `acp-history` is what a woken agy conversation's
 * journal held, which the agent does not replay.
 * @typedef {(
 *   | { kind: 'session', meta: SessionMeta }
 *   | { kind: 'frame', frame: Record<string, any> }
 *   | { kind: 'sent', command: Record<string, any> }
 *   | { kind: 'stderr', line: string }
 *   | { kind: 'garbled', line: string, error: string }
 *   | { kind: 'acp', dir: 'in' | 'out', message: Record<string, any>, answers?: string, more?: true, step?: string }
 *   | { kind: 'acp-history', entries: AcpJournalEntry[] }
 *   | ({ kind: 'cockpit' } & CockpitEventBody)
 * ) & { seq: number, at: number, session: string }} SessionEvent
 */

/**
 * `ui` is the version of the UI files being served (see `ui-files.js`): a page that loaded
 * other files is running older code than the daemon now serves. `unread` holds the
 * conversations with news their user has not read: when each became unread, by omp id, and
 * `unreadFrom` when each one's news began (see `unread.js`).
 * `pinned` holds the pinned conversations' omp ids; `forks` every fork: the conversation it
 * came from and its title (see `forks.js`). `settings` are the daemon's (see `settings.js`).
 * `bugbot` holds the Bugbot reviews watched for (see `bugbot.js`); `schedule` the prompts agents
 * scheduled and their runs (see `schedule.js`); `problems` the problems agents reported (see `problems.js`); `login` the Setup window's
 * `omp login`, null if none ran since the daemon started (see `setup.js`). `activity` holds
 * how every awake session is doing, by session id; `remote` how Phone access is (`remote.js`);
 * `update` whether Cockpit's checkout is behind the newest `main` (`updates.js`); `risks` the
 * measured thresholds in RISKS.md that are crossed (`risks.js`); `improvements` the improvement
 * hints to offer and the catalog `/improve` reads (`improvements.js`; none on the phone).
 * `terminals` are the terminals running (`terminals.js`); `recaps` every conversation's recap
 * (`recaps.js`); `modelRates` the token prices looked up for models omp records at no cost (`model-rates.js`); `stream` names this connection, for watching a terminal on it (PUT /api/terminals/:id/watchers/:stream).
 * @typedef {{ kind: 'hello', bootId: string, seq: number, replay: number, sessions: SessionMeta[], unread: Unread, unreadFrom: Unread, pinned: Pinned, forks: Forks, settings: DaemonSettings, harnesses: HarnessInfo[], bugbot: BugbotWatch[], schedule: ScheduleView, problems: ProblemReport[], telegram: TelegramView | null, login: LoginState | null, ui: string, activity: Record<string, SessionActivity>, remote: RemoteState, update: UpdateState | null, risks: RiskNotice[], improvements: ImprovementsView, terminals: TerminalInfo[], workspaces: Workspace[], origins: Origins, recaps: Recaps, modelRates: ModelRateBook, stream: string }} HelloEvent
 */

/**
 * How an awake session is doing, from its events: its agent is on a turn (`working`), waits on
 * a question or approval (`asking`), how many shells and subagents it has running (`work`,
 * omp/running-work.js), the subagents among them (`subagents`, oldest first: what each is
 * called and when it started), its name (title, else first prompt; null before either).
 * @typedef {{ working: boolean, asking: boolean, work: number, subagents: Array<{ key: string, label: string, startedAt: number | null }>, name: string | null }} SessionActivity
 */
/** Sent to every page after an awake session's activity changed; null once the session ended. @typedef {{ kind: 'activity', session: string, activity: SessionActivity | null }} ActivityEvent */

/**
 * Phone access (settings.js `remote`, `remote.js`): `off`, `starting`, `on` (the remote
 * listener is serving) or `error` (`error` says why, retried while the switch is on).
 * @typedef {{ state: 'off' | 'starting' | 'on' | 'error', error: string | null }} RemoteState
 */
/** Sent to every page after Phone access changed state. @typedef {{ kind: 'remote' } & RemoteState} RemoteEvent */
/**
 * GET /api/remote, loopback only: the state, and while `on` the phone's address (`url`, HTTPS,
 * no token, at the Mac's MagicDNS name), the Tailscale login whose devices get in, `qr`, an SVG
 * of the sign-in URL (with the token and the ticket that registers a passkey), and the SHA-256
 * `fingerprint` of the CA certificate the phone installs (colon-separated hex, as Android shows
 * it), all null otherwise; and how many `passkeys` can unlock the phone's page.
 * @typedef {RemoteState & { url: string | null, login: string | null, qr: string | null, fingerprint: string | null, passkeys: number }} RemoteInfo
 */
/**
 * One of the owner's devices Taildrop can send to (`tailscale file cp --targets`): its tailnet
 * address, its name, and whether Tailscale knows it online.
 * @typedef {{ address: string, name: string, online: boolean }} TaildropDevice
 */

/**
 * Cockpit's own checkout against the newest `main` (updates.js; null when unknown, or not a git
 * checkout with `origin/main`): how many commits it lacks (`behind`), why the workbench cannot
 * take them itself (`blocked`, null when it can), whether it is taking them now (`updating`),
 * why the last try failed (`error`), whether an agent is at work so the restart would cut it
 * short (`busy`), and whether the update waits to be taken once none is (`scheduled`). GET
 * /api/update looks again; POST takes the update; PUT/DELETE /api/update/scheduled schedule it.
 * @typedef {{ behind: number, blocked: string | null, updating: boolean, error: string | null, busy: boolean, scheduled: boolean }} UpdateState
 */
/** Sent to every page after the update state changed. @typedef {{ kind: 'update', update: UpdateState | null }} UpdateEvent */

/**
 * A threshold in RISKS.md the daemon measured as crossed (risks.js): a short `name` for the top
 * bar, the measured `line`, and where its section starts (`file`, line `at`).
 * @typedef {{ name: string, line: string, file: string, at: number }} RiskNotice
 */
/** Sent to every page after the crossed thresholds changed. @typedef {{ kind: 'risks', risks: RiskNotice[] }} RisksEvent */

/**
 * Improvement hints (improvements.js): `hints`, best first, each an entry of the user's catalog
 * and `why` it fits their usage, none while the switch is off; `catalog`, every entry not
 * retired, with the brief `/improve <id>` gives the agent (`setup`).
 * @typedef {{ hints: Array<{ id: string, title: string, goal: string, why: string }>, catalog: Array<{ id: string, title: string, goal: string, setup: string }> }} ImprovementsView
 */
/** Sent to every page after the hints or the catalog changed. @typedef {{ kind: 'improvements' } & ImprovementsView} ImprovementsEvent */

/** A scratchpad's text; `rev` names this exact text (a hash of it). @typedef {{ text: string, rev: string }} Scratchpad */
/** @typedef {{ id: string, title: string, modifiedAt: number, size: number }} ScratchpadSummary */
/** Sent to every page after a pad changes (a deleted pad arrives empty). @typedef {{ kind: 'scratchpad', id: string } & Scratchpad} ScratchpadEvent */

/** Sent to every page after past sessions changed (see `history.js` `watch`). @typedef {{ kind: 'history' }} HistoryEvent */

/** Sent to every page after a conversation was marked read or unread, with all the marks (as in `hello`). @typedef {{ kind: 'unread', unread: Unread, from: Unread }} UnreadEvent */

/** Sent to every page after a conversation was pinned or unpinned, with all the pins. @typedef {{ kind: 'pins', pinned: Pinned }} PinsEvent */
/** Sent to every page after any workspace changed (its layout, name, a new or deleted one), with all of them. @typedef {{ kind: 'workspaces', workspaces: Workspace[] }} WorkspacesEvent */
/** Sent to every page after a conversation was noted as started in a workspace, with all of them. @typedef {{ kind: 'origins', origins: Origins }} OriginsEvent */

/** Sent to every page after a fork was started, titled or moved (a rewind), with every fork. @typedef {{ kind: 'forks', forks: Forks }} ForksEvent */

/** Sent to every page after a conversation's decision reviews changed (one started or ended), with all of them. @typedef {{ kind: 'decisions', ompId: string, reviews: Reviews }} DecisionsEvent */
/** Sent to every page after a conversation's kept `/btw` side questions changed, with all of them. @typedef {{ kind: 'asides', ompId: string, asides: Aside[] }} AsidesEvent */
/** Sent to every page after a conversation's recap changed (one started, ended or moved with a rewind). @typedef {{ kind: 'recap', ompId: string, state: RecapState }} RecapEvent */
/** Sent to every page after a model's token prices were looked up, with every model's. @typedef {{ kind: 'model-rates', rates: ModelRateBook }} ModelRatesEvent */

/** Sent to every page after a conversation's plan changed (its text, a decision, its todo list), with the whole plan (null: moved away by a rewind). @typedef {{ kind: 'plan', ompId: string, plan: Plan | null }} PlanEvent */

/** Sent to every page after a conversation's annotations changed (one added, edited or deleted, or moved away by a rewind), with all of them. @typedef {{ kind: 'annotations', ompId: string, annotations: Annotation[] }} AnnotationsEvent */

/** Sent to every page after the daemon's settings changed, with all of them. @typedef {{ kind: 'settings', settings: DaemonSettings }} SettingsEvent */
/** Sent to every page after harness profiles changed, with all of them. @typedef {{ kind: 'harnesses', harnesses: HarnessInfo[] }} HarnessesEvent */

/** Sent to every page after a Bugbot watch started or changed, with all of them. @typedef {{ kind: 'bugbot', watches: BugbotWatch[] }} BugbotEvent */

/** Sent to every page after a prompt was scheduled, changed, sent or deleted, a run of one ended or was seen, or a conversation's main-chat switch flipped, with all of them. @typedef {{ kind: 'schedule' } & ScheduleView} ScheduleEvent */

/** Sent to every page after a problem was reported, dismissed, withdrawn or moved by a rewind, with all of them. @typedef {{ kind: 'problems', reports: ProblemReport[] }} ProblemsEvent */
/** Sent to every page after Telegram changed: connected, signing in, its state, its links. @typedef {{ kind: 'telegram' } & TelegramView} TelegramEvent */
/** Sent to every page after a connector choice changed (connectors.js): a window showing them reads them again. @typedef {{ kind: 'connectors' }} ConnectorsEvent */
/** Sent to every page after an account choice changed or an account was signed out (accounts.js): a window showing them reads them again. @typedef {{ kind: 'accounts' }} AccountsEvent */

/** Sent to every page as the Setup window's `omp login` starts, prints, is answered or ends. @typedef {{ kind: 'login', login: LoginState | null }} LoginEvent */

/**
 * A terminal the daemon runs (`terminals.js`): the login shell started in `cwd`, which its window
 * names it by.
 * @typedef {{ id: string, cwd: string }} TerminalInfo
 */
/** Sent to every page after a terminal started or ended, with those running. @typedef {{ kind: 'terminals', terminals: TerminalInfo[] }} TerminalsEvent */
/** Output a terminal printed while it was `cols` × `rows`. @typedef {{ cols: number, rows: number, data: string }} ScrollbackPart */
/**
 * Output of terminal `id`, sent only to the streams watching it: first its scrollback
 * (`replay`, oldest first: what the window shows starts over from it), then what it prints as
 * it comes (`data`).
 * @typedef {{ kind: 'terminal', id: string } & ({ replay: ScrollbackPart[] } | { data: string })} TerminalEvent
 */
/** Subagent journal `file` changed (or the stream began watching it), sent only to the streams watching it: read it again. @typedef {{ kind: 'subagent', file: string }} SubagentEvent */
/** A session event too large for the stream, in its place: read it from GET /api/events/:seq. @typedef {{ kind: 'large', session: string, seq: number }} LargeEvent */

/** @typedef {HelloEvent | ScratchpadEvent | HistoryEvent | UnreadEvent | PinsEvent | WorkspacesEvent | OriginsEvent | ForksEvent | DecisionsEvent | AsidesEvent | RecapEvent | ModelRatesEvent | PlanEvent | AnnotationsEvent | SettingsEvent | HarnessesEvent | BugbotEvent | ScheduleEvent | ProblemsEvent | TelegramEvent | ConnectorsEvent | AccountsEvent | LoginEvent | ActivityEvent | RemoteEvent | UpdateEvent | RisksEvent | ImprovementsEvent | TerminalsEvent | TerminalEvent | SubagentEvent | LargeEvent | SessionEvent} StreamEvent */

/**
 * `idleCompactAfterMs`: how long after its last request a conversation is compacted while idle
 * (see `idle-compaction.js`); an agent window dims from then (src/omp/cold.js). `version`:
 * Cockpit's release from version.js (a new conversation's welcome card shows it: src/omp/welcome.js).
 * `agy`: whether Google's Antigravity CLI is installed, so a new agent window offers it.
 * @typedef {{ defaultCwd: string, home: string, scratchpadDir: string, idleCompactAfterMs: number, version: string, agy: boolean }} DaemonConfig
 */

/**
 * A text file as the file window shows it: `path` resolved, its `text` (its first 2 MiB:
 * `truncated` when there is more), its `size` in bytes, when it was last changed (epoch ms), and
 * its version `rev` (a hash of `text`). `editable`: the file window may save it, being read whole
 * and plain UTF-8, so a save changes no byte that was not edited.
 * @typedef {{ path: string, text: string, size: number, truncated: boolean, editable: boolean, modifiedAt: number, rev: string }} TextFile
 */

/**
 * A folder's entries for path suggestions, by name; `dir` is the folder,
 * resolved; `truncated` when it holds more than were listed (see `files.js`).
 * @typedef {{ dir: string, entries: Array<{ name: string, isDir: boolean }>, truncated: boolean }} DirListing
 */

/**
 * A workspace: a named layout of windows, and `rev`, which counts its layout's saves (see
 * `workspace.js`); `tree` is null while it holds no windows.
 * @typedef {{ id: string, name: string, rev: number, tree: GridNode | null }} Workspace
 */

/**
 * omp's reply to one command (see omp's rpc docs). `success: false` is a normal answer,
 * not a transport failure.
 * @typedef {{ type: 'response', command: string, success: boolean, data?: any, error?: string, code?: string, id?: string }} RpcResponse
 */

/**
 * Sending a message to an agent, whichever harness runs it (`POST /api/sessions/:id/prompt`): with
 * `behavior` while a turn runs, `steer` it or follow it once it ends (`followUp`). The answer comes
 * once the agent took the message, or refused it.
 * @typedef {'steer' | 'followUp'} PromptBehavior
 * @typedef {{ ok: true } | { ok: false, error: string }} PromptResult
 */

/**
 * Stopping an agent's turn (`POST /api/sessions/:id/stop`): whether it stopped, and the messages
 * it had queued and gave back, oldest first, for the message box.
 * @typedef {{ stopped: boolean, restored: string[] }} StopResult
 */

/**
 * A conversation to send a message to: the journal that names it (null for a new one omp has
 * not named yet), the session last seen holding it, and the directory it runs in.
 * @typedef {{ sessionFile: string | null, session: string | null, cwd: string }} ConversationTarget
 */

/**
 * A pull request as GitHub lists it. `state` is GitHub's: `OPEN`, `CLOSED` or `MERGED`.
 * @typedef {{ number: number, title: string, state: string, isDraft: boolean, author: string, headRefName: string, url: string, updatedAt: string }} PullSummary
 */
/**
 * The pull requests of a repository, or why there are none to list: `reason` is `gh`'s own.
 * @typedef {{ connected: true, pulls: PullSummary[] } | { connected: false, reason: string }} PullList
 */
/** A repository (`owner/name`) and what it says it is. @typedef {{ repo: string, description: string }} RepoSummary */
/**
 * The repository a directory is in (`repo`) and its owner's repositories, `repo` among them, or
 * why there are none: `reason` is `gh`'s own.
 * @typedef {{ connected: true, repo: string, repos: RepoSummary[] } | { connected: false, reason: string }} RepoList
 */
/** @typedef {{ author: string, body: string, createdAt: string, url: string }} PullComment */
/** `id` is GitHub's node id. @typedef {{ id: string, author: string, state: string, body: string, submittedAt: string }} PullReview */
/**
 * A comment on a line of the diff: on `side` (`RIGHT`, the new file, or `LEFT`) at `line`;
 * null when the line is no longer in the diff (outdated).
 * @typedef {{ id: number, author: string, body: string, path: string, line: number | null, startLine: number | null, side: 'LEFT' | 'RIGHT', inReplyTo: number | null, createdAt: string, url: string }} ReviewComment
 */
/**
 * One pull request to review: what it is, its conversation (`comments`, `reviews`), the
 * comments on its lines, and its unified diff (`diffTruncated` when cut short: see `github.js`).
 * @typedef {PullSummary & { repo: string, body: string, baseRefName: string, additions: number, deletions: number, createdAt: string, comments: PullComment[], reviews: PullReview[], reviewComments: ReviewComment[], diff: string, diffTruncated: boolean }} Pull
 */

/**
 * A Bugbot review asked for (`bugbot go` commented at `since`, GitHub's time) on pull request
 * `number` of `repo`, for the conversation
 * `target`: `watching` until Bugbot reviews, then `delivered` (its review sent to the
 * conversation), `timed-out` when it never did, or `failed` (`error` says why). `error` while
 * watching is the last poll's failure, retried. `at`: when it last changed, epoch milliseconds.
 * @typedef {{ id: string, repo: string, number: number, url: string, since: string, target: ConversationTarget, status: 'watching' | 'delivered' | 'timed-out' | 'failed', error: string | null, at: number }} BugbotWatch
 */

/**
 * A prompt an agent scheduled for its own conversation (`target`, see `schedule.js`), named by its
 * `title` (its goal, in a line), to be sent
 * at `dueAt`; `createdAt` is when it was scheduled (epoch milliseconds, both). `missedAt`: when it
 * was first due, for one missed while the daemon was off or the Mac slept and moved to later;
 * `error`: why its last delivery failed, retried at `dueAt`. Null when neither. `notify`: its
 * user asked for what it produces, so its run shows in their chat; else it runs quiet.
 * `every`: it repeats every `ms`, counted from `from` (when it was first due); null: it runs once.
 * `paused`: imported from a backup; never sent until its user sets a new time.
 * @typedef {{ id: string, target: ConversationTarget, title: string, prompt: string, dueAt: number, createdAt: number, missedAt: number | null, error: string | null, notify: boolean, every: { ms: number, from: number } | null, paused?: boolean }} ScheduledTask
 */

/**
 * A scheduled prompt that was sent (`schedule.js`): its task, the conversation, its task's title,
 * the prompt (cut short), whether it ran as a notify run (`notify`, else quiet), when it was sent and when its
 * turn ended (null: not yet), the agent's answer (cut short; null: none, or the daemon stopped
 * first), whether it failed, and whether its user has `seen` it (a notify run, in its chat, at once).
 * @typedef {{ id: string, taskId: string, target: ConversationTarget, title: string, prompt: string, notify: boolean, sentAt: number, endedAt: number | null, answer: string | null, failed: boolean, seen: boolean }} ScheduledRun
 */

/**
 * What every page is told of what is scheduled: the prompts waiting, the journals of the
 * conversations whose scheduled runs all show in their main chat, and by journal how many runs
 * each conversation has and how many of those that ended its user has not seen. The runs
 * themselves are read when shown (GET /api/schedule/runs), so their text never rides the stream.
 * @typedef {{ tasks: ScheduledTask[], mainChat: string[], runCounts: Record<string, { runs: number, unseen: number }> }} ScheduleView
 */

/**
 * A problem an agent reported with its task or its environment (`text`, see `problems.js`), from
 * the conversation omp knows as `ompId`, at `createdAt` (epoch milliseconds); kept until its user
 * dismisses it or its agent withdraws it.
 * @typedef {{ id: string, ompId: string, text: string, createdAt: number }} ProblemReport
 */

/** What the Connectors window chooses for: an MCP server, a skill, or a boolean setting of omp's. @typedef {'mcp' | 'skill' | 'setting'} ConnectorKind */
/**
 * On or off, chosen for all projects or one: by whom (`you`, `enabled by an agent in “…”`, a new
 * item's rule) and when (epoch ms); `rule` marks the all-projects off a new item's rule set, which
 * a project holding the item in its own files overrides. See `connectors.js`.
 * @typedef {{ on: boolean, by: string, at: number, rule?: true }} ConnectorChoice
 */
/**
 * One item as a project has it (or all projects): what omp finds (`level`: the project's files or
 * the user's; `file` a skill's SKILL.md), `ompOff` when omp's own config turns it off, the
 * choices for all projects and for this one, the value in force and where it comes from, how
 * often the project's agents used it (null: not counted) and how it came (`added outside an agent`).
 * @typedef {{
 *   kind: ConnectorKind, name: string, description: string, level: 'project' | 'user' | null, file: string | null,
 *   ompOff: boolean, all: ConnectorChoice | null, here: ConnectorChoice | null, on: boolean,
 *   from: 'omp' | 'project' | 'all' | 'default', uses: number | null, note: string | null,
 * }} ConnectorItem
 */
/**
 * The Connectors window's view of a project (null: all projects): the projects to pick from (most
 * recently active first), how many conversations this one had (null for all projects), its items.
 * @typedef {{ project: string | null, projects: string[], sessions: number | null, items: ConnectorItem[] }} ConnectorsView
 */
/** A choice made or (`on: null`) taken back. @typedef {{ kind: ConnectorKind, name: string, on: boolean | null }} ConnectorChange */
/** What the model suggests for one item, and why. @typedef {{ kind: 'mcp' | 'skill', name: string, on: boolean, reason: string }} ConnectorProposal */

export {};
