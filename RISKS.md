# Deferred risks

Risks that do not bite at the current stage, filed under the threshold at which
they do. Policy is in `CLAUDE.md` ("How we decide"). In short: read the section
whose threshold a change approaches (omp's, the largest, in the part for what you
change, or whole when omp itself is upgraded). `bun run risks` measures the thresholds
a machine can, reading their numbers from the headings below, so keep those headings' form;
the daemon measures them too, and the top bar names a crossed one while Config's *Risk notices* is
on and its user has not dismissed it (`bun run risks` reports it either way). A crossed threshold
is raised with the owner before other work. A fixed risk is deleted from this file.

Each entry gives: what goes wrong, and the planned response once the threshold is reached.

## When a telemetry feature is built

- **Model-call proxy misses some traffic.** The "data sent to providers" view
  works by pointing omp's provider base URLs at the daemon's proxy. Providers
  that cannot be redirected that way (OAuth/subscription logins, hard-coded
  endpoints) would bypass it, and the view would show less than was sent.
  *Response:* check each provider omp is configured with; try `omp
  auth-gateway` (an HTTP forward proxy) as the single choke point; label a
  provider that is not covered as uncovered in the UI instead of showing it empty.
- **File-read tracking needs root.** Reads are invisible to FSEvents. On macOS
  they need `eslogger` (root plus Full Disk Access); on Linux, eBPF or fanotify.
  *Response:* a separate, minimal, opt-in helper that only streams events to the
  daemon. The daemon itself never runs as root. Read views say when the helper
  is off.
- **The telemetry store grows without bound.** Prompts, responses and file
  events add up quickly. The daemon's event log keeps only what windows still need
  (`src/omp/event-log.js`): about the size of the awake conversations. A store that
  keeps every event for telemetry views would not be so bounded. *Response:*
  retention by age and size, set by the user, and keep it out of the page's replay.

## When the daemon restarts start costing work

- **A daemon restart interrupts running agents.** omp runs as a child of the
  daemon, so a restart ends every session. An agent pane can resume the
  conversation (`omp --resume`), but a turn that was running is lost.
  *Response:* relaunch with `omp --restore <session.jsonl>`, which also resumes
  the interrupted turn and its subagents; supervise outside the daemon only if
  that is not enough.

## When agents' default model changes from claude-opus-5-5

- **Instructions weighed for one model stop fitting the next.** CLAUDE.md, the prompt the daemon
  appends for every agent (`daemon/omp-session.js`), the host tools' descriptions and the deep
  research skill were last cut down for Claude Opus 5.5 (December 2026). A stronger model needs
  fewer of them, and each one kept is paid for in every session and can hold the model to a
  worse way of working; a weaker model may need one back. The threshold is crossed when omp's
  default model (`omp config get modelRoles`) is another. *Response:* delete, do not only stop
  adding. For each section of CLAUDE.md and each of those prompts, remove it on a branch, run
  `bun run context-eval origin/main` (with a question that depends on it, added first if none
  does), and delete it for good when the answers stay right and the tool calls do not grow. Then
  look at what the new model's agents read and ask in their journals, and write its name here.

## When agent sessions on this machine start above 60K tokens

- **What every session loads grows without anyone choosing it.** A session's first model request
  carries omp's system prompt and tools, the skills and MCP servers it lists, the user's global
  instructions and memory, and the project's own instructions. All but the last are the same for
  every project, and only CLAUDE.md has a budget (`claude-md:check`). In December 2026 sessions
  started at a median 48.5K tokens (108 sessions in 14 days, most in projects with instructions of
  their own); in a checkout without any, 32K. Measured as the median first request of every
  session started on this machine in the last 14 days (omp's journals and Cockpit's archive),
  forks and rewinds left out. *Response:* compare the projects' own medians first (two weeks
  spent mostly in a project with long instructions of its own raise it with nothing grown); then
  find what grew (a recent session's first request against an older one's: skills, MCP servers,
  memory, the appended prompt), cut it or turn it off for the projects that do not use it, and
  raise this number only with the owner.

## When omp is upgraded past 19.4.9

