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
  `daemon/omp-session.js`, several joined by `allHostTools`): the `schedule` tool (`daemon/schedule.js`), the
  `report_problem` tool (`daemon/problems.js`) and the `plan` tool (`daemon/plans.js`), and what deep research runs on (`-e daemon/research`, an omp extension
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

What runs today:

- The split-tree window grid: windows (widgets) are dragged, dropped, split and
  resized with magnetic snapping. Windows also stack: several share one slot as tabs
  (a `stack` node of the tree, its windows in tab order and the one shown, each keeping
  its id and settings). A window, a palette widget or anything else that opens one, dropped
  on another window's middle, joins it as the last tab, unless that window takes what is
  dropped there (a conversation dragged onto an agent window, a file onto a file window or a
  pull request onto a pull request window shows there); dropped on a window's head, it joins
  where the pointer is between its tabs, whatever the window. The window shown carries the
  strip in its head in place of its title: each tab its glyph and name (an agent's
  conversation), an indigo dot while unread, a × on hover and on the shown one (a name cut short shows whole in a
  label under it while the pointer rests on it, as a lone window's title does: `src/ui/full-name.js`); its own
  head actions and close act on it. A click shows a tab, a middle click or its × closes it, a
  drag along the strip reorders and out of it moves the window (an edge of its own slot
  splits it out); arrows, Home and End move between tabs and show them, Delete closes one.
  An agent window's glyph, on its tab and in a lone window's head, says what its agent is doing,
  as its row in Sessions does (`ctx.setActivity`, from the hub's `activity` summary, so a tab
  never shown yet says it too): it turns while the agent starts or works, and is amber while it
  asks its user something; work left running after a turn counts for neither, and the toolbar
  says neither.
  The windows behind stay mounted, hidden and inert, so nothing in them ends or forgets
  its scroll, and out of the page's layout (`content-visibility: hidden`): a widget tells from
  `ctx.shown` and hears `shownChanged()` as it is shown or hidden, and does no work for a window
  nobody sees (an agent window builds its conversation only once first shown, a terminal fits
  itself only while shown); a stack closed down to one window is a plain window again, and the narrow
  column shows every tab as a window of its own. The top bar's workspace switcher (open while
  pointed at, `src/ui/workspace-switcher.js`) names the workspace shown and lists every one with
  what it holds; a click shows one in this window in place of the one shown (its windows
  unmounted, which ends nothing; its row is filled), **New workspace** adds one and shows it, and
  as on a Sessions row, a pencil and a bin over a row's right end while it is pointed at or
  focused (or a right-click) rename or delete one (no bin on the last; asking first if it holds
  windows; its windows close, agents keep running, a terminal's shell ends with its window). ⌃⌥← and ⌃⌥→ show the workspace before or
  after (sliding in from that side, as swiping between macOS desktops does; at either end the
  grid gives a little), ⌃⌥1–9 one by its place, from anywhere, a terminal included. A window
  dragged onto the switcher opens its menu, and dropped on a workspace there moves to it (its
  widget ends nothing: a terminal's shell runs on there), placed along its right edge. Corners
  are squircles where the browser draws `corner-shape`. A tab running older UI code than the daemon serves shows a
  **Reload** button among the top bar's own (the files' version: `daemon/ui-files.js`).
- The daemon and the Agent window (the `omp` widget; "Agent" to the user, omp underneath): start omp in a directory (the Directory field
  suggests folders as the path is typed, relative to home, `~/`, `../` or absolute,
  and lists home's folders while empty or `~/`; Tab completes and opens a folder on its
  own folders, arrows move, Enter picks the folder the arrows moved to, else starts omp
  in the folder typed, Esc closes;
  a relative directory is found from home; under it, the directories of the latest
  conversations, awake or not, archived ones aside (at most five, most recently active first,
  `src/omp/recent-dirs.js`), each start omp there with one click), chat with it from its
  structured event stream (streamed replies with Markdown, tables, TeX math as
  MathML, `mermaid` diagrams and `vega-lite` charts drawn once their fence closes and their card
  nears the window, never in a tab stacked behind another (`src/omp/visuals.js`: each in a shadow root of its own, kept as SVG by source, in IndexedDB across reloads, the latest 300, a chart that reads a file drawn afresh; live on hover, in a card whose **Save** saves an SVG or PNG file or copies a PNG, and which a click shows larger in the image viewer, below; Vega's loader reads
  only local files), and images on this machine, `![alt](/abs/path.png)`, which a click shows
  in an image viewer over the workbench (`src/ui/image-viewer.js`; ⌘-click opens a tab); images and
  chart data are served by `/api/file`, raster and data types only, sandboxed;
  nothing remote is ever fetched, so a URL can't carry out what an agent read), thinking,
  tool calls with output), pick model and thinking level, log in to
  providers, use slash commands, answer approval and `ask` dialogs (a card over the message box set like it, saying
  what the agent waits for over its question; a choice's options quiet numbered rows that 1–9 pick, ↑ ↓ move
  between, Esc or Dismiss in its corner dismisses: `src/omp/dialogs-view.js`; the `ask` tool's HTML form,
  omp's `form` request, drawn whole, read as omp reads it (`src/omp/html-form.js`, a port of omp's reader):
  its text, lists, tables, code, diagrams and pictures as the agent laid them out, every field
  answerable until Submit or ⌘↵, a free-text Other under each radio and checkbox group, a rule an answer
  breaks said but not enforced, and a `<booldeck>`'s cards each Yes, No or skipped; Esc does not dismiss
  a form: `src/omp/form-view.js`), steer or stop
  a running turn, and carry on a conversation whatever became of its omp (asleep,
  a daemon restart). Compaction is one line across the transcript, in every view (*Only
  prompts and responses* too), never a reset of it: everything said before stays above it, and
  Up still recalls it. omp's own near its context's limit (or after it overflowed) or on a
  `/compact` the user types ("Compacting context…", "Context compacted") and the daemon's while
  idle ("Compacting while idle…", "Compacted while idle, before the prompt cache expired") look
  the same (`renderCompaction` in `src/omp/items-view.js`): while it runs a spinner, the context's
  size and how long it has run, a light sweeping in along the line from both sides (omp reports
  no more progress than that); once done, how far it shrank the context (`785k → 81k tokens`,
  the after from the next `get_state`, or the journal), the summary the agent now works from a
  click away; one omp retried another way stays one line, one that failed says why a click away.
  A prompt omp holds before adding it to the conversation (omp 19 compacts first when the prompt
  would take the context past its limit, which can take minutes) ends the transcript dimmed,
  "Sends once the context is compacted", and is in Up's history (`waiting` in
  `src/omp/transcript.js`); the session counts as working while one runs, and does not sleep.
  After a rewind, as on waking, the daemon answers its history request with the whole journal
  (`daemon/omp-session.js`), not omp's compacted context. The toolbar's context use is read again once one ends.
  Past that cutoff (54 minutes after
  the last request, or the user's last prompt), any conversation, however long and whether
  compaction is on or not, dims its window until it is used again (anything in it focused) or
  works again (`src/omp/cold.js`, the cutoff from `DaemonConfig`). What the agent says on its way
  (narration: a message that went on to call tools) shows dimmer than a response, and a response
  after tool calls or narration starts under a faint **Response** label and hairline, so the answer
  stands apart from the work (`src/omp/visibility.js` `isNarration`, `responseStarts`; a message still coming in after
  work has the mark's room, unseen, so the mark showing as it ends moves no text). Agent windows draw in one shared
  animation frame (`src/ui/frame.js`: every window's draws, then the layout reads, then the writes that need them, so
  the page is laid out once a frame), and news about one conversation redraws only the windows showing it, and only
  the part it changes, newest first: a draw builds at least the latest 60 items, then stops after 8 ms and leaves the
  older ones for the next frame, so a long conversation shown for the first time opens at once on its latest part and
  the rest comes in above it without moving what is in view (`drawTranscript`; ⌘↑ / ⌘↓ draw it whole first);
  folded work and tool rows are a button and a body built when first opened, not `<details>`,
  and one `selectionchange` listener serves every window (`src/omp/selection-watch.js`). A pane shows one conversation at a time: **Forks**
  sits in the window's title bar (`ctx.headActions`), and so does **Recap**: a card under it while pointed at (pinned by a click)
  with the conversation's whole name and its recap, the goal as the user's latest steering leaves it, the agent's approach and
  where it stands, a sentence each, and **Recap again**. The daemon writes a recap each time an agent hands its turn back, and on
  request from the journal (`daemon/recaps.js`, `~/.cockpit/recaps.json`, every conversation's in the `hello`, `recap` events,
  moved with a rewind): a one-shot `omp -p` on omp's `smol` model, as the decision reviewer is, reading the user's own messages
  (the first and the latest that fit), the agent's todo list and its last two replies, never the whole conversation, so a recap
  costs a few thousand tokens and neither wakes a session nor keeps its `btw` busy. Esc in the message box stops a turn (the phone, with no Esc, keeps a **Stop** button).
  The transcript follows new output, but no further than where the message it ends with starts, when that is
  the agent's own (a response, or one still coming in, with none of its work after it): a reply longer than the
  window keeps its start at the top, read from there while the rest comes in below (`pin`, `ending`). Where the
  transcript is says what it does next (`locate`): at that start or at the bottom it follows, anywhere else it stays;
  gone on to the bottom, it follows the reply's end; and a prompt sent shows as it lands, from wherever the reply
  was read to (`followEnd`).
  With its bottom out of view, a small round arrow at the transcript's foot goes to the latest, its ring
  spinning in the accent while the agent works (`drawJump` in `src/widgets/omp.js`). Its twin,
  pointing up at the transcript's head, goes back to where the latest response starts (its
  **Response** mark) while that start is scrolled past and the turn is over. It is offered for a response
  that ended while the window showed the conversation, watched or not, and for one still unread; a
  click on it (which reads the conversation), typing in the window or scrolling the transcript takes it
  away for that response (`drawTop`). Pressing it is not coming into the window, so it does not read it first.
  **⌘↑** and **⌘↓** (Ctrl elsewhere, anywhere in the window, the message box; on the phone, its **↑** and **↓** buttons)
  put the agent's previous or next response (as *Only prompts and responses* counts them)
  at the top of the transcript (where following holds one, so the next press moves on), else its very top or
  its bottom, which follows new output again (`src/omp/response-nav.js`).
  A **+** after the window's title (or its stack's tabs; registry.js `newTab`) opens another agent window there as a
  tab, in the same directory unless the setup screen's Directory is changed, while the one shown before carries on. The
  toolbar keeps to one line (the directory gives way first). Another provider or account is
  signed in from Config's **Accounts** (`src/ui/login.js`: the daemon's `omp login`, as Setup runs it); **Sign in** shows in the toolbar while an awake
  session's model needs a login (no model, or its provider is one omp logs in to
  and is logged out; the daemon asks omp's `get_login_providers` at setup and
  after a login). Several panes can
  show different sessions side by side, or the same one; the window's top
  bar names its conversation (omp's session title, or the first prompt while it
  has none, saved with the window, so it still shows once the session has ended).
  Sessions the daemon runs get a title as soon as a prompt gives one: once a prompt is in a
  session omp has not named, the daemon sends `/rename` and omp generates one while the agent
  works; omp declines a prompt with nothing to name it by ("hi", "test"), so the daemon asks again
  with each prompt until it is named. Its request has an id of its own (`TITLE_REQUEST`) and omp's
  answer to it is folded away with omp's other notes; untitled ones show their first prompt. A
  slash command's one-line output (such as a `/rename` the user typed) is a quiet
  note; output of several lines shows open. omp's info notices (such as the tools it
  mounted, `xdev`) and the messages omp does not display (reminders to the model, such as
  `eval-state-context`) fold into the stretch of work they come in (`compactWork`), their text
  a click away; where there is none (as a session starts) they make a line of their own, "From
  omp · xdev". Its warnings and errors show. A fork continues a copy of a conversation as a
  session of its own (omp's `--fork`: a new journal, the original runs on untouched),
  started by the daemon (`daemon/forks.js`) once omp has saved the conversation (a new
  session does once the model has replied). `/fork <prompt>` (the workbench's own command,
  never sent to omp) opens one as a new tab beside it with that prompt. `/btw <question>` (the
  workbench's too; omp's is its terminal UI's) asks omp's `btw` a side question, answered from the
  conversation's context without joining it: the question and its answer, streaming, show where
  it was asked as a card set apart in the questions' teal (a `side` item of the transcript, from omp's
  `btw_record`; in *Only prompts and responses* too), in every window showing the conversation;
  omp keeps no answers once its session ends, so the daemon keeps each one as it ends
  (`daemon/asides.js`, `~/.cockpit/asides/<ompId>.json`, `asides` events, moved with a rewind) and
  windows put them back where they were asked after a reload or sleep (`addAsides`). Dragging
  **Send** (the message box's small up-arrow button) onto the grid starts one in a new window placed where it is dropped, with
  the message in the box (the box empties once the fork is placed; a click still sends here).
  Forking while the agent works copies the conversation as of its last completed response.
  A fork is named by its first prompt, not its source's title (which omp copies): the daemon
  asks omp's small model for a title (`daemon/fork-title.js`; the prompt's first line until
  it answers, or if it does not) and renames the fork with it. **Forks** lists the
  conversation it was forked from and its own forks, with a count of the latter: a click
  shows one as a new tab of the window (or points at the window already showing it) and reads it, as
  showing one from Sessions does; a drag places it. Windows of related conversations on one screen get the same colour in their top bars
  (`ctx.setFamily`, `src/omp/fork-family.js`). `/new` and `/archive` (the workbench's own too; omp's `/new`
  is its terminal UI's) start a new conversation in the window's place, in the same directory: `/new` leaves
  the one it showed in Sessions, to sleep once idle as any does; `/archive` archives it first, as Sessions'
  Archive does (refused while its agent works); one nothing was sent to has no journal and is ended
  instead, either way. `/research <question>` (the workbench's own as well) runs deep research: it goes to omp as an
  ordinary prompt telling the agent to follow the `cockpit-research` skill (`src/omp/message.js` `researchPrompt`); a bare
  `/research` sends nothing and says why. The skill, its `research-gatherer` subagent (omp's `smol` model; web search, read and
  write) and the guard keeping that subagent's reads to the public web and its files, and its writes, to `~/research/`
  (`daemon/research/gatherer-guard.js`) are the daemon's own, in `daemon/research/`. The agent leads a run in `~/research/<slug>/`,
  hands sub-questions to gatherers, checks every quote they bring back against its page with the quote check
  (`daemon/research/skills/cockpit-research/quote-check.js`, which it imports in its `eval` tool), and writes `report.md`. Each
  gatherer is held to 40 model requests (`daemon/omp-overlay.yml`); how many run, and the lead's own turns, only the skill bounds.
  A new conversation, until something is said in it, opens on a welcome card as omp's
  TUI does (`src/omp/welcome.js`): Cockpit's mark and wordmark drawn in pixels, its version (`DaemonConfig`
  `version`, from package.json) and a tip, one picked at random per window. The message box is a card set like the transcript (Inter; code, notes,
  paths and the spend are monospace), lifted by a soft shadow, its faint grey edge a little stronger while it is typed in,
  starts one line high and grows with the prompt; a plain click anywhere else in the pane
  (not on a control, in a dialog omp asked for, or ending a text selection) puts the caret
  at its end without scrolling, as in a terminal (`src/ui/click-focus.js`); Tab indents by two spaces as in a code
  editor (every selected line; Shift+Tab, or Backspace in the leading spaces, outdents; Cmd/Ctrl+Z undoes it) unless a
  suggestion list is open or the empty box offers a suggested reply (below), and Esc then Tab leaves the box (`src/ui/indent.js`); Up
  in an empty box steps back through the conversation's prompts and `!` commands
  (Down forward), as omp's own editor does; once the agent hands its turn back, the empty box shows the
  message the user may send next as its greyed placeholder, as omp's composer predictions do, and Tab (on a
  touch screen, a tap on the grey text; a tap beside it only puts the caret in the box) puts it
  in the box (Esc dismisses it; it is gone once the conversation moves on): a one-shot omp on omp's `smol`
  model, thinking off, reads the user's three latest prompts and the turn's text (`daemon/reply-suggestion.js`,
  asked by the window as it sees the turn end live; none while a draft is being typed); the box's unsent message (its text, comment
  cards and stored files) is kept per conversation and browser (`src/omp/drafts.js`,
  localStorage), so it waits while the window shows another conversation or the page
  reloads; a line starting with `!` runs
  as a shell command in the session's directory, at once even mid-turn, and while
  the draft is one the box turns into a shell line (accent-coloured, `$ shell · <dir>`,
  Run, a terminal prompt icon, instead of Send's arrow, the cards shown as waiting for the next prompt). A message of just
  `.` (no comment cards or files) continues silently, as in omp's own editor: the pane sends
  omp's continue directive instead (`src/omp/message.js`; a steer while a turn runs), and
  since omp's RPC cannot send it hidden, every view recognises it by its text and shows no
  prompt for it (transcript, live or from a journal, Up's history, the conversation's name,
  Rewind, Sessions' first prompt, count and search), a pending one as `. (continue)`. A
  message omp holds to send later (a steer, for the agent's next step, or a follow-up, for
  the turn's end) ends the transcript as the prompt it will be, dimmed, saying when it goes,
  with Cancel (`renderPending` in `src/omp/items-view.js`). While a
  turn runs, the toolbar shows how far the agent is through its todo list (tasks
  done of tasks), read from omp's `todo` results; work
  without a list shows none. A line of chips above the message box lists the shells
  and subagents running now with how long each has run, a light circling each chip's outline (`omp/running-work.js`): the
  calls the turn waits on, and the background jobs omp handed them off to (a
  result's `details.async` and `progress`, or a subagent a message revived, ended by the job's last progress (`details.async` in an ended state, the only word of one cancelled from a shell), an `async-result` message, a `wait` or `proc://`
  naming the job or, for a subagent, its agent: omp runs a revival as a job of its own, `<agent>-2`), which
  run on after the turn and keep the session awake; Sessions counts them per row. Each chip opens a
  window of its own, as a tab of the agent window with a click (or bringing forward the one that
  shows it already) and placed where it is dropped with a drag (`src/ui/window-link.js`,
  `src/omp/running-chips.js`): a subagent's follows its work in a Subagent window, a shell's shows
  its command and output in a Shell command window (both below). A Scheduled
  line under it lists the prompts scheduled for the conversation (its agent's `schedule` tool,
  below), each with when it runs, and an × that removes it (it never runs, and nothing wakes the agent); a missed one says so;
  a click on one shows it in a Scheduled prompt window (below), to read whole and edit, and a drag places one. A Plan line under that shows the conversation's
  plan while its agent keeps one (below): how many of its steps are done, its title and the step under
  way; a click shows it in a Plan window as a tab of the agent window (or brings forward the one
  showing it), a drag places one where it is dropped. A Markdown table in a reply has a Copy button (on
  hover) for Markdown, CSV or a PNG image drawn from its cells; a code block has one for its code
  (not its language label), pinned to its corner while long lines scroll; a ```diff (or ```patch) block shows its
  added lines green and its removed ones red across its whole width, as the pull request window does. Selected
  reply text shows Comment and Ask (following the selection as new output scrolls it); either opens a box in the transcript under the block the
  selection ends in (a paragraph, a whole list or table), set like the message box, with that
  action alone, which Enter does too (as it saves a comment card edited in the message box;
  Shift+Enter is a new line in each). A comment goes quoted with the next prompt; a
  question goes to omp's `btw`, whose answer streams into that box, outside the chat, where
  follow-up questions continue the same topic, one at a time (every question asks
  for an answer of at most three sentences). The text a comment or a question is on stays
  highlighted, as in Google Docs, in every agent window showing the conversation (comments in
  the accent, questions in a teal of their own, `--color-ask`; the CSS Custom Highlight API, `src/omp/annotation-marks.js`):
  each is kept as an annotation from the moment it is posted, sent or not (`daemon/annotations.js`,
  `~/.cockpit/annotations/<ompId>.json`, every page hears changes as `annotations` events; moved with a
  rewind), naming its reply by the message's timestamp and the passage by its text and which
  occurrence of it it is, and a question keeps omp's answers, which omp keeps nowhere once its session
  ends. A plain click on a highlight opens the same box again under its block: a comment in its field
  to edit (emptied, it goes, and so does its card if it still waits in the message box; removing or
  editing the card does the same to the annotation), or the questions with their answers, a field
  for another (a new `btw` topic about the quote once omp's is gone) and Remove. A selection
  spanning several replies, or outside one, is not annotated; highlights are reached by pointer
  only. Pasted text goes into the
  message box as typed, and pasted or dropped files wait over the box as cards (a thumbnail
  for an image, the name and size, a × on the corner while pointed at; a click previews one:
  an image in the image viewer, another file as a file tab), are stored in
  `~/.cockpit/attachments/` and sent as omp `@"<path>"` mentions, which the prompt in the transcript shows as the files themselves (images as thumbnails, others by name: `splitAttachments`). Typing `@`
  suggests the entries of the session's directory, or of the folder the path after
  it names (`@src/`, `@../`, `@~/`, `@/abs`), filtered by what follows the last `/`;
  Tab completes (a folder opens on its contents), arrows, Enter or a click pick, and
  a file goes in as an omp file mention (quoted when its path needs it), which omp
  reads with the prompt; punctuation typed right after a finished path (`@benches/.`,
  `@app.js,`) closes the list, unless a name in that folder starts with it. Typing `#`
  suggests the pull requests of the GitHub repository the session's directory is in, by
  number or by words of the title, each shown with its title; a pick goes in as GitHub's `#123`.
  Part of a repository's name after the `#` (`#k8s`) suggests that owner's other repositories
  too; picking one leaves `k8s-infra#` to go on with, listing its pull requests, and a pick of
  one goes in as GitHub's `owner/name#123`. Typed outright, `k8s-infra#859`, `owner/name#859`
  and `#k8s-infra:859` list the same (`src/omp/pr-suggest.js`, `src/github/pr-mention.js`);
  without GitHub (no `gh`, signed out, no repository) `#` is plain
  text. **Rewind** on one of the user's own prompts puts it back
  in the box and dims what sending would set aside; nothing reaches omp until the
  box is sent (Undo or Esc puts the box back), when omp is rewound to just before
  the prompt (`branch`, matched to omp's entry by its place among the user
  messages and its text, refused when they differ) and the daemon's fresh
  `get_messages` replaces every window's transcript. A pane whose
  agent finished its turn (or asks something) while its user was not in it (the last
  window they clicked, typed or put the cursor in, with the pointer over it, in a focused
  page) gets an accent (indigo) border until they click in it, type in it or move the cursor
  into it; hovering over it or scrolling it reads nothing (it keeps the session awake), nor
  does a modifier or shortcut (⌘K, ⌘-Tab) nor the focus the browser gives back as the page
  regains it: its session is unread, for every window and page, across reloads and daemon
  restarts, and after it stops, until it is read there or shown from Sessions. A
  session marked unread from Sessions lights its windows too, and waits for a fresh
  click, keystroke or cursor there. *Desktop notifications* in the top bar's Config (off until
  switched on, which asks the browser's permission; kept per browser) adds a desktop notification for the same
  moments, a second after them if the session is still unread and not shown in a
  focused tab: never for events replayed on (re)connecting (the `hello` carries the seq
  they run to), one per session (tagged with its id, so tabs replace each other's), closed
  once the session is read; a click shows it in the agent window used last. The top
  bar's Config menu (open while pointed at, or pinned by a click) holds the app's
  switches, kept per browser (`src/ui/settings.js`). Agent windows fold each stretch of
  thinking and tool calls between two things the agent said into one line ("Working · 3 steps
  · read, edit ×2" with a spinner while it runs, "Worked · …" once done, a red "1 failed" if a
  step failed: `compactWork` in `src/omp/visibility.js`), keeping its text; a click opens it,
  each step a row of its own (no markers: rows brighten under the pointer, a spinner while one
  runs, a failed one red), what an opened row holds hanging off a thin rule; a stretch of
  thinking alone ("Thought") opens straight to the thought.
  *Only prompts and responses* shows only prompts and responses (every reply the agent
  finished, not only a turn's last) and the agent's narration between tool calls in every
  agent window, hiding thinking and tool calls, with one "Working…" line while a turn runs.
  *Animated selection* (on) draws a drag's selection in the transcript as Google
  Docs does, whole words gliding into place (`src/omp/drag-highlight.js`), with the
  browser's own highlight hidden under it. Snapping (`src/ui/word-snap.js`) leaves a
  selection inside one word alone and takes a long token (a path, a URL) by segment.
  Below those, the daemon's own switches, the same for every browser: *Compact idle
  conversations* (on), *Review decisions* (off), *Plans* (on, below) and *I have ADHD* (off). With *Review
  decisions* on, every turn an agent
  hands back is read by a one-shot omp (`omp -p` on omp's `smol` role, thinking off, no tools
  or session, in a temporary directory), which reads that turn only (its prompts, the agent's
  replies, thinking and tool calls, not tool output; `@` mentions defused so it opens no file)
  and lists at most five decisions the agent took without its user, a sentence each; every
  agent window shows them where the turn ends, before the next prompt, with "Reviewing
  decisions…" while it runs, the reason if it failed, and nothing when there were none. A
  turn is named by its prompt's `timestamp`, the same live and in the journal, and reviews
  are kept per conversation in `~/.cockpit/decisions/` (`daemon/decisions.js`,
  `src/omp/decisions.js`). With *I have ADHD* on, every agent's system prompt carries the
  rules of i-have-adhd (https://github.com/ayghri/i-have-adhd, MIT; its `SKILL.md` and
  licence vendored in `daemon/i-have-adhd/`, read by `daemon/adhd.js`) after the
  workbench's own: replies lead with the next action, number steps, end on one next step,
  keep lists to five and drop preamble and closers. omp fixes a system prompt as it starts,
  so the hub puts a session started the other way to sleep as soon as it is idle (at once
  when the switch changes, at the end of the turn if it is working), and the next message
  wakes it with the rules (or without them). Last, *Agents’ browser*: where an agent's `browser`
  tool opens pages. *A separate browser* (the default) launches every omp with
  `PI_BROWSER_RELAY=0`, `PI_BROWSER_CMUX=0` and `PI_BROWSER_TERN=0`, so it uses omp's own Chrome
  for Testing with a profile of its own, never the user's Chrome tab (omp's relay adopts the
  visible one) nor the cmux window a daemon started from cmux would pass on; *Your Chrome* sets
  `PI_BROWSER_RELAY=1`; *As omp is set up* sets nothing (`daemon/browser.js`). A running
  conversation takes a change up as it does the ADHD switch: the hub compares how each omp was
  launched (`launchWith`: its prompt, environment and the daemon's tools it was given) with how one would be now.
- The Setup window (the `setup` widget): what a machine starting afresh needs before a first
  agent, checked by the daemon whenever the window asks (`GET /api/setup`, `daemon/setup.js`):
  omp runs (`omp --version`), omp has models from a provider it is signed in to (`omp models
  --json`), `gh` is signed in (`gh api user`), and Tailscale runs here (`tailscale status
  --json`, read as Phone access reads it); then the Agents’ browser choice, Phone access (its
  step offers the switch once Tailscale runs, or while it is on) and the daemon's switches, the
  same controls as Config's (`src/ui/settings.js` exports them). Only omp and a provider hold
  Setup up. Without any provider `omp --mode rpc-ui` exits at start, so an agent window cannot
  sign in from a session of its own: **Sign in…** has the daemon run omp's terminal login, `omp
  login`, which lists providers by number, opens the provider's page in the default browser and
  finishes on its local callback (or asks for a code); its output streams to every page (`login`
  events, kept in `hello`) and the window sends what is typed as lines, one login at a time.
  Once omp and a provider check out, the daemon's `setupDone` is set; until then the first
  empty screen a page opens gets a Setup window (`src/app.js` `offerSetup`), and the palette
  opens one any time. **Start an agent** opens an agent window as a tab of it.
- The Sessions window: every omp conversation in one list (read from omp's
  session files, with the awake session holding each, and awake ones omp has not
  written yet; `src/sessions/running.js`), with how an awake one is doing
  (starting or working: the word in the accent; *needs you*: it asks a question or
  an approval, the words in warm; *done*: it finished and nobody has read it, an indigo bar at its left edge; idle: nothing).
  Searching is Spotlight's, floating over the workbench (`src/ui/spotlight.js`: ⌘K / Ctrl+K or
  the top bar's Search; a modal dialog; matched by `daemon/search.js` across titles, directories,
  prompts and the agents' replies, so a question in plain words finds the conversation that
  answers it; its best matches listed in two groups, those whose name holds a word searched for
  ("In the name", the word marked), then those matched in what was said ("In the conversation"),
  each most recently active first, as the latest are with nothing typed, with the passage that
  matched and its words marked; **Ask** (⌘↵) hands
  the question to an agent instead, a one-shot `omp -p` with read-only tools reading an index of
  the conversations and their journals (`daemon/ask.js`), whose answer shows above the conversations
  it names; Enter shows the
  conversation as a Sessions click does). The window's title bar holds its controls: a directory
  menu and **View** (sort order, Reverse order, Archived sessions); the list follows the
  daemon, so nothing refreshes it. A click on a conversation (or Enter; Spotlight's and the
  Timeline's too) opens it as a new tab beside the agent window this screen used last (pressed
  or focused last), never replacing what a window shows: a window showing it already comes to
  the front instead, one showing nothing yet (its setup screen) takes it, and with no agent window
  a new one opens (`ctx.showInTab`); dragging it onto the middle of an agent window shows it there, and
  onto the grid elsewhere opens a new agent window where it is dropped. Showing one
  starts no omp. The conversation in the agent window this screen used last has its row filled
  with a near-white bar at its left edge, and one shown in another agent window here a grey bar (an unread one's bar stays indigo); pointing at a row
  outlines its windows, and pointing at an agent window lights its row (`ctx.screen`,
  `ctx.outline`; `src/sessions/links.js`). Resting the pointer on a row half a second shows its recap card under it (as the
  agent window's Recap shows it, `src/ui/recap-card.js`; it also names the conversation whole, which the row may cut short);
  the pointer passes through the card, so moving on down the list shows the next row's. The row's menu has **Recap**, which opens it and recaps the conversation afresh. Waking a journal a session already
  holds gets that session: the daemon never starts a second omp on one. A
  workspace menu (with more than one workspace, each with its count) narrows a window to the
  conversations started in one workspace, open in a window or not: an agent window says which
  workspace it is in as it starts a conversation or a fork, and the daemon keeps it by omp's id
  (`daemon/origins.js`, `~/.cockpit/origins.json`, `origins` events, moved with a rewind); one
  started before that was kept counts as the workspace's whose agent windows show it. A
  directory menu (every directory with sessions, A→Z, with counts) narrows it to one
  directory, together with View's choices; like those, the choice is the window's own. An untitled session is listed by its first
  prompt. Row actions show on hover or focus. A fork is listed as a
  session of its own, under the title its first prompt gave it (until then, the one it copied from its source). **Archive** (a box with an arrow into it; **Restore**, an arrow out) moves a
  session's journal and its folder out of omp's sessions into
  `~/.cockpit/archive/sessions/` at the same relative path, so neither the list nor omp's
  own resume offers it; View's **Archived sessions** lists archived sessions (the label says
  *Archived*), each with **Restore**, which moves it back and never replaces a
  file that is there now. An idle conversation's session goes to sleep before it
  moves; one whose agent works is not archived until it is done. A new session
  nothing was sent to has no journal yet: Archive ends it (`DELETE /api/sessions/:id`)
  and it is gone, not archived. Nothing is ever deleted: there is no delete. An unread conversation (archived too, which
  keeps its mark) has an indigo bar at its left edge and a bold title, and the window's top bar counts the
  unread ones it lists; showing a session from here reads it. As in a mail client, a row's closed envelope (with its other
  actions, shown while the row is pointed at or focused) marks it unread, an unread one's open envelope marks it read.
  Right-click on a row, or Shift+F10 / the ContextMenu key on a focused row, opens its menu
  (`src/ui/context-menu.js`, a popover the arrow keys move through): **Mark as
  unread** or **Mark as read**, **Pin to top** or **Unpin**, with Show and Archive /
  Restore. Pinned conversations come first, in the window's order, with a ★ (a row's ☆,
  shown with its actions, pins it too).
- Scheduled prompts and the Timeline window (the `timeline` widget). Every agent has a
  `schedule` tool (`daemon/schedule.js`, given to omp as an RPC host tool): it sends its own
  conversation a prompt later, at a time (`at`, this machine's time zone unless it carries an
  offset) or after a while (`in`: `1h 30m`), and `list`s or `cancel`s what it scheduled there.
  Its description tells the agent to use it when the user asks for something later and instead
  of asking them to ping it (CI, a deploy, a review), and to ask (the `ask` tool) when a time the
  user gave is unclear rather than guess. When one comes due the daemon sends it as `Scheduled
  prompt, set <when>:` and the prompt (`daemon/deliver.js`: woken from its journal if asleep,
  after the turn if the agent works), so it runs in whatever agent window shows that
  conversation; until then that window's Scheduled line shows it. One due while the daemon was off or the Mac slept (found over a minute late) is
  missed: moved to ten minutes after the daemon found it, keeping when it was first due, so its
  user can decide whether it is still wanted; a failed delivery is tried again as late, with its
  reason kept; one for an archived conversation waits (missed once restored), and one whose
  journal is gone is dropped. They are kept in `~/.cockpit/schedule.json`; every page hears them
  (`hello`, `schedule` events). The Timeline window is split by a line at now. Left of it, the
  conversations that want looking at: those with news their user has not read from the last week
  (older unread news is left to Sessions), the least recently active first, each saying how long
  ago the news came (`src/timeline/time.js` `ago`); then, beside now, those whose agents are at
  work (starting, working, or with work running in the background), the one woken first first;
  last, those asking their user something, amber ("needs you"). A conversation read and idle is
  not shown. One at work has the light going round its label (`src/ui/orbit.js`), and under it
  its running subagents (the hub's `SessionActivity.subagents`, from `runningWork`), each with
  the light and how long it has run. The window fits its height (`layout` in the widget): the
  unread ones, those asking, and each day's prompts stack down as many rows as the window holds
  (as many as the longest needs, at most; a CSS grid flowing into more columns), and those rows
  of labels are centred in the window whatever hangs below them; those at work go side by side
  while the left side keeps within its share of the width (55%), and past it stack down the
  fewest rows that bring it back within (`--timeline-working-rows`, found by laying each out;
  rows the window is too short for are cut off, never run over the unread ones); subagents take
  the room left below their conversation (none under one with another at work below it), as
  many as fit, the last row saying how many more (none in a window
  one row tall). Both sides scroll sideways, older ones fading out at the left edge, and the
  strip keeps the latest beside now until the user scrolls back. Right of now, the scheduled
  prompts, the soonest first, one label each (the conversation, then when: `in
  25m` within the hour, else the time), under a heading for each day (`Today`, `Tomorrow`, the
  weekday, then the date: `src/timeline/time.js` `dayLabel`); a missed one is marked so, a failed
  one bordered in red with the reason in its tooltip. The window's head counts what it shows (`1
  working · 2 unread · 4 scheduled`). A label is the start of its conversation's name; one with
  news its user has not read (a scheduled prompt that ran, say) is ringed in the accent, as an
  unread window is, until it is read anywhere, and pointing at it shows an × (or Delete on the
  focused label) that marks it read without showing it. Labels are dragged by the window itself,
  not the drag controller: out of the window (its head included) the ghost says **Delete Task**
  for a prompt, **Archive Session** for a conversation, and dropping does it (`DELETE
  /api/schedule/:id`; archived as Sessions' Archive does); one dropped inside stays as it was,
  and Esc ends any drag with nothing done. A click on a conversation shows it (which reads it);
  on a scheduled prompt it edits its prompt and time in place (`PATCH /api/schedule/:id`; saved
  or moved, it is no longer missed). Only a failure is written under the row. A scheduled prompt
  also opens in a window of its own, the Scheduled prompt window (the `scheduled` widget), from its
  chip in an agent window's Scheduled line: when it runs (a date and time field, and how long
  until then) over its whole text, both editable, with Save (⌘S or ⌘↵), Revert and Delete in the
  window's head, shown as a file window shows them (Save and Revert only while something is
  edited, the tab's name marked `•`). A save is the same `PATCH`, so the Timeline and every
  Scheduled line show it at once; a change made elsewhere meanwhile (the Timeline's editor) shows
  in the fields their user has not edited, and an edited field keeps the edit. A time left as it
  was keeps the prompt's exact time (the field holds minutes); one that has passed is refused.
  Once the prompt has run or was removed the window says so and keeps its last text, read only.
  From the palette it lists every scheduled prompt, the soonest first, to pick one (**All
  scheduled** goes back to the list). The phone shows the chips but opens no such window.
- Every agent also has a `report_problem` tool (`daemon/problems.js`): run unattended (from a
  scheduled prompt, say), an agent meets problems nobody watching would see, such as a missing
  file, a failing login or a silent tool. Its reports stay on the Timeline, left of now beside
  those that need you, until their user dismisses them.
- Plans and the Plan window (the `plan` widget), while Config's *Plans* switch is on (the daemon's
  `plans` setting; off, an omp launched then is neither asked to keep a plan nor given the tool, a
  running one takes the change up as it does the ADHD switch, and agent windows show no Plan line).
  For a large task an agent keeps a running plan
  its user can watch, as omp's own TUI shows its todo list: the system prompt asks it to lay out the
  steps with omp's `todo` tool and the goal and approach with the daemon's `plan` tool (`new`), then
  to record each decision it takes without its user with `decide` (what and why) and `revise` the
  plan when the approach changes, and carry on as it otherwise would (`daemon/plans.js`, an RPC host
  tool as `schedule` is; `view` reads it back, after a compaction say). The steps are the agent's
  todo list as the hub follows it from the session's events (`onTodo`), never written twice. One
  plan per conversation, by omp's id, kept in `~/.cockpit/plans/<ompId>.json` (moved with a rewind
  to the conversation's new id; a fork starts without one); every page hears each change (`plan`
  events; `GET /api/plans/:ompId`). The window shows the title, how many steps are done (a bar)
  and the one under way, the plan's text, the steps phase by phase (done, under way, to do,
  abandoned), and the decisions and revisions newest first, each with why (a revision keeps the
  plan before, a click away), all live. From the palette it lists every plan, most recently
  changed first (`GET /api/plans`), to pick one; **All plans** goes back to the list. The phone
  shows the Plan line but opens no Plan window.
- Subagent windows (the `subagent` widget): a subagent at work, followed live and read only, as
  T3 Code shows a provider's own subagents. omp writes each subagent's journal as it works, in the
  folder beside its parent's, named by its id (`<parent journal minus .jsonl>/<id>.jsonl`; a
  subagent's own subagents one folder further down, their ids `<its id>.<name>`: `src/omp/subagents.js`).
  The daemon reads one only in the folder of a conversation the Sessions list lists or one of its
  sessions wrote (`daemon/subagents.js`; never resumed: omp cannot be prompted past its parent), and
  looks at each watched one every 300 ms (Bun's recursive watch drops paths that deep, and the
  journal may not exist yet when the window opens). The window shows the assignment its parent
  gave it and every message an agent wrote to it since (an `irc:incoming`, or an IRC message
  omp put into a prompt), each as a prompt from that agent (`Main → Reviewer`), its work folded as
  the agent window folds it, the steps under way with a spinner (a journal records a tool call's
  start apart from its result), and each answer it ended a run with, which is what its parent got
  back (`Reviewer → Main`). A message shows once omp has written it whole: replies do not stream.
  Its head says how it stands: Running; Done once its run ended in an answer (omp parks it then,
  and writes `session_exit` only once it disposes of it, as its conversation ends) or omp ended it
  (a message after either set it going again); or Stopped when its conversation's omp went
  first (no awake session of the daemon holds that conversation, and subagents run inside it).
  Then its agent kind, model, how long it has run, its tool calls, the tokens its requests worked
  through (sent, written to the cache and answered, as omp counts them) and the cost. While it
  runs, a Running line lists the shells and subagents it runs itself, each chip opening that one
  as a tab beside it (a Subagent window, or a Shell command window). Selected text offers **Ask**
  alone (there is no message box to take a comment): a side question about what the subagent is
  doing or why, answered by its conversation's agent, since nothing can prompt a subagent (omp's
  `btw` on the conversation the daemon names as the journal's `root`, woken if it sleeps, the
  question saying which subagent the quote is from and where its journal is: `src/omp/side-questions.js`,
  `src/omp/conversation-follow.js`). The agent answers from what it knows of the subagent: the work
  it handed out and what came back, not each step. The box sits at the window's foot (the
  selection popup's `dock`), not in the transcript, which is drawn again as the subagent works; the
  question and its answer join no conversation and are not kept. The phone shows the chips but
  opens no Subagent window.
- Shell command windows (the `shell` widget): a shell an agent runs (`bash`, or `eval`'s code),
  read only. The window shows the agent's intent, the command and where it runs, then its output,
  live while it runs (omp's progress frames, each all of it so far; text added to its end is
  added, so a selection in what came before stays) and whole once it has ended, following the
  foot while its reader is there. Its head says how it stands: Running with how long; Running in
  the background with the job omp handed it off to; Done, Failed or Cancelled; or Stopped (cut
  short with its turn, or its session ended before the job reported). A call handed off answers
  at once, so its output is what its job prints after (omp reports a job's progress after its call
  has ended), then what omp delivered to the agent once it ended (the `async-result` message, or a
  `wait`'s or `proc://`'s report: the transcript keeps it on the call, `handoff`, by the job's id
  until it is reported ended, as omp numbers a conversation's jobs from one again). The call is
  read from its conversation as an agent window reads it (the session's events while awake, else
  the journal: `src/omp/conversation-follow.js`), so a window kept in a layout still shows it after
  a reload or a sleep; a subagent's shell is read from the subagent's journal, which holds a call's
  output only once it has ended. **Ask** on selected text works as in a Subagent window, the
  question saying which command the quote is from. Opened from a shell's chip in the Running line
  of an agent window or a Subagent window; the phone shows the chips but opens no such window.
- Nothing pops up on hover but the top bar's Config, workspace and + Widget menus (`src/ui/hover-menu.js`:
  open while pointed at, pinned by a click) and a window's whole name where its tab or title cuts it short
  (`src/ui/full-name.js`): no tooltips (no `title` attributes), and no other
  menu opens by pointing. Controls named only by a symbol say what they are to screen readers (`aria-label`).
- Notes windows (the `scratchpad` widget): the pad's text fills the window, as a page; each new
  window, or the + after its title (a tab beside it), starts its own pad, and the window's title
  names it by its first line. **All notes** in the title bar reopens, starts or deletes a pad, and
  two windows (or tabs) on one pad stay in sync. Pads are
  Markdown files in `~/.cockpit/scratchpads/`; pasted or dropped
  screenshots and files are stored beside them and shown inline. Tab indents pad text
  as in the message box. An edit made
  elsewhere (the file itself, another tab) is never overwritten without asking.
- Pull request windows (the `github` widget): the agent window's **PRs** (in its title bar,
  shown while its directory is in a GitHub repository) lists the repository's pull requests; a
  click opens one as a tab of the agent window, dragging one places it where it is dropped. A
  pull request an agent's reply (or a pull request's own text) links, in any repository, or
  refers to as `owner/name#123` or `#123` (of the conversation's, or that pull request's,
  repository) drags out the same way, and dropped on a pull request window shows there (`src/github/pr-refs.js` finds them,
  `src/omp/markdown-dom.js` marks them, `src/github/pull-window.js` drags them; a click without
  a drag, on a link or on a `#123` whose repository is known, opens it on GitHub in a new tab); one named by its repository is read with `gh -R`, wherever it is
  checked out or not at all. A pull request window opened from the palette lists a directory's
  repository's pull requests (its latest 100) to pick one: open ones and drafts in full, each
  status in its own colour, merged and closed ones dimmed, narrowed to a status (any, open or
  draft, or one of them) and an author picked above the list, the window's own choice
  (`src/github/pull-filter.js`). Showing one, it
  shows the pull request's description and conversation, and its changes (`gh pr diff`,
  parsed in `src/github/diff.js`) with the comments on their lines. Highlighted text takes a
  **Comment** or a question (**Ask**, queued here instead of answered by `btw`), each cited by
  file and lines (or the comment it is in) and kept per pull request and browser until sent;
  **Send to agent** sends them, with a note of the reviewer's own, to the conversation the
  window was opened from (else the agent window used last) as one prompt. The daemon delivers
  it (`POST /api/deliver`, `daemon/deliver.js`): woken from its journal if asleep, queued after
  the turn (omp's `followUp`) if the agent works. **Bugbot** comments `bugbot go` on the pull
  request as the user and has the daemon watch for Cursor Bugbot's review
  (`daemon/bugbot.js`, polled every 30 s, given up after an hour, kept in
  `~/.cockpit/bugbot.json` across restarts); once posted, its findings with their places go to
  the conversation the same way, and every page shows how each request is doing. GitHub is
  reached only through the user's own `gh` (`daemon/github.js`); the tests' fake `gh` finds a
  repository named outright under `$FAKE_GH_ROOT/<owner>/<name>/`.
- File windows (the `file` widget): a text file to read and edit (Markdown, JSON, plain text,
  common code: `src/files/file-refs.js` lists the extensions), through the daemon (`GET /api/text`,
  its first 2 MiB; `PUT /api/text` saves). A path to one in an agent window's transcript (absolute, `~/`,
  relative, or a bare name; in text or alone in a code span; a `:42` after it names a line) is
  marked: a click shows it in the file window this screen used last, or opens one as a tab of the
  agent window, and a drag places one where it is dropped, or shows it in the file window it is
  dropped on (`src/files/file-window.js`). Either names the file in full, however the reply
  shortened its path: a relative path or a bare name is the file the conversation's file tools
  (omp's `read`, `write`, `edit` and searches) named whose path ends in it, nearest the message it
  is in (that message's calls and earlier ones, the latest first, then later ones:
  `src/omp/tool-files.js`), so a file in a worktree beside the conversation's directory opens, not
  the same name there; else it is in the conversation's directory. So is an Obsidian
  wiki link (`[[note]]`, `[[note#heading|label]]`, an embed `![[note]]`), shown by its label; not
  when `(` follows it (`[[1]](url)` is a link titled `[1]`), a letter or digit precedes it, or a
  space is just inside its brackets (code: `[[ -f "$x" ]]`, `x[["name"]]`, `a[[0, 2]]`). The
  daemon finds the file it names as Obsidian does (`GET /api/wiki`, `daemon/vaults.js`: a Markdown
  note unless an extension is given, any case; beside the linking text, then from the vault's top,
  then the shortest path ending in it; the first two are looked at directly, the vault listed only
  when neither is there; never outside the vault or in its hidden folders), in the vault the text
  is in (a folder holding `.obsidian/`, here or above); one it cannot find, or in text in no vault,
  is struck through. A dragged one's window asks the daemon itself (`wiki` and `from` in its
  params).
  The window shows the text with line numbers, the line asked for marked and scrolled to; Markdown, and CSV and TSV
  as a table (`src/files/csv.js`, drawn as a reply's tables are, with their Copy; the first 5000
  rows), show rendered unless a line is asked for, with **Source** / **Rendered** to switch (a
  rendered Markdown file's paths and wiki links open as a reply's do, read from its folder, so a
  vault is read from note to note); **Reload** reads it again,
  as showing it again does. Opened from the palette, it asks for a path. The source view is
  editable, the rendered one is not: **Save** (Cmd/Ctrl+S) writes the file in place, and only
  then; unsaved edits are kept per path for the page's life (a window showing that file again
  brings them back; leaving the page asks first). A save names the version it was edited from:
  if the file changed since (an agent wrote it), the window asks whose text stays. Only a file
  read whole and plain UTF-8 is editable (`editable`), so a save changes no byte not edited;
  `\r\n` line ends are kept.
