# Cockpit

An open-source, in-browser workbench for agentic development with AI coding
harnesses. It drives omp, and Google's Antigravity CLI with fewer features.

## The point: everything is a module

The reason this project exists is to make agentic development **as modular as
possible**. Every surface is a window (a widget) that the user places, splits,
stacks, duplicates and closes: chats, terminals, notes, process views,
telemetry views. Nothing is a fixed panel. If a feature tempts you to add a
sidebar, a modal workflow, or a view that only works in one spot, make it a
widget instead.

- **Data views are modular too.** Each telemetry window shows one user-chosen
  slice: one agent or all, model calls, tool calls, processes, file writes,
  file reads, data sent to providers. Several windows can show different
  slices side by side.
- **One default layout** is suggested to new users, as a starting point. It is a
  layout like any other: editable, and never assumed by code.
- **Parity with omp in cmux.** Anything a user can do running omp inside cmux
  (manaflow-ai/cmux) must be possible here: the full omp interaction surface
  (prompts, slash commands, approvals, questions, plan mode, aborts, resume),
  plain shell terminals, split panes and workspaces, a per-workspace
  git branch/PR/cwd/listening-ports summary, "agent needs attention"
  notifications with jump-to-unread, a browser pane beside the agent, a command
  palette with project commands, session restore, and scripting.

Planned capabilities:

- **Structured agent panes**: omp sessions rendered from its event stream, not
  screen-scraped. Several open at once, side by side, each bound to a session.
- **Saved context**: pin parts of a chat into their own windows; fork a session
  into a new pane to compare.
- **Notes**: free-form notes with screenshots next to the agents, any
  number of them, each openable in several windows.
- **Terminal panes**: a real shell (and omp's own TUI, if wanted).
- **Process view**: the processes each agent runs, and their CPU, memory and I/O. A first
  ledger of what agents left running was built and reverted: omp already ends a conversation's
  jobs and services when it sleeps, so little is ever left; a process whose parent is gone is
  not abandoned (omp's own shared browser is one, in use); and a lifetime an agent declares
  flags a job still at work once it overruns.
- **Telemetry**: every model call, tool call, process and file-system access,
  including reads and data sent to model providers.

## Architecture

- **Browser UI** (`src/`): the window grid and the widgets. No build step.
- **Local daemon** (`daemon/`, Bun): the only process that touches the machine.
  `bun start` runs it; it serves the UI on `127.0.0.1:4777` and `[::1]:4777` (`Bun.serve`), opened as
  `http://cockpit.localhost:4777/` and
  launches each omp session as `omp --mode rpc-ui` in the chosen directory
  (`Bun.spawn`), owning those processes, with omp settings of its own over the user's
  (`--config daemon/omp-overlay.yml`) and `--append-system-prompt` asking the
  agent for progress updates as it works, in Claude Code's wording, and telling it
  what the window renders, inviting visuals, and to schedule a check rather than ask its user to
  come back for it (`APPEND_SYSTEM_PROMPT`; it replaces any APPEND_SYSTEM.md the user has), with Plans on also to keep a running todo list and plan for a large task (`PLANS_PROMPT`),
  and with the `PI_BROWSER_*` variables the Agents’ browser setting picks (`daemon/browser.js`).
  Every omp is also given the daemon's own tools (omp's RPC host tools, `HostTools` in
  `daemon/omp-session.js`): the `schedule` tool (`daemon/schedule.js`) and, with Plans on, the
  `plan` tool (`daemon/plans.js`), and deep research (`-e daemon/research`; `/research`,
  below). omp is the `omp` on PATH, else `~/.local/bin/omp`, unless `--omp` says otherwise. Prefer Bun's own
  APIs where they make the code smaller. Every omp also gets the daemon's `report_problem` tool
  (`daemon/problems.js`), so an agent run unattended can tell its user what it cannot fix, the
  `connectors` tool (`daemon/connectors.js`) to turn on, with its user's say-so, an MCP server or
  skill its project left off, and one more `--config` overlay after the workbench's: its project's
  connector choices (`<state>/connectors/`, only when they change something).
  It also runs the Terminal windows' shells (`daemon/terminals.js`): the user's login shell in a
  pseudo-terminal of Bun's own (`Bun.spawn`'s `terminal`), owned like omp, never by a window.
  The workbench is self-contained: it shows agents it launched and does not attach
  to sessions started in other terminals. An Agent window may run Google's Antigravity CLI
  instead (`agy acp`, `daemon/agy-session.js`), with nothing added.