omp is installed on its own, not pinned by the workbench (`install.sh` and Setup want 19.4.9 or
later, `OMP_MIN` in `daemon/setup.js`); the threshold is crossed when the omp the daemon runs (on
PATH, or `--omp`/`COCKPIT_OMP`) is newer. The daemon prints its version at start. 19.4.9 was
checked against 19.4.0's source for every entry below, and live, run as the daemon runs it, with
Claude Haiku 4.5: startup and setup, `get_state`, a turn with parallel `bash`, `todo` and host
tool calls, an abort, `btw` with a follow-up, `/rename` (typed, and the daemon's own) and `/dirs`,
`compact` and a no-op `/compact`, `branch`, `--resume` and `--fork`, a follow-up prompt idle and
while busy, a backgrounded shell with a long output, the decision reviewer, Spotlight's `omp -p`,
deep research's gatherer guard, `omp models --json`, `omp login`'s provider list and
`omp skill list --json`. Replayed through the transcript, nothing was unrecognised. Checked live
on 19.4.0 only: models and thinking levels, RPC `bash`, `@` attachments, and the `ask` tool's
`form` answered, refused and cancelled. Not checked live on
19.4.9: subagents, revivals, notices, `set_editor_text`, `confirm` dialogs, automatic retries,
image attachments and `pythonExecution`. omp 18.20.2 announced itself to Anthropic as Claude Code 2.1.321, which
Claude Fable 5.2 needs (18.12.3's 2.1.280 was refused).

### The fake omp: any change to what the daemon reads from omp

- **The fake omp drifts from the real one.** `tests/fixtures/fake-omp.js`
  copies frame shapes recorded from omp 18.19.0 with a working model, checked against a recording
  of omp 19.4.9: startup, setup
  commands, `get_state`, models, thinking levels, login providers, answered turns (an
  assistant `message_start` holding only the first piece streamed, each block's
  `*_start`/`*_end` carrying it as `block`, `toolcall_delta`), `bash`, `todo` and host
  tool calls, aborts, `btw` with a follow-up, builtin `/rename` (answered first, then
  `session_info_update` and its output) and `/dirs`, `compact` (now between
  `manual_compaction_start` and `_end`), `branch` (a new journal whose header names the
  old one by path), `--resume` and `--fork` (the fork's header names its source by id). Its
  `ask` tool is omp 19.4.9's: one `form` request carrying the model's HTML (19.4.0 sends it
  before `tool_execution_start`, the fake after), answered with `data`; a reply of the wrong shape
  fails the call (`Form field "x" must carry …`) and the turn goes on, a cancel fails it and aborts
  the turn. The `ask` dialog method is now only an extension's `ui.askDialog`. Where omp 19 differs
  from the rest, the transcript reads both: an assistant `message_start` held the whole first
  block on 19.4.0 (19.4.9 sends the first piece, as the fake does), each `*_end` carries its
  `content` too, `tool_execution_start` has no `intent`, omp runs one message's several tool
  calls at once (their `tool_execution_*` interleaved, `host_tool_call` before its call's
  `tool_execution_start`) where the fake makes one call per message, and a
  background job's `tool_execution_update`s go on after its `tool_execution_end`, its
  `async-result` delivery (`attribution: 'agent'`) starting an agent turn of its own. Subagents,
  revivals, notices and `set_editor_text` keep the shapes of 18.12.6's source and earlier
  recordings. The fake writes its journals flat, which the daemon reads as one path. Tests stay
  green while a newer omp sends something else. *Response:* re-record a session with the real omp
  (with a working model, so those turn frames are recorded too), diff its frame and message types
  against the fake, update the fake and this version number.

### Session upkeep: titles, compaction, unread marks

- **Auto-titles lean on omp's `/rename`.** Once a prompt of an untitled session is in its
  conversation (its user `message_end`), the daemon sends `/rename` with no title, and again with
  each prompt until the session is named. That relies on omp generating a title for it in the
  background in RPC mode while the turn runs, reporting it with `session_info_update`, and saving
  it as a user title, which omp's own retitling on a todo replan never replaces (checked live
  against 19.4.9). omp may also name an untitled session itself on a replan, with no
  `session_info_update`: `get_state`'s `sessionName` shows it. A change shows up as sessions that
  stay untitled (they keep showing their first prompt). A title model may also decline to name
  one (`<title/>`; omp logs `model-returned-none`): on 19.4.9, Claude Haiku 4.5 declined "what is a
  Bloom filter?", which the default title model named, so which model omp titles with matters,
  not the protocol. The daemon does not read `session_settled`, which since 19.4.9 also follows a
  `get_state` that found the session busy. *Response:* re-read omp's
  `slash-commands/builtin-lifecycle.ts` (`handleRename`) and `session/agent-session.ts`
  (`renameTitle`, `#scheduleTitleRefresh`), then update `daemon/omp-session.js` and the fake.

- **Plain titles lean on omp's `--config` overlay and `title.icons`.** Every session is launched
  with `--config daemon/omp-overlay.yml`, whose `title.icons: boring` keeps generated titles
  free of title cards (an icon and an ALL-CAPS code before the title). Checked live against
  19.4.9: `/rename` gave "Explain what a Bloom filter is" with the overlay and a Nerd Font icon
  plus "BLOOM: Explain Bloom filter concept" without (`title.icons` defaults to `nf+emoji`). A
  change shows up as new sessions titled with an icon and a
  code again, or omp refusing to start ("Config overlay not found" / "must be a YAML mapping").
  *Response:* check `omp --help` (`--config`) and `omp config list` (`title.icons`), and update
  the overlay's keys.

- **Idle compaction leans on omp's usage and `compact`.** `daemon/idle-compaction.js`
  (checked against 18.12.6's source) reads the cache entry from an assistant
  `message_end`'s `usage.cttl.ephemeral1h`, times it from that message's `message_start`,
  and sends RPC `compact`, whose answer carries the summary (18.19.0 also brackets it with
  `manual_compaction_start` and `_end`, which the transcript passes over: the daemon notes the
  compaction itself). omp 18.19.0 moved its idle compaction into the session
  (`session/idle-maintenance.ts`), but only its TUI turns it on
  (`AgentSession.enableIdleMaintenance`, called from `modes/interactive-mode.ts`), so an RPC
  session is still compacted by the daemon alone (so on 19.4.9: only the TUI and its thread views
  call it, and `session/idle-maintenance.ts` is unchanged since 19.4.0). omp 19.4.0 compacts with
  `snapcompact` (where the user's omp settings leave it): the history goes onto images kept as
  blobs, with no model call, so the warm cache saves that compaction nothing, and its `summary` is
  a preamble for the model (the note shows `shortSummary`). A change shows up as long sessions never
  compacted, or compacted twice. *Response:* re-read `session/cache-warmer.ts`,
  `session/idle-maintenance.ts` and `modes/rpc/rpc-mode.ts` (`compact`, and whether it calls
  `enableIdleMaintenance`); once omp runs idle compaction over RPC, drop the daemon's in favour
  of omp's.
- **Unread marks lean on omp's conversation id.** A session's mark is kept under
  `get_state`'s `sessionId`, which must be its journal header's `id` (what the Sessions
  window lists a past session by), also when resumed (`SessionManager` sets it from the
  header); both held live on 19.4.9 (the journal may open with a `title` record before the
  `session` header). A change shows up as a session that is unread while it runs but read once it
  stops, or the reverse. *Response:* re-read `session/session-manager.ts`
  (`#applyEntries`) and `modes/rpc/rpc-mode.ts` (`get_state`), then update
  `daemon/omp-session.js` and the fake.

### Journals: the Sessions window, asleep conversations, the archive

- **The Sessions window reads omp's private journal format.** `daemon/history.js`
  parses `~/.omp/agent/sessions/<project>/*.jsonl` directly (the `title` and
  `session` records, user messages and their `attribution`); omp has no rpc for
  listing past sessions. Journals omp 19.4.9 wrote list with their title, directory and
  prompts. A format change shows up as sessions with no title,
  no directory, or missing from the list. *Response:* compare a fresh journal
  with the journal fixtures in `tests/daemon.test.js` and update both.

- **The session-start threshold reads the head of every recent journal.** `daemon/risks.js`
  takes a session's start from its file name (`<ISO time, dashes for colons>_<id>.jsonl`),
  leaves out a fork or rewind by its `session` record's `parentSession`, and counts the first
  assistant message's `usage` (`input`, `cacheRead`, `cacheWrite`) within the first 256 KB. A
  change shows up as "no agent sessions in the last 14 days" when there are some, or a median
  far from what a session's first request shows in omp. Checked against omp 19.4.9's journals.
  *Response:* compare a fresh journal's head with what `sessionStart` reads and update it.

- **An asleep conversation is read from its journal as omp would resume it.**
  `daemon/conversation.js` follows the entry tree (`id`/`parentId`) from the newest
  entry and turns the path into messages as omp's session context does
  (`message`, `custom_message`, `branch_summary`, `compaction`); on 19.4.9 a fresh journal, a
  rewound one and compacted ones drew the same transcript from `conversationOf` as from omp's
  `get_messages` (which keeps tool results marked `useless`: so does `conversationOf`). A change
  shows up as a window whose conversation looks
  different asleep than awake, or a rewind that misses its prompt after waking (the
  pending rewind is found again by its place and text). omp's own `get_messages`
  leaves out every reply that ended aborted or in error ("Previous OMP process exited
  before completing the turn", an interrupted reply even with text or thinking, an empty provider
  error), with its tool results; asleep, the window shows them. An empty
  `branch_summary`, which omp writes for a turn it discards, is none, in omp's context and
  in `conversationOf`. Around a compaction, `get_messages` puts the summary first and
  `conversationOf` where it happened. *Response:* resume a
  journal with `omp --mode rpc-ui --resume` on a copy, compare `get_messages` with
  `conversationOf`, and update `daemon/conversation.js`. A rewind (`branch`)
  moving the session onto a new journal is omp 19.4.9's behaviour too; if it
  rewinds in place again, `onRewound` never fires and nothing is archived.

- **Archiving leans on omp's session layout, and `omp gc` cannot see the archive.**
  Archive moves `<project>/<name>.jsonl` and the `<project>/<name>/` folder beside it
  (subagent sessions, artifacts), the same pair omp's own `omp gc` archive moves; the
  inert `.<name>.jsonl.lock.os` sidecar stays. If omp starts keeping more per session
  elsewhere, an archived session leaves that behind. And `omp gc --apply` keeps only
  blobs (`blob:sha256:` references: large images, and since omp 19 every `snapcompact`
  compaction's pages) that journals in omp's sessions
  or its own archive name, so it may delete blobs a session archived here still uses:
  restored, it would show those as missing. `omp gc` never runs by itself. Archiving
  checks only the daemon's own sessions, so a session open in omp in another terminal
  can be archived; that omp then writes on into the moved file or starts a new one at
  the old path (nothing is lost, but the conversation may be split). Unchanged on omp 19.4.9,
  which keeps every per-session file inside `<name>/` (`session/artifacts-dir-entries.ts`).
  *Response:* re-read `cli/gc-cli.ts` (`moveSessionWithArtifacts`, `runBlobGc`),
  `session/artifacts-dir-entries.ts` and `session/session-storage.ts`; if blobs matter, register archived
  journals with omp or archive into omp's own `archive/sessions/`.

### Agent windows: what they ask, send and draw

- **The agent's questions lean on omp's form reader.** An `ask` call's `form` request carries the
  model's HTML, and the Agent window draws it with `src/omp/html-form.js`: omp 19.4.9's
  `tools/html-form/parse.ts` and `data.ts`, ported (19.4.9 labels a radio or checkbox group running
  down a table column by its rows' text, not its column header),
  answer against (which controls make one field, which give an array, which get an Other) and
  answers in the shape `parseFormDialogResponse` (`modes/rpc/rpc-mode.ts`) accepts. The tree comes
  from the browser's parser, after the character references are made the ones omp's own (pi-utils
  `dom/parser.ts`) decodes. On 15 tricky forms the port read what omp's reader did, field for
  field, and live answers (an Other in a radio and in a checkbox group, a select, a multiple
  select, a number past its `max`, a textarea, a date, a lone checkbox, a `<booldeck>`) were all
  accepted. Malformed HTML can still read differently: the browser moves a control written
  straight in a table row (not a cell) or in a `<select>` out of it, and empties a `<form>` written
  straight in a `<table>`, where omp's lenient parser keeps them. A change shows up as an answer
  omp refuses (the call fails with `Form field "x" must carry …`, `carries unexpected value` or
  `carries unknown field`), a field missing from the card, or a new element shown as plain text.
  *Response:* diff omp's `tools/html-form/parse.ts`, `data.ts`, `parseFormDialogResponse` and
  pi-utils' `dom/parser.ts` (`NAMED_ENTITIES`, `decodeEntities`) at the new version against
  19.4.9's, and port the change.

- **Attachments, `@` mentions, Ask, Fork, `!` commands, the responses-only view, window names and todo progress lean on omp internals.** Attachments rely on `@"<absolute path>"` mentions
  being read when a prompt starts a turn; `@` mentions typed in the draft also rely on a
  bare `@path` ending at whitespace or `@`, with quotes, brackets and sentence
  punctuation trimmed from its ends (a path that would lose any is sent quoted), and on
  relative and `~/` paths resolving against the session's directory (`resolveReadPath`). Since
  19.4.9 omp skips a mention starting `@s:` (any case, quoted too) as a secrets mention, so a
  relative path starting `s:` must be written `./s:…`. Text Cockpit did not write (Telegram
  messages, PR titles and quotes, Bugbot findings, helpers' inputs) relies on a mention starting
  only at the start or after white space, `(`, `[`, `{`, `<` or a quote, so a word joiner before
  its `@` keeps omp from attaching the file it names (`src/omp/defuse-mentions.js`); a change
  there shows up as nothing, until a planted `@path` attaches. Ask relies on the `btw` / `btw_cancel`
  commands and the `btw_record` / `btw_delta` frames, and on `btw` answering from
  an ephemeral turn that leaves the session's history alone. Its follow-ups rely on
  `btw` with a `recordId` appending a turn to that topic's record (the record is the
  first turn, `followUps` the later ones, newest last), on its response carrying that
  record, on `btw_delta` streaming into the newest turn, and on omp replaying the
  topic's earlier turns as context. A shell command's progress guesses
  (`src/omp/shell-progress.js`, `daemon/omp-session.js` `sideQuestion`) rely on omp refusing
  a second `btw` while one runs (not queueing it), on `btw_cancel` overtaking the command
  queue, and on a `btw` sent once that cancel has answered being taken; a change shows up as a
  progress bar that never moves, or as Ask or `/btw` refused with "A /btw question is still
  running" while a Shell command window shows progress. Fork relies on
  `omp --fork <file>` copying the journal into a new one (new id, copied title)
  without touching the source, on the forked process streaming none of the copied
  history (the daemon fetches it with `get_messages` before the session is ready, as for `--resume`), and on omp
  writing a new session's journal only once it holds a model reply (until then
  the Fork button is off). `!` commands rely on
  RPC `bash` running at once even mid-turn (it is dispatched outside the command
  queue), answering with its output, and on the `bashExecution` message omp records
  for it (after the turn, if one was running) carrying the same command text. The
  Config panel's "only prompts and responses" relies on an assistant message that
  wants tools ending with `stopReason: 'toolUse'`, on `agent_end` with `yielded`
  marking the hand-back, on messages omp injects being user messages with
  `attribution: 'agent'` (or `synthetic`), and on `bashExecution` /
  `pythonExecution` messages coming only from the user's own `!` commands (Up in
  the message box recalls those too). Window names rely on `get_state`'s
  `sessionName` and `session_info_update`'s `title`. The toolbar's progress relies
  on every `todo` tool result carrying the agent's whole list in `details.phases`
  (`details.op` is `view` for a read), on `get_state`'s `todoPhases`, and on
  `todo_auto_clear` meaning the list changed. The toolbar's Sign in relies on
  `get_login_providers` listing the providers omp logs in to with `authenticated`,
  and on omp starting with, or switching to, only a model whose provider has
  credentials (with none, `omp --mode rpc-ui` exits: "No default model selected"). A
  change shows up as files
  that reach the model only as a bare path (or, for a typed `@` mention, not at all), side answers that never arrive or turn
  up in the chat, follow-ups answered under the wrong question or without knowing
  what was asked before, a forked pane that opens empty or shows its history twice, a
  Fork button that stays off with the journal on disk (or is on without it, and the
  daemon refuses the fork: `fork is not an existing file`), `!` runs that wait for
  the turn to end or show twice, a responses-only pane that shows tool work,
  drops a final reply or never stops "Working…", windows that stay unnamed, a
  progress bar that never shows or lags the agent's list, or a Sign in button shown
  while logged in (or missing while a login is needed). *Response:* re-read
  omp's `utils/file-mentions.ts`,
  `modes/rpc/rpc-btw.ts`, `session/btw-turn.ts`, `session/btw-history.ts`,
  `modes/rpc/rpc-mode.ts` (`BACKGROUND_COMMANDS`, `bash`, `get_state`), `session/bash-runner.ts`,
  `tools/todo.ts`,
  and `main.ts` (`createSessionManager`) with `session/session-manager.ts` (`forkFrom`,
  `#shouldHaveSessionFile`) (in `packages/coding-agent/src/` of
  github.com/can1357/oh-my-pi at the installed version's tag) and `StopReason` in
  `packages/ai/src/types.ts`, then update `daemon/omp-session.js`,
  `src/omp/message.js`, `src/omp/file-mention.js`, `src/omp/defuse-mentions.js`,
  `src/omp/transcript.js`, `src/omp/todos.js`, `src/omp/shell-progress.js`,
  `src/omp/visibility.js`, `src/widgets/omp.js` and the fake.

- **The Shell command window leans on omp's shell tools and job reports.** `src/widgets/shell.js`
  shows a `bash` call's `command` and an `eval` call's `code` and `language` (19.4.9's arguments;
  `bash` has no `cwd`), its output from `tool_execution_update`'s `partialResult` (all of it so
  far) and its result; for a call handed off (`details.async.jobId` on its result), what its job
  printed from its progress frames, which go on after its call has ended and carry all of a long
  output, the `async-result` message that names the job (`details.jobs[].jobId`, the text between
  `<system-notice>` tags) or a `wait`'s or `proc://`'s record of it (`id`, `status`,
  `resultText`), as 19.4.9's journals have them, checked live (`src/omp/transcript.js`
  `handoff`). omp names a job from its command (`sh-1`, `bun-test`; `bg_1` on 19.4.0), and a woken
  conversation may name one again, so a job is matched to the latest call it was handed off from.
  A subagent's shell shows no output until it ends: its journal holds none. A change
  shows up as a window with no command, a background shell that stays "Running in the background"
  or "Stopped" after it ended, or one whose output is another job's. *Response:* run a short and
  a backgrounded shell in a session, compare the frames and the journal with `noteJobs` and
  `endJobs`, and update them and the fake.

- **Shortened paths in replies lean on omp's file tools' arguments.** `src/omp/tool-files.js`
  finds the files a conversation worked on in its tool calls as 19.4.0's and 19.4.9's journals have them: the
  `path` of `read`, `write`, `edit`, `grep`, `glob`, `ast_grep` and `ast_edit` (a `;` list, a read's
  selector after it, a hashline header's brackets and tag around it), and the `[path#TAG]` headers
  of a hashline `edit`'s `input`. A change shows up as a shortened path in a reply that opens the
  conversation directory's file, or is struck through, though the agent worked on one elsewhere.
  *Response:* re-read omp's `tools/path-utils.ts` (`splitPathAndSel`, the `;` list),
  `tools/hashline-header-path.ts` and `edit/schemas.ts`, then update `tool-files.js` and
  `tests/tool-files.test.js`. `daemon/connector-usage.js` reads the files an agent's `write` or
  `edit` changed through it too (which conversation added an MCP server or skill), so check
  `tests/connectors.test.js` as well.
- **The phone's lock lets omp's read commands through.** `READ_COMMANDS` (`daemon/omp-session.js`)
  names the `get_*` commands the windows send, which the phone's page may send without the
  passkey; every other command asks for it. In omp 19.4.9 each only reads (`modes/rpc/rpc-mode.ts`).
  A change that makes one write shows up nowhere. *Response:* on an upgrade, check that each
  command in the set still only reads, and add a new read the windows send only once it does.
- **A new conversation's effort leans on omp's `--thinking` and `set_thinking_level`.** The daemon
  remembers the level last picked in an agent window (`thinkingLevel`, `daemon/settings.js`) and
  launches only new conversations with `--thinking` (`daemon/omp-session.js`), as the flag outranks
  the level a resumed or forked journal holds (19.4.9; `sdk.ts` `pickInitialThinkingLevel` in
  18.20.2). Its levels are copied from `omp --help` (`THINKING_LEVELS`). A change shows up as new
  conversations failing with omp's flag error (a level omp dropped), a level not remembered (one
  omp added), or a resumed conversation changing effort. *Response:* compare `omp --help`'s
  `--thinking` list with `THINKING_LEVELS`, and re-read `pickInitialThinkingLevel` and rpc-mode's
  `set_thinking_level` (if it starts saving omp's default, drop the setting).

### Prompts and tools from the daemon: deliveries, `schedule`, `report_problem`, `connectors`

- **Messages from outside an agent window lean on `prompt`'s `streamingBehavior`.** The pull
  request window's review, Bugbot's findings and scheduled prompts reach a conversation through the daemon
  (`daemon/deliver.js`) as a `prompt` with `streamingBehavior: 'followUp'`, which omp
  runs at once when idle and queues after the turn while the agent works (on 19.4.9 live, one
  sent idle ran at once and one sent mid-turn was queued and ran after the turn). A change shows up as
  a review refused mid-turn ("Agent is already processing") or one that interrupts the turn.
  *Response:* re-read `session/agent-session.ts` (`prompt`) and update `deliver.js`.

- **Quiet scheduled runs lean on omp starting a turn before its prompt.** The hub (`daemon/hub.js`)
  counts a turn's prompts from omp's `agent_start` to the `agent_end` that hands the turn back,
  and marks nothing unread for a turn whose prompts were all quiet scheduled runs
  (`src/omp/scheduled-runs.js` `quietTurn`); a prompt taken mid-turn (`followUp`) joins the turn
  under way, so the user's own prompt in it still marks it. That needs `agent_start` before the
  prompt's `message_start`, as the fake omp sends them and omp 19.4.9 did live; and a turn that
  waits on a background job (`agent_end` with `awaitingAsyncWork`, omp's `agent_pause`) to carry
  on as the same turn once its result comes. A change fails safe: a turn whose prompts the hub
  did not see is not quiet, and marks unread as any turn does; quiet runs then show up as unread
  conversations again. *Response:* re-read omp's agent loop (`agent_start`, follow-ups,
  `agent_pause`) and where `hub.js` sets `turnFrom` and `resumes`.

- **Scheduled prompts and reported problems lean on omp's RPC host tools.** Every agent's `schedule`
  and `report_problem` tools are host tools (`daemon/schedule.js`, `daemon/problems.js`,
  `daemon/omp-session.js`): sent with `set_host_tools` as the session is set
  up (`loadMode: 'essential'`, so it is in the agent's own tools rather than behind tool discovery),
  called through `host_tool_call` (`id`, `toolCallId`, `toolName`, `arguments`) and answered with
  `host_tool_result` (`{ content, details }`, `isError`), as omp 18.10.3's `modes/rpc/host-tools.ts`
  and `rpc-types.ts` have them; a live 18.10.3 session accepted the tool and called it unprompted
  for a CI check, and live 18.19.0 and 19.4.9 ones called it with the same frames. The fake omp's frames follow that source. A change shows up as a `set_host_tools
  failed` note in every agent window, or an agent whose schedule calls never answer. *Response:*
  re-read those files and `tools/essential-tools.ts`, then update `omp-session.js` and the fake.

- **Connector choices lean on omp's config overlays, its MCP scoping and its journal shapes.**
  The Connectors window (`daemon/connectors.js`) applies a project's choices as one more
  `--config` overlay after `daemon/omp-overlay.yml`, as omp 19.4.9 documents (omp://config-usage.md
  "Layers": later overlays win; omp://mcp-config.md "Scoping a session to named servers"):
  `mcp.allowedServers` loads only the servers named while it is non-empty and skips a name no
  source defines, which is how every server is turned off (`cockpit-no-mcp-server`); an overlay's
  `skills.ignoredSkills` replaces the list below it, so the daemon copies the directory's own in;
  `o2ctl mcp mount <name>` ignores the allow list, which is how an agent uses a server it just
  turned on. omp has no command listing MCP servers unconnected, so `daemon/omp-catalog.js` reads
  the files omp://mcp-config.md lists (not Codex's, OpenCode's, plugins' or extension packages':
  while any server is off, a server from those is left out too); skills come from
  `omp skill list --json`, run again with `PI_CONFIG_FILES` emptying the lists that turn skills
  off. Uses are counted by the Stats reader (`daemon/stats-journals.js`, in its worker, subagents
  included), from the journal shapes `daemon/connector-usage.js` knows: MCP tools as bash
  commands `mcp__<server>_<tool>`, `tool.mcp__…` in eval, `xd://mcp__…` paths, skills as
  `skill://<name>` and `/skill:<name>`; live 19.4.9 sessions wrote these. A change shows up as
  a server turned off that an agent still has (or every server gone), skills the user turned off
  in omp coming back in Cockpit's agents, a server or skill missing from the window, or usage
  counts of 0 for what agents plainly use. *Response:* re-read those docs and omp's `mcp/config.ts`,
  `discovery/mcp-json.ts` and `extensibility/skills.ts`, then update `connectors.js`,
  `omp-catalog.js` and `connector-usage.js`.

### One-shot `omp -p` runs and extensions: Spotlight's Ask, decision reviews, deep research, memory

- **Spotlight's Ask leans on `omp -p` with `--only-mcp`, `--tools`, `-e` and `--auto-approve`, and on its guard.** `daemon/model-helper.js` runs it
  with `--no-session --no-extensions --only-mcp cockpit-no-mcp-server --tools read,grep,glob -e daemon/ask-guard.js --auto-approve --thinking low`
  in a temporary directory holding `index.tsv`, the folders it may read in `COCKPIT_ASK_ROOTS`. `daemon/ask.js` reads the
  conversations it names from `CONVERSATION: <path>` lines in its answer. 19.4.9 refuses `--no-tools` beside `-e`, so the
  guard is what keeps the agent to reads: `--tools` alone limits only omp's built-in tools (19.4.9 live: the user's Railway,
  Linear and BitGo write tools were offered), `--only-mcp` with a name no source defines loads no MCP server, and the guard
  answers `tool_call` with `{ block, reason }` for any tool but read, grep and glob and for any `input.path` not one file or
  folder written in full inside those folders (`daemon/omp-paths.js`: no list, glob, quote, leading `@`, URL or internal URL;
  19.4.9 live: `-e` loaded beside `--no-extensions`, the tools offered were read, grep, glob and `report_issue`, a read of
  `https://example.com/` and of `/etc/hosts` were refused and one of `index.tsv` answered). If omp stops loading `-e` there,
  offers a tool the guard does not see, or reads a new kind of list or URL in one path, planted text in a journal could have
  the agent read a private file and send it out in a web address; if read-only tools start asking for approval in print mode,
  every question hangs until its three-minute timeout. *Response:* re-read `main.ts` (print mode, `--tools`, `--only-mcp`,
  `-e`, `--no-extensions`, `--auto-approve`), `tools/path-utils.ts` and `tools/read.ts`, and check a question still answers
  while a read of a web address and of a file outside the journals is refused.

- **Deep research leans on omp's extension packages, extension events and read tool.** `/research`
  runs on `daemon/research/`, given to every omp with `-e`: omp 18.20.2 takes the directory as an
  extension package, with the skill in `skills/`, the subagent in `agents/`, and `gatherer-guard.js`
  loaded into every session and subagent. The guard knows a gatherer by `ctx.agent` (`kind: 'sub'`,
  `name: 'research-gatherer'`), refuses any tool but `web_search`, `read`, `write` and `yield` (omp's
  subagent hand-back) and any `read` or `write` (`input.path`) it does not allow by answering `tool_call`
  with `{ block, reason }`, refuses any path omp's `read` would take as a list or rewrite (`;`, `,`,
  white space, quotes, a leading `@`, globs, a path not written in full), learns the artifacts
  its reads keep from `tool_result`'s `details.meta.truncation.artifactId`, and replaces a read's result
  (`{ content, isError }` from `tool_result`) whose `details.finalUrl`, after redirects, is not the public web
  or whose name DNS gives an address of the Mac's own or its networks (a lookup of its own, so a name that
  answers differently from one lookup to the next can still slip by; the request itself was made). Each gatherer's budget is
  omp's `task.agentSoftRequestBudget`. The quote check reads through the lead's `tool.read` in `eval`:
  `{ text, details }` (the text alone without details), `details.method` naming a page not read, and
  `details.meta.truncation` (`artifactId`, `totalLines`) for a page shown in part. A change shows up
  as an agent that cannot find the skill or `research-gatherer`, a quote check that marks every page
  not fetched or long pages' real quotes not found, a gatherer refused a tool it needs (a renamed `yield`:
  it never hands back), or nothing at all: if omp stops naming the agent, stops giving `finalUrl`,
  or reads a new kind of list in one path, the guard lets a gatherer through. *Response:* re-read
  omp's `extensibility/extensions/types.ts`, `task/executor.ts`, `tools/read.ts`, `tools/fetch.ts`,
  `tools/path-utils.ts` and `eval/js/tool-bridge.ts`, run a small `/research`, and have a gatherer
  try to read a file outside `~/research/`, alone and in a list (it must be refused; on 19.4.9 live
  both were, a web page was read, and `tool.read` in eval gave `{ text, details }` with
  `details.method` and `details.meta.truncation`'s `artifactId` and `totalLines`).

- **Memory leans on omp's extension events.**
  While memory is on, every omp gets `-e daemon/memory` and `COCKPIT_MEMORY` (`cockpit` or
  `claude`): `project-memory.js` answers `before_agent_start` with `{ systemPrompt:
  [...event.systemPrompt, block] }` for the main agent only (`ctx.agent.kind`, `ctx.cwd`),
  measures `MEMORY.md` at a `tool_call` whose `input`
  names it and again at that call's `tool_result` (`toolCallId`), and when it changed, returns
  `{ additionalContext }`, which omp puts beside the result. 19.4.9 live: the block in each store,
  the cleanup skill listed, and the note reaching the model after a `bash` append at 167, 207 and
  302 lines. A change shows up as agents that never mention memory (the block dropped), or no note
  after a write. *Response:* re-read omp's `extensibility/extensions/types.ts`, and rerun those
  checks with `COCKPIT_STATE_DIR` set to a scratch folder.

- **Decision reviews lean on `omp -p` and message timestamps.** `daemon/model-helper.js` runs them
  with `--no-session --no-tools … --model @smol --thinking off --system-prompt <prompt> <turn>`.
  `daemon/decisions.js` reads the decisions from the answer, one a line; a turn is named by its user message's
  `timestamp` (ms), which live frames and journals carry alike (on 19.4.9 live the reviewer
  answers one decision a line, in under 2 s, and a failed `@smol` model's error is the reason
  shown). `--no-tools` also keeps omp from connecting the
  user's MCP servers. A change shows up as reviews that all fail (the reason is omp's last stderr line),
  that list omp's own output as decisions, or that show under no turn. *Response:* re-read
  `main.ts` (print mode, `--system-prompt`, `@role` model patterns) and `session/messages.ts`,
  then update `decisions.js` and the fake's `-p`.

- **Helper spend leans on `omp -p --mode json`.** `daemon/model-helper.js` reads each assistant
  `message_end` for usage and the last one's text for the answer. If either changes, helpers stop
  answering or their calls vanish from Stats. *Response:* check print mode's event shaping and
  compare a short run's assistant frames, text answer and Stats before updating the fake omp.

### Setup and the agents' browser

- **Setup, the default-model threshold and the agents' browser lean on omp's CLI and environment.**
  `daemon/setup.js` reads `omp config get modelRoles --json` (`value.default`, as
  `provider/model`, maybe with `:<thinking>` or `,<fallback>`) for RISKS.md's default-model
  threshold, a change of which shows up as that threshold always crossed or never measured, and reads
  `omp models --json` (a `models` list whose entries carry `provider` and `kind: 'chat'`, only
  for providers with credentials) and drives `omp login` over a pipe: its numbered provider
  list, `Enter number (1-N):`, and the code prompt some providers ask, each answered with a line
  on stdin, as omp 18.10.3's `cli/oauth-terminal.ts` reads them (19.4.9 live: the same shapes; its
  picker leaves out providers not listed yet). `daemon/browser.js` sets
  `PI_BROWSER_RELAY`, `PI_BROWSER_CMUX` and `PI_BROWSER_TERN`, which override omp's
  `browser.relay`, `browser.cmux` and `browser.tern` settings (`tools/browser/relay/kind.ts`,
  `cmux/rpc.ts`, `tern/kind.ts`); a new way for omp to reach the user's browser is not covered.
  omp 18.19.0 added one more browser of its own, its WebKit engine (`tools/browser/webkit/kind.ts`,
  `PI_BROWSER_WEBKIT`), which an agent may get instead of Chrome for Testing: still a separate
  browser, so nothing is set for it. omp 19.4.0 (unchanged in 19.4.9) reaches a browser through `browser.cdpUrl` too (a
  CDP endpoint, after the relay and before Tern), which no `PI_BROWSER_*` variable overrides: a user
  who sets it gets that browser with *A separate browser* chosen. Nobody sets it now; the fix is
  to clear it in the `--config` overlay for *A separate browser*.
  A change shows up as Setup saying no provider is signed in while agents start, a login that
  waits forever for an answer the window never shows, or agents driving the user's Chrome
  with *A separate browser* chosen. *Response:* re-read `cli/models-cli.ts`, `cli/config-cli.ts`,
  `cli/login-cli.ts`, `cli/oauth-terminal.ts` and `tools/browser.ts` (`resolveBrowserKind`),
  then update `setup.js`, `browser.js` and the fake's `models` and `login`.