- Terminal windows (the `terminal` widget): a real shell, the user's login shell (`$SHELL -l`) in
  a chosen directory, drawn by xterm.js in the app's colours and `--font-code`, and fitted to the
  window (its size goes to the shell, the last window resized setting it for all; a shell starts at
  the size its window draws it at, measured first, so its first prompt is drawn for it). It lives in its
  window: closing the window (×) ends it, as a terminal app's tab (the widget's `closed`; unless
  another window of the screen shows it), and there is no list of shells. The daemon runs it
  (`daemon/terminals.js`), so a reload, or the browser closed and opened again, ends nothing: the
  window keeps its terminal's id and directory in its settings, and shows it again with what it
  printed (its last 256 KiB, kept in parts at the size each was printed at and replayed so, as a
  window watching all along shows it). A new window offers the agent window's Directory field and
  recent directories; the + after its title opens another terminal as a tab, started in the same
  directory. A shell also ends when it exits (`exit`), and with the
  daemon: its windows then say so, with **New shell here** and **Another directory**. Keys typed
  in a terminal go to the shell, Ctrl+K and Tab included; those with Cmd stay the app's and the
  browser's (⌘K, copy, paste). Typing goes to the daemon one request at a time, so it arrives in
  order. The empty Pane widget is gone; a saved layout's Pane windows (they held nothing) are left
  out as the daemon reads it (`daemon/workspace.js`).
