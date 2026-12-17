# Deferred risks

Risks that do not bite yet, filed under the threshold at which they do; policy in `CLAUDE.md` ("How
we decide"). Read the section a change approaches (omp's by the part you change, whole on an omp
upgrade). `bun run risks` and the daemon measure the thresholds a machine can, reading their
numbers from these headings: keep the headings' form. The top bar names a crossed one while
*Risk notices* is on and it is not dismissed. Raise a crossed threshold with the owner before other
work; delete a risk once fixed. Each entry: what goes wrong, its sign, and the *Response*.

## When a telemetry feature is built

- **The model-call proxy misses traffic.** Providers that cannot be pointed at the daemon's proxy
  (OAuth/subscription logins, hard-coded endpoints) bypass it. *Response:* check each configured
  provider; try `omp auth-gateway` as the one choke point; label uncovered providers, never show
  them empty.
- **File-read tracking needs root.** FSEvents misses reads: macOS needs `eslogger` (root, Full
  Disk Access), Linux eBPF or fanotify. *Response:* a separate opt-in helper that only streams
  events; the daemon never runs as root; read views say when the helper is off.
- **The telemetry store grows without bound.** The event log keeps only what windows need
  (`src/omp/event-log.js`); a full telemetry store would not. *Response:* user-set retention by
  age and size, kept out of the page's replay.

## When the daemon restarts start costing work

- **A restart interrupts running agents.** omp is the daemon's child; `daemon/restart.js` wakes
  the working ones from their journals, but a running turn is lost. *Response:* relaunch with
  `omp --restore <session.jsonl>` (resumes the turn and its subagents); supervise outside the
  daemon only if that is not enough.

## When agents' default model changes from claude-opus-5-5

- **Instructions weighed for one model stop fitting the next.** CLAUDE.md, the appended prompt
  (`daemon/omp-session.js`), the host tools' descriptions and the research skill were cut for
  Claude Opus 5.5 (December 2026); each is paid for in every session and can hold a stronger model
  back, while a weaker one may need some back. Crossed when `omp config get modelRoles`' default is
  another. *Response:* delete, don't just stop adding: remove each section/prompt on a branch, run
  `bun run context-eval origin/main` (with a question depending on it), delete for good when
  answers stay right and tool calls do not grow; read the new model's journals; write its name here.

## When agent sessions on this machine start above 60K tokens

- **What every session loads grows unchosen.** The first request carries omp's prompt and tools,
  listed skills and MCP servers, global instructions and memory, and the project's instructions;
  only CLAUDE.md has a budget. December 2026: median 48.5K (108 sessions, 14 days), 32K in a bare
  checkout. Measured: median first request of sessions started in the last 14 days (journals and
  archive), forks and rewinds left out. *Response:* compare per-project medians first; then diff a
  recent first request against an older one (skills, MCP, memory, appended prompt), cut or scope
  what grew; raise the number only with the owner.

## When omp is upgraded past 19.4.9

omp is installed separately (`OMP_MIN` in `daemon/setup.js`, `install.sh`); crossed when the omp
the daemon runs is newer (it prints the version at start). 19.4.9 was checked against 19.4.0's
source for every entry below and live with Claude Haiku 4.5 (startup, `get_state`, parallel tool
calls, abort, `btw`, `/rename`, `/dirs`, `compact`, `branch`, `--resume`, `--fork`, idle and busy
follow-ups, a backgrounded shell, decision reviews, Ask, the gatherer guard, `omp models`, `omp
login`, `omp skill list`); the transcript left nothing unrecognised. Live on 19.4.0 only: models,
thinking levels, RPC `bash`, `@` attachments, `ask` forms. Not checked live on 19.4.9: subagents,
revivals, notices, `set_editor_text`, `confirm`, retries, image attachments, `pythonExecution`.
omp 18.20.2 announces itself as Claude Code 2.1.321, which Claude Fable 5.2 needs.

Source paths below are under `packages/coding-agent/src/` of github.com/can1357/oh-my-pi at the
installed tag.

### The fake omp: any change to what the daemon reads from omp

- **The fake omp drifts from the real one.** `tests/fixtures/fake-omp.js` copies frames recorded
  from 18.19.0, checked against 19.4.9 (startup, setup, `get_state`, models, logins, turns with
  `*_start`/`*_end` blocks, tool calls, aborts, `btw`, `/rename`, `/dirs`, `compact` inside
  `manual_compaction_*`, `branch`, `--resume`, `--fork`, the `ask` tool's `form`). The transcript
  also reads where real omp differs from the fake: 19.4.0's whole first block in `message_start`,
  `content` on each `*_end`, no `intent`, one message's tool calls interleaved (`host_tool_call`
  before its `tool_execution_start`), a background job's updates after its call ended and its
  `async-result` turn. Subagents, revivals, notices and `set_editor_text` keep 18.12.6's shapes.
  The fake writes journals flat. Tests stay green while real omp changes. *Response:* re-record a
  session with a working model, diff frame and message types against the fake, update it and
  this version.

### Session upkeep: titles, compaction, unread marks