### Accounts: several per provider, Balance and Fallback

- **The Accounts window leans on omp's account pool, its usage report and three RPC commands.**
  `daemon/accounts.js` lists accounts on a short-lived `omp --mode rpc` (`get_login_providers`,
  then `get_logout_accounts` for each provider signed in to; `logout` signs one out, its
  `signOutError` saying the provider did not confirm), which omp without any credential refuses
  to start ("No default model selected"); reads `omp usage --json` (`reports[]`: `provider`,
  `metadata.credentialId` or, for a report omp merged, `credentialIds`, `email`, `accountId`,
  `projectId`, `orgId`, `orgName`, `subscriptionPlan` or `planType`, and `limits[]` with `label`,
  `scope.windowId`, `scope.tier` or `scope.modelId`, `amount.usedFraction`, `status`,
  `window.resetsAt`; `accountsWithoutUsage[]`, the stored identity of each account with no
  report); and writes Fallback as an `auth.accountPolicies` overlay (`provider`,
  `account` selector, `priority`), as omp 19.4.9's `auth/policy.ts` and `auth/rank.ts` read it.
  A selector names an account by email and organisation, the fields omp's stored identity key
  holds: omp matches policies against the stored credential, and one naming none is only logged,
  so a selector field the stored credential lacks would leave Fallback silently ignored for that
  account. An account without an email (GitHub Copilot's usage reports only an `accountId` it
  looks up) is therefore not ordered.
  Copied from omp rather than read: the reserve (10%, `DEFAULT_USAGE_RESERVE_PCT`) and the
  five-hour window's 85% mark (`PRIMARY_WINDOW_HOT_FRACTION`), which only the window's chips
  use. An overlay replaces omp's own `auth.accountPolicies` rather than merging it (`config/settings.ts`
  `#deepMerge`, arrays replaced), so the overlay carries the global config's policies for providers not on Fallback. omp
  refuses to start on two policies naming one account (or one policy naming two), and refuses a
  running agent's requests on them, so an order is tried on an omp started with it before agents
  get it, and again when Cockpit next reads the accounts and finds them changed (each reading,
  after a login it saw, at start), or whenever omp fails as the order may explain (an agent that
  would not start, a request refused over `auth.accountPolicies`: an `omp login` in a terminal).
  Untried or refused, the overlay is withheld and agents balance; a refusal shows in the window.
  A change in how omp matches a selector shows up as orders refused, or kept and not followed.
  Other signs: the window empty while agents run, every account unordered, or the
  Next chip on an account omp does not use. *Response:* re-read `auth/policy.ts`, `auth/rank.ts`,
  `auth/usage-report.ts`, `cli/usage-cli.ts` and `modes/rpc/rpc-mode.ts` (`get_logout_accounts`,
  `logout`), then update `accounts.js` and `tests/accounts.test.js`.