- Phone access (`daemon/remote.js`, the `remote` setting, **Phone access** in Config and in
  Setup): while on, a second listener on the Mac's Tailscale IPv4, at the daemon's port unless
  `--remote-port`, serves the same routes over HTTPS behind the whois gate (Invariants), the
  health check reading `tailscale status --json` every 30 s (Tailscale stopped: the listener
  stops and Config says why; running again, or a new address: it binds again). Its certificate
  is for that address, signed by a CA made for it whose private key is never kept
  (`daemon/phone-tls.js`, X.509 encoded there; `phone-tls.json` in the state directory,
  owner-only; issued again for a new address). Turning it on opens the phone setup
  (`src/ui/phone-setup.js`, a modal dialog; **Set up a phone** beside the switch opens it
  again, and it closes as Phone access goes off). It sends the phone that CA's certificate over
  Taildrop (`tailscale file cp`, to one of the owner's devices as `file cp --targets` lists
  them: `GET /api/remote/devices`, `POST /api/remote/certificate`; a phone holds the transfer
  until a folder for received files is picked in its Tailscale app, so a send waits up to 5
  minutes) and shows its SHA-256 fingerprint, then the sign-in QR code (`GET /api/remote`; all
  three loopback only, the QR code drawn by `uqr`), the URL and whose devices get in. Every
  Tailscale CLI call runs in a process group of its own, killed whole at its timeout: the Mac
  app's `tailscale` is a script that starts the real CLI as its child. On the tailnet `/` goes to `/phone` (`phone.html`, `src/phone.js`,
  `styles/phone.css`): the Sessions widget, then one Agent widget full screen, with a context
  of the page's own (no grid or workspace: one widget at a time),
  a top bar with Back, the conversation's name, **Show work** (the per-browser *Only prompts
  and responses*, on by default there) and the Agent window's Stop and ↑ ↓; it starts no agent, and
  hides what it has no use for (New, Forks, PRs, Archive, Pin, rewind, and Copy, shown only on
  hover). It links a web-app manifest (`app/phone.webmanifest`, its icons beside it, served
  like `src/`, as Chrome fetches it without cookies), so Chrome on Android installs the page as
  an app; it registers no service worker. Its daemon client is scoped (`useScopedDaemon`): the stream carries
  every session's status (`session` events, and the hub's `activity` summary of each awake one:
  working, asking, work running, name) but the events of only the conversations the page
  opened, each picked up where the page left it (`?follow=<id>:<seq>`); the desktop's Sessions
  window reads the same summaries instead of following every session's events. On a touch
  screen an Agent window takes a tap for reading (it focuses nothing, so it opens no keyboard
  and wakes nothing), Enter is a new line (Send sends), and a visible, focused page counts as
  reading it; a history replayed after `subscribe` (the phone's stream reopening) counts as
  history, so an old `set_editor_text` never fills the box. JSON answers of 64 KiB or more are
  gzipped for a client that accepts it.
- Stats (the top bar's chart icon, `src/ui/stats.js`): how hooked the user is, in a modal dialog
  floating over the workbench as Spotlight does (by the owner's choice, not a grid widget; Esc or
  a click outside closes it). An addiction score for fun (`src/stats/derive.js` `addiction`), then
  groups by who acts on whom (You → Agents, Agents → You, Agents → Models, Agents → Tools, You →
  Cockpit, You → Phone), when (a calendar of 26 weeks, a weekday × hour punch card, streaks) and
  where (projects, costliest conversations), and records; each group names its source, and a tile
  Cockpit counted itself is marked ◦. Charts are SVG of the app's own (`src/stats/charts.js`, no
  Vega): nothing pops up, so each card's caption names what the pointer is on. It asks `GET
  /api/stats` as it opens and every 15 s while open and the page is visible; closed, nothing runs.
  Two sources (`daemon/stats.js`): the daemon's counts, from the day it began counting, in total and
  per local day for 400 days (`~/.cockpit/stats.json`, written at most once a minute and as the
  daemon stops; a count is a map update): every API answer that is not an error by method and
  route (`GET /api/stream`), the phone's again under `phone:`, each command windows send an agent
  by kind (`rpc:prompt`, `rpc:steer`, `rpc:branch`…), sessions launched and ended, dialogs
  agents opened, windows new to every workspace by widget, time agents worked and waited on their
  user, news read and how long it waited, and peaks (`max:`); and omp's journals, all time, read
  by a worker (`daemon/stats-journals.js`) so the daemon's thread never parses them: each journal
  read on from where the last look stopped, what it held kept in `~/.cockpit/stats-journals.json`
  (a cold first look at 1.7 GB takes seconds, later ones tens of milliseconds), every entry counted
  once by its id and time (forks and rewinds copy their source's entries, and forking copies the
  subagent journals whole), prompts only from conversations' own journals, a turn's time as the
  agent's active time (waits capped at 30 min), and Cockpit's records (annotations, `/btw`
  answers, plans, decision reviews, forks) as the state directory holds them. The worker ends three
  minutes after the last report. Costs are omp's own estimate in each request's `usage`.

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
- **At the start of every session, read `RISKS.md`.** For each threshold, decide
  from the repo's current state whether it has been crossed. If one has, tell the
  owner and propose the fix before other work. When a risk is fixed, delete its
  entry.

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

The sections above are hand-written. A change that alters what the app does,
its constraints, or how to work on it updates them **in the same commit**; in
particular, move a capability into "Current state" when it ships.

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
- `daemon/problems.js` — Problems agents report: through the `report_problem` tool the daemon gives every omp it launches (omp's RPC host tools: omp-session.js `HostTools`), an agent tells its user about a problem with its task or its environment it cannot fix itself (a missing file, a login that fails, a tool that returns nothing).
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
- `timeline` — Timeline: Conversations with news to read, agents at work and their subagents, the problems they reported, and the prompts they scheduled: drag a label out to archive, dismiss or delete it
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
- `bun run test` — `bun test`
- `bun run test:coverage` — `bun test --coverage`
- `bun run typecheck` — `tsc -p .`
- `bun run claude-md` — `bun scripts/update-claude-md.js`
- `bun run claude-md:check` — `bun scripts/update-claude-md.js --check`
- `bun run prepare` — `git config core.hooksPath .githooks`

### Test suites

`tests/annotation-marks.test.js`, `tests/compute-layout.test.js`, `tests/daemon.test.js`, `tests/drop-zone.test.js`, `tests/frame-decoder.test.js`, `tests/gatherer-guard.test.js`, `tests/grid-model.test.js`, `tests/markdown.test.js`, `tests/neighbors.test.js`, `tests/omp-transcript.test.js`, `tests/phone-tls.test.js`, `tests/plans.test.js`, `tests/quote-check.test.js`, `tests/recaps.test.js`, `tests/remote.test.js`, `tests/snap.test.js`, `tests/stats.test.js`, `tests/subagents.test.js`, `tests/tool-files.test.js`, `tests/updates.test.js`, `tests/vaults.test.js`, `tests/workspaces.test.js`

<!-- END GENERATED -->