- **Auto-titles lean on `/rename`.** After each prompt of an untitled session the daemon sends
  `/rename` with no title; omp titles it in the background, reports `session_info_update` and
  saves a user title its replan retitling never replaces (it may also name one itself, seen only
  in `get_state`'s `sessionName`). A title model may decline (`<title/>`): which model matters.
  The daemon ignores `session_settled`. Sign: sessions stay untitled. *Response:* re-read
  `slash-commands/builtin-lifecycle.ts` (`handleRename`) and `session/agent-session.ts`
  (`renameTitle`, `#scheduleTitleRefresh`); update `daemon/omp-session.js` and the fake.
- **Plain titles lean on the `--config` overlay's `title.icons: boring`.** Without it titles get
  an icon and an ALL-CAPS code. Sign: those come back, or omp refuses the overlay ("not found",
  "must be a YAML mapping"). *Response:* check `omp --help` and `omp config list`; update
  `daemon/omp-overlay.yml`.
- **Idle compaction leans on omp's usage and `compact`.** `daemon/idle-compaction.js` reads
  `usage.cttl.ephemeral1h` on an assistant `message_end`, times it from its `message_start`, and
  sends `compact` (the transcript skips `manual_compaction_*`). omp's own idle maintenance runs
  only in its TUI. With `snapcompact` (no model call) the warm cache saves nothing; its `summary`
  is a preamble (the note shows `shortSummary`). Sign: long sessions never compacted, or twice.
  *Response:* re-read `session/cache-warmer.ts`, `session/idle-maintenance.ts`,
  `modes/rpc/rpc-mode.ts`; once omp compacts idle over RPC, drop the daemon's.
- **Unread marks lean on omp's conversation id.** Kept under `get_state`'s `sessionId`, which must
  equal the journal header's `id`, resumed too (a `title` record may precede the header). Sign: a
  session unread while running but read once stopped, or the reverse. *Response:* re-read
  `session/session-manager.ts` (`#applyEntries`) and `get_state`; update `omp-session.js` and the
  fake.

### Journals: the Sessions window, asleep conversations, the archive

- **Sessions reads omp's private journal format.** `daemon/history.js` parses
  `~/.omp/agent/sessions/<project>/*.jsonl` (`title`, `session`, user messages, `attribution`);
  omp has no RPC to list them. It reads each journal on from where it last stopped, so it assumes
  journals only grow but for the fixed-width `title` slot omp rewrites in place on the first line,
  and that each line starts `{"type":"…"` with a message's `"message":{"role":…` in its first
  512 bytes. Sign: sessions without title or directory, or conversations silently missing from
  Sessions. *Response:* compare a fresh journal with the fixtures in `tests/daemon.test.js` and
  `tests/history.test.js`; update them and the reader.
- **The session-start threshold reads every recent journal's head.** `daemon/risks.js` takes the
  start from the file name (`<ISO time, dashes>_<id>.jsonl`), skips forks and rewinds by
  `parentSession`, and sums the first assistant `usage` (`input`, `cacheRead`, `cacheWrite`) in
  the first 256 KB. Sign: "no agent sessions" when there are some, or a median far off.
  *Response:* compare a fresh journal's head with `sessionStart`.
- **An asleep conversation is read as omp would resume it.** `daemon/conversation.js` walks the
  entry tree from the newest entry into `message`, `custom_message`, `branch_summary` and
  `compaction` messages, keeping `useless` results as `get_messages` does; an empty
  `branch_summary` is none. Differences kept on purpose: `get_messages` drops aborted or errored
  replies (asleep shows them) and puts a compaction's summary first (asleep, where it happened).
  Sign: a conversation that looks different asleep, or a rewind missing its prompt after waking.
  A rewind moving onto a new journal is omp's behaviour; if it rewinds in place again, `onRewound`
  never fires. *Response:* resume a copy with `omp --mode rpc-ui --resume`, compare
  `get_messages` with `conversationOf`.
- **Archiving leans on omp's session layout; `omp gc` cannot see the archive.** Archive moves
  `<name>.jsonl` and its `<name>/` folder, as `omp gc` does (the `.lock.os` sidecar stays). `omp gc
  --apply` keeps only blobs that omp's own journals name (large images, every `snapcompact`'s
  pages), so it may delete an archived session's blobs. An omp in another terminal can have its
  session archived under it (it writes on or starts anew: nothing lost, maybe split).
  *Response:* re-read `cli/gc-cli.ts` (`moveSessionWithArtifacts`, `runBlobGc`),
  `session/artifacts-dir-entries.ts`, `session/session-storage.ts`; if blobs matter, register
  archived journals with omp or archive into its `archive/sessions/`.

### Agent windows: what they ask, send and draw

- **The agent's questions lean on omp's form reader.** `src/omp/html-form.js` ports 19.4.9's
  `tools/html-form/parse.ts` and `data.ts` (fields, arrays, Others; a table column's group labelled
  by its rows) and answers as `parseFormDialogResponse` accepts, after decoding character
  references as pi-utils `dom/parser.ts` does. 15 tricky forms read alike; malformed HTML may not
  (the browser moves controls out of table rows and `<select>`, empties a `<form>` in a
  `<table>`). Sign: an answer refused (`Form field "x" must carry…`, `unexpected value`, `unknown
  field`), a field missing, an element shown as text. *Response:* diff those files and
  `NAMED_ENTITIES`/`decodeEntities` against 19.4.9's and port.