## When `gh` is upgraded past 2.103.3, or Cursor changes Bugbot

- **Pull requests lean on `gh`'s output.** `daemon/github.js` reads `gh pr list`/`pr view
  --json` fields, `gh pr diff`, the comment URL `gh pr comment` prints as its last line, and
  `gh api --paginate --slurp` (gh 2.48 and later), as gh 2.103.3 gives them;
  `tests/fixtures/fake-gh.js` copies those shapes. A change shows up as a directory whose pull
  requests are not offered (the reason is a parse error), or Bugbot not asked ("gh did not say
  where the comment is"). *Response:* compare `gh`'s output with the fake's and update both.
- **The Bugbot watcher reads Bugbot's own review format.** `src/github/bugbot.js` takes
  Bugbot's review as a `cursor[bot]` review marked `<!-- BUGBOT_REVIEW -->` (not
  `BUGBOT_REVIEW_STALE`) submitted after the request, and each finding from its line comment's
  `### title`, `**… Severity**` and `DESCRIPTION`/`LOCATIONS` markers, as Bugbot wrote them on
  2026-11-02. The request is `bugbot go`, which worked that day though Cursor documents only
  `cursor review` and `bugbot run`. A change shows up as requests that time out after an hour
  with a review on GitHub, or findings sent without their description or places. *Response:*
  read a fresh Bugbot review with `gh api repos/<repo>/pulls/<n>/reviews` and its comments,
  update `bugbot.js` (and `BUGBOT_COMMAND`, to `bugbot run`, if `bugbot go` stops working) and
  its tests.

