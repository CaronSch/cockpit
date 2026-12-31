# Cockpit

A browser workbench for coding agents: a local Bun daemon runs omp (or, with less, Google's
Antigravity CLI) and the browser shows them. **Everything is a window** (a widget) the user places,
splits, stacks and closes; no fixed panels; code never assumes the default layout. Aim: parity with
omp in cmux, then telemetry.

## Architecture

- `src/`: the UI, plain ES modules, no build step. `daemon/`: the only process touching the
  machine; `bun start` serves `http://cockpit.localhost:4777/`, runs each omp as `omp --mode
  rpc-ui` (`daemon/omp-session.js`) and shows only agents it launched.
- One SSE stream per page carries every session's events in order (`daemon/wire.js`,
  `src/daemon/client.js`: widgets open no other); pages replay it, so all windows agree.
- A window owns only its settings (`leaf.params`); closing it ends nothing but a terminal's shell.
  Conversations are named by their journal; sleep, wake, unread and pins are the daemon's.
- User data lives in `~/.cockpit`, never in the layout; closing a window deletes nothing, and no
  journal is ever deleted (Archive moves it).
- Every telemetry fact carries its source (`harness`, `proxy`, `os`), shown, never merged: the gap
  between what an agent claims and what the OS saw is the product.
- Nothing remote is fetched for a reply, form or chart. A journal is held by at most one omp. omp
  fixes prompt, env and tools at start: a setting reaches a running conversation by sleeping it
  once idle.
- Owner's choices: Stats, Connectors, Accounts, Settings, Add a device, Telegram setup are
  dialogs; no `title` tooltips; phone pushes only after five idle minutes on the Mac.

## Invariants

- **Loopback guard** (`daemon/guard.js`, each check in `tests/daemon.test.js`), else any web page
  runs commands: bind only `127.0.0.1` and `::1`; `Host` a loopback name with the port (DNS
  rebinding); the token cookie on every API request; refuse a foreign `Origin` or cross-site
  `Sec-Fetch-Site`. The token: random, owner-only in `~/.cockpit/token`, given once in the printed
  URL, then an HttpOnly SameSite=Strict cookie.
- **CSP** (`daemon/server.js`): script only from the daemon, nothing fetched but fonts, so a
  renderer's slip cannot send what a page reads.
- **Remote gate** (`daemon/remote.js`; the opt-in is adding a device of a kind; it listens only
  while one is kept or being added): binds the Tailscale IPv4 too, never `0.0.0.0`; `tailscale
  whois` first, answering only an untagged device of the owner (failed or slow refuses), as other
  tailnet users reach the port; then the same guard with tailnet names, `https://` origins, a
  `Secure` cookie.
- **Device lock** (`daemon/device-lock.js`), else a stolen device drives this computer: every API
  request but the passkey's needs the page's passkey unlock (never honoured on a navigation), ended
  by removing that device; every write a passkey answer unless within its kind's
  `phoneUnlockMinutes`/`computerUnlockMinutes`; a passkey only with a one-time ticket issued on
  this computer for one tailnet device and kind, used from that device's address, and it answers
  only from there (a synced copy opens nothing elsewhere).
- A phone's page reaches only `PHONE_ROUTES` (images via `/api/file`); a computer's, the workbench
  but `LOCAL_ONLY_ROUTES` (remote access, backups, Telegram setup); the workbench page only while
  a computer is kept or being added; tailnet writes to both window settings get 403; a route out
  of reach answers as unknown. Restore only trusted backups: agent config runs code.
- A Telegram chat links only by its agent's one-time `/link` code, sent or allowed by the user. A
  send to an unlinked chat goes only once the user approves that exact message on this computer; it
  links nothing.
- Every agent shown was launched by the daemon. An unknown event kind is shown as unrecognised,
  never dropped: telemetry that loses events lies.

## Constraints

- Bun 1.4.4+. omp 19.4.9+ (`OMP_MIN`), `gh`, `agy` and `uv` are the user's installs; tests drive
  `tests/fixtures/fake-*.js`, never the real tools.