- **Attachments, `@` mentions, Ask, Fork, `!` commands, the responses-only view, window names,
  todo progress and Sign in lean on omp internals.**
  - Attachments: `@"<absolute path>"` read when a prompt starts a turn. Typed `@path`: ends at
    whitespace or `@`, end punctuation trimmed (else quoted), relative and `~/` resolved against
    the session (`resolveReadPath`); `@s:` is a secrets mention, so write `./s:…`. Foreign text
    (Telegram, PRs, Bugbot, helpers' inputs) is defused by a word joiner before `@`, as a mention
    starts only at line start or after whitespace, `([{<` or a quote
    (`src/omp/defuse-mentions.js`; a change there shows nothing until a planted `@path` attaches).
  - Ask and `/btw`: `btw`/`btw_cancel`, `btw_record`/`btw_delta`, an ephemeral turn; follow-ups by
    `recordId` (`followUps`, newest last), with earlier turns replayed. Shell progress guesses
    (`src/omp/shell-progress.js`, `sideQuestion`) need omp to refuse a second `btw` (not queue
    it), `btw_cancel` to overtake the queue, and a `btw` after the cancel's answer to be taken.
  - Fork: `omp --fork <file>` copies the journal (new id, copied title), streams no history (the
    daemon fetches `get_messages`), and omp writes a journal only once it holds a reply (Fork is
    off until then).
  - `!` commands: RPC `bash` runs at once mid-turn, answers with output, and records a matching
    `bashExecution`.
  - Responses-only view: `stopReason: 'toolUse'`, `agent_end` with `yielded`, injected messages as
    user messages with `attribution: 'agent'` or `synthetic`, `bashExecution`/`pythonExecution`
    only from the user's `!`.
  - Window names: `sessionName`, `session_info_update`'s `title`. Todo progress: each `todo`
    result's whole list in `details.phases` (`op: 'view'` reads), `get_state`'s `todoPhases`,
    `todo_auto_clear`. Sign in: `get_login_providers`' `authenticated`; omp starts only on a model
    with credentials ("No default model selected").
  - Signs: files reaching the model as bare paths, side answers missing or in the chat, follow-ups
    under the wrong question, a fork empty or doubled, Fork wrongly off or on, `!` waiting or
    doubled, the responses view showing tools or stuck "Working…", unnamed windows, lagging
    progress, a wrong Sign in, Ask refused "A /btw question is still running".
  - *Response:* re-read `utils/file-mentions.ts`, `modes/rpc/rpc-btw.ts`, `session/btw-turn.ts`,
    `session/btw-history.ts`, `modes/rpc/rpc-mode.ts` (`BACKGROUND_COMMANDS`, `bash`,
    `get_state`), `session/bash-runner.ts`, `tools/todo.ts`, `main.ts` (`createSessionManager`),
    `session/session-manager.ts` (`forkFrom`, `#shouldHaveSessionFile`), `StopReason` in
    `packages/ai/src/types.ts`; update `omp-session.js`, `src/omp/` (message, file-mention,
    defuse-mentions, transcript, todos, shell-progress, visibility), `src/widgets/omp.js`, the fake.
- **The Shell command window leans on omp's shell tools and job reports.** `src/widgets/shell.js`
  shows `bash`'s `command` and `eval`'s `code`/`language`, output from `partialResult` and the
  result; a handed-off job (`details.async.jobId`) from its progress frames after the call ends,
  its `async-result` (`details.jobs[].jobId`, `<system-notice>` text) or a `wait`/`proc://` record
  (`id`, `status`, `resultText`). Job names repeat after a wake, so a job matches its latest call
  (`handoff`). A subagent's shell shows output only at its end. Sign: no command, a job stuck
  "Running in the background"/"Stopped", another job's output. *Response:* run a short and a
  backgrounded shell, compare frames and journal with `noteJobs`/`endJobs`; update them and the fake.
- **Shortened paths in replies lean on file tools' arguments.** `src/omp/tool-files.js` reads the
  `path` of `read`, `write`, `edit`, `grep`, `glob`, `ast_grep`, `ast_edit` (`;` lists, selectors,
  hashline brackets) and `[path#TAG]` headers in `edit`'s `input`; `daemon/connector-usage.js`
  reads writes the same way. Sign: a shortened path opening the wrong file or struck through.
  *Response:* re-read `tools/path-utils.ts` (`splitPathAndSel`), `tools/hashline-header-path.ts`,
  `edit/schemas.ts`; update with `tests/tool-files.test.js` and `tests/connectors.test.js`.
- **The phone's lock lets omp's read commands through.** `READ_COMMANDS` (`omp-session.js`) need
  no passkey; each only reads in 19.4.9. One that starts writing shows nowhere. *Response:* on an
  upgrade check each still only reads; add a new one only once it does.
- **New conversations' effort leans on `--thinking`.** The last picked level (`thinkingLevel`,
  `daemon/settings.js`) is passed only to new conversations, as the flag outranks a journal's
  (`pickInitialThinkingLevel`); levels copied from `omp --help` (`THINKING_LEVELS`). Sign: new
  conversations failing on the flag, a level not remembered, a resumed one changing effort.
  *Response:* compare `omp --help`; re-read `pickInitialThinkingLevel` and `set_thinking_level`
  (if it starts saving omp's default, drop the setting).

### Prompts and tools from the daemon: deliveries, `schedule`, `report_problem`, `connectors`

- **Outside messages lean on `prompt`'s `streamingBehavior: 'followUp'`.** Reviews, Bugbot and
  scheduled prompts (`daemon/deliver.js`) run at once when idle, after the turn when busy. Sign:
  refused mid-turn ("Agent is already processing") or interrupting. *Response:* re-read
  `session/agent-session.ts` (`prompt`).
- **Quiet scheduled runs lean on `agent_start` before the prompt.** `daemon/hub.js` counts a
  turn's prompts from `agent_start` to the hand-back `agent_end`; a turn of only quiet runs marks
  nothing unread (`quietTurn`), and one waiting on a job (`awaitingAsyncWork`) stays the same turn.
  Fails safe: quiet runs show as unread. *Response:* re-read omp's agent loop (`agent_pause`,
  follow-ups) and `turnFrom`/`resumes` in `hub.js`.
