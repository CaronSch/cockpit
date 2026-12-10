# Cockpit

An open-source, in-browser workbench for agentic development with AI coding
harnesses. v1 drives omp only.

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
  `bun start` runs it; it serves the UI on `127.0.0.1:4777` (`Bun.serve`), opened as
  `http://cockpit.localhost:4777/` and
  launches each omp session as `omp --mode rpc-ui` in the chosen directory
  (`Bun.spawn`), owning those processes, with omp settings of its own over the user's
  (`--config daemon/omp-overlay.yml`: plain titles, no title-card icon or code) and `--append-system-prompt` asking the
  agent for progress updates as it works, in Claude Code's wording, and telling it
  what the window renders, inviting visuals, to schedule a check rather than ask its user to
  come back for it, and to keep a running todo list and plan for a large task (`APPEND_SYSTEM_PROMPT`; it replaces any APPEND_SYSTEM.md the user has),
  and with the `PI_BROWSER_*` variables the Agents’ browser setting picks (`daemon/browser.js`).
  Every omp is also given the daemon's own tools (omp's RPC host tools: `set_host_tools` as it is
  set up, `host_tool_call` answered with `host_tool_result`; `HostTools` in
  `daemon/omp-session.js`, several joined by `allHostTools`): the `schedule` tool (`daemon/schedule.js`) and the
  `plan` tool (`daemon/plans.js`), and what deep research runs on (`-e daemon/research`, an omp extension
  package: the `cockpit-research` skill, the `research-gatherer` subagent and the guard on it; `/research`,
  below). omp is the `omp` on PATH, else `~/.local/bin/omp` (where omp's
  installer puts it without adding it to PATH), unless `--omp` says otherwise. Prefer Bun's own
  APIs where they make the code smaller.
  It also runs the Terminal windows' shells (`daemon/terminals.js`): the user's login shell in a
  pseudo-terminal of Bun's own (`Bun.spawn`'s `terminal`), owned like omp, never by a window.
  The workbench is self-contained: it shows agents it launched and does not attach
  to sessions started in other terminals. Later it also samples process trees,
  proxies model calls and observes the filesystem.