- Runtime dependencies only to spare rebuilding a mature subsystem, each the owner's call, pinned,
  none under a week old (`bunfig.toml`): `age-encryption` (backups), `temml` (math), `mermaid`,
  `vega`, `vega-lite` (diagrams, charts), `@xterm/xterm` (terminals), `@mtcute/bun` (Telegram
  account), Python `gepa` run by `uv` (Optimize). Dev: TypeScript (checking only), `@types/bun`;
  no bundler.
- JSDoc types under `tsc` strict: no `.ts`, `@ts-ignore` or `@ts-expect-error`; `any` only for
  untrusted input; a type lives with its value's owner, shared by `/** @import */`.
- `src/layout/` stays pure (no DOM). A new window is one module in `src/widgets/`, registered in
  `registry.js` (contract there). UI: colours only from `styles/tokens.css` tokens, so every
  scheme there (one light) holds; shared controls (`styles/controls.css`, `src/ui/dom.js`,
  `src/ui/icons.js`, `src/ui/context-menu.js`).
- Each module opens with a one-sentence `/** … */` saying what it is for; other comments only for
  a why the code cannot say.

## How we decide

- Simple beats clever, but the structured panes and modular workbench stay. Least code done
  properly; delete what nothing uses; no workaround hiding a problem: tell the owner instead.
- Risks: decide, tell the owner in one line. Fix now only if it bites now and costs little next to
  the damage; else file it in `RISKS.md` under its threshold. Delete it once fixed.
- Before changing how the daemon talks to omp, `gh`, agy or Tailscale, or what it keeps on disk:
  read that `RISKS.md` section, run `bun run risks`; a crossed threshold goes to the owner first.

## Working here

- Shared checkout: work in a worktree (`git worktree add ../cockpit-<topic> -b <branch> main`),
  never switch branches or stash.