- **Host tools lean on omp's RPC host-tool protocol.** `schedule`, `report_problem` and the rest
  go out with `set_host_tools` (`loadMode: 'essential'`), are called by `host_tool_call` (`id`,
  `toolCallId`, `toolName`, `arguments`) and answered by `host_tool_result` (`{ content, details
  }`, `isError`), per `modes/rpc/host-tools.ts`. Sign: "set_host_tools failed" in every window, or
  calls never answered. *Response:* re-read those and `tools/essential-tools.ts`; update
  `omp-session.js` and the fake.
- **Connector choices lean on config overlays, MCP scoping and journal shapes.**
  `daemon/connectors.js` adds a `--config` overlay after `omp-overlay.yml` (later wins):
  non-empty `mcp.allowedServers` loads only those (an undefined name, `cockpit-no-mcp-server`,
  turns all off); `skills.ignoredSkills` replaces the list below, so the directory's is copied in;
  `o2ctl mcp mount` ignores the allow list. `daemon/omp-catalog.js` reads the MCP files
  omp://mcp-config.md lists (not Codex's, OpenCode's, plugins' or extensions': those drop out while
  any server is off) and `omp skill list --json` with `PI_CONFIG_FILES` emptied. Uses come from
  `daemon/connector-usage.js` (`mcp__<server>_<tool>` in bash, `tool.mcp__…` in eval, `xd://mcp__…`,
  `skill://<name>`, `/skill:<name>`). Sign: an off server still present (or all gone), skills off
  in omp back on, items missing, zero usage. *Response:* re-read omp://config-usage.md,
  omp://mcp-config.md, `mcp/config.ts`, `discovery/mcp-json.ts`, `extensibility/skills.ts`.

### One-shot `omp -p` runs and extensions: Spotlight's Ask, decision reviews, deep research, memory

- **Spotlight's Ask leans on `omp -p` flags and its guard.** `daemon/model-helper.js` runs
  `--no-session --no-extensions --only-mcp cockpit-no-mcp-server --tools read,grep,glob -e
  daemon/ask-guard.js --auto-approve --thinking low` in a temp dir with `index.tsv`, roots in
  `COCKPIT_ASK_ROOTS`; `daemon/ask.js` reads `CONVERSATION: <path>` lines. omp refuses
  `--no-tools` beside `-e`, and `--tools` limits only built-ins, so the guard keeps it to reads:
  it blocks (`{ block, reason }`) any tool but read/grep/glob and any path not one file or folder
  written in full inside the roots (`daemon/omp-paths.js`: no list, glob, quote, `@`, URL). If omp
  stops loading `-e`, offers a tool the guard misses, or reads a new list or URL form, planted
  journal text could exfiltrate a private file; if reads start asking approval, every question
  hangs to its timeout. *Response:* re-read `main.ts` (print mode and those flags),
  `tools/path-utils.ts`, `tools/read.ts`; check a question answers while a URL and a file outside
  the journals are refused.