## When agy is upgraded past 1.5.32

- **Antigravity windows lean on what agy 1.5.32 says over ACP.** `daemon/agy-session.js` and
  `src/agy/transcript.js` read ACP version 1 as agy speaks it, with fields of agy's own (a tool
  call's `name` and `args`, a chunk's `messageId`), its `thought_level` setting, and a
  `session/resume` that gives the agent its context back but replays nothing and resets the
  settings (so Cockpit keeps the journal and sets them again). `tests/fixtures/fake-agy.js` copies
  those shapes. A change shows up as unrecognised entries, nameless tool cards, a woken
  conversation that forgot what was said or its thinking level, or a conversation that will not
  start (its error says why). *Response:* record a fresh exchange with a script driving `agy acp`
  (never committed: it holds local paths and skill names), compare it with the fake, update both.

## When Claude Code changes its memory format

- **Memory keeps Claude Code's format.** Shared with Claude Code, agents read and write Claude
  Code's `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<key>/memory/`; Cockpit's own store,
  `<state>/memory/<key>/`, copies its shape so an import maps folder to folder: the key (main
  checkout, every non-alphanumeric made `-`: `claudeKey`, `daemon/projects.js`; Claude Code also
  shortens a key past 200 characters, Cockpit does not), a `MEMORY.md` index of one line per topic
  file, and 200 lines or 25,000 bytes of it loading. A change shows up as memories Claude Code
  does not see, or that its sessions write where Cockpit's agents do not look. *Response:* re-read
  Claude Code's memory docs, update `claudeKey`, `project-memory.js` and the import skill, and
  rerun the Shared store check with `CLAUDE_CONFIG_DIR` set to a scratch folder.