- `bun run restart` restarts the daemon you run under and wakes you: only for changes pulled into
  `~/cockpit`, and tell the user (it ends terminal shells, cuts agents' turns).
- Before committing (CI runs them): `bun run typecheck`, `bun run test`, `bun run claude-md:check`.
- Tests only for what is costly to break unnoticed (security, data on disk) or tricky pure logic;
  one blocking a deliberate change is wrong. Check UI by looking.
- When omp's protocol changes, re-record the fake's frames from the real omp (never committed).
- After a larger change here, commit and run `bun run context-eval origin/main` (paid).

## Commits & PRs

Conventional Commits (`.githooks/commit-msg`): `type(scope)!: description`, imperative, lowercase,
no period; scope never an issue id.

Above: only what code cannot tell, updated with the change. Below: generated.

<!-- BEGIN GENERATED: scripts/update-claude-md.js — do not edit by hand -->

### Modules (`src/` browser, `daemon/` local daemon; each file opens with what it is for)

- `src/` app (Cockpit controller), device-lock, main, passkey, phone
- `src/agy/` transcript
- `src/backup/` contents
- `src/daemon/` client (Browser side of the daemon connection)
- `src/files/` csv, file-refs, file-window
- `src/github/` bugbot, diff, pr-mention, pr-refs, pull-filter, pull-window, review, text
- `src/interaction/` drag-controller, sash-controller
- `src/layout/` compute-layout, drop-zone, grid-model, neighbors, snap
- `src/omp/` activity (What an agent's events mean for its user), annotation-marks, chart-spec, code-copy, cold (When an agent window dims), commands, composer, conversation-follow, decisions, defuse-mentions (Text Cockpit did not write, made safe to hand omp), dialogs-view, drafts, drag-highlight, event-log (What of a session's events a later window still needs), file-mention, file-suggest, follow (How an agent window's transcript scrolls), foot-lines, fork-family, form-view, html-form, info-bar, items-view (DOM for one transcript item of the agent pane, built from text nodes only), latest, markdown-dom, markdown, message (Builds what the agent pane sends from what the user wrote), morph, pr-suggest, prompt-history, recent-dirs, response-nav, rewind, running-chips, running-work, scheduled-runs, screens (What an agent window shows without a conversation), selection-popup, selection-watch, shell-progress, side-questions, spend (Spend as if every model were billed by the token), subagent-follow, subagents, suggestions, table-copy, table-text, telegram-drafts, todos, tool-files (The files an agent's tool calls named, so a path its replies shorten opens in full), transcript (Transcript reducer for one agent session), unread-line, visibility (Which transcript items an agent pane shows), visual-live, visuals, welcome
- `src/render/` drop-indicator, grid-renderer (Imperative, diffed DOM writer for the grid), tab-strip
- `src/scratchpad/` blocks, markdown, store
- `src/sessions/` links (Which agent windows show which conversations), notify, order, phone-notify, running, snippet
- `src/state/` atom (Tiny observable cell)
- `src/stats/` charts, derive, spend-chart
- `src/timeline/` scheduled-window, time
- `src/ui/` account-menu, accounts, autosize, click-focus (Click-to-focus, as in a terminal), connectors, context-menu, device-setup, dialog, directory-form, dom, format, frame (One animation frame for every window that draws), full-name, hover-card, hover-menu, icons, image-viewer, indent, login, long-press, marks-layer, model-picker, orbit (A light going round an element's outline while something it stands for is at work), palette, picker, prefs, recap-card, risk-notice, scheme, settings, spotlight, stats, telegram-setup, tip, update-notice, window-link, word-snap (Grows a selection out to whole words once it spans more than one, as Google Docs does), workspace-switcher, zoom
- `src/widgets/` backup, file, github, omp, plan, registry, runs, scheduled, scratchpad, sessions, setup, shell, subagent, terminal, timeline
- `src/workspace/` model, shown
- `daemon/` account-picks, accounts, adhd ("I have ADHD" mode), agy-session, annotations, asides (Side questions asked with `/btw`), ask-guard, ask, attachments, backup-archive, backup-files, backup-paths, backup-restore, backup, browser, bugbot, clock (The daemon's clock for event and unread-mark stamps), connector-usage, connectors, conversation (A conversation read from its journal), decisions, deliver (Sends a message to a conversation from outside its agent window), device-lock, files, fork-title, forks, frame-decoder, github, guard (Request guard), history (Past conversations, read from their journals), hub (The daemon's omp sessions and the single ordered event log the browser replays), improvement-seed, improvements, main, mirror, model-helper (Runs Cockpit's one-shot omp helpers without a journal), model-rates, omp-catalog, omp-paths (Paths as omp's file tools take them), omp-session (One omp process in RPC mode), origins (Which workspace each conversation was started in), pins, plans, problems, projects (The project a directory belongs to), prompt-optimizer, push, qr, recaps, refused, remote-tls, remote, reply-suggestion, restart, risks, schedule, scratchpad, search, server (HTTP face of the daemon), settings, setup, sleep (When the daemon puts a session to sleep), state-file (A value the daemon keeps in one small JSON file in the state directory), stats-journals, stats, subagents, telegram-bot, telegram-user, telegram, terminals, token, ui-files (The files that make up the browser UI and a version that changes whenever any of them…), unread, updates, vaults (Obsidian vaults, for resolving wiki links), version, wire (Wire contract between the daemon and the browser), workspace
- `daemon/memory/` project-memory
- `daemon/research/` gatherer-guard
- `daemon/research/skills/cockpit-research/` quote-check

Widgets (type, title): `omp` Agent, `terminal` Terminal, `sessions` Sessions, `timeline` Timeline, `scheduled` Scheduled prompt, `runs` Scheduled runs, `plan` Plan, `subagent` Subagent, `shell` Shell command, `scratchpad` Notes, `github` Pull request, `file` File, `setup` Setup, `backup` Backup & Restore.

<!-- END GENERATED -->