- **Deep research leans on extension packages, events and the read tool.** `daemon/research/` is
  loaded with `-e` as a package (skill in `skills/`, subagent in `agents/`, `gatherer-guard.js` in
  every session). The guard knows a gatherer by `ctx.agent` (`kind: 'sub'`, `name:
  'research-gatherer'`), allows only `web_search`, `read`, `write`, `yield`, refuses paths omp
  would take as a list or rewrite (`;`, `,`, whitespace, quotes, `@`, globs, partial paths),
  learns artifacts from `details.meta.truncation.artifactId`, and replaces a read whose
  `details.finalUrl` is not the public web or resolves to the Mac's own networks (its own DNS
  lookup: a name answering differently can slip by, and the request was made). Budget:
  `task.agentSoftRequestBudget`. The quote check reads `tool.read` in eval (`{ text, details }`,
  `details.method`, `details.meta.truncation`'s `artifactId`/`totalLines`). Sign: skill or
  gatherer not found, every page "not fetched", long pages' quotes missed, a gatherer refused a
  needed tool (never hands back), or silently none: if omp stops naming the agent, giving
  `finalUrl`, or reads a new list form, the guard lets a gatherer through. *Response:* re-read
  `extensibility/extensions/types.ts`, `task/executor.ts`, `tools/read.ts`, `tools/fetch.ts`,
  `tools/path-utils.ts`, `eval/js/tool-bridge.ts`; run a small `/research` and have a gatherer try
  a file outside `~/research/`, alone and in a list (both refused).
- **Memory leans on extension events.** With memory on, every omp gets `-e daemon/memory` and
  `COCKPIT_MEMORY` (`cockpit`/`claude`): `project-memory.js` answers `before_agent_start` with `{
  systemPrompt: [...event.systemPrompt, block] }` for the main agent (`ctx.agent.kind`,
  `ctx.cwd`), measures `MEMORY.md` at a `tool_call` naming it and its `tool_result`
  (`toolCallId`), and on change returns `{ additionalContext }`. Sign: agents never mention
  memory, or no note after a write. *Response:* re-read `extensibility/extensions/types.ts`; rerun
  with `COCKPIT_STATE_DIR` in a scratch folder.
- **Decision reviews lean on `omp -p` and message timestamps.** Run with `--no-session --no-tools
  … --model @smol --thinking off --system-prompt <prompt> <turn>` (`--no-tools` also skips MCP);
  `daemon/decisions.js` reads one decision a line, naming a turn by its user message's `timestamp`
  (ms). Sign: all fail (omp's last stderr line shown), omp's output listed as decisions, reviews
  under no turn. *Response:* re-read `main.ts` (`--system-prompt`, `@role`) and
  `session/messages.ts`; update `decisions.js` and the fake's `-p`.
- **Helper spend leans on `omp -p --mode json`.** Usage from each assistant `message_end`, the
  answer from the last. Sign: helpers stop answering or vanish from Stats. *Response:* compare a
  short run's frames with the fake.

### Setup and the agents' browser

- **Setup, the default-model threshold and the agents' browser lean on omp's CLI and env.**
  `daemon/setup.js` reads `omp config get modelRoles --json` (`value.default`, `provider/model`
  with optional `:<thinking>`, `,<fallback>`), `omp models --json` (`models[]` with `provider`,
  `kind: 'chat'`, credentialed providers only) and drives `omp login` over a pipe (numbered list,
  `Enter number (1-N):`, a code prompt; `cli/oauth-terminal.ts`). `daemon/browser.js` sets
  `PI_BROWSER_RELAY`, `PI_BROWSER_CMUX`, `PI_BROWSER_TERN`; omp's WebKit browser
  (`PI_BROWSER_WEBKIT`) is separate anyway; `browser.cdpUrl` has no override, so a user who sets
  it gets that browser under *A separate browser* (fix: clear it in the overlay). A new way to
  reach the user's browser is not covered. Sign: Setup says nobody signed in while agents start, a
  login waiting on an unseen prompt, agents driving the user's Chrome under *A separate browser*.
  *Response:* re-read `cli/models-cli.ts`, `cli/config-cli.ts`, `cli/login-cli.ts`,
  `cli/oauth-terminal.ts`, `tools/browser.ts` (`resolveBrowserKind`); update `setup.js`,
  `browser.js`, the fake's `models` and `login`.

### Accounts: several per provider, Balance and Fallback

- **Accounts lean on omp's account pool, usage report and three RPC commands.**
  `daemon/accounts.js` lists accounts on a short-lived `omp --mode rpc` (`get_login_providers`,
  `get_logout_accounts`, `logout` with `signOutError`; refused with no credential at all), reads
  `omp usage --json` (`reports[]`: `provider`, `metadata.credentialId` or merged
  `credentialIds`, `email`, `accountId`, `projectId`, `orgId`, `orgName`, `subscriptionPlan`/
  `planType`, `limits[]` with `label`, `scope.windowId|tier|modelId`, `amount.usedFraction`,
  `status`, `window.resetsAt`; `accountsWithoutUsage[]`), and writes Fallback as an
  `auth.accountPolicies` overlay (`provider`, `account` selector, `priority`; `auth/policy.ts`,
  `auth/rank.ts`). A selector names email and organisation, as omp's stored identity key does; a
  field the credential lacks is only logged, so that account's order is silently ignored (an
  account with no email, as GitHub Copilot's, is not ordered). Copied from omp: the 10% reserve
  and the five-hour window's 85% mark (chips only). An overlay replaces omp's own policies, so it
  carries the global ones for providers not on Fallback. omp refuses to start, or refuses
  requests, on two policies naming one account: an order is tried on a test omp first and again
  when accounts change or omp fails as the order may explain; untried or refused, it is withheld
  and agents balance. Sign: orders refused or ignored, the window empty while agents run, every
  account unordered, Next on an unused account. *Response:* re-read `auth/policy.ts`,
  `auth/rank.ts`, `auth/usage-report.ts`, `cli/usage-cli.ts`, `get_logout_accounts`/`logout`;
  update `accounts.js` and `tests/accounts.test.js`.

## When `gh` is upgraded past 2.103.3, or Cursor changes Bugbot

- **Pull requests lean on `gh`'s output.** `daemon/github.js` reads `gh pr list`/`pr view --json`,
  `gh pr diff`, the URL `gh pr comment` prints last, and `gh api --paginate --slurp` (2.48+);
  `tests/fixtures/fake-gh.js` copies them. Sign: a directory's PRs not offered (parse error), or
  "gh did not say where the comment is". *Response:* compare with the fake; update both.
- **The Bugbot watcher reads Bugbot's format.** `src/github/bugbot.js` takes a `cursor[bot]`
  review marked `<!-- BUGBOT_REVIEW -->` (not `_STALE`) after the request, findings from `###
  title`, `**… Severity**`, `DESCRIPTION`/`LOCATIONS` (as of 2026-11-02). It asks with `bugbot go`
  (Cursor documents `cursor review`, `bugbot run`). Sign: requests time out after an hour with a
  review on GitHub, findings without description or places. *Response:* read a fresh review via
  `gh api repos/<repo>/pulls/<n>/reviews`; update `bugbot.js` (`BUGBOT_COMMAND` to `bugbot run` if
  needed) and its tests.

## When agy is upgraded past 1.5.32

- **Antigravity windows lean on agy's ACP dialect.** `daemon/agy-session.js` and
  `src/agy/transcript.js` read ACP v1 with agy's fields (tool `name`/`args`, chunk `messageId`),
  `thought_level`, and a `session/resume` that restores context, replays nothing and resets
  settings (so Cockpit keeps the journal and re-sets them); `tests/fixtures/fake-agy.js` copies
  them. Sign: unrecognised entries, nameless tools, a woken conversation that forgot, a start
  error. *Response:* record a fresh exchange with a script on `agy acp` (never committed), update
  the fake and the code.

## When Claude Code changes its memory format

- **Memory keeps Claude Code's format.** Shared, agents use
  `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<key>/memory/`; Cockpit's `<state>/memory/<key>/`
  copies it: the key (main checkout, non-alphanumerics as `-`, `claudeKey` in
  `daemon/projects.js`; Claude Code also shortens keys past 200 characters, Cockpit does not), a
  one-line-per-topic `MEMORY.md`, its first 200 lines or 25,000 bytes loaded. Sign: memories one
  side does not see. *Response:* re-read Claude Code's memory docs; update `claudeKey`,
  `project-memory.js`, the import skill; rerun the shared-store check with a scratch
  `CLAUDE_CONFIG_DIR`.

## When running sessions start to pile up

- **Sessions that never sleep keep running.** `daemon/sleep.js` ends an omp after 30 idle
  minutes, but not while it asks something, queues, compacts or runs a background job, so such
  a session keeps its omp and what it started. *Threshold detail:* the owner finds forgotten
  sessions running, or omp processes use noticeable memory. *Response:* show each awake session's
  age and memory in Sessions; offer to end those no window shows and that waited a day.

## When the session history reaches thousands of journals

- **Listing past sessions gets slow.** The first listing after a start reads every journal (28
  journals, 66 MB: ~160 ms); later ones only changed files. *Threshold detail:* the first listing
  takes over a second. *Response:* read heads and bounded tails, or persist summaries.
- **Stats' journal cache grows with history.** `stats-journals.json` (12.7 MB for 1.7 GB of
  journals) is read whole by the worker. *Threshold detail:* over 200 MB, or a first look after
  three idle minutes over a second. *Response:* fold month-old journals into per-day sums, keeping
  entry keys for de-duplication.

## When `~/.cockpit` passes 1 GB

- **Attached files are never deleted.** Pasted or dropped files stay in `attachments/<day>/`; a
  pad's files go only with the pad. *Response:* prune attachment folders older than a week at
  start (omp's journal keeps sent images and inlined text); show each pad's size.

## When building the browser pane or chasing shortcut parity

- **A browser tab cannot fully match cmux.** Most sites refuse framing, and a page cannot catch
  ⌘W, ⌘T, ⌘N. *Response:* wrap the UI in Tauri (daemon as sidecar, native browser surface); until
  then a browser pane shows localhost only.
- **Some omp features may be TUI-only.** Known: `!!cmd` runs as the shell command `!cmd` and
  fails visibly, though RPC `bash` takes `excludeFromContext` since 18.19.0
  (`ready.supportsBashExcludeFromContext`). *Response:* list the gaps; omp's TUI in a terminal
  covers them meanwhile.

## When a third harness is added, or Antigravity is used for real work

- **The adapter is shaped around omp.** *Response:* define the daemon's own event vocabulary from
  what harnesses share, each an adapter onto it, abstracting only what the new one needs. In
  place: event meaning in `signalOf` (`src/omp/activity.js`); `/prompt`, `/stop`, `/option` for
  every harness; agy's reducer folds into omp's items; every other command is omp's.
- **Antigravity conversations are not carried everywhere.** Backups leave out `<state>/agy/` and
  `<state>/archive/agy/`; Stats reads omp's only. Recaps, decision reviews, suggested replies and
  Ask read them on omp's models, so their text reaches that provider. *Response:* add both
  directories to `daemon/backup-files.js` first, then Stats as wanted.
- **Every chunk of an Antigravity reply is kept.** ACP sends no whole message, so each chunk stays
  in the log, every replay and the journal; long conversations replay slowly. *Response:* emit and
  journal each step whole as it ends, with an `event-log.js` rule dropping its chunks.

## When access widens beyond the owner's own tailnet devices (a second user, node sharing, Funnel)

- **One identity, all or nothing.** Every device signed in as the Mac's owner (`tailscale whois`,
  `daemon/remote.js`) gets all of `PHONE_ROUTES` behind one token; a shared-in device is refused,
  but Funnel carries no identity. *Response:* per-person authentication, TLS and isolation; never
  put the daemon behind Funnel.
- **An open stream outlives its whois verdict.** The gate runs per request; a device that stops
  being the owner's keeps hearing until it disconnects (new requests refused within the verdict's
  minute). *Response:* rerun the gate on the stream's heartbeat.