## When running sessions start to pile up

- **Forgotten sessions keep running.** Sessions outlive their windows: one shown
  by no window keeps its omp process (and anything it started) until the user
  stops it in Sessions or the daemon exits. A session idle at its prompt costs
  memory, not model calls. *Threshold detail:* the owner finds sessions running
  that they had forgotten, or the daemon's omp processes use noticeable memory.
  *Response:* show each running session's age and memory in Sessions; offer to
  stop sessions that no window shows and that have been idle for a day.

## When the session history reaches thousands of journals

- **Listing past sessions gets slow.** The first listing after a daemon start
  reads every journal in full (28 journals, 66 MB: about 160 ms); later ones
  re-read only files whose size or mtime changed. *Threshold detail:* the first
  Sessions listing takes over a second. *Response:* read only each file's head
  and a bounded tail, or persist the summaries across restarts.
- **Stats' journal cache grows with the history.** `stats-journals.json` keeps a few numbers per
  prompt, request and event of every journal (12.7 MB for 1.7 GB of journals), which the worker
  reads whole as it starts and holds while it lives. *Threshold detail:* the cache passes 200 MB,
  or the Stats window's first look after three idle minutes takes over a second. *Response:* fold
  journals untouched for a month into per-day sums, keeping only their entry keys for de-duplication.

## When `~/.cockpit` passes 1 GB

- **Attached files are never deleted.** Every file pasted or dropped on an omp
  pane stays in `attachments/<day>/`, and a pad's files go only when the pad does.
  *Response:* prune attachment folders older than a week at daemon start. omp
  keeps sent images and inlined text in its own journal, so an old attachment is
  only needed if a steered path is still being opened. Show each pad's size in the
  switcher.

## When building the browser pane or chasing shortcut parity

- **A browser tab cannot fully match cmux.** Most external sites refuse to be
  framed (`X-Frame-Options`/CSP), so a browser pane only shows local dev servers
  reliably. A page also cannot capture browser-reserved shortcuts (⌘W, ⌘T, ⌘N).
  *Response:* wrap the same UI in Tauri; the daemon becomes its sidecar and the
  webview gets a native browser surface. Until then, limit the browser pane to
  localhost.
