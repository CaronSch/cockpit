# Cockpit

An open-source, in-browser workbench for agentic development: a local daemon runs omp (and
Google's Antigravity CLI, with fewer features); the browser shows them.

## The point: everything is a module

Every surface is a window (a widget) the user places, splits, stacks, duplicates and closes; nothing
is a fixed panel. A feature that tempts a sidebar, a modal workflow or a one-spot view becomes a
widget.

- **Data views too:** each telemetry window shows one chosen slice (an agent or all; model calls,
  tool calls, processes, file writes and reads, data sent to providers).
- **One default layout** is offered to new users; code never assumes it.
- **Parity with omp in cmux** (manaflow-ai/cmux): omp's whole surface (prompts, slash commands,
  approvals, questions, plan mode, aborts, resume), terminals, splits, workspaces, a per-workspace
  git branch/PR/cwd/ports summary, attention notifications with jump-to-unread, a browser pane, a
  command palette, session restore, scripting.
- **Planned:** saved-context pins; a process view (a ledger of what agents left running was
  reverted: omp ends a sleeping conversation's jobs); telemetry of every model call, tool call,
  process and file access.

## Architecture

- **Browser UI** (`src/`, `styles/`): the window grid and widgets.
- **Daemon** (`daemon/`, Bun, `bun start`): the only process touching the machine; serves
  `127.0.0.1:4777` and `[::1]:4777` as `http://cockpit.localhost:4777/`. Prefer Bun's APIs where
  they make code smaller.
  - Runs each session as `omp --mode rpc-ui` and owns it, with `--config daemon/omp-overlay.yml`
    (then the project's connector overlay), `--append-system-prompt` (`APPEND_SYSTEM_PROMPT`; it
    replaces any APPEND_SYSTEM.md) and `PI_BROWSER_*` (`daemon/browser.js`); every omp also gets
    the daemon's RPC host tools (`HostTools`: `schedule`, `report_problem`, `connectors`,
    `telegram`, `plan`) and `-e daemon/research`. omp is `--omp`, else on PATH, else
    `~/.local/bin/omp`.
  - Also runs Terminal windows' shells (Bun's PTY) and, in an Agent window, Antigravity (`agy acp`).
  - Shows only agents it launched, never sessions started elsewhere.
- **Wire** (`daemon/wire.js`; browser side `src/daemon/client.js`, the only connection widgets use):
  a JSON API and one SSE stream per page with every session's events in order (omp frames both
  ways, ACP messages, stderr, `garbled` stdout, status), less what no window needs any more
  (`src/omp/event-log.js`). Pages replay it on load, so every window shows the same history.
  - An event of 64 KiB+ goes as a `large` stub read over HTTP; its session's later events wait.
  - The daemon does omp's housekeeping once for all windows; windows send only what their user asks.
  - Terminal output and subagent news go only to pages that asked, outside the replay log.