- **Wire** (`daemon/wire.js`): a JSON API for commands and one Server-Sent Events
  stream per page carrying every session's events in order: each omp stdout frame (less what
  only omp reads), each frame the daemon wrote to omp, each ACP message to or from agy, stderr lines, undecodable stdout
  (`garbled`) and session status changes, less what no window needs any more
  (`src/omp/event-log.js`: finished streams' deltas, a tool's progress once newer progress or its
  end carries it, ended sessions). The browser replays it on load, so a
  window shows the same history whether it was open all along or not.
  An event of 64 KiB or more (a resumed conversation's history, tens of megabytes) goes on the
  stream as a stub (`large`) the page reads whole over HTTP (`GET /api/events/:seq`, gzipped), its
  session's later events waiting for it.
  `src/daemon/client.js` is the browser side; widgets never open their own
  connections. The daemon also does omp's housekeeping once for every window: its
  setup fetches a resumed or forked session's history before the session is ready,
  and it asks for `get_state` again after anything that changes it. Windows render
  the stream and send only what their user asks for. A window showing a conversation
  no session holds reads it from its journal (`GET /api/conversation`,
  `daemon/conversation.js`, in `get_messages`' shape), without starting omp. A terminal's output
  rides the same stream, outside the replayable log and only to the pages watching it (a page
  asks for it by its stream's id from the `hello`): first its scrollback, then as it comes. So
  does news of a subagent's journal a page watches (`daemon/subagents.js`): a `subagent` event,
  once as watching starts and again each time the journal changes, after which the window reads
  only the messages it has not read yet (`GET /api/subagent?from=`), never a large payload on the stream.
- **Windows keep their own settings** in `leaf.params` (e.g. which conversation an
  agent pane shows: its journal, `sessionFile`), saved with the layout.
  **Conversations are named by their journal, and asleep or awake is the daemon's
  business:** the user never starts or stops one. A window only shows one, two
  windows may show the same one, and switching or closing a window never ends it.
  The daemon puts a session to sleep (ends its omp) once it has been idle and
  unused for 30 minutes (`daemon/sleep.js`: no turn, nothing asked, nothing queued,
  no event and no `seen` from a window being used); windows keep showing the
  conversation from its journal, and the next message, or the box being focused,
  wakes it (`omp --resume`, queued until ready). A conversation of 200K tokens or
  more whose last request wrote a one-hour prompt cache is instead compacted while
  idle, as Claude Code does, 54 minutes after that request (90% of the cache's life,
  while the summary still reads it from the cache), and stays awake until then
  (`daemon/idle-compaction.js`; omp's own idle compaction runs only in its TUI;
  a switch in Config, kept by the daemon in `~/.cockpit/settings.json`, turns it off:
  `daemon/settings.js`). After a daemon restart nothing is awake, but for the agents a `bun run restart` cut short (below). A rewind moves omp onto a new journal: windows follow `get_state`'s
  `sessionFile`, and the daemon archives the old one (`onRewound`). Which conversations
  are unread is the daemon's too (`daemon/unread.js`, keyed by omp's conversation
  id, kept in `~/.cockpit/unread.json`), so every window and page agrees on what
  needs attention, and a mark outlives the session. It keeps where the unread part began, which
  an agent window draws as a line (`src/omp/unread-line.js`); so opening a conversation reads
  nothing, only coming into its window does, after the line is drawn. So are pins (`daemon/pins.js`,
  `~/.cockpit/pins.json`). **User data lives with the daemon**,
  not in the layout: anything that must outlive a window, a browser profile or
  a port change (the scratchpad's notes) is a file in the state directory
  (`~/.cockpit`). Closing a window must never delete it.
- **Layouts live with the daemon too.** A **workspace** is a named layout of windows, as a
  macOS desktop is, kept in order in `~/.cockpit/workspaces.json` (`daemon/workspace.js`). Each browser window shows
  one workspace at a time and switches between them in place (`src/workspace/shown.js`); the
  address keeps the one shown (`?workspace=<id>`), so a reload or a duplicated tab shows it
  again, and a new tab shows the one this browser showed last. Two browser windows may show
  the same workspace: every page hears each save (`workspaces` events), and a window takes up
  another's change once it has nothing of its own to save (a save made from an older layout is
  refused, and gives way). An empty workspace is kept until deleted; the last one never is. A
  page that cannot use the daemon (signed out) keeps its layout in memory only, and says so.
- **Telemetry provenance**: every recorded fact carries its source: `harness`
  (omp said so), `proxy` (seen on the wire), or `os` (seen by the kernel or the
  filesystem). The UI shows the source. The gap between what an agent claims it
  did and what the OS saw is the product, so never merge the two silently.
- **Single user, local first.** No auth beyond the guard below. **Phone access**
  (a daemon setting, off by default) adds a second listener on the Mac's Tailscale
  IPv4 (`daemon/remote.js`) serving, over HTTPS (`daemon/phone-tls.js`) to the owner's own
  devices, a phone page of its own (`phone.html`, `src/phone.js`) and only the routes it uses:
  the Sessions and Agent widgets, one at a time, on a stream scoped to the conversations it shows
  (`?follow=`).

## Current state

What runs today: for each capability, what its code cannot tell a reader. The module map and the
widget list below name the rest, and the modules' leading comments hold the detail.

- The window grid and workspaces (`src/layout/`, `src/render/`, `src/interaction/`,
  `src/app.js`, `src/workspace/`): windows stacked behind a tab, and those of a workspace not
  shown, end nothing: a widget does no work while hidden (`ctx.shown`, `shownChanged()`), and an
  agent window builds its conversation only once first shown. A tab running older UI code than
  the daemon serves offers a reload (`daemon/ui-files.js`, `src/ui/update-notice.js`).
- The daemon and the Agent window (the `omp` widget, "Agent" to the user): a conversation with
  omp in a directory, rendered from its event stream (`src/widgets/omp.js`, `src/omp/`; the
  daemon's side in `daemon/hub.js` and `daemon/omp-session.js`).
  - Nothing remote is ever fetched for a reply, a form or a chart, so a URL cannot carry out
    what an agent read: images and chart data come from this machine through `/api/file`
    (raster and data types only, sandboxed), chart data only in an agent's own replies, and a
    chart or diagram cannot write a link, a cursor or a paint URL into the page
    (`src/omp/chart-spec.js`, `src/omp/visuals.js`).
  - A conversation's journal is held by at most one omp: waking one a session already holds
    gets that session.
  - Slash commands `/fork`, `/btw`, `/new`, `/archive` and `/research` are the workbench's own
    and never reach omp (`src/omp/message.js`): omp's `/btw` and `/new` exist only in its
    terminal UI.
  - The daemon keeps by omp's conversation id: `/btw` answers (`~/.cockpit/asides/`, as omp
    keeps them only while its session runs), comments and questions on reply text
    (`~/.cockpit/annotations/`), recaps (`~/.cockpit/recaps.json`) and decision reviews
    (`~/.cockpit/decisions/`); all but decision reviews move with a rewind. Pasted and dropped
    files go to `~/.cockpit/attachments/`; drafts stay in the browser (`src/omp/drafts.js`).
  - New conversations use the model and effort last picked in an Agent window, kept by Cockpit
    without changing omp's defaults. Resumed and forked conversations keep their own settings.
  - Forks (`daemon/forks.js`) are sessions of their own on omp's `--fork`; the fork registry,
    not the journals, says what each came from.
  - Antigravity (`src/agy/transcript.js`) has none of omp's own commands (rewind, fork, `/btw`,
    `!`, `/research`, the queue) and takes one message at a time; backups leave its journals out.
  - Deep research (`/research`): an ordinary prompt telling the agent to follow the
    `cockpit-research` skill, which with its `research-gatherer` subagent and the guard on it
    lives in `daemon/research/`. Each gatherer's model requests are bounded
    (`daemon/omp-overlay.yml`); how many gatherers run, and the lead's own turns, only the
    skill bounds.
  - The daemon's switches (`daemon/settings.js`, the same for every browser): idle compaction,
    decision reviews, plans, memory (new installs: Cockpit's own; or Claude Code's; Import runs an agent), *I have ADHD* (`daemon/adhd.js`), which browser agents drive
    (`daemon/browser.js`), Phone access and Risk notices: a crossed RISKS.md threshold in the top
    bar, off by default, as only who develops Cockpit can act on it (`daemon/risks.js`). omp
    fixes its system prompt, environment and tools as it starts, so a change reaches a running
    conversation by putting it to sleep once idle (`launchWith`, `daemon/hub.js`). Accounts puts
    each provider on Balance or Fallback (omp's `auth.accountPolicies` in an overlay every omp
    loads, `daemon/accounts.js`); the rest of Config is per browser (`src/ui/settings.js`).
- Backup & Restore is loopback only. Import only trusted archives: agent configuration can run
  code, so a restore writes a conversation's folder only with what omp writes there, refuses a
  journal whose directory is one a backup fills, and keeps the execute bit only for Agent setup.
  Imported schedules stay paused until rescheduled. `~/.cockpit/last-export.json` records
  the last archive created here, not a confirmed download; restores leave it alone. The Agent
  welcome version comes from first-parent git history (`daemon/version.js`), not a package bump with every PR.
- Features that spend model calls, each a one-shot `omp -p` with no session that wakes no
  session: on omp's `smol` role with thinking off and no tools, each reading a bounded slice,
  recaps after every turn and on request (`daemon/recaps.js`), suggested replies after a turn
  the window saw end (`daemon/reply-suggestion.js`), decision reviews of every turn while
  switched on (`daemon/decisions.js`), a fork's title from its first prompt
  (`daemon/fork-title.js`) and Suggest settings on request, from a project's usage counts
  (`daemon/connectors.js`); on the default model with read-only tools, for up to its timeout,
  Spotlight's Ask over an index of the journals (`daemon/ask.js`). omp itself spends calls on
  session titles, which the daemon asks for with `/rename` (`daemon/omp-session.js`), on `/btw`
  and Ask side questions, which read the conversation's own context, on a running shell
  command's progress guesses, side questions too, asked every 15 s to 5 min while a Shell command
  window shows it (`src/omp/shell-progress.js`), and on deep research's gatherers.
- Setup (the `setup` widget, `daemon/setup.js`): what a machine needs before a first agent,
  and the choices worth making first. Only omp and a signed-in provider hold it up; until
  they check out, an empty screen gets a Setup window (`src/app.js` `offerSetup`).
- Sessions (the `sessions` widget, `src/sessions/`, `daemon/history.js`): every omp
  conversation in one list, live from the daemon. Search is Spotlight's (`src/ui/spotlight.js`,
  ranked by `daemon/search.js`). Archive moves a journal into `~/.cockpit/archive/sessions/`;
  nothing is ever deleted, there is no delete.