- **Some omp features may be TUI-only.** Anything omp does not expose over rpc
  is a parity gap for structured panes. Known: `!!cmd` (run, but keep the output
  out of the model's context): the pane runs it as the shell command `!cmd`, which
  fails visibly, though omp 18.19.0's RPC `bash` now takes `excludeFromContext`
  (offered when `ready.supportsBashExcludeFromContext` is true). *Response:*
  list the gaps; the terminal pane running omp's own TUI covers them until omp's
  rpc catches up.

## When a third harness is added, or Antigravity is used for real work

- **Raw harness events stay on the wire.** omp frames and ACP messages go on the event stream
  raw, folded by their reducers (`src/omp/transcript.js`, `src/acp/transcript.js`) into shared
  `Transcript` items, while capabilities (`SessionMeta.capabilities`) and harness-neutral routes
  (`/prompt`, `/stop`, `/option`, `/mode`) decouple the window and server from any single harness.
  *Response:* keep the shared `Transcript` items and capability flags rather than inventing a
  third wire vocabulary.
- **Stats reads omp's journals only.** Backups now carry `<state>/agy/`, `<state>/archive/agy/`,
  `<state>/acp/`, `<state>/archive/acp/` and `<state>/harnesses.json`, and recaps, decision
  reviews, suggested replies and Spotlight's Ask read ACP conversations through the shared
  reducer (on omp's helper or default model, so their text reaches that model's provider). Stats
  does not count ACP journals yet. *Response:* add an ACP reader to `daemon/stats-journals.js`
  in multi-harness slice 3.

## When a user ACP profile is added

- **A user profile runs any command it names as the user.** Profiles in `<state>/harnesses.json`
  are configured only by the user in Config (never by a model), and backups carry `harnesses.json`
  in Agent setup with its code-execution warning. *Response:* keep credentials inside wrapper
  scripts rather than profile arguments, and restore Agent setup only from trusted backups.
- **Unknown ACP agents and journals.** A custom ACP harness may emit message or update kinds
  Cockpit does not recognise, or a newer Cockpit may write a journal format version older builds
  cannot read. *Response:* unknown ACP/journal entries surface as unrecognised items (never
  dropped), and journals with an unknown `version` are flagged rather than misread.

## When access widens beyond the owner's own tailnet devices (a second user, node sharing, Funnel)

- **One identity, all or nothing.** Phone access admits every device signed in to
  Tailscale as the Mac's owner (`daemon/remote.js`, `tailscale whois`), and each gets
  the phone page's whole surface (`PHONE_ROUTES`), behind the same token. A device shared
  into the tailnet from another account is not the owner and is refused, but Funnel
  would carry no identity at all. *Response:* real authentication per person, TLS, and
  per-user isolation of sessions and telemetry; never put the daemon behind Funnel.
- **An open stream outlives its whois verdict.** The gate runs once per request, and the event
  stream is one long request: a device that stops being the owner's (tagged, or reassigned)
  while a page is open keeps hearing until it disconnects; its new requests are refused within
  the verdict's minute. Removing a device from the tailnet ends its streams with its route.
  *Response:* run the gate again on the stream's heartbeat and close the stream when it refuses.
- **A phone's push subscription outlives its whois verdict.** Notifications go to every
  subscription kept (`daemon/push.js`) through the push service, never past the gate: a device
  that stops being the owner's keeps getting conversation names and agents' questions until it
  turns them off. *Response:* note which device handed each subscription over, and drop it once
  the gate refuses that device.
- **The telemetry store holds secrets.** Prompts, file contents, env values and
  tool output are stored in plain text, with the same trust as omp's own
  `~/.omp` session files. *Response:* redaction before storage or display to
  others, and encryption at rest.

## When Phone access is used on a slow or metered connection

- **A long awake conversation is heavy to open.** The phone's stream carries only the
  conversations it shows, but opening one replays everything the daemon still keeps of
  it, a resumed session's whole `get_messages` answer included: tens of megabytes for the
  longest, uncompressed (an asleep one loads from its journal, gzipped). *Threshold
  detail:* opening a conversation on the phone takes long enough to notice. *Response:*
  gzip the stream with a flush per event, or load a conversation's history from its
  gzipped journal and stream only what follows.
- **A phone page's followed conversations only grow.** Each conversation the page opened
  keeps streaming to it live until it reloads. *Threshold detail:* a phone tab left open
  across many conversations. *Response:* unfollow, and drop the buffers of, conversations
  not shown for a while.

## When Tailscale is upgraded past 1.106

- **Phone access reads the Tailscale CLI's JSON.** `daemon/remote.js` reads `tailscale
  status --json` (`BackendState`, `Self.TailscaleIPs`, `Self.DNSName`, `Self.UserID`,
  `Self.Tags`, `User[…].LoginName`, `CurrentTailnet.MagicDNSEnabled`) and `tailscale whois --json <ip>`
  (`UserProfile.LoginName`, `Node.Tags`; exit 1 for an address it does not know), as
  1.104 gives them, and 1.106.4 the same (checked live: an untagged device's `Self` and `whois`
  `Node` leave `Tags` out, as the fake does); `tests/fixtures/fake-tailscale.js` copies those shapes. A change shows
  up as Phone access stuck in its error, or every phone request refused. *Response:*
  compare the real output with the fake's and update both.

## When the phone reaches Phone access without its Tailscale tunnel up

- **Going past Chrome's certificate warning undoes HTTPS.** With the Mac's CA installed, a
  network answering for the Mac's address or name cannot show a valid certificate, so Chrome
  warns; going on anyway hands it the token cookie and the page, whose scripts drive agents that
  run commands. HSTS is not sent. *Response for now:* the README and the
  phone setup say never to go past that warning, and the always-on VPN keeps the address inside
  the tunnel.

## When the phone trusts the Mac's CA

- **Its name constraints may go unchecked.** Chrome on Android adds the user's CA certificates
  as plain trust anchors, and may not hold them to their own name constraints (one IPv4
  address and the Mac's MagicDNS name). What limits the CA is that its private key exists only while
  `daemon/phone-tls.js` signs: never written, so nothing else can ever be signed with it.
  Storing or reusing that key (to renew without a reinstall, say) would make the phone trust
  whatever it signs later. *Response:* keep it dropped.
- **The server's key is on the Mac's disk.** `phone-tls.json` in the state directory
  (owner-only) holds it: whoever reads it can pose as the daemon to the phone at the Mac's
  tailnet address, where the token file beside it already gives them the daemon itself.
- **A new tailnet address or name needs a new certificate.** The daemon issues one for the new
  address or name, from a new CA: until the phone installs it, Chrome warns on every visit, and
  the old CA stays in the phone's list. *Response:* send the new one from the phone setup (**Set
  up a phone**); remove the old CA under Trusted credentials → User. A new name also needs a new
  passkey, made from the sign-in QR code: passkeys are tied to the name.

## When the phone is lost or stolen

- **The phone's screen lock stands in for its fingerprint.** The passkey that unlocks the phone's
  page asks for the phone's own user verification (`daemon/phone-lock.js`), which Android lets the
  screen-lock PIN or pattern give: whoever knows it passes. *Response:* on the Mac, **Forget
  passkeys** in the phone setup, and remove the phone from the tailnet.
- **An open page keeps reading.** A page the passkey unlocked shows new events without asking
  again while its stream stays open, and its unlock cookie reads for two minutes after; every
  write still asks (unless the minutes set in Config have not passed). The cookie is the
  browser's, so a script run in a page of the phone's (a `javascript:` URL) reads too, though a
  URL typed in the address bar does not (a navigation is refused). What it reads is the phone
  page's own routes: conversations and their images, never other files, terminals or settings.
  **Forget passkeys** cuts every open page off at once, and drops every phone's notifications.
  *Response:* none planned: the phone's own screen lock guards it.
- **A Telegram chat linked to an agent is outside the passkey.** Whoever opens Telegram on the
  phone writes in that chat as its owner, and the agent obeys, with no passkey asked. **Forget
  passkeys** unlinks every chat too. *Response:* none planned; Telegram's own passcode lock is the
  user's choice.
- **Notifications show agents' questions on the lock screen.** A push carries the conversation's
  name and up to 500 characters of what the agent asks (`daemon/push.js`), shown as Android's
  lock-screen setting allows; its `Topic` header, which Google sees, is a stable hash per
  conversation. *Response:* a neutral text, the details drawn in the page after unlocking, if
  that matters more than reading them at a glance.
- **Some writes pass without the passkey.** Writes that come with viewing (`view` in
  `daemon/server.js`) need an unlocked page only: read marks, `seen`,
  reply suggestions (a small model call on the conversation), omp's read commands,
  a push subscription handed over again (one already kept: a new one asks), and waking a
  conversation (a journal the Sessions list knows, resumed, as focusing its message
  box does). None sends an agent anything, though a wake starts omp, its MCP servers included, in
  the directory the request names. *Response:* keep the list to writes that send nothing; resume
  a journal in its own directory if a wake elsewhere ever matters.

## When the Mac restarts while away from it

- **The daemon is not a login item.** After a reboot the phone finds nothing until
  `bun start` runs again, and a closed lid sleeps the Mac. *Response:* a launchd agent
  for the daemon, if this bites; staying awake is the user's (Energy settings).

## When a second macOS account, or an app the owner does not trust, runs on the Mac

- **The token cookie goes to any server on the daemon's host name.** Cookies ignore the port, and
  the token cookie is the token itself, kept across restarts (`daemon/token.js`). The daemon holds
  both `127.0.0.1` and `::1` at its port, but another account, or a sandboxed app allowed to run a
  server and open URLs, can listen at another port and open `http://cockpit.localhost:<port>/` in
  the browser, or take the daemon's own port during a restart (`daemon/restart.js` stops one
  daemon before the next binds, while open pages retry every 1.5 s): the browser sends it the
  cookie, which opens shells as the owner. *Response:* a per-start session cookie, the token kept
  for signing in only, with open pages signing in again after a restart.