- **Wire** (`daemon/wire.js`): a JSON API for commands and one Server-Sent Events
  stream per page carrying every session's events in order: each omp stdout frame
  (without what omp keeps of its messages for itself and no window reads: `inputTransformations`,
  `requestControls`, `thinkingSignature`, a tool result's `details.trace`), each frame the daemon wrote to omp, stderr lines, undecodable stdout
  (`garbled`) and session status changes, less what no window needs any more
  (`src/omp/event-log.js`: finished streams' deltas, a tool's progress once newer progress or its
  end carries it, ended sessions). The browser replays it on load, so a
  window shows the same history whether it was open all along or not; the `hello` says how many
  events the replay holds, and an agent window draws once they are all in, not event by event.
  An event of 64 KiB or more (a resumed conversation's history, tens of megabytes) goes on the
  stream as a stub (`large`) the page reads whole over HTTP (`GET /api/events/:seq`, gzipped), its
  session's later events waiting for it: written on the open stream, the browser got the end of
  one only with the stream's next writes (its heartbeats), 30 s on.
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
  needs attention, and a mark outlives the session; so are pins (`daemon/pins.js`,
  `~/.cockpit/pins.json`). **User data lives with the daemon**,
  not in the layout: anything that must outlive a window, a browser profile or
  a port change (the scratchpad's notes) is a file in the state directory
  (`~/.cockpit`). Closing a window must never delete it.
- **Layouts live with the daemon too.** A **workspace** is a named layout of windows, as a
  macOS desktop is, kept in order in `~/.cockpit/workspaces.json` (`daemon/workspace.js`; the
  per-window "screens" kept before became one workspace each, once). Each browser window shows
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
  IPv4 (`daemon/remote.js`) serving the same routes over HTTPS (`daemon/phone-tls.js`) to the
  owner's own devices, for a
  phone page of its own (`phone.html`, `src/phone.js`): the Sessions and Agent widgets,
  one at a time, on a stream scoped to the conversations it shows (`?follow=`).

## Current state

What runs today. Each entry says what a capability is for, where it lives, and what its code
cannot tell a reader; its modules' leading comments hold the rest.

- The window grid and workspaces: windows are placed, split, resized and stacked as tabs on a
  split tree (`src/layout/`, `src/render/`, `src/interaction/`, `src/app.js`); a workspace is a
  named layout a browser window switches between (`src/workspace/`, `daemon/workspace.js`).
  Windows stacked behind a tab, and those of a workspace not shown, end nothing: a widget does
  no work while hidden (`ctx.shown`, `shownChanged()`), and an agent window builds its
  conversation only once first shown. A tab running older UI code than the daemon serves
  offers a reload (`daemon/ui-files.js`, `src/ui/update-notice.js`).
- The daemon and the Agent window (the `omp` widget, "Agent" to the user): a conversation with
  omp in a directory, rendered from its event stream (`src/widgets/omp.js`, `src/omp/`; the
  daemon's side in `daemon/hub.js` and `daemon/omp-session.js`).
  - Nothing remote is ever fetched for a reply, a form or a chart, so a URL cannot carry out
    what an agent read: images and chart data come from this machine through `/api/file`
    (raster and data types only, sandboxed), and Vega's loader reads only local files.
  - A conversation's journal is held by at most one omp: waking one a session already holds
    gets that session.
  - Slash commands `/fork`, `/btw`, `/new`, `/archive` and `/research` are the workbench's own
    and never reach omp (`src/omp/message.js`): omp's `/btw` and `/new` exist only in its
    terminal UI.
  - Several things are omp's to keep only while a session runs, so the daemon keeps them,
    each by omp's conversation id and moved with a rewind: `/btw` answers
    (`~/.cockpit/asides/`), comments and questions on reply text (`~/.cockpit/annotations/`),
    recaps (`~/.cockpit/recaps.json`) and decision reviews (`~/.cockpit/decisions/`). Pasted
    and dropped files go to `~/.cockpit/attachments/`; drafts stay in the browser
    (`src/omp/drafts.js`).
  - Forks (`daemon/forks.js`) are sessions of their own on omp's `--fork`; the fork registry,
    not the journals, says what each came from.
  - Deep research (`/research`): an ordinary prompt telling the agent to follow the
    `cockpit-research` skill, which with its `research-gatherer` subagent and the guard on it
    lives in `daemon/research/`. Each gatherer's model requests are bounded
    (`daemon/omp-overlay.yml`); how many gatherers run, and the lead's own turns, only the
    skill bounds.
  - The daemon's switches (`daemon/settings.js`, the same for every browser): idle compaction,
    decision reviews, plans, *I have ADHD* (`daemon/adhd.js`) and which browser agents drive
    (`daemon/browser.js`). omp fixes its system prompt, environment and tools as it starts, so
    a change reaches a running conversation by putting it to sleep once idle (`launchWith`,
    `daemon/hub.js`). The rest of Config is per browser (`src/ui/settings.js`).
  - Unread marks and desktop notifications: `src/omp/activity.js`, `daemon/unread.js`,
    `src/sessions/notify.js`.
- Features that spend model calls, each a one-shot `omp -p` with no session that reads a
  bounded slice and wakes no session: on omp's `smol` role with thinking off and no tools,
  recaps after every turn and on request (`daemon/recaps.js`), suggested replies after a turn
  the window saw end (`daemon/reply-suggestion.js`), decision reviews of every turn while
  switched on (`daemon/decisions.js`) and a fork's title from its first prompt
  (`daemon/fork-title.js`); on the default model with read-only tools, Spotlight's Ask over an
  index of the journals (`daemon/ask.js`). omp itself spends calls on session titles, which the daemon asks
  for with `/rename` (`daemon/omp-session.js`), on `/btw` and Ask side questions, which read
  the conversation's own context, and on deep research's gatherers.
- Setup (the `setup` widget, `daemon/setup.js`): what a machine needs before a first agent,
  and the choices worth making first. Only omp and a signed-in provider hold it up; until
  they check out, an empty screen gets a Setup window (`src/app.js` `offerSetup`).
- Sessions (the `sessions` widget, `src/sessions/`, `daemon/history.js`): every omp
  conversation in one list, live from the daemon. Search is Spotlight's (`src/ui/spotlight.js`,
  ranked by `daemon/search.js`). Archive moves a journal into `~/.cockpit/archive/sessions/`;
  nothing is ever deleted, there is no delete. Pins (`daemon/pins.js`) and the workspace each
  conversation was started in (`daemon/origins.js`) are kept by the daemon.
- Scheduled prompts and the Timeline (the `timeline` and `scheduled` widgets,
  `daemon/schedule.js`, `daemon/deliver.js`, `src/timeline/`): an agent's `schedule` tool sends
  its own conversation a prompt later; the Timeline shows what wants looking at, what is at work
  and what is scheduled. Kept in `~/.cockpit/schedule.json`.
- Plans (the `plan` widget, `daemon/plans.js`): a running plan an agent keeps for a large task,
  with its decisions and why, while the *Plans* switch is on. Kept in `~/.cockpit/plans/`; a
  fork starts without one.
- Subagent windows (the `subagent` widget, `daemon/subagents.js`, `src/omp/subagent-follow.js`):
  a subagent at work, followed read only from its journal. The daemon looks at a watched
  journal every 300 ms instead of watching the folder: Bun's recursive watch drops paths that
  deep, and the journal may not exist yet when the window opens.
- Shell command windows (the `shell` widget, `src/omp/conversation-follow.js`): a shell an agent
  runs, read only, from the conversation's events while awake or its journal while not.
- Nothing pops up on hover but the top bar's menus (`src/ui/hover-menu.js`) and a name cut short
  (`src/ui/full-name.js`): no tooltips, and no other menu opens by pointing. Controls named
  only by a symbol carry an `aria-label`.
- Notes (the `scratchpad` widget, `daemon/scratchpad.js`, `src/scratchpad/`): free-form pads
  with screenshots and files, kept as Markdown files in `~/.cockpit/scratchpads/`.
- Pull request windows (the `github` widget, `src/github/`, `daemon/github.js`,
  `daemon/bugbot.js`): review a pull request beside the agent that works on it and send the
  review, or Cursor Bugbot's, to that conversation (`daemon/deliver.js`). GitHub is reached only
  through the user's own `gh`; Bugbot watches are kept in `~/.cockpit/bugbot.json`.
- File windows (the `file` widget, `src/files/`, `daemon/files.js`, `daemon/vaults.js`): a text
  file to read and edit, opened from a path or an Obsidian wiki link in a reply.
- Terminal windows (the `terminal` widget, `daemon/terminals.js`): the user's login shell in a
  directory, run by the daemon so a reload ends nothing; closing its window ends it.
- Phone access (`daemon/remote.js`, `daemon/phone-tls.js`, `src/ui/phone-setup.js`; the page:
  `phone.html`, `src/phone.js`): the Sessions and Agent widgets on the owner's phone over
  Tailscale, behind the gate in Invariants. The web-app manifest and its icons (`app/`) are
  served as `src/` is, without the token, because Chrome fetches a manifest without cookies.
  The page registers no service worker.
- Stats (`src/ui/stats.js`, `daemon/stats.js`, `daemon/stats-journals.js`): how hooked the
  user is, from Cockpit's own counts (`~/.cockpit/stats.json`) and omp's journals. It is a
  modal dialog rather than a grid widget by the owner's choice.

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
- **Read a deferred risk when your change approaches it.** `RISKS.md` files each one
  under the threshold at which it bites: read the section whose threshold your change
  approaches (a telemetry feature, omp's, `gh`'s or Tailscale's interfaces, what the
  daemon keeps on disk, remote access, a second harness, going public). `bun run risks`
  measures the thresholds a machine can (the omp, `gh` and Tailscale it runs, against
  the versions they were checked with, and the state directory's size); run it before
  changing how the daemon talks to omp, `gh` or Tailscale. A crossed threshold goes to
  the owner, with the fix proposed, before other work. When a risk is fixed, delete
  its entry.

## Invariants (current stage)

- The daemon binds `127.0.0.1`, checks every request's `Host` against an
  explicit list of loopback names (`127.0.0.1`, `localhost`, `cockpit.localhost`
  with its port; DNS rebinding; `*.localhost` is loopback in browsers per RFC 6761), requires the token cookie on every API request, and refuses any
  foreign `Origin` or cross-site `Sec-Fetch-Site`. The token is random, stored
  owner-only in `~/.cockpit/token`, and reaches the browser once through
  the URL the daemon prints (it becomes an HttpOnly, SameSite=Strict cookie).
  Without this, any web page open in the user's browser can reach the daemon and
  run commands on the machine. `tests/daemon.test.js` guards each check.
- While Phone access is on, the daemon also binds the Mac's Tailscale IPv4 (never
  `0.0.0.0`), and before anything else asks `tailscale whois` who each connection
  comes from: only a device signed in as the Mac's owner, and not a tagged one, is
  answered at all (a failed or slow lookup refuses). Behind that gate the same guard
  applies, with the tailnet names (the IPv4 and the MagicDNS name) and `https://` origins in
  place of the loopback ones, and the token cookie still required (`Secure` there). The QR
  code carrying the token, and sending the CA certificate, are loopback only.
  A tailnet's other users can reach the Mac's ports: the gate, not the network, keeps
  them out.
- Every agent the workbench shows was launched by the daemon.
- An omp event or message kind the adapter does not know is shown as an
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
  - `temml` (TeX to MathML, so the browser typesets agents' math itself): its ES
    module is served at `/vendor/temml.mjs` (`VENDOR_FILES` in
    `daemon/ui-files.js`, the import map in `index.html`), loaded with the page.
  - `mermaid`, `vega` and `vega-lite` (diagrams and charts agents write as fenced
    blocks, `src/omp/visuals.js`): their UMD builds are served at `/vendor/…` and
    loaded as classic scripts only when a reply first holds one.
  - `uqr` (QR codes): the daemon draws Phone access's sign-in QR code as an SVG
    (`daemon/remote.js`); the browser never loads it.
  - `@xterm/xterm` and `@xterm/addon-fit` (terminal emulation for the Terminal window, VS Code's
    own, and fitting it to the window): their ES modules and stylesheet are served at
    `/vendor/xterm.mjs`, `/vendor/addon-fit.mjs` and `/vendor/xterm.css` (the import map in
    `index.html`), loaded only when a terminal window first opens. The pseudo-terminal itself
    needs no dependency: Bun has one (`Bun.spawn`'s `terminal`).
- omp is not a dependency: the user installs it on its own (https://omp.sh; `install.sh` runs
  omp's installer) and the daemon runs the `omp` on PATH, else `~/.local/bin/omp`. Cockpit needs
  omp 19.4.0 or later, the one it was checked against (`OMP_MIN` in
  `daemon/setup.js`: Setup flags an older one, the daemon says so at start, and `install.sh` updates
  it). The version the fake omp in `tests/` was
  recorded from is in `RISKS.md`; a newer installed omp means re-recording frames. GitHub's
  CLI `gh` (https://cli.github.com) is not one either: the daemon runs the `gh` on PATH, signed
  in as the user, and the tests drive `tests/fixtures/fake-gh.js` instead.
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
  is for; the module map below is built from it.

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
  `--omp <path>` (or `COCKPIT_OMP`), `--gh <path>` (or `COCKPIT_GH`), `--cwd <dir>` (or `COCKPIT_CWD`: the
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
it **in the same commit**: a shipped capability gets its line in "Current state". What a module
does in detail (its controls, layout, labels, keys) belongs in the module's own leading comment
(the map below quotes its first sentence), not here: this file is in every agent's context, so
each line of it is paid for in every session.

<!-- BEGIN GENERATED: scripts/update-claude-md.js — do not edit by hand -->

### Modules (`src/` browser, `daemon/` local daemon)

- `src/app.js` — Cockpit controller: owns the layout atom and wires rendering, interaction and widgets together.
- `src/daemon/client.js` — Browser side of the daemon connection: one event stream per page, shared by every widget.
- `src/files/csv.js` — CSV and TSV as the file window (widgets/file.js) renders them: a table, drawn as an agent reply's Markdown tables are (omp/markdown-dom.js `renderTable`), so it looks and copies the same.
- `src/files/file-refs.js` — Text files named in text the workbench shows (an agent's reply): which files the file window (widgets/file.js) shows, by extension (Markdown, JSON, plain text and common code), the paths of such files in a run of text or a code span, with the line a `:42` after one names, and the file a shortened path names in full, kept free of the DOM so they can be tested.
- `src/files/file-window.js` — Opening a file window (widgets/file.js) from text that names a text file, or a note through an Obsidian wiki link (both marked by omp/markdown-dom.js): a click opens it in the file window this screen used last, or as a tab of the window clicked in if there is none; a drag places a new one where it is dropped, or shows it in the file window it is dropped on.
- `src/github/bugbot.js` — Cursor Bugbot's reviews, read from GitHub as the daemon's watcher (daemon/bugbot.js) finds them, and told to the agent: which review answers a `bugbot go` comment, and its findings as one message, kept free of I/O so they can be tested.
- `src/github/diff.js` — A pull request's changes as the pull request window shows them: `gh pr diff`'s unified diff parsed into files, their hunks and each line with its numbers in the old and the new file, kept free of the DOM so it can be tested.
- `src/github/pr-mention.js` — `#` pull request mentions typed in the agent pane's message box: the one the caret ends, the pull requests and repositories that match what is typed, and the text that completes it, kept free of the DOM so they can be tested.
- `src/github/pr-refs.js` — Pull requests named in text the workbench shows (an agent's reply, a pull request's description): a link to one on GitHub (`https://github.com/owner/repo/pull/123`, any page of it), or GitHub's own references, `owner/repo#123`, and `#123`, which names a pull request of the repository the text is about.
- `src/github/pull-filter.js` — Narrowing the pull request window's list of a repository's pull requests: each one's status (a draft is its own, not an open one), the statuses and authors it can be narrowed to, and which pull requests a choice of them keeps, kept free of the DOM so they can be tested.
- `src/github/pull-window.js` — Opening a pull request window (widgets/github.js) from another window: the params that name the pull request and the conversation it is reviewed for, and dragging one out of text, where a pull request is linked or referred to as `owner/name#123` or `#123` (marked by omp/markdown-dom.js): dropped on the grid it opens a pull request window there, dropped on a pull request window it shows there.
- `src/github/review.js` — A review written in the pull request window, for its agent: comments and questions on highlighted parts of the pull request, and a note of the reviewer's own, sent to the agent's conversation as one message.
- `src/github/text.js` — GitHub comment bodies as text to read: GitHub Markdown may hold HTML (bots write comments, tags and buttons into theirs), which the workbench never renders, so it is taken out and its words kept.
- `src/interaction/drag-controller.js` — Pointer-driven drag & drop for moving widgets and adding new ones.
- `src/interaction/sash-controller.js` — Sash (divider) resizing with magnetic detents.
- `src/layout/compute-layout.js` — Turns a split tree into absolute pixel rects for leaves and sashes.
- `src/layout/drop-zone.js` — Drop-zone hit testing.
- `src/layout/grid-model.js` — Split-tree layout model (same shape as VS Code's GridView).
- `src/layout/neighbors.js` — Geometric neighbour lookup for keyboard moves (Alt+Shift+Arrow).
- `src/layout/snap.js` — Magnetic sash behaviour: detents pull the sash onto aligned positions, then minimum sizes clamp the result.
- `src/main.js` — Bootstrap: starts the app and shows a visible error if it cannot.
- `src/omp/activity.js` — Which omp events make a session "unread": the agent's final response, when it hands the turn back to the user, or a question it stops to ask them.
- `src/omp/annotation-marks.js` — Highlights on the parts of agent replies the user commented on or asked about (daemon/annotations.js), as in Google Docs: drawn with the CSS Custom Highlight API, so the transcript's DOM is never touched, comments in the accent and questions in their own teal, and a plain click on one opens it again (selection-popup.js `open`).
- `src/omp/code-copy.js` — A fenced code block as rendered Markdown shows it, with a Copy button in its top-right corner that copies the code itself (the fence's contents, not its language label).
- `src/omp/cold.js` — When an agent window dims: its conversation has been quiet past the point at which idle compaction (daemon/idle-compaction.js) compacts a long one, 54 minutes after the last model request, so its prompt cache is about to expire and the next message reads the conversation in full.
- `src/omp/composer.js` — The agent pane's message box: a draft that starts one line high and grows with its text up to half the pane, cards for what goes with the next message (comments on quoted transcript text, files), and the Send button.
- `src/omp/conversation-follow.js` — A conversation followed by a window that is not its agent window: one showing a part of it (a shell command its agent runs: widgets/shell.js), or asking its agent a side question about something else (a subagent's work: widgets/subagent.js).
- `src/omp/decisions.js` — Decisions an agent took without its user: what of a turn the reviewer reads, what it is asked and how its answer becomes at most five one-sentence decisions, and where each review shows in the transcript, kept free of the DOM and of I/O so they can be tested (the daemon runs the reviewer: daemon/decisions.js).
- `src/omp/dialogs-view.js` — Inline dialogs for omp's extension UI requests (select, confirm, input, editor, ask, form); each one answers through a single `respond(payload)` call.
- `src/omp/drafts.js` — Unsent messages, one per conversation: what is in an agent window's message box (its text, and its comment and file cards) waits while the window shows another conversation, or the page reloads, and is back when the conversation is shown again (in any window of this browser).
- `src/omp/drag-highlight.js` — The omp transcript's selection highlight, drawn as in Google Docs: while the pointer drags, it already covers whole words (ui/word-snap.js) and its edges glide from word to word.
- `src/omp/event-log.js` — What of a session's events a later window still needs, so the daemon's log and a page's buffers stay about as long as the conversation instead of growing with every token streamed: a message's deltas go once `message_end` carries it whole, a tool's progress once a newer progress frame or `tool_execution_end` carries it (a subagent run in the background reports progress long after its call has ended, each frame all of it so far), and a session's events once it has ended (windows then read the conversation from its journal), bar the event saying how it ended.
- `src/omp/file-mention.js` — Paths typed in the agent pane, as `@` file mentions in its draft or plainly in its Directory field: the path being typed at the caret, the folder entries that match it, and the text that completes it, kept free of the DOM so they can be tested.
- `src/omp/file-suggest.js` — Path suggestions in the agent pane's text boxes (`@` file mentions in its draft, its dialogs' answers and its comments and questions on reply text; its Directory field): while the caret ends a path, the suggestion list shows the matching entries of the folder it names, and Tab, Enter or a click completes the path (see `file-mention.js`).
- `src/omp/fork-family.js` — Reads the daemon's fork registry (daemon/forks.js: each fork's omp id → the conversation it was forked from, and its title) for one conversation: what it was forked from and its own forks, which the agent pane's Forks menu lists, and the family it belongs to, which colours the windows of related conversations alike.
- `src/omp/form-view.js` — An omp `form` request drawn whole (the `ask` tool's question, read by html-form.js): its text, lists, tables, code and pictures as the agent laid them out, every field a control that keeps its answer until Submit, a free-text Other under each radio and checkbox group, and the cards of a `<booldeck>` each answered Yes, No or left skipped.
- `src/omp/html-form.js` — The HTML `<form>` an omp `form` request carries (the `ask` tool's question), read as omp reads it, and the data a filled-in one submits.
- `src/omp/items-view.js` — DOM for one transcript item of the agent pane (messages, tool cards, shell runs, notes, compactions, unrecognised frames), a stretch of folded work (visibility.js `compactWork`), and a turn's decision review, built from text nodes only.
- `src/omp/markdown-dom.js` — Renders the safe markdown tree from `markdown.js` as DOM nodes (text nodes only, never HTML).
- `src/omp/markdown.js` — Safe markdown subset for agent text: parses into a small block/inline tree, never HTML.
- `src/omp/message.js` — Builds what the agent pane sends from what the user wrote: the prompt (comments on quoted parts of earlier replies, the draft, then files), `!` shell commands, `/fork <prompt>` (a prompt for a new fork of the conversation), `/new` and `/archive` (a new conversation in its place), `/research <question>` (the prompt that starts deep research), and side questions: about a quote, or on their own (`/btw <question>`).
- `src/omp/pr-suggest.js` — Pull request suggestions in the agent pane's message box: while the caret ends a `#` mention and the conversation's directory is in a GitHub repository, the suggestion list shows the pull requests it names, each with its title, and Tab, Enter or a click completes it as GitHub writes it (see `github/pr-mention.js`).
- `src/omp/prompt-history.js` — Up and Down in the agent pane's message box step through what was sent in its conversation, as omp's own editor and a shell do: the user's prompts and `!` commands, newest first.
- `src/omp/recent-dirs.js` — The directories an agent window's setup screen offers to start in: those of the user's conversations, most recently active first, so the few repositories they work in are a click away instead of typed again; kept free of the DOM so they can be tested.
- `src/omp/response-nav.js` — Where an agent pane's previous/next response buttons (⌘↑ / ⌘↓) scroll its transcript: the arithmetic, kept apart from the DOM.
- `src/omp/rewind.js` — Rewinding an omp conversation to one of the user's prompts, as omp's `/branch` does: what the rewind sets aside, and which of omp's entries the prompt is.
- `src/omp/running-chips.js` — The Running line at the foot of an agent window and of a subagent window: a chip for each shell and subagent running now (running-work.js), with how long it has run and a light going round its outline.
- `src/omp/running-work.js` — What an agent has running now, for the agent window's Running line and the Sessions list: the shells and subagents its turn is waiting on, and its background jobs (omp/transcript.js `jobs`), which go on after their tool call has returned, even once the turn has ended.
- `src/omp/selection-popup.js` — Actions on highlighted transcript text: select part of a reply and Comment and Ask buttons appear at the end of the selection; C and A press them while they show.
- `src/omp/selection-watch.js` — One `selectionchange` listener for every agent window: a change reaches only the windows whose transcript the selection touches, and once more those it has just left (to take down what they showed for it), so a caret moving in one window's message box runs nothing in the others.
- `src/omp/side-questions.js` — Side questions about selected text, through omp's `btw` (selection-popup.js `SideQuestions`): answered from the conversation's context and never added to it.
- `src/omp/subagent-follow.js` — A subagent followed from its journal (daemon/subagents.js), for the windows that show its work or a part of it (widgets/subagent.js, widgets/shell.js): its transcript and how it stands, read again each time the daemon says the journal changed, only the messages not read yet (omp's journal holds a message once it is whole).
- `src/omp/subagents.js` — Subagents as omp names them, what agents say to them, and the chips that open one in a Subagent window (widgets/subagent.js).
- `src/omp/suggestions.js` — The suggestion list above the agent pane's message box (slash commands, `@` file entries), driven from the draft's keys so focus never leaves it.
- `src/omp/table-copy.js` — Copy control for a rendered Markdown table: a button whose menu copies the table as Markdown, CSV or a PNG image.
- `src/omp/table-text.js` — Plain-text forms of a parsed Markdown table: a cell's text without its formatting, and the table as CSV.
- `src/omp/todos.js` — How far along the agent is, from the todo list omp agents keep with their `todo` tool: how many of its tasks are done and which one it is on.
- `src/omp/tool-files.js` — The files an agent's tool calls named, so a path its replies shorten opens in full (files/file-refs.js `fullPath`): the `path` of omp's file tools (a `;` list, with a read's selector after it, or a hashline header's brackets and tag around it) and the files a hashline `edit` patches (its `[path#TAG]` headers), each made absolute in the conversation's directory as omp resolves them, nearest to one item of the conversation first; kept free of the DOM so they can be tested.
- `src/omp/transcript.js` — Transcript reducer for one omp session: folds the daemon's SessionEvents into display items plus derived session state, with no DOM.
- `src/omp/visibility.js` — Which transcript items an agent pane shows: everything, each stretch of work folded into one line (`compactWork`); or only prompts and responses: what the user said and ran, and what the agent finally answered, without the work in between.
- `src/omp/visuals.js` — Diagrams and charts in agent replies: a closed ```mermaid fence is drawn by Mermaid, a closed ```vega-lite fence (a Vega-Lite spec, JSON) by Vega.
- `src/omp/welcome.js` — What a new conversation's empty transcript shows, as omp's own TUI does in a new session: the Cockpit mark and wordmark drawn in pixels, the version, and a tip picked at random, one per window, about something the workbench does that is easy to miss.
- `src/phone.js` — The phone page (`/phone`, phone.html): the Sessions list, then one conversation full screen, then Back, for a phone reaching the daemon over its owner's tailnet (daemon/remote.js).
- `src/render/drop-indicator.js` — Landing preview for drag & drop, plus the sash snap guide.
- `src/render/grid-renderer.js` — Imperative, diffed DOM writer for the grid.
- `src/render/tab-strip.js` — Tab strips of stacked windows: the window a stack shows carries, in place of its title, a tab for each window of the stack (its glyph, turning while its agent works and amber while it asks; its title; a dot while it is unread), the one shown marked.
- `src/scratchpad/blocks.js` — A scratchpad's text as blocks to edit: runs of text, and the images and files it references, kept free of the DOM so the round trip can be tested.
- `src/scratchpad/store.js` — The page's copy of one scratchpad: every window in the page showing that pad edits this one object, so they agree as you type; it saves to the daemon after a pause and follows what other pages save.
- `src/sessions/links.js` — Which agent windows show which conversations: on this screen, so the Sessions window can mark its rows and point at their windows; and in a workspace, so it can list only the conversations a workspace shows.
- `src/sessions/notify.js` — Desktop notifications when an agent is done or needs its user, so a session can be left running while the user is elsewhere: the moments that mark a conversation unread (omp/activity.js), as they happen.
- `src/sessions/order.js` — Sorting and labels for the Sessions window, kept free of the DOM so they can be tested.
- `src/sessions/running.js` — Conversations as the Sessions window lists them, kept free of the DOM so they can be tested: every journal with the session holding it while one is awake, how each is doing, and what an agent window is given to show one.
- `src/sessions/snippet.js` — The passage a search matched, as a line of DOM, shared by the Sessions window and Spotlight; and whether a conversation's name holds a word the search matched.
- `src/state/atom.js` — Tiny observable cell: get/set/subscribe.
- `src/stats/charts.js` — Charts for the Stats window (ui/stats.js): columns (stacked or not), bars, a donut, a gauge, a calendar and a punch card, drawn as SVG or plain boxes in the theme's colours; nothing pops up, so each chart's card names what the pointer is on in its caption.
- `src/stats/derive.js` — The arithmetic behind the Stats window (ui/stats.js), kept free of the DOM so it can be tested: local days, streaks, the addiction score, and money, token and time amounts said briefly.
- `src/timeline/scheduled-window.js` — The Scheduled prompt window (widgets/scheduled.js) as other windows open it: what one is called, its settings for a prompt, and the controls that show a prompt in one (the agent window's Scheduled line).
- `src/timeline/time.js` — Moments said briefly, for the timeline window and the agent window's Scheduled line, kept free of the DOM so they can be tested: when a scheduled prompt runs (the daemon's schedule tool says it the same way), which day it falls on, how long ago something happened, and a moment as a `datetime-local` field holds it.
- `src/ui/autosize.js` — Grows a textarea to fit its text, up to a maximum height, after which it scrolls.
- `src/ui/click-focus.js` — Click-to-focus, as in a terminal: a plain click on a window's own surface puts the caret at the end of its main text box, while clicks on controls, in boxes of their own, and those that end a text selection do what they did before.
- `src/ui/context-menu.js` — A small menu of actions on one thing, as a right-click, the ContextMenu key or Shift+F10 opens it: a native popover at the pointer or beside the control, whose items the arrow keys move between; Enter or a click runs one, and Esc or a click elsewhere closes it.
- `src/ui/directory-form.js` — The form a window starts something in a directory from (an agent, a shell): a Directory field that suggests folders as the path is typed, a start button, and under them the directories of the latest conversations, each a click from starting there.
- `src/ui/dom.js` — Element construction helpers: elements, SVG elements, buttons that never submit a form, text that keeps a selection, and file-drag checks.
- `src/ui/format.js` — Text formatters shared across the UI: error messages, home-relative paths, JSON dumps and counts, with no DOM.
- `src/ui/frame.js` — One animation frame for every window that draws: first each window's drawing (DOM writes), then the layout reads they asked for (`measure`), then the writes those reads decided.
- `src/ui/full-name.js` — A window's whole name while the pointer rests on it, where its tab (or its head's title) cuts it short: a quiet label under it, after a short pause, gone as the pointer leaves, presses or drags.
- `src/ui/hover-menu.js` — Top bar menus that open while the pointer rests on their button (Config, workspaces, + Widget): the menu follows the pointer, closing a moment after it leaves, and a click on the button or in the menu pins it open (a login under way, a widget dragged out of it, never closes under the user).
- `src/ui/icons.js` — The small line icons buttons show in place of words: drawn as SVG strokes in the text's colour (styles/app.css `.stroke-icon`), so they sit centred and crisp where a font's glyph would not.
- `src/ui/image-viewer.js` — An image viewer over the workbench: a click on an image (in a reply, a prompt or a note), or on a diagram or chart an agent drew, shows it as large as the window allows, on a dimmed backdrop; Esc or a click anywhere closes it.
- `src/ui/indent.js` — Tab and Shift+Tab indent and outdent text in a textarea, as in a code editor, and Backspace in a line's leading spaces takes a whole indent back; Esc then Tab leaves the field instead, so keyboard users are never trapped in it.
- `src/ui/login.js` — Signing omp in to a model provider, or another account, without a conversation: `omp login`, run by the daemon (daemon/setup.js) and shown as it goes, its questions answered from a line here.
- `src/ui/orbit.js` — A light going round an element's outline while something it stands for is at work (a running shell or subagent): glows set all round the element's edge, each flaring in turn as the light passes, seen only where they cross the element's 1px border (styles/app.css `.orbit`, masked to that ring).
- `src/ui/palette.js` — "Add widget" palette.
- `src/ui/phone-setup.js` — Phone setup: a popup over the workbench (a modal <dialog>, as Spotlight is) that takes a phone in while Phone access is on, in two steps.
- `src/ui/prefs.js` — Per-browser preferences in localStorage.
- `src/ui/recap-card.js` — A conversation's recap (daemon/recaps.js) drawn into a card: its whole name, then Goal, Approach and Now, a sentence each, and how long ago it was written.
- `src/ui/settings.js` — App-wide settings, picked in the top bar's Config menu and kept per browser.
- `src/ui/spotlight.js` — Spotlight: a floating search over every conversation, as macOS's.
- `src/ui/stats.js` — Stats: how hooked the user is on their agents, in a window floating over the workbench, opened from the top bar.
- `src/ui/update-notice.js` — The top bar's update notice: Update while Cockpit's checkout is behind the newest `main` on GitHub (daemon/updates.js), else Reload while the daemon serves other UI files than this page loaded (see daemon/ui-files.js), so a tab left open never runs stale code unknowingly.
- `src/ui/window-link.js` — A control that shows something in a window of its own, as the chips at the foot of an agent window do (its plan, a subagent, a scheduled prompt, a shell command): a click brings forward the window on this screen that shows it already, else opens one as a tab of this window; a drag places one where it is dropped (a click is not a drag: drag-controller.js).
- `src/ui/word-snap.js` — Grows a selection out to whole words once it spans more than one, as Google Docs does, so a rough drag still quotes clean text, while a selection inside one word stays exactly as made.
- `src/ui/workspace-switcher.js` — The workspace switcher in the top bar: the workspace this window shows, and a menu, open while the pointer rests on it (hover-menu.js), of every workspace with what it holds; a click on one shows it in this window instead.
- `src/ui/zoom.js` — Text size for the whole app, picked in the top bar (− 100% +; the percentage resets it) and kept per browser.
- `src/widgets/file.js` — A text file to read, and edit, beside the agents: Markdown, CSV, JSON, plain text or code (files/file-refs.js), through the daemon (`/api/text`).
- `src/widgets/github.js` — A GitHub pull request to review beside the agent that works on it: its description and conversation, and its changes with the comments on their lines.
- `src/widgets/omp.js` — The agent pane: a conversation with an omp coding agent in a chosen directory, through the daemon, rendered from omp's structured event stream.
- `src/widgets/plan.js` — An agent's plan for a large task, live beside the conversation it is for (daemon/plans.js): the goal and approach the agent wrote, its steps (its todo list) ticked off as they finish, and the decisions it took along the way and why, the newest first.
- `src/widgets/registry.js` — Widgets the palette can add, keyed by type.
- `src/widgets/scheduled.js` — A prompt an agent scheduled for its conversation (daemon/schedule.js), to read whole and edit before it runs: its text, and the date and time it runs at.
- `src/widgets/scratchpad.js` — Notes beside the agents: text with screenshots and files in it, filling its window.
- `src/widgets/sessions.js` — omp conversations, one list, sortable and narrowed to a directory.
- `src/widgets/setup.js` — Setup: what this machine needs before a first agent can start, and the choices worth making first, in one window: omp installed, a model provider signed in (omp's own `omp login`, run by the daemon and shown here as it goes: daemon/setup.js), which browser agents drive, GitHub's CLI for pull request windows, the phone (optional: Phone access over Tailscale, offered once Tailscale runs here) and the daemon's switches.
- `src/widgets/shell.js` — A shell command an agent runs, read only: the command (or the code, for `eval`), where it runs, and its output as it comes, live while it runs and whole once it has ended.
- `src/widgets/subagent.js` — A subagent at work, followed live from its journal (omp/subagent-follow.js), read only: the assignment its parent gave it and what agents wrote to it since, each as a prompt from that agent (`Main → Reviewer`); each step it takes, folded as an agent window folds work; and each answer it handed back (`Reviewer → Main`).
- `src/widgets/terminal.js` — A terminal: the user's login shell in a directory, shown as a terminal app shows it (xterm.js).
- `src/widgets/timeline.js` — A timeline of the agents, split by a line at now.
- `src/workspace/model.js` — Workspaces, kept free of the DOM and shared with the daemon: valid ids and names, the name a new one gets, which one a step to the left or right goes to, how one is described, and another window's save of one taken up without disturbing the windows it left as they were.
- `src/workspace/shown.js` — The workspace this browser window shows: picked as the page opens, switched from the top bar or the keyboard, saved back as its layout changes, and kept in step with other browser windows showing the same one.
- `daemon/adhd.js` — "I have ADHD" (the Config menu's switch, settings.js `adhd`): agents shape every reply for a reader with ADHD, by the rules of i-have-adhd (https://github.com/ayghri/i-have-adhd, MIT): the next action first, steps numbered, the state restated, one concrete next step at the end, lists of five at most, no preamble, recap or closer.
- `daemon/annotations.js` — Annotations: the comments and questions the user left on parts of an agent's replies, as in Google Docs, so the text they are on stays highlighted in every agent window showing the conversation and a click on it shows them again (src/omp/annotation-marks.js).
- `daemon/asides.js` — Side questions asked with `/btw`, kept: omp keeps a side question's answer only while its session runs, so the daemon saves each one omp reports done (its `btw_record`), and an agent window shows it where it was asked after a reload, sleep or restart too (omp/transcript.js `addAsides`).
- `daemon/ask.js` — Asking an agent where something was said: Spotlight's Ask (src/ui/spotlight.js) hands a question in plain words to a one-shot omp that reads the user's conversations and answers it, naming the conversations that do.
- `daemon/attachments.js` — Files attached to omp prompts: stored where omp can read them, one folder per day, so a prompt can mention them as `@"<path>"` and omp attaches them itself (images to the model, text inlined; see omp's file mentions).
- `daemon/browser.js` — Which browser agents drive (settings.js `browser`, picked in Setup or Config): a separate one of omp's own by default, so an agent testing a page never takes over the tab its user is reading.
- `daemon/bugbot.js` — Bugbot reviews asked for from the pull request window: `bugbot go` is commented on the pull request as the user, and the daemon watches it until Cursor Bugbot's review answers (src/github/bugbot.js), then sends the review, every finding with where it is, to the conversation the window reviews for (deliver.js).
- `daemon/clock.js` — The daemon's clock for the times it stamps on events and unread marks: Date.now, but never the same value twice and never earlier than the last, so any two stamps are ordered, even within one millisecond.
- `daemon/conversation.js` — A conversation read from its journal, for a window to show while no omp process holds it: the messages omp's `get_messages` would answer with once resumed, so the transcript seeds from either the same way, and what the journal records about the session around them.
- `daemon/decisions.js` — Decision reviews: once the user turns them on in Config, every turn an agent hands back is read by a small model, which lists the decisions the agent took without its user (at most five, a sentence each; src/omp/decisions.js), so none goes by unnoticed.
- `daemon/deliver.js` — Sends a message to a conversation from outside its agent window (the pull request window's review, a Bugbot review): as a prompt to the session holding it, woken from its journal first if it is asleep, as the agent window itself would (`omp --resume`).
- `daemon/files.js` — Folder listings for path suggestions (the agent pane's `@` file mentions, its Directory field): each entry's name and whether it is a folder (a link to one counts), capped so a huge folder cannot flood the page; how a typed path is read; and the text files the file window shows (src/files/file-refs.js), capped too, and saves when edited.
- `daemon/fork-title.js` — A fork's own title: omp copies the title of the conversation it forks, and its title model names a conversation from its opening request, so left to omp a fork keeps its source's name and two windows read the same.
- `daemon/forks.js` — Forks: conversations the workbench started from a copy of another (omp's `--fork`), which one each came from, and their own titles.
- `daemon/frame-decoder.js` — Decodes omp's stdout: newline-delimited JSON frames, with protocol-v2 `rpc_chunk` sequences reassembled into the one frame they carry.
- `daemon/github.js` — GitHub, through the user's own `gh` CLI (https://cli.github.com), signed in as they are: the pull requests of a repository, the repositories of a directory's repository's owner (for `#` mentions of another one), one pull request to review (its conversation, line comments and diff), a comment on one, and Bugbot's reviews of one (src/github/bugbot.js).
- `daemon/guard.js` — Request guard: decides which requests may reach the daemon, on each of its listeners (CLAUDE.md, Invariants).
- `daemon/history.js` — Past omp sessions, read from omp's session files: one summary per conversation, searchable (search.js, ranked) by title, directory, what the user asked and what the agent answered.
- `daemon/hub.js` — The daemon's omp sessions and the single ordered event log the browser replays.
- `daemon/idle-compaction.js` — Idle compaction, as Claude Code does it: a long conversation left idle is compacted shortly before its prompt cache expires, while the summary request can still read the conversation from the cache, so coming back later sends a summary instead of the whole conversation at full price.
- `daemon/main.js` — Daemon entry point (`bun start`): serves the workbench on loopback (and, with Phone access on, to the owner's tailnet devices: remote.js) and runs the omp processes and shells it shows.
- `daemon/omp-session.js` — One omp process in RPC mode: launch, protocol setup, command/response correlation and lifecycle, with everything it does reported as session events.
- `daemon/origins.js` — Which workspace each conversation was started in, so the Sessions window can list a workspace's conversations, open in one of its windows or not (src/widgets/sessions.js).
- `daemon/phone-tls.js` — The phone's HTTPS (remote.js): a certificate for the Mac's tailnet address, signed by a certificate authority of this Mac's own, which the phone installs once.
- `daemon/pins.js` — Which omp conversations the user pinned to the top of the Sessions list: kept in one small file in the state directory, so a pin outlives windows, browsers, daemon restarts and the session itself.
- `daemon/plans.js` — Plans: for a large task, an agent keeps a plan its user watches live beside the conversation (the Plan window, src/widgets/plan.js, and the Plan line at the foot of the agent window): the goal and approach, the steps, and a log of the decisions it took along the way and why.
- `daemon/recaps.js` — Recaps: what a conversation is for, in three sentences (the goal as the user's latest steering leaves it, the agent's approach, and where it stands now), so a user running many agents finds their way back into one whose title no longer says it.
- `daemon/remote.js` — Phone access (settings.js `remote`): while it is on, the daemon also serves the owner's own devices on their tailnet, through a second listener bound to the Mac's Tailscale IPv4 with the same routes as loopback (server.js), over HTTPS, behind a whois gate.
- `daemon/reply-suggestion.js` — A suggested reply: once an agent hands its turn back, its window offers the message the user is likely to send next, greyed in the empty message box, and Tab takes it (src/widgets/omp.js), as omp's own composer predictions do in its terminal UI.
- `daemon/research/gatherer-guard.js` — The guard on deep research's subagents: an omp extension, in the package every omp the daemon launches is given (`-e daemon/research`, omp-session.js), which omp also loads into each subagent, telling it which agent it serves (`ctx.agent`).
- `daemon/research/skills/cockpit-research/quote-check.js` — The quote check of a deep research run (`/research`, the cockpit-research skill beside this file): every finding in the run's notes names a page and quotes it, and this looks for each quoted passage on its page, read again, so that the report cites only what its sources say.
- `daemon/restart.js` — Restarting the daemon from the inside (`bun run restart`, scripts/restart.js), so an agent working on the workbench itself can take up its own changes and carry on afterwards.
- `daemon/schedule.js` — Scheduled prompts: an agent sends its own conversation a prompt later, at a set time or after a while, through the `schedule` tool the daemon gives every omp it launches (omp's RPC host tools: omp-session.js `HostTools`).
- `daemon/scratchpad.js` — Scratchpads: plain Markdown files the daemon keeps, one per pad, with pasted screenshots and files stored beside them.
- `daemon/search.js` — Ranked search over conversations: a question in plain words ("in which session did we find that Binance bundle exclusivity dropped…") finds the conversations that talk about it.
- `daemon/server.js` — HTTP face of the daemon: the workbench's static files, the JSON API and the event stream (routes in `wire.js`), the same on each listener: loopback, and the remote one Phone access opens on the tailnet (remote.js), whose whois gate runs before anything else; then the guard of the listener's names (guard.js) on all of them.
- `daemon/settings.js` — The daemon's settings: what the daemon does, so every page sees and changes the same ones (a page's own look is kept per browser: src/ui/settings.js).
- `daemon/setup.js` — Setup (the Setup window, src/widgets/setup.js): what this machine needs before a first agent can start, and what Phone access would need, checked whenever the window asks, and omp's own `omp login` run for the window, so a model provider can be signed in to from the browser.
- `daemon/sleep.js` — When the daemon puts a session to sleep: ends its omp process, as nobody needs it running.
- `daemon/state-file.js` — A value the daemon keeps in one small JSON file in the state directory (unread marks, pins, settings): read once as the daemon starts, written whole after every change (write-then-rename, one write at a time, so a crash mid-write leaves the old value, never half of the new one), and every change heard by its subscribers.
- `daemon/stats-journals.js` — What omp's journals say the agents did, for Stats (stats.js, src/ui/stats.js): every prompt, model request, tool call, subagent and compaction in every journal, omp's own and the archive's, each counted once.
- `daemon/stats.js` — Stats: how hard the user leans on their agents, for the top bar's Stats window (src/ui/stats.js): what Cockpit sees happen, counted as it happens, and what omp's journals say, read by a worker (stats-journals.js).
- `daemon/subagents.js` — What an agent's subagents are doing, for the Subagent window (src/widgets/subagent.js), read from their journals.
- `daemon/terminals.js` — Terminals: shells the daemon runs in pseudo-terminals for the Terminal window (src/widgets/terminal.js), each the user's login shell in a directory, running whatever becomes of the windows that show it.
- `daemon/token.js` — The daemon's access token: random, created once, kept owner-only in the state directory so a browser stays signed in across daemon restarts.
- `daemon/ui-files.js` — The files that make up the browser UI: which ones the daemon serves, and a version that changes whenever any of them does, so an open page can tell it is running older code.
- `daemon/unread.js` — Which omp conversations have news their user has not read: kept in one small file in the state directory, so a mark outlives windows, browsers, daemon restarts and the session itself (a stopped session is a past one, still unread).
- `daemon/updates.js` — Updates to Cockpit itself: whether its own checkout is behind the newest `main` on GitHub, and taking that update from the workbench (the top bar's Update, src/ui/update-notice.js).
- `daemon/vaults.js` — Obsidian vaults, for the wiki links (`[[note]]`) in agents' replies and Markdown files: the vault a folder is in, and the file a link names there, found as Obsidian finds it.
- `daemon/wire.js` — Wire contract between the daemon and the browser: session metadata, stream events and HTTP payloads.
- `daemon/workspace.js` — Workspaces: named layouts, each a tree of windows, which a browser window shows one at a time and switches between (src/workspace/shown.js), kept by the daemon so a layout outlives a browser profile and an address change.

### Registered widgets

- `omp` — Agent: Chat with a coding agent in a directory
- `terminal` — Terminal: A shell in a directory; closing its window ends it
- `sessions` — Sessions: Agent conversations: click or drag one to show it in an agent window
- `timeline` — Timeline: Conversations with news to read, agents at work and their subagents, and the prompts they scheduled: drag a label out to archive or delete it
- `scheduled` — Scheduled prompt: A prompt an agent scheduled, to read and edit: its text, and when it runs. Opened from its chip in an agent window
- `plan` — Plan: An agent’s plan for a large task, live: its steps as they finish, and the decisions it took along the way and why
- `subagent` — Subagent: A subagent at work, live: what it was asked, each step it takes and what it answers. Opened from its chip in an agent window
- `shell` — Shell command: A shell command an agent runs, live and read only: the command and its output. Opened from its chip in an agent window
- `scratchpad` — Notes: Notes with screenshots and files; each new window starts a fresh page
- `github` — Pull request: Review a GitHub pull request beside its agent: comment, ask, and send it all back
- `file` — File: Read and edit a text file (Markdown, CSV, JSON, text, code); a path in an agent’s reply opens one with a click
- `setup` — Setup: What Cockpit needs on this machine (omp, a model sign-in, GitHub) and which browser agents use

### Scripts

- `bun run start` — `bun daemon/main.js`
- `bun run restart` — `bun scripts/restart.js`
- `bun run risks` — `bun scripts/risks.js`
- `bun run test` — `bun test`
- `bun run test:coverage` — `bun test --coverage`
- `bun run typecheck` — `tsc -p .`
- `bun run claude-md` — `bun scripts/update-claude-md.js`
- `bun run claude-md:check` — `bun scripts/update-claude-md.js --check`
- `bun run prepare` — `git config core.hooksPath .githooks`

### Test suites

`tests/annotation-marks.test.js`, `tests/compute-layout.test.js`, `tests/daemon.test.js`, `tests/drop-zone.test.js`, `tests/frame-decoder.test.js`, `tests/gatherer-guard.test.js`, `tests/grid-model.test.js`, `tests/markdown.test.js`, `tests/neighbors.test.js`, `tests/omp-transcript.test.js`, `tests/phone-tls.test.js`, `tests/plans.test.js`, `tests/quote-check.test.js`, `tests/recaps.test.js`, `tests/remote.test.js`, `tests/snap.test.js`, `tests/stats.test.js`, `tests/subagents.test.js`, `tests/tool-files.test.js`, `tests/updates.test.js`, `tests/vaults.test.js`, `tests/workspaces.test.js`

<!-- END GENERATED -->