- **Windows own only their settings** (`leaf.params`, saved with the layout).
- **Conversations are named by their journal; asleep or awake is the daemon's business.** The user
  never starts or stops one; windows only show them, and closing one ends nothing.
  - Sleep (`daemon/sleep.js`): after 30 idle, unused minutes. The next message, or focusing the
    box, wakes it (`omp --resume`, queued until ready).
  - Idle compaction (`daemon/idle-compaction.js`), as Claude Code does: a 200K+ token conversation
    whose last request wrote a one-hour cache is compacted 54 minutes after it, while the summary
    still reads from cache (omp's own runs only in its TUI). A Settings switch turns it off.
  - After a daemon restart nothing is awake, but agents a `bun run restart` cut short.
  - A rewind moves omp onto a new journal; windows follow `sessionFile`, the old one is archived.
  - Unread (`daemon/unread.js`) and pins (`daemon/pins.js`) are the daemon's, by omp conversation
    id, so every page agrees and marks outlive sessions. Opening a conversation reads nothing;
    coming into its window does, after its unread line is drawn.
- **User data lives with the daemon** in `~/.cockpit` (the state directory), never in the layout;
  closing a window never deletes it.
- **Workspaces** (`daemon/workspace.js`): named, ordered layouts, as macOS desktops. A browser
  window shows one (`src/workspace/shown.js`, `?workspace=<id>`); pages showing the same one take
  each other's saves once they have nothing to save (a save from an older layout is refused). The
  last workspace is never deleted. A signed-out page keeps its layout in memory only, and says so.
- **Telemetry provenance:** every fact carries its source, `harness` (omp said so), `proxy` (seen
  on the wire) or `os` (kernel, filesystem), shown in the UI. The gap between what an agent claims
  and what the OS saw is the product: never merge them silently.
- **Single user, local first:** no auth beyond the guard; Phone access is opt-in (Invariants).

## Current state

What runs today and what its code cannot tell; module comments hold the rest.

- **Shell:** dark only. Top bar: workspaces as tabs; Search (⌘K, Spotlight); update and risk
  notices when present; Stats, Connectors, Settings (dialogs; Settings holds text size, also
  ⌘+/⌘−/⌘0); "+ Window". A hidden window (behind a tab, in another workspace) ends nothing but
  does no work (`ctx.shown`); an agent window builds its conversation once first shown. A tab on
  old UI code offers a reload.
- **Agent window** (`omp` widget, `src/omp/`, `daemon/hub.js`, `daemon/omp-session.js`):
  - Nothing remote is fetched for a reply, form or chart, so a URL cannot carry out what an agent
    read: images and chart data come only from this machine via `/api/file`, chart data only from
    an agent's own replies, and charts and diagrams cannot write links, cursors or paint URLs
    (`src/omp/chart-spec.js`).
  - A journal is held by at most one omp: waking a held one gets that session.
  - `/fork`, `/btw`, `/new`, `/archive`, `/research`, `/improve` are Cockpit's and never reach omp
    (omp's `/btw` and `/new` exist only in its TUI).
  - The daemon keeps by conversation id `/btw` answers, comments and questions on reply text,
    recaps (all follow a rewind) and decision reviews; pasted files in `attachments/`. Drafts stay
    in the browser.
  - New conversations take the model and effort last picked (omp's defaults untouched); resumed
    and forked ones keep theirs. The fork registry (`daemon/forks.js`), not the journals, says
    what a fork came from.
  - Antigravity: no omp commands (rewind, fork, `/btw`, `!`, `/research`, the queue), one message
    at a time, left out of backups.
  - `/research` prompts the `cockpit-research` skill (`daemon/research/`, with its
    `research-gatherer` subagent and guard). Gatherers' requests are bounded
    (`omp-overlay.yml`); their number and the lead's turns only the skill bounds.
- **Settings:** the daemon's switches (`daemon/settings.js`, shared by every browser; Risk notices
  off by default, as only Cockpit's developer can act on one) and per-browser preferences. omp
  fixes its prompt, env and tools at start, so a switch reaches a running conversation by sleeping
  it once idle (`launchWith`). Accounts puts each provider on Balance or Fallback.
- **Backup & Restore** (loopback only). Import only trusted archives (agent config can run code):
  a restore writes a conversation's folder only with what omp writes there, refuses a journal in
  a directory a backup fills, keeps the execute bit only for Agent setup, and leaves imported
  schedules paused.
- **Model-call features** are one-shot `omp -p` runs that wake no session: on `smol` (thinking
  off, no tools, bounded input) recaps, suggested replies, decision reviews, fork titles, Suggest
  settings and daily improvement hints; on `smol` with web search, unpriced models' prices; on
  the default model with read-only tools, Spotlight's Ask. omp itself spends calls on titles
  (`/rename`), side questions (`/btw`, Ask, Shell command progress) and research gatherers.
- **Setup:** only omp and a signed-in provider block; until then an empty screen offers Setup.
- **Sessions:** Archive moves a journal to `~/.cockpit/archive/sessions/`; there is no delete.
- **Scheduled prompts** (`daemon/schedule.js`, Timeline, Scheduled runs): an agent's `schedule`
  tool prompts its own conversation later, once or repeating, shown by its goal (`title`). A run is
  quiet unless its user asked (`notify`): same conversation, nothing marked unread, folded, its
  answer kept for Scheduled runs; the prompt's opening says which.
- **Plans** (the *Plans* switch): a fork starts without its source's plan.
- **Hover** opens only the top bar's "+ Window" palette (`src/ui/hover-menu.js`), a recap card and
  a name cut short; no `title` tooltips. Symbol-only controls carry an `aria-label`.
- **Pull requests:** review beside the agent working on it and send the review, or Cursor
  Bugbot's, to it; GitHub only through the user's own `gh`.
- **Phone access:** Sessions and Agent on the owner's phone over Tailscale, behind the gate and
  lock (Invariants), at the Mac's MagicDNS name (no passkey for an IP); it can start
  conversations. Notifications use Web Push (only Google's service wakes a Chrome app), encrypted
  for the phone (Google sees when, never what), sent only after five minutes without input on the
  Mac (the owner's choice).
- **Stats:** spend is estimated (omp's cost, else looked-up prices).
- **Connectors:** which MCP servers, skills and omp settings Cockpit's agents load, per project (a
  git repository with its worktrees). omp's config files and the user's repositories are never
  written; a running agent keeps what it started with. A server or skill that appears later is on
  only in the project that added it; one added outside an agent is on everywhere, as in omp.
- **Telegram:** agents reached through a bot, the user's own account (read only if chosen), or
  both. A chat links to a conversation only by a one-time code from its agent's `telegram` tool,
  sent as `/link CODE`; only the user's own message (account) or their approval in setup (bot)
  links, so no agent binds itself to a chat. Only the sender prompts, unless the user opens the
  chat to all; a forward speaks as its author. Never backed up.
- Stats, Connectors, Settings, Phone and Telegram setup are dialogs by the owner's choice.

## How we decide

- **Simple beats clever**, except where the workbench needs it: structured panes and the rich,
  modular workbench are not simplified away.
- **Clean and minimal, never hacky:** the least code that does the job properly; delete what
  nothing uses. No workaround that hides a problem: if the clean fix is out of reach, stop and
  tell the owner.
- **Risks:** weigh each, decide, and tell the owner in one line. Fix now only if it bites at this
  stage *and* costs little next to the damage; drop small risks whose cover is complex. One that
  bites later (going public, a second user, remote access, a new platform) goes in `RISKS.md`
  under its threshold.
- **Read the deferred risks a change approaches** in `RISKS.md` (omp's by the part you change),
  and run `bun run risks` before changing how the daemon talks to omp, `gh`, agy or Tailscale, or
  what it keeps on disk. A crossed threshold goes to the owner, with a fix proposed, before other
  work. Delete a risk once fixed.

## Invariants (current stage)

- **Loopback guard** (`daemon/guard.js`): bind `127.0.0.1` and `::1` (browsers try `::1` first);
  check every `Host` against loopback names with the port (`127.0.0.1`, `localhost`,
  `cockpit.localhost`: DNS rebinding); require the token cookie on every API request; refuse a
  foreign `Origin` or cross-site `Sec-Fetch-Site`. The token is random, owner-only in
  `~/.cockpit/token`, reaching the browser once via the printed URL (then an HttpOnly,
  SameSite=Strict cookie). Without this, any web page can run commands on the machine.
  `tests/daemon.test.js` guards each check.
- **CSP** (`pagePolicy`, `daemon/server.js`): script only from the daemon, nothing fetched
  elsewhere but fonts, so a renderer's slip cannot send what a page reads.
- **Phone gate** (`daemon/remote.js`): with Phone access on, the daemon also binds the Mac's
  Tailscale IPv4 (never `0.0.0.0`) and first asks `tailscale whois` who connects: only an
  untagged device signed in as the Mac's owner is answered; a failed or slow lookup refuses. Then
  the same guard with tailnet names and `https://` origins, the token cookie still required
  (`Secure`). The tailnet's other users can reach the port: the gate keeps them out.
- **Phone lock** (`daemon/phone-lock.js`): every API request but the passkey's own needs the
  unlock a passkey on the phone gave its page (a cookie, never honoured on a navigation), face or
  fingerprint asked; every write needs the passkey's answer for that request, unless Settings'
  `phoneUnlockMinutes` have not passed. A passkey is made only with the one-time ticket in the
  sign-in QR code. Without it, a stolen phone drives the Mac.
- **Phone routes:** the phone listener serves only the phone page and `PHONE_ROUTES` (images only
  via `/api/file`). The sign-in QR, sending the CA certificate, forgetting passkeys (which also
  unlinks Telegram chats), Settings, Telegram setup, files, terminals and backups are the Mac's
  alone.
- Every agent the workbench shows was launched by the daemon.
- An event or message kind the adapter does not know is shown as an unrecognised entry, never
  dropped: telemetry that silently loses events lies.

## Constraints

- Bun 1.4.4+ (omp's minimum) runs the daemon, tests and scripts; the UI is plain ES modules with
  no build step. Dev tooling: TypeScript (type checking only) and `@types/bun`.
- **Dependencies:** runtime ones only to avoid rebuilding a mature subsystem, each listed here;
  anything else (dependency, dev tool, bundler) is the owner's decision. Pinned exactly; `bun
  install` takes none under a week old (`bunfig.toml`); `install.sh` installs only `bun.lock`.
  Allowed: `age-encryption` (backups); `temml` (TeX to MathML); `mermaid`, `vega`, `vega-lite`
  (diagrams and charts, loaded when a reply first holds one); `@xterm/xterm` (terminals; the PTY
  is Bun's); `@mtcute/bun` (the user's own Telegram account, imported only once connected; a bot
  needs nothing). Browser ones are served under `/vendor/` (`VENDOR_FILES`, `daemon/ui-files.js`;
  the import map in `index.html`).
- **omp is not a dependency:** the user installs it (https://omp.sh). Cockpit needs 19.4.9+
  (`OMP_MIN`, `daemon/setup.js`); the version the fake omp was recorded from is in `RISKS.md`.
  Neither are `gh` (run signed in as the user) nor `agy`; tests drive `tests/fixtures/fake-*.js`.
- **Types:** JSDoc, `tsc` strict. No `.ts`, no `@ts-ignore`/`@ts-expect-error`; `any` only for
  untrusted input. A type lives in the module owning the value, shared via `/** @import … */`.
- `src/layout/` stays pure (no DOM, no globals but `crypto`): it is unit-tested.
- **Widgets:** one module in `src/widgets/`, registered in `src/widgets/registry.js` (contract
  there). A window owns only its settings: closing it ends nothing but a terminal's shell
  (`closed`, run only when its user closes it).
- **UI:** dark only; colours and text sizes from `styles/tokens.css`; shared controls only
  (`styles/controls.css`: `.btn`, `.field`, `.switch`, `.chip`, `.dialog`; `src/ui/dom.js`
  `button`, `iconButton`, `switchRow`; `src/ui/icons.js`) and one menu, `src/ui/context-menu.js`.
- **Comments:** each module opens with a one- or two-sentence `/** … */`; its first sentence says
  what the module is for (the opening clause is quoted in the map below). Other comments only for
  a why the code cannot say (security, protocol quirks, browser bugs); never restate the code.

## Working here

- Agents may share this checkout: work in a worktree (`git worktree add ../cockpit-<topic> -b
  <branch> main`); never switch branches or stash in the shared tree.
- Run: `bun install`, `bun start`, open the printed `http://cockpit.localhost:4777/?token=…` once
  (cookies are per address). Options are in `daemon/main.js` (each flag also a `COCKPIT_*`
  variable). Tests drive `tests/fixtures/fake-*.js`, never the real omp, `gh`, agy or Tailscale.
- **Agents may restart the daemon** with `bun run restart` when a change needs it (daemon code, the
  prompt or env agents get): it restarts as it was started (log: `~/.cockpit/daemon.log`) and wakes
  the agents that were working, you too (`daemon/restart.js`). Only for changes on `main` pulled
  into `~/cockpit` (a worktree needs its own preview daemon); tell the user, as it ends terminal
  shells and cuts other agents' turns short.
- **Before committing** (CI runs these on every push to `main` and PR): `bun run typecheck`, `bun
  run test`, `bun run claude-md:check`.
- Before merging a larger change to this file, commit it and run `bun run context-eval
  origin/main` (paid); a section no question depends on needs one added to its `QUESTIONS`.
- **Tests are few on purpose:** only for what is dangerous or costly to break unnoticed (security
  checks, data on disk) or tricky pure logic; never to pin a design detail or restate the code. A
  test blocking a deliberate change is wrong: update or delete it. Check UI by running it and
  looking.
- When omp changes its protocol, re-record frames from the real omp (never commit them: they hold
  local tool and MCP names) and update the fake.

## Commits & PRs

Commit messages and PR titles are Conventional Commits (`.githooks/commit-msg` enforces):
`<type>(<scope>): <description>`, optional body (why, what changes) and footer (`Closes #123`,
`BREAKING CHANGE:`). Types: `feat` (adds, adjusts or removes a feature), `fix` (a bug in an earlier
feature), `refactor`, `perf`, `style`, `test`, `docs`, `build`, `ops`, `chore`. Imperative,
lowercase, no period; scope an area, never an issue id; `!` before the colon if breaking. Merges
and reverts keep git's message.

## Keeping this file current

The block below is generated by `scripts/update-claude-md.js` (pre-commit and Claude Code edit
hooks); never edit it by hand. Above holds only what code cannot tell, updated in the same commit
as the change that alters it; module detail belongs in its leading comment. Every line here is paid
for in every session.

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
- `src/interaction/sash-controller.js` — Sash (divider) resizing with magnetic detents
- `src/layout/compute-layout.js` — Turns a split tree into absolute pixel rects for leaves and sashes.
- `src/layout/drop-zone.js` — Drop-zone hit testing: the nearest edge in normalized space
- `src/layout/grid-model.js` — Split-tree layout model (same shape as VS Code's GridView).
- `src/layout/neighbors.js` — Geometric neighbour lookup for keyboard moves
- `src/layout/snap.js` — Magnetic sash behaviour: detents pull the sash onto aligned positions, then minimum sizes clamp the result.
- `src/main.js` — Bootstrap: starts the app and shows a visible error if it cannot.
- `src/omp/activity.js` — What an agent's events mean for its user
- `src/omp/annotation-marks.js` — Highlights on the parts of agent replies the user commented on or asked about
- `src/omp/chart-spec.js` — What of a chart's compiled Vega spec may reach the page
- `src/omp/code-copy.js` — A fenced code block as rendered Markdown shows it, with a Copy button in its top-right corner that copies the code itself
- `src/omp/cold.js` — When an agent window dims: its conversation has been quiet past the point at which idle compaction
- `src/omp/commands.js` — The slash commands an agent window offers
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
- `src/omp/follow.js` — How an agent window's transcript scrolls
- `src/omp/foot-lines.js` — The lines of chips at the foot of an agent window
- `src/omp/fork-family.js` — Reads the daemon's fork registry (daemon/forks.js: each fork's omp id → the conversation it was forked from, and its title) for one conversation
- `src/omp/form-view.js` — An omp `form` request drawn whole (the `ask` tool's question, read by html-form.js)
- `src/omp/html-form.js` — The HTML `<form>` an omp `form` request carries
- `src/omp/info-bar.js` — The row of quiet chips under an agent window's head
- `src/omp/items-view.js` — DOM for one transcript item of the agent pane
- `src/omp/markdown-dom.js` — Renders the safe markdown tree from `markdown.js` as DOM nodes
- `src/omp/markdown.js` — Safe markdown subset for agent text: parses into a small block/inline tree, never HTML.
- `src/omp/menu.js` — A list menu for an agent window's controls
- `src/omp/message.js` — Builds what the agent pane sends from what the user wrote
- `src/omp/pr-suggest.js` — Pull request suggestions in the agent pane's message box
- `src/omp/prompt-history.js` — Up and Down in the agent pane's message box step through what was sent in its conversation, as omp's own editor and a shell do
- `src/omp/recent-dirs.js` — The directories an agent window's setup screen offers to start in
- `src/omp/response-nav.js` — The arithmetic of an agent pane's previous/next response buttons
- `src/omp/rewind.js` — Rewinding an omp conversation to one of the user's prompts, as omp's `/branch` does
- `src/omp/running-chips.js` — The Running line at the foot of an agent window and of a subagent window
- `src/omp/running-work.js` — What an agent has running now, for the agent window's Running line and the Sessions list
- `src/omp/scheduled-runs.js` — Scheduled runs as a conversation holds them
- `src/omp/screens.js` — What an agent window shows without a conversation
- `src/omp/selection-popup.js` — Actions on highlighted transcript text: select part of a reply and Comment and Ask buttons appear at the end of the selection
- `src/omp/selection-watch.js` — One `selectionchange` listener for every agent window
- `src/omp/shell-progress.js` — How far along a running shell command is, as its agent guesses
- `src/omp/side-questions.js` — Side questions about selected text, through omp's `btw`
- `src/omp/spend.js` — Spend as if every model were billed by the token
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
- `src/omp/visuals.js` — Diagrams and charts in agent replies: a closed ```mermaid fence is drawn by Mermaid, a closed ```vega-lite fence by Vega, each loaded on first need and drawn once near view, kept as SVG
- `src/omp/welcome.js` — What a new conversation's empty transcript shows, as omp's own TUI does in a new session
- `src/passkey.js` — What the phone's passkey signs, shared by the daemon that checks it and the phone's page that asks it
- `src/phone-lock.js` — The phone page's lock (the daemon's side: daemon/phone-lock.js)
- `src/phone.js` — The phone page (`/phone`, phone.html): the Sessions list, then one conversation full screen, then Back, for a phone reaching the daemon over its owner's tailnet
- `src/render/drop-indicator.js` — Landing preview for drag & drop, plus the sash snap guide.
- `src/render/grid-renderer.js` — Imperative, diffed DOM writer for the grid
- `src/render/tab-strip.js` — Tab strips of stacked windows: the window a stack shows carries, in place of its title, a tab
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
- `src/stats/spend-chart.js` — Daily estimated model spend, stacked by model or by feature.
- `src/timeline/scheduled-window.js` — The Scheduled prompt window (widgets/scheduled.js) and the Scheduled runs window
- `src/timeline/time.js` — Moments said briefly, for the timeline window and the agent window's Scheduled line, kept free of the DOM so they can be tested
- `src/ui/accounts.js` — Accounts: each provider's accounts, balanced or in fallback order, in a window opened from Settings
- `src/ui/autosize.js` — Grows a textarea to fit its text, up to a maximum height, after which it scrolls.
- `src/ui/click-focus.js` — Click-to-focus, as in a terminal: a plain click on a window's own surface puts the caret at the end of its main text box
- `src/ui/connectors.js` — Connectors: which MCP servers, skills and omp settings the agents of each project load, in a window floating over the workbench, opened from the top bar.
- `src/ui/context-menu.js` — A small menu of actions on one thing, as a right-click, the ContextMenu key or Shift+F10 opens it
- `src/ui/dialog.js` — A modal dialog in the shared `.dialog` frame
- `src/ui/directory-form.js` — The form a window starts something in a directory from
- `src/ui/dom.js` — Element construction helpers: elements, SVG elements, buttons that never submit a form, switch rows, text that keeps a selection, and file-drag checks.
- `src/ui/format.js` — Text formatters shared across the UI: error messages, home-relative paths, JSON dumps and counts, with no DOM.
- `src/ui/frame.js` — One animation frame for every window that draws
- `src/ui/full-name.js` — A window's whole name while the pointer rests on it, where its tab or its head's title cuts it short.
- `src/ui/hover-menu.js` — Top bar menus that open while the pointer rests on their button
- `src/ui/icons.js` — The small line icons buttons show in place of words
- `src/ui/image-viewer.js` — An image viewer over the workbench: a click on an image, diagram or chart shows it as large as the window allows, in the shared dialog frame.
- `src/ui/indent.js` — Tab and Shift+Tab indent and outdent text in a textarea, as in a code editor, and Backspace in a line's leading spaces takes a whole indent back
- `src/ui/login.js` — Signing omp in to a model provider, or another account, without a conversation
- `src/ui/orbit.js` — A light going round an element's outline while something it stands for is at work
- `src/ui/palette.js` — The "+ Window" palette: drag a kind of window onto the grid, or click it
- `src/ui/phone-setup.js` — Phone setup: a popup over the workbench that takes a phone in while Phone access is on, in two steps.
- `src/ui/prefs.js` — Per-browser preferences in localStorage; storage may be missing or refuse
- `src/ui/recap-card.js` — A conversation's recap (daemon/recaps.js) drawn into a card
- `src/ui/risk-notice.js` — The top bar's risk notice: while a threshold in RISKS.md the daemon measures is crossed, a button names it and opens RISKS.md there
- `src/ui/settings.js` — App-wide settings, in the Settings dialog the top bar's gear opens
- `src/ui/spotlight.js` — Spotlight: a floating search over every conversation, as macOS's, opened with ⌘K
- `src/ui/stats.js` — Stats: how hooked the user is on their agents, in a window floating over the workbench, opened from the top bar.
- `src/ui/telegram-setup.js` — Telegram setup: a popup over the workbench that connects Cockpit to Telegram, through a bot, its user's own account, or both
- `src/ui/update-notice.js` — The top bar's update notice: Update while Cockpit's checkout is behind the newest `main` on GitHub
- `src/ui/window-link.js` — A control that shows something in a window of its own, as the chips at the foot of an agent window do
- `src/ui/word-snap.js` — Grows a selection out to whole words once it spans more than one, as Google Docs does.
- `src/ui/workspace-switcher.js` — The workspace tabs in the top bar: one per workspace, the one this window shows selected
- `src/ui/zoom.js` — Text size for the whole app, kept per browser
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
- `src/workspace/shown.js` — The workspace this browser window shows: picked as the page opens
- `daemon/accounts.js` — Accounts: each provider's accounts, balanced or in fallback order, for the Accounts window
- `daemon/adhd.js` — "I have ADHD" mode: appends the i-have-adhd rules
- `daemon/agy-session.js` — One Antigravity CLI process (`agy acp`, Google's agent) holding one conversation
- `daemon/annotations.js` — Annotations: the comments and questions the user left on parts of an agent's replies, kept highlighted in every agent window showing the conversation.
- `daemon/asides.js` — Side questions asked with `/btw`, kept: omp keeps a side question's answer only while its session runs
- `daemon/ask-guard.js` — The guard on Spotlight's Ask (ask.js): an omp extension loaded
- `daemon/ask.js` — Asking an agent where something was said
- `daemon/attachments.js` — Files attached to omp prompts: stored where omp can read them, one folder per day
- `daemon/backup-archive.js` — Portable backups: a gzip tarball encrypted by age, with its checksums and original roots inside.
- `daemon/backup-files.js` — The files a backup can carry, in either direction, each named relative to one of four known roots, never a path chosen by the sender.
- `daemon/backup-paths.js` — Moving a backup to another home or checkout
- `daemon/backup-restore.js` — Restores a verified backup snapshot: plans against current contents, then installs only the approved changes with a private rollback.
- `daemon/backup.js` — The loopback Backup window's transfers.
- `daemon/browser.js` — Which browser agents drive (settings.js `browser`, picked in Setup or Settings)
- `daemon/bugbot.js` — Watching for the Bugbot reviews asked for from the pull request window
- `daemon/clock.js` — The daemon's clock for event and unread-mark stamps
- `daemon/connector-usage.js` — What omp's journals say of MCP servers and skills, for the Connectors window
- `daemon/connectors.js` — Connectors: which MCP servers, skills and omp settings the agents Cockpit launches load, chosen per project
- `daemon/conversation.js` — A conversation read from its journal, for a window to show while no omp process holds it
- `daemon/decisions.js` — Decision reviews: once enabled in Settings, a small model reads every turn an agent hands back and lists the decisions it took without its user.
- `daemon/deliver.js` — Sends a message to a conversation from outside its agent window
- `daemon/files.js` — The file window's text files (read and saved, capped) and folder listings for path suggestions.
- `daemon/fork-title.js` — A fork's own title: omp copies the source conversation's title
- `daemon/forks.js` — Forks: conversations the workbench started from a copy of another
- `daemon/frame-decoder.js` — Decodes omp's stdout: newline-delimited JSON frames, with protocol-v2 `rpc_chunk` sequences reassembled into the one frame they carry.
- `daemon/github.js` — GitHub, through the user's own `gh` CLI, signed in as they are
- `daemon/guard.js` — Request guard: decides which requests may reach the daemon, on each of its listeners.
- `daemon/history.js` — Past conversations, read from their journals
- `daemon/hub.js` — The daemon's omp sessions and the single ordered event log the browser replays.
- `daemon/idle-compaction.js` — Idle compaction, as Claude Code does it: a long conversation left idle is compacted shortly before its one-hour prompt cache expires
- `daemon/improvement-seed.js` — The improvements Cockpit ships to every user
- `daemon/improvements.js` — Improvement hints: suggestions fitted to how each user works
- `daemon/main.js` — Daemon entry point (`bun start`): serves the workbench on loopback
- `daemon/memory/project-memory.js` — Memory: what agents learn about each project, for the next agent there
- `daemon/model-helper.js` — Runs Cockpit's one-shot omp helpers without a journal, collecting model usage but never keeping their prompts or replies.
- `daemon/model-rates.js` — Token prices for the models omp records at no cost
- `daemon/omp-catalog.js` — What omp would load in a directory, for the Connectors window
- `daemon/omp-paths.js` — Paths as omp's file tools take them, for the guards that judge an agent's calls before omp makes them
- `daemon/omp-session.js` — One omp process in RPC mode: launch, protocol setup, command/response correlation and lifecycle, with everything it does reported as session events.
- `daemon/origins.js` — Which workspace each conversation was started in
- `daemon/phone-lock.js` — The phone's lock: with Phone access on, the phone listener answers only a page a passkey on the owner's phone unlocked, user verification required every time
- `daemon/phone-tls.js` — The phone's HTTPS (remote.js): a certificate for the Mac's tailnet address and MagicDNS name, signed by a CA of this Mac's own that the phone installs once.
- `daemon/pins.js` — Which omp conversations the user pinned to the top of the Sessions list, kept in one small file in the state directory.
- `daemon/plans.js` — Plans: for a large task, an agent keeps a plan
- `daemon/problems.js` — Problems agents report through the `report_problem` host tool
- `daemon/projects.js` — The project a directory belongs to, so the worktrees of one repository share their settings
- `daemon/push.js` — Phone notifications: once the phone app (phone.html) turns them on, the daemon tells the owner's phone when an agent is done or asks something, while the owner is away from the Mac.
- `daemon/qr.js` — QR codes, drawn as SVG: the sign-in code Phone access shows
- `daemon/recaps.js` — Recaps: what a conversation is for, in three sentences
- `daemon/refused.js` — An error a request is refused with, carrying the HTTP status it answers with.
- `daemon/remote.js` — Phone access (settings.js `remote`): while on, the daemon also serves the owner's own devices on their tailnet through a second HTTPS listener bound to the Mac's Tailscale IPv4, with the phone routes only, behind a whois gate
- `daemon/reply-suggestion.js` — A suggested reply: once an agent hands its turn back, its window offers the message the user is likely to send next, which Tab takes.
- `daemon/research/gatherer-guard.js` — The guard on deep research's subagents: an omp extension
- `daemon/research/skills/cockpit-research/quote-check.js` — The quote check of a deep research run (`/research`)
- `daemon/restart.js` — Restarting the daemon from the inside (`bun run restart`)
- `daemon/risks.js` — The thresholds in RISKS.md a machine can measure
- `daemon/schedule.js` — Scheduled prompts: an agent sends its own conversation a prompt later, at a set time or after a while, through the `schedule` tool the daemon gives every omp it launches.
- `daemon/scratchpad.js` — Scratchpads: plain Markdown files the daemon keeps, one per pad, with pasted screenshots and files stored beside them.
- `daemon/search.js` — Ranked search over conversations: a question in plain words finds the conversations that talk about it
- `daemon/server.js` — HTTP face of the daemon: the workbench's static files, the JSON API and the event stream, on loopback and on the tailnet listener Phone access opens
- `daemon/settings.js` — The daemon's settings, shared by every page
- `daemon/setup.js` — Setup (the Setup window, src/widgets/setup.js)
- `daemon/sleep.js` — When the daemon puts a session to sleep: ends its omp process, as nobody needs it running.
- `daemon/state-file.js` — A value the daemon keeps in one small JSON file in the state directory
- `daemon/stats-journals.js` — What omp's journals say the agents did, for Stats
- `daemon/stats.js` — Stats: how hard the user leans on their agents, for the top bar's Stats window
- `daemon/subagents.js` — What an agent's subagents are doing, for the Subagent window
- `daemon/telegram-bot.js` — A Telegram bot, through the Bot API with its token alone
- `daemon/telegram-user.js` — The user's own Telegram account through MTProto
- `daemon/telegram.js` — Telegram: Cockpit connected to Telegram through a bot, the user's own account, or both
- `daemon/terminals.js` — Terminals: shells the daemon runs in pseudo-terminals for the Terminal window
- `daemon/token.js` — The daemon's access token: random, created once, kept owner-only in the state directory so a browser stays signed in across daemon restarts.
- `daemon/ui-files.js` — The files that make up the browser UI: which ones the daemon serves, and a version that changes whenever any of them does
- `daemon/unread.js` — Which omp conversations have news their user has not read, kept in a state file so a mark outlives windows, restarts and the session.
- `daemon/updates.js` — Updates to Cockpit itself: whether its own checkout is behind the newest `main` on GitHub, and taking that update from the workbench
- `daemon/vaults.js` — Obsidian vaults, for the wiki links (`[[note]]`) in agents' replies and Markdown files
- `daemon/version.js` — Cockpit's release number, derived from the checkout
- `daemon/wire.js` — Wire contract between the daemon and the browser
- `daemon/workspace.js` — Workspaces: named layouts, each a tree of windows, which a browser window shows one at a time and switches between, kept by the daemon so a layout outlives a browser profile and an address change.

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

`tests/accounts.test.js`, `tests/agy-session.test.js`, `tests/agy-transcript.test.js`, `tests/annotation-marks.test.js`, `tests/ask-guard.test.js`, `tests/backup-files.test.js`, `tests/backup.test.js`, `tests/chart-spec.test.js`, `tests/compute-layout.test.js`, `tests/connectors.test.js`, `tests/daemon.test.js`, `tests/drop-zone.test.js`, `tests/frame-decoder.test.js`, `tests/gatherer-guard.test.js`, `tests/grid-model.test.js`, `tests/history.test.js`, `tests/improvements.test.js`, `tests/markdown.test.js`, `tests/neighbors.test.js`, `tests/omp-transcript.test.js`, `tests/phone-lock.test.js`, `tests/phone-tls.test.js`, `tests/plans.test.js`, `tests/push.test.js`, `tests/qr.test.js`, `tests/quote-check.test.js`, `tests/recaps.test.js`, `tests/remote.test.js`, `tests/scheduled-runs.test.js`, `tests/settings.test.js`, `tests/snap.test.js`, `tests/stats.test.js`, `tests/subagents.test.js`, `tests/telegram.test.js`, `tests/tool-files.test.js`, `tests/unread-line.test.js`, `tests/updates.test.js`, `tests/vaults.test.js`, `tests/version.test.js`, `tests/visibility.test.js`, `tests/workspaces.test.js`

<!-- END GENERATED -->