- Scheduled prompts and the Timeline (the `timeline`, `scheduled` and `runs` widgets,
  `daemon/schedule.js`, `daemon/deliver.js`, `src/timeline/`): an agent's `schedule` tool sends
  its own conversation a prompt later, once or repeating; the Timeline shows what wants looking
  at, what is at work and what is scheduled. The agent names each prompt by its goal (`title`),
  and the agent window shows a scheduled prompt as that one line, the prompt a click away. A run
  is quiet unless its user asked for it (`notify`): it runs in the same conversation, for its
  context, but marks nothing unread and is folded in the agent window, its answer kept for the
  Scheduled runs window (`src/omp/scheduled-runs.js`; the prompt's own opening says which, and
  its title, so journals tell too). Kept in `~/.cockpit/schedule.json`.
- Plans (the `plan` widget, `daemon/plans.js`): a running plan an agent keeps for a large task,
  with its decisions and why, while the *Plans* switch is on. Kept in `~/.cockpit/plans/`; a
  fork starts without one.
- Subagent windows (the `subagent` widget, `daemon/subagents.js`, `src/omp/subagent-follow.js`):
  a subagent at work, followed read only from its journal, looked at every 300 ms.
- Shell command windows (the `shell` widget, `src/omp/conversation-follow.js`): a shell an agent
  runs, read only, from the conversation's events while awake or its journal while not.
- Nothing pops up on hover but the top bar's menus (`src/ui/hover-menu.js`), a name cut short
  (`src/ui/full-name.js`) and a conversation's recap card (the Agent window's Recap, a Sessions
  row's recap icon): no `title` tooltips, though a few older controls still have one. Controls named only by
  a symbol carry an `aria-label`.
- Pull request windows (the `github` widget, `src/github/`, `daemon/github.js`,
  `daemon/bugbot.js`): review a pull request beside the agent that works on it and send the
  review, or Cursor Bugbot's, to that conversation (`daemon/deliver.js`). GitHub is reached only
  through the user's own `gh`; Bugbot watches are kept in `~/.cockpit/bugbot.json`.
- Phone access (`daemon/remote.js`, `daemon/phone-tls.js`, `daemon/phone-lock.js`,
  `src/ui/phone-setup.js`; the page: `phone.html`, `src/phone.js`, `src/phone-lock.js`): the
  Sessions and Agent widgets on the owner's phone over Tailscale, behind the gate and the lock in
  Invariants. The phone opens it at the Mac's MagicDNS name, as a passkey cannot be made for an
  address.
  A phone's bell turns on its notifications (`daemon/push.js`, `src/sessions/phone-notify.js`,
  the service worker `app/sw.js`): Web Push, since only its push service (Google's) wakes a Chrome
  app in the background; encrypted for the phone, so Google sees when, never what. By the owner's
  choice they go only while the Mac has had no input for five minutes, the desktop's own
  notifications covering the rest. Subscriptions and the daemon's VAPID key: `~/.cockpit/push.json`.
- Stats (`src/ui/stats.js`, `daemon/stats.js`, `daemon/stats-journals.js`): how hooked the
  user is, from Cockpit's own counts (`~/.cockpit/stats.json`) and omp's journals. **Spend a day**
  groups the same estimated spend by model or feature; historical helper calls without journals
  cannot be backfilled. Spend is estimated at display time, including proxy rates for OpenAI Codex
  Astra and Sol (Fable 5.2 and Opus 5.5); journals and omp's settings are unchanged. Stats is a
  modal dialog rather than a grid widget by the owner's choice.
- Connectors (`src/ui/connectors.js`, `daemon/connectors.js`): which MCP servers, skills and omp
  settings the agents Cockpit launches load, per project. Only those agents: omp's own config files
  and the user's repositories are never written, and a running agent keeps what it started with. A
  project is a git repository, its worktrees sharing its choices. A server or skill that appears
  later is on only in the project that added it, off elsewhere; one added outside an agent is on
  everywhere, as in omp. It is a modal dialog rather than a grid widget by the owner's choice, as
  Stats is.
- Telegram (`src/ui/telegram-setup.js`, opened from Config; `daemon/telegram.js`,
  `daemon/telegram-bot.js`, `daemon/telegram-user.js`): agents reached from Telegram through a
  bot, the user's own account (read only if they choose), or both. A chat is linked to a
  conversation only by a one-time code its agent's `telegram` tool gives, sent as `/link CODE`
  from Telegram: on an account only the user's own message links, and a bot's link waits for the
  user to allow it in Telegram setup, so no agent binds itself to a chat. Only who sent it prompts
  the conversation, unless the user lets anyone in the chat do so; a forward reaches the agent as
  its author's words. The tool reaches only its conversation's linked chats (and an account's
  Saved Messages). Kept in `~/.cockpit/telegram.json` and `~/.cockpit/telegram/`, never in a
  backup (they hold the token, the api_hash and the session). A popup from Config rather than a
  grid widget by the owner's choice, as Phone setup is.

Not built yet: saved-context pins, process view,
telemetry views, cmux-parity features beyond the above.

## How we decide

- **Simple beats clever**, except where the workbench needs it: structured panes
  and the rich, modular workbench are not to be simplified away.
- **Clean and minimal, never hacky.** Write the least code that does the job
  properly, and delete what nothing uses. No workarounds, special cases or
  shortcuts that hide a problem instead of fixing it: if the clean fix is out of
  reach, stop and tell the owner.
- **Risks:** weigh each one when it comes up, decide, and tell the owner in one
  line what you decided. Fix a risk now only if it bites at the current stage
  *and* the fix costs little next to the damage. Drop small risks whose cover
  needs significant complexity. A risk that only bites at a later stage (going
  public, a second user, remote access, a new platform) goes in `RISKS.md`,
  under the threshold at which it bites.
- **Read a deferred risk when your change approaches it**: the `RISKS.md` section for a
  telemetry feature, omp's, `gh`'s, agy's or Tailscale's interfaces, what the daemon keeps on disk,
  remote access, another harness or going public (omp's is split by what leans on omp: read the
  part for what you change). Run `bun run risks` before changing how the
  daemon talks to omp, `gh`, agy or Tailscale, or what it keeps on disk. A crossed threshold goes to
  the owner, with the fix proposed, before other work. When a risk is fixed, delete its entry.

## Invariants (current stage)

- The daemon binds `127.0.0.1` and `::1` (browsers try `::1` first for `localhost` names),
  checks every request's `Host` against an
  explicit list of loopback names (`127.0.0.1`, `localhost`, `cockpit.localhost`
  with its port; DNS rebinding; `*.localhost` is loopback in browsers per RFC 6761), requires the token cookie on every API request, and refuses any
  foreign `Origin` or cross-site `Sec-Fetch-Site`. The token is random, stored
  owner-only in `~/.cockpit/token`, and reaches the browser once through
  the URL the daemon prints (it becomes an HttpOnly, SameSite=Strict cookie).
  Without this, any web page open in the user's browser can reach the daemon and
  run commands on the machine. `tests/daemon.test.js` guards each check. The pages carry a
  Content-Security-Policy (`pagePolicy`, `daemon/server.js`): script only from the daemon, and
  nothing fetched from elsewhere but the fonts, so a renderer's slip cannot send what a page reads.
- While Phone access is on, the daemon also binds the Mac's Tailscale IPv4 (never
  `0.0.0.0`), and before anything else asks `tailscale whois` who each connection
  comes from: only a device signed in as the Mac's owner, and not a tagged one, is
  answered at all (a failed or slow lookup refuses). Behind that gate the same guard
  applies, with the tailnet names (the IPv4 and the MagicDNS name) and `https://` origins in
  place of the loopback ones, and the token cookie still required (`Secure` there). Then the
  phone's lock (`daemon/phone-lock.js`): every API request but the passkey's own needs the unlock
  a passkey on the phone gave its page (a cookie, honoured on the page's own requests and never on
  a navigation), its face or fingerprint asked, and every write the passkey's
  answer for that very request, unless the minutes set in Config (`phoneUnlockMinutes`) have not
  passed since the last; a passkey is made only with the one-time ticket in the sign-in QR code.
  Without it, a stolen phone drives the Mac. The phone listener serves only the phone page and
  the routes it uses (`PHONE_ROUTES`, `daemon/server.js`; images only through `/api/file`):
  the QR code carrying the token and the ticket, sending the CA certificate, forgetting the
  passkeys (which also unlinks every Telegram chat), Config's settings, Telegram's setup, files,
  terminals and backups are the Mac's alone. A tailnet's other users can reach the Mac's ports:
  the gate, not the network, keeps them out.