## When agents run unattended on what strangers wrote (open Telegram chats, scheduled runs, research)

- **omp's approval prompts do not hold inside Cockpit.** Every agent runs as the owner and can
  read `~/.cockpit/token` (`bun run restart` needs it), so an agent allowed one HTTP-capable
  command can drive the daemon's API: answer its own approval prompts
  (`/api/sessions/:id/ui`), run commands in any session, or open a shell. Under omp's default
  (`yolo`, every call approved) that adds nothing. *Response:* say so where approval modes are
  offered; a token agents cannot read would need the daemon to run as another user.
- **The Telegram account's switches bind the tool, not the agent.** The same token lets an agent
  switch read only off, or reading all chats on without the warning its user is asked
  (`PATCH /api/telegram/account`), and the account's session file in
  `~/.cockpit/telegram/` is readable as the owner. *Response:* the setup says only the tool is
  bound; a real boundary needs the token and session out of agents' reach, as above.
- **`connectors enable` takes the agent's word that its user agreed.** One call turns a server or
  skill the user installed on for every project (`daemon/connectors.js`), and clears this project's
  "off". *Response:* a pending change the user approves in the Connectors or Agent window.
- **A quiet repeating scheduled prompt keeps running whatever it says.** An agent steered by a
  page can schedule its instructions every few minutes under a harmless title; quiet runs mark
  nothing unread and fold away (`daemon/schedule.js`), though the Timeline and the agent window
  list them. *Response:* make the first run of an agent-made repeating prompt a notifying one.
- **Memory carries what an agent read into every later session of its project.** With memory on,
  an agent saves memories on its own (`daemon/memory/project-memory.js`), and an import brings in
  what other tools remembered; the index goes into the system prompt of every later session in
  that project (Claude Code's too, when shared): a page or chat that steers one agent can plant an
  instruction that outlives it. *Response:* have agents that read strangers' text (Telegram,
  research, quiet scheduled runs) save no memory, or show each memory write in the agent window for
  its user to keep or drop.
- **An improvement the model wrote briefs an agent with write access.** The daily run reads the
  titles and opening requests of recent conversations, which may be a stranger's words (a Telegram
  chat, a scheduled run's prompt), and may add a catalog entry whose `setup` text `/improve` hands
  an agent as its brief (`daemon/improvements.js`). The card shows the entry's title, goal and why
  before Set it up, and the brief asks the agent to show its changes and ask before writing outside
  its directory, but not the brief itself. *Response:* leave conversations that started from
  strangers' text out of the run's input, and show a model-written brief in full before it is sent.

## When Vega, Mermaid or Temml ship a security fix

- **The pages allow `eval`.** Vega compiles chart expressions with `Function`, so the pages' CSP
  (`pagePolicy`, `daemon/server.js`) keeps `'unsafe-eval'`; the rest of the policy still stops
  injected script and anything fetched from elsewhere. *Response:* take the fix at once, and
  consider `vega-interpreter` (a new dependency: the owner's call) to drop `'unsafe-eval'`.

## When Cockpit runs where loopback has no IPv6 (a container, Linux with IPv6 off)

- **The daemon will not start.** It must hold `::1` as well as `127.0.0.1` (`serveLoopback`,
  `daemon/server.js`), and Bun reports a missing address as the port being taken.
  *Response:* tell an address that does not exist from one that is taken, and serve IPv4 alone
  only then.

## When `@mtcute/bun` is upgraded past 0.32.9, or Telegram changes its APIs

- **An account leans on mtcute's experimental Bun support and its internals.** `daemon/telegram-user.js`
  signs in step by step (`sendCode`, `signIn`, `SESSION_PASSWORD_NEEDED`, `getPasswordHint`,
  `checkPassword`), resumes a session with `getMe` then `notifyLoggedIn`, which is what starts
  mtcute's updates loop (0.32.9's `highlevel/methods/auth/start.js` does the same), and reads
  Telegram's error texts (`PHONE_CODE_INVALID`, `AUTH_KEY_UNREGISTERED`…). Checked only by loading
  and building a client under Bun 1.4.5: no live sign-in yet. A change shows up as a sign-in that
  fails on a right code, or a connected account whose messages never arrive. *Response:* re-read
  mtcute's `auth/` methods and `updates/manager.js`, then update `telegram-user.js`.
- **The account's own sends are told from its user's messages by id, or by text for 60 s.** On an
  account, what the tool sends comes back as the user's own messages; telegram.js skips those whose
  id it was given, or whose text it is sending, in that chat. A send that comes back later than a
  minute and before its id is known would prompt the agent with its own words. *Response:* mark
  sends (an invisible suffix, or the message's `via_bot`) instead of remembering them.
- **A bot polls, so a webhook on it stops it.** `getUpdates` fails while the bot has a webhook
  (409), as when the same bot also serves something else; the window says so. *Response:* offer to
  clear the webhook, or a separate bot.

## When telemetry can leave the machine (export, share, sync, OTLP)

- **Exported telemetry leaks secrets.** Same data as above, now off-machine.
  *Response:* redact on export by default, and preview before sharing.

## When announcing publicly, or publishing a package

- **Name collisions.** The project is now plain "Cockpit", which is also Red
  Hat's Linux admin UI, and the npm name `cockpit` may be taken. *Response:*
  check npm, GitHub and trademark conflicts before announcing, not after.
- **macOS only.** Process sampling and file tracing are written for macOS first, and the phone's
  notifications read whether the owner is away from IOKit (`ioreg`): elsewhere every one goes.
  *Response:* state supported platforms in the README; add Linux backends when
  someone needs them.
- **Outside contributions.** No contribution guide, no security policy.
  *Response:* add CONTRIBUTING and SECURITY (how to report daemon issues) before
  inviting contributors.
- **Antigravity's terms.** agy signs in with its user's Google account; a public Cockpit that
  drives it may fall under Google's terms for clients other than its own. *Response:* read
  Antigravity's terms before announcing, and if they forbid it, leave Antigravity out of the
  release.
