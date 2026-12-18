# Deferred risks

Risks that do not bite yet, under the threshold at which they do (policy: `CLAUDE.md`, "How we
decide"). Read the section a change approaches. `bun run risks` and the daemon measure what a
machine can, reading the numbers from these headings: keep their form. Raise a crossed threshold
with the owner before other work; delete a risk once fixed. Each: what goes wrong, its sign, the
*Response*.

## When a telemetry feature is built

- **The model-call proxy misses traffic:** OAuth logins and hard-coded endpoints bypass it.
  *Response:* try `omp auth-gateway` as the one choke point; label uncovered providers, never empty.
- **File-read tracking needs root** (`eslogger`, eBPF, fanotify). *Response:* an opt-in helper
  that only streams events; the daemon never runs as root; views say when it is off.
- **The telemetry store grows without bound.** *Response:* user-set retention by age and size, out
  of the page's replay.

## When the daemon restarts start costing work

- **A restart loses running turns:** `daemon/restart.js` wakes working agents from their journals,
  but the turn is gone. *Response:* relaunch with `omp --restore <session.jsonl>`.

## When agents' default model changes from claude-opus-5-5

- **Instructions weighed for one model stop fitting the next.** CLAUDE.md, the appended prompt,
  host tool descriptions and the research skill were cut for Opus 5.5; crossed when `omp config get
  modelRoles`' default differs. *Response:* remove each part on a branch, run `bun run context-eval
  origin/main`, delete for good where answers stay right; write the new model here.

## When agent sessions on this machine start above 60K tokens

- **What every session loads grows unchosen** (omp's prompt and tools, skills, MCP servers,
  instructions, memory); only CLAUDE.md has a budget. Measured: median first request of the last
  14 days' sessions, forks and rewinds out (December 2026: 48.5K). *Response:* compare per-project
  medians, diff a recent first request against an older one, cut what grew; raising the number is
  the owner's call.

## When omp is upgraded past 19.4.9

Crossed when the omp the daemon runs is newer (`OMP_MIN`, `daemon/setup.js`). 19.4.9 was checked
against 19.4.0's source for every entry below and live with Haiku 4.5 (not live: subagents,
revivals, notices, `set_editor_text`, `confirm`, retries, image attachments, `pythonExecution`).
Sources: `packages/coding-agent/src/` of github.com/can1357/oh-my-pi at the installed tag.

### The fake omp: any change to what the daemon reads from omp

- **The fake drifts from the real omp.** `tests/fixtures/fake-omp.js` copies frames recorded from
  18.19.0, checked against 19.4.9; the transcript also handles where real omp differs (whole first
  block in `message_start`, `content` on `*_end`, interleaved tool calls, a job's updates after its
  call). Sign: none, tests stay green. *Response:* re-record a session, diff frame types, update the
  fake and this version.

### Session upkeep: titles, compaction, unread marks

- **Auto-titles lean on `/rename`** with no title, answered by `session_info_update`. Sign: untitled
  sessions. *Response:* re-read `handleRename`, `renameTitle`; update `omp-session.js` and the fake.
- **Plain titles lean on the overlay's `title.icons: boring`.** Sign: icons and ALL-CAPS codes, or
  omp refusing the overlay. *Response:* check `omp config list`; update `daemon/omp-overlay.yml`.
- **Idle compaction leans on `usage.cttl.ephemeral1h` and `compact`.** Sign: long sessions never
  compacted, or twice. *Response:* re-read `cache-warmer.ts`, `idle-maintenance.ts`; drop ours once
  omp compacts idle over RPC (19.7.1: only its TUI calls `enableIdleMaintenance`; its cold-resume
  markers do reach RPC).
- **Unread marks lean on `get_state`'s `sessionId`** equalling the journal header's `id`. Sign: read
  state flipping when a session stops. *Response:* re-read `session-manager.ts`; update the fake.

### Journals: the Sessions window, asleep conversations, the archive

- **Sessions parses omp's private journals** (`daemon/history.js`), incrementally: journals only
  grow but for the `title` slot, each line starts `{"type":"…"`. Sign: untitled or missing
  conversations. *Response:* compare a fresh journal with the test fixtures; update the reader.
- **The session-start threshold reads journal heads** (name's time, `parentSession`, first
  assistant `usage`). Sign: "no agent sessions", or a median far off. *Response:* compare a fresh
  head with `sessionStart`.
- **An asleep conversation is read as omp would resume it** (`daemon/conversation.js`, keeping
  aborted replies and compactions in place on purpose); a rewind moves onto a new journal. Sign: a
  conversation looking different asleep, `onRewound` never firing. *Response:* compare
  `get_messages` of a resumed copy with `conversationOf`.
- **`omp gc` cannot see the archive** and may delete archived sessions' blobs. *Response:* if blobs
  matter, archive into omp's own `archive/sessions/`.

### Agent windows: what they ask, send and draw

- **Questions lean on omp's form reader:** `src/omp/html-form.js` ports 19.4.9's `html-form`
  parser and entity decoding. Sign: answers refused, fields missing. *Response:* diff and port.
- **Attachments, mentions, Ask/`/btw`, Fork, `!`, the responses view, names, todos and Sign in lean
  on omp internals:** `@"<path>"` mentions (foreign text defused by `src/omp/defuse-mentions.js`),
  `btw` records and refusal of a second `btw`, `--fork` copying without history, RPC `bash`,
  `stopReason`/`attribution`, `todoPhases`, `get_login_providers`. Sign: bare paths reaching the
  model, side answers lost, forks empty, `!` waiting, stuck "Working…". *Response:* re-read
  `file-mentions.ts`, `rpc-btw.ts`, `rpc-mode.ts`, `session-manager.ts`, `todo.ts`; update `src/omp/`
  and the fake.
- **The Shell command window leans on job reports** (`details.async.jobId`, `async-result`,
  `proc://` records). Sign: a job stuck running, another job's output. *Response:* compare a
  backgrounded shell's frames with `noteJobs`/`endJobs`.
- **Shortened paths lean on file tools' arguments** (`src/omp/tool-files.js`,
  `daemon/connector-usage.js`). Sign: wrong file opened. *Response:* re-read `path-utils.ts`,
  `edit/schemas.ts`; update both.
- **The phone lock lets `READ_COMMANDS` through:** each only reads in 19.4.9; one that starts
  writing shows nowhere. *Response:* re-check each on an upgrade.
- **New conversations' effort leans on `--thinking`** outranking a journal's. Sign: the flag
  refused, a resumed conversation changing effort. *Response:* compare `omp --help`'s levels.

### Prompts and tools from the daemon: deliveries, `schedule`, `report_problem`, `connectors`

- **Outside messages lean on `streamingBehavior: 'followUp'`** (`daemon/deliver.js`). Sign:
  refused or interrupting mid-turn. *Response:* re-read `agent-session.ts` (`prompt`).
- **Quiet scheduled runs lean on `agent_start` before the prompt** (`quietTurn`, `daemon/hub.js`);
  fails safe as unread. *Response:* re-read omp's agent loop.
- **Host tools lean on `set_host_tools`, `host_tool_call`, `host_tool_result`.** Sign:
  "set_host_tools failed", calls never answered. *Response:* re-read `rpc/host-tools.ts`.
- **Connectors lean on config overlays** (`mcp.allowedServers`, `skills.ignoredSkills`), omp's MCP
  files and `omp skill list --json`. Sign: an off server present, items or usage missing.
  *Response:* re-read omp://config-usage.md, omp://mcp-config.md, `mcp/config.ts`.

### One-shot `omp -p` runs and extensions: Spotlight's Ask, decision reviews, deep research, memory

- **Ask's guard keeps `omp -p` to reads** (`daemon/ask-guard.js`, `daemon/omp-paths.js`) of whole
  paths inside the journals. If omp stops loading `-e`, adds a tool or a path form, planted journal
  text could exfiltrate a file. *Response:* re-read `main.ts`, `path-utils.ts`, `read.ts`; check a
  URL and an outside file are refused.
- **Deep research's guard knows gatherers by `ctx.agent`** and allows only `web_search`, `read`,
  `write`, `yield` on public URLs (`finalUrl`, its own DNS lookup). If omp stops naming the agent or
  giving `finalUrl`, gatherers pass silently. *Response:* run a small `/research`; check a file
  outside `~/research/` is refused, alone and in a list.
- **Memory leans on `before_agent_start` and `tool_result` events.** Sign: agents never mention
  memory. *Response:* re-read `extensions/types.ts`.
- **Decision reviews and helper spend lean on `omp -p` flags, message timestamps and `--mode json`
  usage.** Sign: reviews failing or under no turn, helpers missing from Stats. *Response:* compare a
  short run's frames with the fake.

### Setup and the agents' browser

- **Setup and the default-model threshold lean on omp's CLI** (`config get modelRoles`, `models
  --json`, `omp login`'s prompts); the browser choice on `PI_BROWSER_*`, though a user's
  `browser.cdpUrl` overrides it. Sign: Setup saying nobody signed in while agents run, a hung login.
  *Response:* re-read `models-cli.ts`, `login-cli.ts`, `tools/browser.ts`.

### Accounts: several per provider, Balance and Fallback

- **Accounts lean on omp's account pool, `omp usage --json` and an `auth.accountPolicies`
  overlay.** An account a selector cannot name (no email) is not ordered; two policies naming one
  account stop omp, so an order is tried on a test omp first. Sign: orders refused or ignored.
  *Response:* re-read `auth/policy.ts`, `auth/rank.ts`, `usage-report.ts`; update `accounts.js`.

## When `gh` is upgraded past 2.103.3, or Cursor changes Bugbot

- **Pull requests parse `gh`'s output** (`daemon/github.js`, copied by `fake-gh.js`). Sign: PRs not
  offered, "gh did not say where the comment is". *Response:* compare with the fake.
- **The Bugbot watcher reads Bugbot's review format** (`src/github/bugbot.js`, as of 2026-11-02).
  Sign: hour-long timeouts with a review on GitHub. *Response:* read a fresh review; update the
  parser or `BUGBOT_COMMAND`.

## When agy is upgraded past 1.6.0

- **Antigravity leans on agy 1.6.0's ACP dialect** (tool `name`/`args`, `messageId`, modes
  `default`/`accept-edits`/`plan` resetting to `default` on resume, `auto` unavailable without
  sandbox, mid-turn `session/set_mode`, resolved `locations`, `_meta.antigravity.systemPrompt.append`,
  non-replaying `session/resume`, non-mutating `session/fork`, `session/prompt` `usage` vs
  `usage_update` context size, HTTP `mcpServers` with bearer headers, `/browser` independent of
  `PI_BROWSER_*`; `default` defers to local settings so no agy mode is treated as verified
  asking-only). Sign: unrecognised entries, a woken conversation that forgot. *Response:* record a
  fresh exchange (never committed); update `daemon/acp-session.js` and `src/acp/`.

## When Claude Code changes its memory format

- **Shared memory copies Claude Code's layout** (`claudeKey`, `MEMORY.md`'s first 200 lines or
  25,000 bytes). Sign: memories one side does not see. *Response:* re-read its docs; update
  `claudeKey` and `project-memory.js`.

## When running sessions start to pile up

- **Sessions that never sleep keep running:** `daemon/sleep.js` skips one asking, queued,
  compacting or with a background job. Sign: forgotten sessions, omp memory. *Response:* show
  awake sessions' age and memory; offer to end unshown ones idle a day.

## When the session history reaches thousands of journals

- **Listing past sessions gets slow** (every journal read at the first listing). Sign: over a
  second. *Response:* read heads and bounded tails, or persist summaries.
- **Stats' journal cache grows with history** (12.7 MB for 1.7 GB of journals). Sign: over 200 MB,
  or a slow first look. *Response:* fold old journals into per-day sums.

## When `~/.cockpit` passes 1 GB

- **Attached files are never deleted** (`attachments/<day>/`). *Response:* prune folders older than
  a week at start; show each pad's size.

## When building the browser pane or chasing shortcut parity

- **A browser tab cannot match cmux:** sites refuse framing, ⌘W/⌘T/⌘N cannot be caught.
  *Response:* a Tauri wrapper; until then the pane shows localhost only.
- **Some omp features are TUI-only** (`!!cmd`). *Response:* list the gaps; omp's TUI covers them.

## When a third harness is added, or Antigravity is used for real work

- **Raw harness events stay on the wire.** omp frames and ACP messages go on the stream raw,
  folded by `src/omp/transcript.js` and `src/acp/transcript.js` into shared `Transcript` items,
  with `SessionMeta.capabilities` and harness-neutral routes (`/prompt`, `/stop`, `/option`,
  `/mode`, `/shell`). *Response:* keep the shared `Transcript` items and capability flags.

## When a user ACP profile is added

- **A user profile runs its command as the user.** Profiles in `<state>/harnesses.json` are edited
  only in Settings (never by a model), backed up in Agent setup with its code-execution warning.
  *Response:* keep secrets inside wrapper scripts, not profile arguments.
- **Unknown ACP events and journal versions.** Custom ACP agents or newer Cockpit builds may emit
  unrecognised updates or journal versions. *Response:* surface unknown entries as unrecognised and
  flag unknown journal `version`s rather than misreading them.

## When Agents is turned on

- **Spend amplification and cross-provider data flow.** A lead conversation with `agents` on can
  start multiple worker conversations on other providers' accounts, and prompts, answers and
  project memory cross between providers (and through omp's helpers for recaps and suggestions).
  *Response:* `agents` and every per-harness instruction switch are off by default, bounded by
  Config's live-worker limits (3 per parent, 6 total), and disclosed where they are turned on.
- **Parent approvals and worker memory bounds are policy, not a sandbox.** Agents run as the user
  and can read `~/.cockpit/token`; parent permission forwarding (`daemon/agents.js`) and read-only
  worker memory constrain what Cockpit asks and instructs, not the OS. *Response:* bound parent
  approvals to once-only options, resolved `cwd` paths and the lead's own launch policy, show who
  answered in the transcript, and keep workers read-only on memory unless opted in.
- **Peer exchanges can loop.** Two peer workers routed to each other could bounce messages back and
  forth without converging. *Response:* enforce Config's hop cap (default 8), returning the final
  answer unquieted to the coordinator when reached.
- **Local MCP server (`/mcp`) for ACP leads.** Enabled only per profile via *May lead* (off by
  default) and only for user-started sessions (never workers). Loopback-only (never on the tailnet
  listener), refuses any `Origin` header and browser `Sec-Fetch-Site`, requires a per-launch bearer
  secret compared in constant time, merges loopback into `NO_PROXY`/`no_proxy`, and redacts the
  secret from journals, streams, errors and stderr. *Response:* revoke secrets on process exit or
  when *May lead* is toggled off.

## When access widens beyond the owner's own tailnet devices (a second user, node sharing, Funnel)

- **One identity, all or nothing:** every owner device gets all of `PHONE_ROUTES`; Funnel carries
  no identity. *Response:* per-person auth and isolation; never use Funnel.
- **An open stream and a push subscription outlive their whois verdict.** *Response:* rerun the
  gate on the stream's heartbeat; drop subscriptions of refused devices.
- **The telemetry store holds secrets in plain text.** *Response:* redact; encrypt at rest.

## When Phone access is used on a slow or metered connection

- **A long awake conversation is heavy to open** (tens of MB, uncompressed). *Response:* gzip the
  stream, or load history from the gzipped journal.
- **A phone page's followed conversations only grow** until reload. *Response:* unfollow unshown
  ones.
- **Every load rechecks ~130 UI files** over Bun's six HTTP/1.1 connections: ~2 s at 80 ms round
  trip, though unchanged ones answer 304. *Response:* versioned, immutable file URLs.

## When Tailscale is upgraded past 1.106

- **Phone access parses `tailscale status --json` and `whois --json`** (copied by
  `fake-tailscale.js`). Sign: Phone access stuck in error, every phone request refused.
  *Response:* compare with the fake.

## When the phone reaches Phone access without its Tailscale tunnel up

- **Going past Chrome's certificate warning hands an impostor the token cookie.** No HSTS.
  *Response for now:* README and setup say never go past it; the always-on VPN.

## When the phone trusts the Mac's CA

- **Android may not check its name constraints;** only that the CA key is never written
  (`daemon/phone-tls.js`) limits it. *Response:* keep it so.
- **The server key is on disk** (`phone-tls.json`, owner-only, beside the token anyway).
- **A new tailnet address or name needs a new CA and passkey;** the old CA lingers. *Response:*
  remove it under Trusted credentials → User.

## When the phone is lost or stolen

- **The screen lock stands in for the fingerprint.** *Response:* **Forget passkeys**, remove the
  phone from the tailnet.
- **An open page keeps reading** new events and, for two minutes, the phone routes. *Response:*
  none; the screen lock guards it.
- **A linked Telegram chat is outside the passkey.** **Forget passkeys** unlinks every chat.
- **Notifications show agents' questions on the lock screen.** *Response:* a neutral text if that
  matters more.
- **Viewing writes pass without the passkey** (`view`, `daemon/server.js`: read marks, reply
  suggestions, waking a known journal); none sends an agent anything. *Response:* keep it so.

## When the Mac restarts while away from it

- **The daemon is not a login item.** *Response:* a launchd agent if this bites.

## When a second macOS account, or an app the owner does not trust, runs on the Mac

- **The token cookie goes to any port on the daemon's host name,** so another local server gets
  shells as the owner. *Response:* a per-start session cookie, the token only for signing in.

## When agents run unattended on what strangers wrote (open Telegram chats, scheduled runs, research)

- **omp's approvals do not hold:** agents can read `~/.cockpit/token` and drive the API.
  *Response:* say so; a hidden token needs the daemon as another user.
- **Telegram's switches bind the tool, not the agent** (the token reaches the API, the session file
  is readable). *Response:* setup says so.
- **`connectors enable` takes the agent's word.** *Response:* a pending change the user approves.
- **A quiet repeating scheduled prompt runs whatever it says** under a harmless title. *Response:*
  make an agent-made repeating prompt's first run notify.
- **Memory carries what an agent read into later sessions** (including ACP harnesses whose
  instruction switch is on; read-only workers are instruction-level policy, not a sandbox).
  *Response:* keep workers read-only by default, no memory saves while reading strangers' text, or
  show each write.
- **A model-written improvement briefs an agent** (`daemon/improvements.js`; the card hides the
  brief). *Response:* leave stranger-started conversations out; show the brief before sending.

## When Vega, Mermaid or Temml ship a security fix

- **The pages allow `eval`** (`'unsafe-eval'` for Vega). *Response:* take the fix at once; consider
  `vega-interpreter` (the owner's call).

## When Cockpit runs where loopback has no IPv6 (a container, Linux with IPv6 off)

- **The daemon will not start** without `::1`, reported as the port taken. *Response:* tell the two
  apart; serve IPv4 alone only then.

## When `@mtcute/bun` is upgraded past 0.32.9, or Telegram changes its APIs

- **An account leans on mtcute internals** (step-by-step sign-in, `notifyLoggedIn`; no live sign-in
  yet). Sign: right codes refused, messages never arriving. *Response:* re-read mtcute's `auth/`.
- **The account's own sends are told apart by id, or by text for 60 s;** a late echo prompts the
  agent with its own words. *Response:* mark sends.
- **A webhook stops a polling bot** (409). *Response:* offer to clear it.

## When telemetry can leave the machine (export, share, sync, OTLP)

- **Exported telemetry leaks secrets.** *Response:* redact by default; preview before sharing.

## When announcing publicly, or publishing a package

- **Name collisions** (Red Hat's Cockpit, npm's `cockpit`). *Response:* check before announcing.
- **macOS only** (process sampling, file tracing, the phone's away check). *Response:* state it.
- **No contribution guide or security policy.** *Response:* add CONTRIBUTING and SECURITY.
- **Antigravity's terms** may cover third-party clients. *Response:* read them; drop it if barred.