- Every agent the workbench shows was launched by the daemon.
- An event or message kind (omp's or ACP's) the adapter does not know is shown as an
  unrecognised entry, never dropped. Telemetry that silently loses events lies.

## Constraints

- The daemon, tests and scripts run on Bun (1.4.4+, omp's own minimum); the
  browser UI is plain ES modules with no build step (`bun start`). Dev-only
  tooling is TypeScript (type checking, never compiling) and
  `@types/bun`. Runtime dependencies are allowed only to avoid rebuilding a
  mature subsystem (terminal emulation, PTY handling), and each one is named in
  this file. Adding any other runtime dependency, dev tool, or bundler is a
  decision for the owner, not a side effect of a feature. The runtime
  dependencies, with the owner's say-so:
  - `age-encryption` (the daemon streams passphrase-encrypted backups in standard age format).
  - `temml` (TeX to MathML, so the browser typesets agents' math itself): its ES
    module is served at `/vendor/temml.mjs` (`VENDOR_FILES` in
    `daemon/ui-files.js`, the import map in `index.html`), loaded with the page.
  - `mermaid`, `vega` and `vega-lite` (diagrams and charts agents write as fenced
    blocks, `src/omp/visuals.js`): their UMD builds are served at `/vendor/…` and
    loaded as classic scripts only when a reply first holds one.
  - `@xterm/xterm` (terminal emulation for the Terminal window, VS Code's own): its ES module
    and stylesheet are served at `/vendor/xterm.mjs` and `/vendor/xterm.css` (the import map in
    `index.html`), loaded only when a terminal window first opens. The pseudo-terminal itself
    needs no dependency: Bun has one (`Bun.spawn`'s `terminal`).
  - `@mtcute/bun` (Telegram's MTProto client, for connecting the user's own Telegram account):
    the daemon imports it only once an account is connected (`daemon/telegram-user.js`). A bot
    needs no dependency: the Bot API is HTTPS.

  Versions are pinned exactly, `bun install` takes none published under a week ago
  (`bunfig.toml`), and `install.sh` installs only what `bun.lock` names.
- omp is not a dependency: the user installs it on its own (https://omp.sh; `install.sh` runs
  omp's installer) and the daemon runs the `omp` on PATH, else `~/.local/bin/omp`. Cockpit needs
  omp 19.4.9 or later, the one it was checked against (`OMP_MIN` in
  `daemon/setup.js`: Setup flags an older one, the daemon says so at start, and `install.sh` updates
  it). The version the fake omp in `tests/` was
  recorded from is in `RISKS.md`; a newer installed omp means re-recording frames. GitHub's
  CLI `gh` (https://cli.github.com) is not one either: the daemon runs the `gh` on PATH, signed
  in as the user, and the tests drive `tests/fixtures/fake-gh.js` instead. Nor is Google's `agy`
  (the `agy` on PATH, else `~/.local/bin/agy`; tests drive `tests/fixtures/fake-agy.js`).
- Types are JSDoc in the `.js` files, checked by `tsc` in strict mode. No `.ts`
  files, no `@ts-ignore`/`@ts-expect-error`; `any` only for untrusted input
  (parsed JSON, storage). A type lives in the module that owns the value and is
  shared with `/** @import { … } from '…' */`.
- `src/layout/` stays pure (no DOM, no globals beyond `crypto`): it is where the
  layout logic is unit-tested.
- New windows are widgets: one module in `src/widgets/` registered in
  `src/widgets/registry.js` (contract documented there). A window owns nothing
  but its settings: closing it ends nothing, but for a terminal's shell, which its user closes
  with it, as in a terminal app (the widget's `closed`, run only when its user closes it).
- Every module opens with a `/** … */` comment whose first sentence says what it
  is for, and whose opening clause alone still does: the module map below quotes only that.

## Working here

- Several agent sessions may share this checkout. Make changes in a worktree
  (`git worktree add ../cockpit-<topic> -b <branch> main`), never by
  switching branches or stashing in the shared tree.
- Install it: `curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh`
  (`install.sh`: Bun and omp if missing, the checkout in `~/cockpit` or `COCKPIT_DIR`, `bun install`,
  and an empty `~/.omp/agent/AGENTS.md` made the line `@~/.claude/CLAUDE.md`, so omp follows
  Claude Code's global instructions; it changes nothing that is there already).
- Run it: `bun install`, then `bun start`, then open the URL it prints once,
  `http://cockpit.localhost:4777/?token=…` (it carries the token; the browser
  keeps a cookie afterwards). Cookies and browser storage are per address, so a
  new address (`127.0.0.1` still works) needs the printed URL once. `--port`,
  `--omp <path>` (or `COCKPIT_OMP`), `--gh <path>` (or `COCKPIT_GH`), `--agy <path>` (or `COCKPIT_AGY`), `--cwd <dir>` (or `COCKPIT_CWD`: the
  directory a new agent window suggests, home by default) and `COCKPIT_STATE_DIR`
  override the defaults; `COCKPIT_IDLE_COMPACT_MIN_TOKENS` sets idle compaction's
  threshold (at least 100K), `COCKPIT_BUGBOT_POLL_MS` how often a Bugbot review is looked for;
  `--tailscale <path>` (or `COCKPIT_TAILSCALE`) and `--remote-port <n>` (or
  `COCKPIT_REMOTE_PORT`, the `--port` by default) are Phone access's (Setup checks the same
  `tailscale`). Tests drive `tests/fixtures/fake-tailscale.js` (and `wrapped-tailscale.sh`, which
  starts it as a child, as the Mac app's script does), never the real `tailscale`.
- **Agents: you may restart the daemon yourself** with `bun run restart` (`scripts/restart.js`)
  when a change of yours needs it to take effect (the daemon's code, the prompt or environment it
  gives agents), instead of asking the user to: you run under that daemon, and it wakes you after
  with a message saying it restarted, so you carry on and check your change. Restart only for
  changes on `main` and pulled into `~/cockpit`, the directory it runs from (a worktree's changes
  need a preview daemon of their own), and tell the user you did it: a restart ends their terminal
  windows' shells and cuts other agents' turns short (they are woken too). How it works: the
  daemon stops as Ctrl+C stops it, then starts again as it was started (the same command,
  directory and environment), in the background, its output in `~/.cockpit/daemon.log`, and wakes
  the agents that were working as it stopped from their journals (`daemon/restart.js`). Every omp
  gets `COCKPIT_PORT` and `COCKPIT_STATE_DIR`, so the script finds the daemon the agent runs under
  (`--port` overrides).
- Before committing, all of these must pass (CI runs them on every push to `main` and every PR,
  `.github/workflows/ci.yml`):
  - `bun run typecheck`
  - `bun run test`: the `bun test` suites in `tests/`: the daemon's security checks (the
    loopback guard and Phone access's gate, against `tests/fixtures/fake-omp.js`, a scripted
    stand-in for omp, and the guard on deep research's gatherers), and a few pure modules (the
    layout, Markdown, the transcript reducer, omp's frame decoder, the quote check)
  - `bun run claude-md:check`
- Before merging a larger change to this file (a section rewritten, added or cut), commit it and
  run `bun run context-eval origin/main` (paid model calls). Its questions depend on the module
  map and a few sections: for another, add one to its `QUESTIONS` that depends on it.
- Tests are kept few on purpose. Write one only when it has a clear purpose worth its upkeep: it
  guards something that would be dangerous or costly to break without noticing (the security
  checks, data on disk), or pins down tricky pure logic that is easy to get subtly wrong. Never
  write a test for its own sake, to pin a design detail (a size, a label, a colour, which
  control sits where), or to restate what the code says. A test that blocks a deliberate
  change is wrong, not the change: update it or delete it. Check a UI change by running it
  and looking, not with a browser test.
- When omp changes its protocol, re-record frames from the real omp (never
  commit them: they contain local tool and MCP names) and update the fake to
  match.

## Commits & PRs

Every commit message and PR title is a [Conventional
Commit](https://gist.github.com/qoomon/5dfcdf8eec66a051ecd85625518cfd13); the
`commit-msg` hook in `.githooks/` rejects any other.

```
<type>(<optional scope>): <description>

<optional body>

<optional footer>
```

| Type | Use for |
|---|---|
| `feat` | adds, adjusts or removes a feature |
| `fix` | resolves a bug in a preceding feature commit |
| `refactor` | rewrites code without altering behavior |
| `perf` | refactor specifically targeting performance |
| `style` | formatting/whitespace only, no behavior change |
| `test` | adds or corrects tests |
| `docs` | documentation only |
| `build` | build tools, dependencies, versioning |
| `ops` | infrastructure, deployment, CI/CD, monitoring, backups |
| `chore` | maintenance: initial commit, `.gitignore`, housekeeping |

- **Description** (mandatory): imperative mood ("add", not "added"/"adds"),
  lowercase first letter, no trailing period, concise.
- **Scope** (optional): the area touched (`omp`, `daemon`, `scratchpad`, `ui`, …).
  Never an issue identifier.
- **Body** (optional): motivation, and how the behavior differs from before.
- **Footer** (optional): issue references (`Closes #123`) and breaking changes.
- **Breaking changes**: `!` before the colon, plus a `BREAKING CHANGE:` footer
  if it needs explaining.
- Merge and revert commits keep git's default message.

```
feat(omp): ask about selected reply text
fix(scratchpad): keep pasted images when the pad is renamed
refactor!: drop the Node daemon

BREAKING CHANGE: install Bun to run the daemon.
```

## Keeping this file current

The block below is generated from the code by `scripts/update-claude-md.js` and
refreshed automatically by the git pre-commit hook (`.githooks/`, enabled by
`bun install`) and by a Claude Code edit hook (`.claude/settings.json`). Do not
edit it by hand.

The sections above are hand-written, and hold what the code cannot tell a reader: what the
workbench is for, what each capability is and where it lives, the decisions behind it and why,
the invariants and constraints, and how to work here. A change that alters one of those updates
it **in the same commit**: a shipped capability gets a line in "Current state" for what its code cannot tell. What a module
does in detail (its controls, layout, labels, keys) belongs in the module's own leading comment
(the map below quotes its opening clause), not here: this file is in every agent's context, so
each line of it is paid for in every session.

<!-- BEGIN GENERATED: scripts/update-claude-md.js — do not edit by hand -->

### Modules (`src/` browser, `daemon/` local daemon)

- `src/agy/transcript.js` — Transcript reducer for an Antigravity conversation
- `src/app.js` — Cockpit controller: owns the layout atom and wires rendering, interaction and widgets together.
- `src/backup/contents.js` — Backup contents: category selection and sizes for export and restore, then the verified archive’s project paths, changes and conflict choices.
- `src/daemon/client.js` — Browser side of the daemon connection: one event stream per page, shared by every widget.
- `src/files/csv.js` — CSV and TSV as the file window (widgets/file.js) renders them
- `src/files/file-refs.js` — Text files named in text the workbench shows
- `src/files/file-window.js` — Opening a file window (widgets/file.js) from text that names a text file, or a note through an Obsidian wiki link
- `src/github/bugbot.js` — Parsing Cursor Bugbot's reviews, kept free of I/O so it can be tested
- `src/github/diff.js` — A pull request's changes as the pull request window shows them
- `src/github/pr-mention.js` — `#` pull request mentions typed in the agent pane's message box
- `src/github/pr-refs.js` — Pull requests named in text the workbench shows
- `src/github/pull-filter.js` — Narrowing the pull request window's list of a repository's pull requests
- `src/github/pull-window.js` — Opening a pull request window (widgets/github.js) from another window
- `src/github/review.js` — A review written in the pull request window, for its agent
- `src/github/text.js` — GitHub comment bodies as text to read: GitHub Markdown may hold HTML
- `src/interaction/drag-controller.js` — Pointer-driven drag & drop for moving widgets and adding new ones.
- `src/interaction/sash-controller.js` — Sash (divider) resizing with magnetic detents.
- `src/layout/compute-layout.js` — Turns a split tree into absolute pixel rects for leaves and sashes.
- `src/layout/drop-zone.js` — Drop-zone hit testing.
- `src/layout/grid-model.js` — Split-tree layout model (same shape as VS Code's GridView).
- `src/layout/neighbors.js` — Geometric neighbour lookup for keyboard moves
- `src/layout/snap.js` — Magnetic sash behaviour: detents pull the sash onto aligned positions, then minimum sizes clamp the result.
- `src/main.js` — Bootstrap: starts the app and shows a visible error if it cannot.
- `src/omp/activity.js` — What an agent's events mean for its user
- `src/omp/annotation-marks.js` — Highlights on the parts of agent replies the user commented on or asked about
- `src/omp/chart-spec.js` — What of a chart's compiled Vega spec may reach the page
- `src/omp/code-copy.js` — A fenced code block as rendered Markdown shows it, with a Copy button in its top-right corner that copies the code itself
- `src/omp/cold.js` — When an agent window dims: its conversation has been quiet past the point at which idle compaction
- `src/omp/composer.js` — The agent pane's message box: a draft that starts one line high and grows with its text up to half the pane, cards for what goes with the next message
- `src/omp/conversation-follow.js` — A conversation followed by a window that is not its agent window
- `src/omp/decisions.js` — Decisions an agent took without its user
- `src/omp/defuse-mentions.js` — Text Cockpit did not write, made safe to hand omp
- `src/omp/dialogs-view.js` — Inline dialogs for omp's extension UI requests
- `src/omp/drafts.js` — Unsent messages, one per conversation: what is in an agent window's message box
- `src/omp/drag-highlight.js` — The omp transcript's selection highlight, drawn as in Google Docs
- `src/omp/event-log.js` — What of a session's events a later window still needs
- `src/omp/file-mention.js` — Paths typed in the agent pane, as `@` file mentions in its draft or plainly in its Directory field
- `src/omp/file-suggest.js` — Path suggestions in the agent pane's text boxes
- `src/omp/fork-family.js` — Reads the daemon's fork registry (daemon/forks.js: each fork's omp id → the conversation it was forked from, and its title) for one conversation
- `src/omp/form-view.js` — An omp `form` request drawn whole (the `ask` tool's question, read by html-form.js)
- `src/omp/html-form.js` — The HTML `<form>` an omp `form` request carries
- `src/omp/items-view.js` — DOM for one transcript item of the agent pane
- `src/omp/markdown-dom.js` — Renders the safe markdown tree from `markdown.js` as DOM nodes
- `src/omp/markdown.js` — Safe markdown subset for agent text: parses into a small block/inline tree, never HTML.
- `src/omp/message.js` — Builds what the agent pane sends from what the user wrote
- `src/omp/pr-suggest.js` — Pull request suggestions in the agent pane's message box
- `src/omp/prompt-history.js` — Up and Down in the agent pane's message box step through what was sent in its conversation, as omp's own editor and a shell do
- `src/omp/recent-dirs.js` — The directories an agent window's setup screen offers to start in
- `src/omp/response-nav.js` — The arithmetic of an agent pane's previous/next response buttons
- `src/omp/rewind.js` — Rewinding an omp conversation to one of the user's prompts, as omp's `/branch` does
- `src/omp/running-chips.js` — The Running line at the foot of an agent window and of a subagent window
- `src/omp/running-work.js` — What an agent has running now, for the agent window's Running line and the Sessions list
- `src/omp/scheduled-runs.js` — Scheduled runs as a conversation holds them
- `src/omp/selection-popup.js` — Actions on highlighted transcript text: select part of a reply and Comment and Ask buttons appear at the end of the selection
- `src/omp/selection-watch.js` — One `selectionchange` listener for every agent window
- `src/omp/shell-progress.js` — How far along a running shell command is, as its agent guesses
- `src/omp/side-questions.js` — Side questions about selected text, through omp's `btw`
- `src/omp/spend.js` — Cockpit's proxy rates for estimating OpenAI Codex spend from recorded omp usage.
- `src/omp/subagent-follow.js` — A subagent followed from its journal (daemon/subagents.js), for the windows that show its work or a part of it
- `src/omp/subagents.js` — Subagents as omp names them, what agents say to them, and the chips that open one in a Subagent window
- `src/omp/suggestions.js` — The suggestion list above the agent pane's message box
- `src/omp/table-copy.js` — Copy control for a rendered Markdown table
- `src/omp/table-text.js` — Plain-text forms of a parsed Markdown table
- `src/omp/todos.js` — How far along the agent is, from the todo list omp agents keep with their `todo` tool
- `src/omp/tool-files.js` — The files an agent's tool calls named, so a path its replies shorten opens in full
- `src/omp/transcript.js` — Transcript reducer for one agent session
- `src/omp/unread-line.js` — Where an agent window's unread line goes
- `src/omp/visibility.js` — Which transcript items an agent pane shows
- `src/omp/visuals.js` — Diagrams and charts in agent replies: a closed ```mermaid fence is drawn by Mermaid, a closed ```vega-lite fence
- `src/omp/welcome.js` — What a new conversation's empty transcript shows, as omp's own TUI does in a new session
- `src/passkey.js` — What the phone's passkey signs, shared by the daemon that checks it and the phone's page that asks it
- `src/phone-lock.js` — The phone page's lock (the daemon's side: daemon/phone-lock.js)
- `src/phone.js` — The phone page (`/phone`, phone.html): the Sessions list, then one conversation full screen, then Back, for a phone reaching the daemon over its owner's tailnet
- `src/render/drop-indicator.js` — Landing preview for drag & drop, plus the sash snap guide.
- `src/render/grid-renderer.js` — Imperative, diffed DOM writer for the grid.
- `src/render/tab-strip.js` — Tab strips of stacked windows: the window a stack shows carries, in place of its title, a tab for each window of the stack
- `src/scratchpad/blocks.js` — A scratchpad's text as blocks to edit: runs of text, and the images and files it references, kept free of the DOM so the round trip can be tested.
- `src/scratchpad/store.js` — The page's copy of one scratchpad: every window in the page showing that pad edits this one object
- `src/sessions/links.js` — Which agent windows show which conversations
- `src/sessions/notify.js` — Desktop notifications when an agent is done or needs its user
- `src/sessions/order.js` — Sorting and labels for the Sessions window, kept free of the DOM so they can be tested.
- `src/sessions/phone-notify.js` — Notifications on the phone (daemon/push.js), as the phone page's bell
- `src/sessions/running.js` — Conversations as the Sessions window lists them, kept free of the DOM so they can be tested
- `src/sessions/snippet.js` — The passage a search matched, as a line of DOM, shared by the Sessions window and Spotlight
- `src/state/atom.js` — Tiny observable cell: get/set/subscribe.
- `src/stats/charts.js` — Charts for the Stats window (ui/stats.js)
- `src/stats/derive.js` — The arithmetic behind the Stats window (ui/stats.js), kept free of the DOM so it can be tested
- `src/stats/spend-chart.js` — Daily estimated model spend, with interchangeable model and feature stacks and a full token and cost breakdown for the selected day.
- `src/timeline/scheduled-window.js` — The Scheduled prompt window (widgets/scheduled.js) and the Scheduled runs window
- `src/timeline/time.js` — Moments said briefly, for the timeline window and the agent window's Scheduled line, kept free of the DOM so they can be tested
- `src/ui/accounts.js` — Accounts: each provider's accounts, balanced or in fallback order, in a window opened from Config
- `src/ui/autosize.js` — Grows a textarea to fit its text, up to a maximum height, after which it scrolls.
- `src/ui/click-focus.js` — Click-to-focus, as in a terminal: a plain click on a window's own surface puts the caret at the end of its main text box, while clicks on controls, in boxes of their own, and those that end a text selection do what they did before.
- `src/ui/connectors.js` — Connectors: which MCP servers, skills and omp settings the agents of each project load, in a window floating over the workbench, opened from the top bar.
- `src/ui/context-menu.js` — A small menu of actions on one thing, as a right-click, the ContextMenu key or Shift+F10 opens it
- `src/ui/directory-form.js` — The form a window starts something in a directory from
- `src/ui/dom.js` — Element construction helpers: elements, SVG elements, buttons that never submit a form, text that keeps a selection, and file-drag checks.
- `src/ui/format.js` — Text formatters shared across the UI: error messages, home-relative paths, JSON dumps and counts, with no DOM.
- `src/ui/frame.js` — One animation frame for every window that draws
- `src/ui/full-name.js` — A window's whole name while the pointer rests on it, where its tab or its head's title cuts it short
- `src/ui/hover-menu.js` — Top bar menus that open while the pointer rests on their button
- `src/ui/icons.js` — The small line icons buttons show in place of words
- `src/ui/image-viewer.js` — An image viewer over the workbench: a click on an image
- `src/ui/indent.js` — Tab and Shift+Tab indent and outdent text in a textarea, as in a code editor, and Backspace in a line's leading spaces takes a whole indent back
- `src/ui/login.js` — Signing omp in to a model provider, or another account, without a conversation
- `src/ui/orbit.js` — A light going round an element's outline while something it stands for is at work
- `src/ui/palette.js` — "Add widget" palette.
- `src/ui/phone-setup.js` — Phone setup: a popup over the workbench (a modal <dialog>, as Spotlight is) that takes a phone in while Phone access is on, in two steps.
- `src/ui/prefs.js` — Per-browser preferences in localStorage.
- `src/ui/recap-card.js` — A conversation's recap (daemon/recaps.js) drawn into a card
- `src/ui/risk-notice.js` — The top bar's risk notice: while a threshold in RISKS.md the daemon measures is crossed
- `src/ui/settings.js` — App-wide settings, picked in the top bar's Config menu and kept per browser.
- `src/ui/spotlight.js` — Spotlight: a floating search over every conversation, as macOS's.
- `src/ui/stats.js` — Stats: how hooked the user is on their agents, in a window floating over the workbench, opened from the top bar.
- `src/ui/telegram-setup.js` — Telegram setup: a popup over the workbench that connects Cockpit to Telegram, through a bot, its user's own account, or both
- `src/ui/update-notice.js` — The top bar's update notice: Update while Cockpit's checkout is behind the newest `main` on GitHub
- `src/ui/window-link.js` — A control that shows something in a window of its own, as the chips at the foot of an agent window do
- `src/ui/word-snap.js` — Grows a selection out to whole words once it spans more than one, as Google Docs does
- `src/ui/workspace-switcher.js` — The workspace switcher in the top bar: the workspace this window shows, and a menu, open while the pointer rests on it
- `src/ui/zoom.js` — Text size for the whole app, picked in the top bar
- `src/widgets/backup.js` — Backup & Restore: download an encrypted snapshot, or verify one on this Mac and review what restoring it would change.
- `src/widgets/file.js` — A text file to read, and edit, beside the agents
- `src/widgets/github.js` — A GitHub pull request to review beside the agent that works on it
- `src/widgets/omp.js` — The agent pane: a conversation with an omp coding agent in a chosen directory, through the daemon, rendered from omp's structured event stream.
- `src/widgets/plan.js` — An agent's plan for a large task, live beside the conversation it is for
- `src/widgets/registry.js` — Widgets the palette can add, keyed by type.
- `src/widgets/runs.js` — The scheduled runs of a conversation, or of every conversation
- `src/widgets/scheduled.js` — A prompt an agent scheduled for its conversation
- `src/widgets/scratchpad.js` — Notes beside the agents: text with screenshots and files in it, filling its window.
- `src/widgets/sessions.js` — omp conversations, one list, sortable and narrowed to a directory.
- `src/widgets/setup.js` — Setup: what this machine needs before a first agent can start, and the choices worth making first, in one window
- `src/widgets/shell.js` — A shell command an agent runs, read only
- `src/widgets/subagent.js` — A subagent at work, followed live from its journal
- `src/widgets/terminal.js` — A terminal: the user's login shell in a directory, shown as a terminal app shows it
- `src/widgets/timeline.js` — A timeline of the agents, split by a line at now.
- `src/workspace/model.js` — Workspaces, kept free of the DOM and shared with the daemon
- `src/workspace/shown.js` — The workspace this browser window shows: picked as the page opens, switched from the top bar or the keyboard, saved back as its layout changes, and kept in step with other browser windows showing the same one.
- `daemon/accounts.js` — Accounts: each provider's accounts, balanced or in fallback order, for the Accounts window
- `daemon/adhd.js` — "I have ADHD" (the Config menu's switch, settings.js `adhd`)
- `daemon/agy-session.js` — One Antigravity CLI process (`agy acp`, Google's agent) holding one conversation
- `daemon/annotations.js` — Annotations: the comments and questions the user left on parts of an agent's replies, as in Google Docs
- `daemon/asides.js` — Side questions asked with `/btw`, kept: omp keeps a side question's answer only while its session runs
- `daemon/ask-guard.js` — The guard on Spotlight's Ask (ask.js): an omp extension the daemon loads
- `daemon/ask.js` — Asking an agent where something was said
- `daemon/attachments.js` — Files attached to omp prompts: stored where omp can read them, one folder per day
- `daemon/backup-archive.js` — Portable backups: a gzip tarball encrypted by age, with its checksums and original roots inside.
- `daemon/backup-files.js` — The files a backup can carry, in either direction.
- `daemon/backup-paths.js` — Moving a backup to another home or checkout
- `daemon/backup-restore.js` — Restoring a verified snapshot: plan against current contents, then install only the approved changes.
- `daemon/backup.js` — The loopback Backup window's transfers.
- `daemon/browser.js` — Which browser agents drive (settings.js `browser`, picked in Setup or Config)
- `daemon/bugbot.js` — Watching for the Bugbot reviews asked for from the pull request window
- `daemon/clock.js` — The daemon's clock for the times it stamps on events and unread marks
- `daemon/connector-usage.js` — What omp's journals say of MCP servers and skills, for the Connectors window
- `daemon/connectors.js` — Connectors: which MCP servers, skills and omp settings the agents Cockpit launches load, chosen per project
- `daemon/conversation.js` — A conversation read from its journal, for a window to show while no omp process holds it
- `daemon/decisions.js` — Decision reviews: once the user turns them on in Config, every turn an agent hands back is read by a small model, which lists the decisions the agent took without its user
- `daemon/deliver.js` — Sends a message to a conversation from outside its agent window
- `daemon/files.js` — The file window's text files and the folder listings for path suggestions
- `daemon/fork-title.js` — A fork's own title: omp copies the title of the conversation it forks, and its title model names a conversation from its opening request
- `daemon/forks.js` — Forks: conversations the workbench started from a copy of another
- `daemon/frame-decoder.js` — Decodes omp's stdout: newline-delimited JSON frames, with protocol-v2 `rpc_chunk` sequences reassembled into the one frame they carry.
- `daemon/github.js` — GitHub, through the user's own `gh` CLI (https://cli.github.com), signed in as they are
- `daemon/guard.js` — Request guard: decides which requests may reach the daemon, on each of its listeners
- `daemon/history.js` — Past conversations, read from their journals
- `daemon/hub.js` — The daemon's omp sessions and the single ordered event log the browser replays.
- `daemon/idle-compaction.js` — Idle compaction, as Claude Code does it: a long conversation left idle is compacted shortly before its prompt cache expires, while the summary request can still read the conversation from the cache
- `daemon/main.js` — Daemon entry point (`bun start`): serves the workbench on loopback
- `daemon/memory/project-memory.js` — Memory: what agents learn about each project, for the next agent there.
- `daemon/model-helper.js` — Runs Cockpit's one-shot omp helpers without a journal, collecting model usage but never keeping their prompts or replies.
- `daemon/omp-catalog.js` — What omp would load in a directory, for the Connectors window
- `daemon/omp-paths.js` — Paths as omp's file tools take them, for the guards that judge an agent's calls before omp makes them
- `daemon/omp-session.js` — One omp process in RPC mode: launch, protocol setup, command/response correlation and lifecycle, with everything it does reported as session events.
- `daemon/origins.js` — Which workspace each conversation was started in
- `daemon/phone-lock.js` — The phone's lock: with Phone access on (remote.js), the phone listener answers only a page that a passkey on the owner's phone unlocked, its face or fingerprint asked for every time
- `daemon/phone-tls.js` — The phone's HTTPS (remote.js): a certificate for the Mac's tailnet address and its MagicDNS name, signed by a certificate authority of this Mac's own, which the phone installs once.
- `daemon/pins.js` — Which omp conversations the user pinned to the top of the Sessions list
- `daemon/plans.js` — Plans: for a large task, an agent keeps a plan its user watches live beside the conversation
- `daemon/problems.js` — Problems agents report: through the `report_problem` tool the daemon gives every omp it launches
- `daemon/projects.js` — The project a directory belongs to, so the worktrees of one repository share their settings
- `daemon/push.js` — Phone notifications: once the phone app (phone.html) turns them on, the daemon tells the owner's phone when an agent is done or asks something
- `daemon/qr.js` — QR codes, drawn as SVG: the sign-in code Phone access shows
- `daemon/recaps.js` — Recaps: what a conversation is for, in three sentences
- `daemon/remote.js` — Phone access (settings.js `remote`): while it is on, the daemon also serves the owner's own devices on their tailnet, through a second listener bound to the Mac's Tailscale IPv4 with the phone page's routes only
- `daemon/reply-suggestion.js` — A suggested reply: once an agent hands its turn back, its window offers the message the user is likely to send next, greyed in the empty message box, and Tab takes it
- `daemon/research/gatherer-guard.js` — The guard on deep research's subagents: an omp extension, in the package every omp the daemon launches is given
- `daemon/research/skills/cockpit-research/quote-check.js` — The quote check of a deep research run (`/research`, the cockpit-research skill beside this file)
- `daemon/restart.js` — Restarting the daemon from the inside (`bun run restart`, scripts/restart.js)
- `daemon/risks.js` — The thresholds in RISKS.md a machine can measure
- `daemon/schedule.js` — Scheduled prompts: an agent sends its own conversation a prompt later, at a set time or after a while, through the `schedule` tool the daemon gives every omp it launches
- `daemon/scratchpad.js` — Scratchpads: plain Markdown files the daemon keeps, one per pad, with pasted screenshots and files stored beside them.
- `daemon/search.js` — Ranked search over conversations: a question in plain words
- `daemon/server.js` — HTTP face of the daemon: the workbench's static files, the JSON API and the event stream
- `daemon/settings.js` — The daemon's settings: what the daemon does
- `daemon/setup.js` — Setup (the Setup window, src/widgets/setup.js)
- `daemon/sleep.js` — When the daemon puts a session to sleep: ends its omp process, as nobody needs it running.
- `daemon/state-file.js` — A value the daemon keeps in one small JSON file in the state directory
- `daemon/stats-journals.js` — What omp's journals say the agents did, for Stats
- `daemon/stats.js` — Stats: how hard the user leans on their agents, for the top bar's Stats window
- `daemon/subagents.js` — What an agent's subagents are doing, for the Subagent window
- `daemon/telegram-bot.js` — A Telegram bot, through the Bot API (https://core.telegram.org/bots/api) with its token alone
- `daemon/telegram-user.js` — The user's own Telegram account, through MTProto
- `daemon/telegram.js` — Telegram: Cockpit connected to Telegram, through a bot, its user's own account, or both at once
- `daemon/terminals.js` — Terminals: shells the daemon runs in pseudo-terminals for the Terminal window
- `daemon/token.js` — The daemon's access token: random, created once, kept owner-only in the state directory so a browser stays signed in across daemon restarts.
- `daemon/ui-files.js` — The files that make up the browser UI: which ones the daemon serves, and a version that changes whenever any of them does
- `daemon/unread.js` — Which omp conversations have news their user has not read
- `daemon/updates.js` — Updates to Cockpit itself: whether its own checkout is behind the newest `main` on GitHub, and taking that update from the workbench
- `daemon/vaults.js` — Obsidian vaults, for the wiki links (`[[note]]`) in agents' replies and Markdown files
- `daemon/version.js` — Cockpit's release number, from the checkout itself.
- `daemon/wire.js` — Wire contract between the daemon and the browser
- `daemon/workspace.js` — Workspaces: named layouts, each a tree of windows, which a browser window shows one at a time and switches between

### Registered widgets

- `omp` — Agent: Chat with a coding agent in a directory
- `terminal` — Terminal: A shell in a directory; closing its window ends it
- `sessions` — Sessions: Agent conversations: click or drag one to show it in an agent window
- `timeline` — Timeline: Conversations with news to read, agents at work and their subagents, the problems they reported, and the prompts they scheduled: drag a label out to archive, dismiss or delete it
- `scheduled` — Scheduled prompt: A prompt an agent scheduled, to read and edit: its text, and when it runs. Opened from its chip in an agent window
- `runs` — Scheduled runs: What scheduled prompts answered, the newest first, and the prompts still to come: of one conversation, or of all of them
- `plan` — Plan: An agent’s plan for a large task, live: its steps as they finish, and the decisions it took along the way and why
- `subagent` — Subagent: A subagent at work, live: what it was asked, each step it takes and what it answers. Opened from its chip in an agent window
- `shell` — Shell command: A shell command an agent runs, live and read only: the command and its output. Opened from its chip in an agent window
- `scratchpad` — Notes: Notes with screenshots and files; each new window starts a fresh page
- `github` — Pull request: Review a GitHub pull request beside its agent: comment, ask, and send it all back
- `file` — File: Read and edit a text file (Markdown, CSV, JSON, text, code); a path in an agent’s reply opens one with a click
- `setup` — Setup: What Cockpit needs on this machine (omp, a model sign-in, GitHub) and which browser agents use
- `backup` — Backup & Restore: Download an encrypted backup or verify and restore one on this Mac

### Scripts

- `bun run start` — `bun daemon/main.js`
- `bun run restart` — `bun scripts/restart.js`
- `bun run risks` — `bun scripts/risks.js`
- `bun run context-eval` — `bun scripts/context-eval.js`
- `bun run test` — `bun test`
- `bun run test:coverage` — `bun test --coverage`
- `bun run typecheck` — `tsc -p . && tsc -p app`
- `bun run claude-md` — `bun scripts/update-claude-md.js`
- `bun run claude-md:check` — `bun scripts/update-claude-md.js --check`
- `bun run prepare` — `git config core.hooksPath .githooks`

### Test suites

`tests/accounts.test.js`, `tests/agy-session.test.js`, `tests/agy-transcript.test.js`, `tests/annotation-marks.test.js`, `tests/ask-guard.test.js`, `tests/backup-files.test.js`, `tests/backup.test.js`, `tests/chart-spec.test.js`, `tests/compute-layout.test.js`, `tests/connectors.test.js`, `tests/daemon.test.js`, `tests/drop-zone.test.js`, `tests/frame-decoder.test.js`, `tests/gatherer-guard.test.js`, `tests/grid-model.test.js`, `tests/markdown.test.js`, `tests/neighbors.test.js`, `tests/omp-transcript.test.js`, `tests/phone-lock.test.js`, `tests/phone-tls.test.js`, `tests/plans.test.js`, `tests/push.test.js`, `tests/qr.test.js`, `tests/quote-check.test.js`, `tests/recaps.test.js`, `tests/remote.test.js`, `tests/scheduled-runs.test.js`, `tests/settings.test.js`, `tests/snap.test.js`, `tests/stats.test.js`, `tests/subagents.test.js`, `tests/telegram.test.js`, `tests/tool-files.test.js`, `tests/unread-line.test.js`, `tests/updates.test.js`, `tests/vaults.test.js`, `tests/version.test.js`, `tests/workspaces.test.js`

<!-- END GENERATED -->