- **A push subscription outlives its whois verdict.** `daemon/push.js` sends to every kept
  subscription, never past the gate. *Response:* note each subscription's device; drop it once the
  gate refuses that device.
- **The telemetry store holds secrets** in plain text, as `~/.omp` does. *Response:* redaction
  before storage or display to others; encryption at rest.

## When Phone access is used on a slow or metered connection

- **A long awake conversation is heavy to open.** Opening replays all the daemon keeps of it, a
  resumed session's whole `get_messages` included: tens of MB, uncompressed (asleep ones load
  gzipped). *Threshold detail:* a noticeable wait. *Response:* gzip the stream with a flush per
  event, or load history from the gzipped journal and stream only what follows.
- **A phone page's followed conversations only grow** until it reloads. *Threshold detail:* a
  phone tab left open across many conversations. *Response:* unfollow, and drop buffers of, ones
  not shown for a while.

## When Tailscale is upgraded past 1.106

- **Phone access reads the Tailscale CLI's JSON.** `daemon/remote.js` reads `tailscale status
  --json` (`BackendState`, `Self.TailscaleIPs`, `Self.DNSName`, `Self.UserID`, `Self.Tags`,
  `User[…].LoginName`, `CurrentTailnet.MagicDNSEnabled`) and `tailscale whois --json <ip>`
  (`UserProfile.LoginName`, `Node.Tags`, absent when untagged; exit 1 when unknown), as 1.104 and
  1.106.4 give them; `tests/fixtures/fake-tailscale.js` copies them. Sign: Phone access stuck in
  its error, or every phone request refused. *Response:* compare with the fake; update both.

## When the phone reaches Phone access without its Tailscale tunnel up

- **Going past Chrome's certificate warning undoes HTTPS.** A network posing as the Mac cannot
  show a valid certificate; going on hands it the token cookie and the page. No HSTS.
  *Response for now:* README and phone setup say never go past it; the always-on VPN keeps the
  address inside the tunnel.

## When the phone trusts the Mac's CA

- **Its name constraints may go unchecked.** Android Chrome trusts user CAs as plain anchors. What
  limits the CA is that its private key exists only while `daemon/phone-tls.js` signs, never
  written. *Response:* keep it so; storing or reusing the key would make the phone trust anything
  it later signs.
- **The server's key is on disk.** `phone-tls.json` (owner-only) lets its reader pose as the daemon
  to the phone, where the token beside it already gives the daemon itself.
- **A new tailnet address or name needs a new certificate,** from a new CA: Chrome warns until it
  is installed, and the old CA lingers. *Response:* send it from phone setup; remove the old CA
  under Trusted credentials → User. A new name also needs a new passkey (passkeys are tied to it).

## When the phone is lost or stolen

- **The screen lock stands in for the fingerprint.** Android lets the PIN or pattern satisfy the
  passkey's user verification (`daemon/phone-lock.js`). *Response:* **Forget passkeys** on the Mac
  and remove the phone from the tailnet.
- **An open page keeps reading.** An unlocked page hears new events while its stream is open, and
  its unlock cookie reads for two minutes; writes still ask (unless within Settings' minutes). A
  `javascript:` URL in a phone page reads too (a typed URL does not: navigations are refused), but
  only the phone routes: conversations and their images. **Forget passkeys** cuts every page off
  and drops notifications. *Response:* none planned; the screen lock guards it.
- **A linked Telegram chat is outside the passkey:** whoever opens Telegram prompts the agent.
  **Forget passkeys** unlinks every chat. *Response:* none planned; Telegram's passcode is the
  user's choice.
- **Notifications show agents' questions on the lock screen** (conversation name, up to 500
  characters, `daemon/push.js`); the `Topic` header Google sees is a stable hash per conversation.
  *Response:* a neutral text with details after unlock, if that matters more.
- **Some writes pass without the passkey.** Viewing writes (`view` in `daemon/server.js`): read
  marks, `seen`, reply suggestions (a small model call), omp's read commands, re-handing a kept
  push subscription, and waking a journal Sessions knows (starts omp and its MCP servers in the
  directory the request names). None sends an agent anything. *Response:* keep the list to writes
  that send nothing; resume in the journal's own directory if that ever matters.

## When the Mac restarts while away from it

- **The daemon is not a login item**, and a closed lid sleeps the Mac. *Response:* a launchd agent
  if this bites; staying awake is the user's (Energy settings).

## When a second macOS account, or an app the owner does not trust, runs on the Mac

- **The token cookie goes to any server on the daemon's host name.** Cookies ignore the port and
  the cookie is the lasting token (`daemon/token.js`). Another account, or a sandboxed app that can
  serve and open URLs, can listen on another port and open `http://cockpit.localhost:<port>/`, or
  take the daemon's port during a restart (pages retry every 1.5 s), and get shells as the owner.
  *Response:* a per-start session cookie, the token only for signing in.

## When agents run unattended on what strangers wrote (open Telegram chats, scheduled runs, research)

- **omp's approval prompts do not hold inside Cockpit.** Agents can read `~/.cockpit/token`
  (`bun run restart` needs it), so one HTTP-capable command drives the API: answer its own
  approvals (`/api/sessions/:id/ui`), run commands anywhere, open a shell. Under omp's default
  `yolo` that adds nothing. *Response:* say so where approval modes are offered; a token agents
  cannot read needs the daemon as another user.
- **Telegram's switches bind the tool, not the agent.** The token lets an agent turn read only off
  or all-chats on (`PATCH /api/telegram/account`), and the session file in `~/.cockpit/telegram/`
  is readable. *Response:* setup says only the tool is bound; a real boundary needs both out of
  agents' reach.
- **`connectors enable` takes the agent's word.** One call turns an installed server or skill on
  for every project and clears this project's "off". *Response:* a pending change the user approves.
- **A quiet repeating scheduled prompt runs whatever it says.** A steered agent can schedule
  instructions under a harmless title; quiet runs mark nothing unread (`daemon/schedule.js`),
  though the Timeline and agent window list them. *Response:* make an agent-made repeating
  prompt's first run notify.
- **Memory carries what an agent read into later sessions.** Agents save memories themselves and
  imports bring others' in; the index enters every later session's system prompt in that project
  (Claude Code's too, when shared). *Response:* no memory saves for agents reading strangers' text,
  or show each write for the user to keep or drop.
- **A model-written improvement briefs an agent with write access.** The daily run reads recent
  titles and opening requests (maybe a stranger's) and may add an entry whose `setup` text
  `/improve` sends as a brief (`daemon/improvements.js`); the card shows title, goal and why, not
  the brief. *Response:* leave stranger-started conversations out of its input; show a
  model-written brief in full before sending.

## When Vega, Mermaid or Temml ship a security fix

- **The pages allow `eval`.** Vega compiles expressions with `Function`, so `pagePolicy`
  (`daemon/server.js`) keeps `'unsafe-eval'`. *Response:* take the fix at once; consider
  `vega-interpreter` (a new dependency: the owner's call).

## When Cockpit runs where loopback has no IPv6 (a container, Linux with IPv6 off)

- **The daemon will not start:** it must hold `::1` too (`serveLoopback`), and Bun reports a
  missing address as the port taken. *Response:* tell the two apart; serve IPv4 alone only then.

## When `@mtcute/bun` is upgraded past 0.32.9, or Telegram changes its APIs

- **An account leans on mtcute's experimental Bun support and internals.**
  `daemon/telegram-user.js` signs in step by step (`sendCode`, `signIn`,
  `SESSION_PASSWORD_NEEDED`, `getPasswordHint`, `checkPassword`), resumes with `getMe` then
  `notifyLoggedIn` (which starts updates, as `auth/start.js` does) and reads Telegram's error texts.
  Only loaded and built under Bun 1.4.5; no live sign-in yet. Sign: a right code refused, messages
  never arriving. *Response:* re-read mtcute's `auth/` and `updates/manager.js`.
- **The account's own sends are told apart by id, or by text for 60 s.** A send echoed after a
  minute and before its id is known prompts the agent with its own words. *Response:* mark sends
  (an invisible suffix, or `via_bot`).
- **A webhook stops a polling bot** (`getUpdates` 409); the window says so. *Response:* offer to
  clear it, or a separate bot.

## When telemetry can leave the machine (export, share, sync, OTLP)

- **Exported telemetry leaks secrets.** *Response:* redact on export by default; preview before
  sharing.

## When announcing publicly, or publishing a package

- **Name collisions:** Red Hat's "Cockpit", and npm's `cockpit`. *Response:* check npm, GitHub and
  trademarks before announcing.
- **macOS only.** Process sampling, file tracing and the phone's away check (IOKit `ioreg`; elsewhere
  every notification goes). *Response:* state supported platforms; add Linux backends on demand.
- **No contribution guide or security policy.** *Response:* add CONTRIBUTING and SECURITY first.
- **Antigravity's terms** may cover third-party clients of a Google sign-in. *Response:* read them
  before announcing; drop Antigravity from the release if they forbid it.
