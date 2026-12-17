# Multi-harness Cockpit, Phase 2

Status: proposed, 2026-12-17. It follows Phase 0 (CaronSch/cockpit#279: room for a second harness)
and Phase 1 (CaronSch/cockpit#282: Google's Antigravity CLI in an Agent window, nothing added).

## Goal

Every harness Cockpit runs takes part in the whole workbench. It can be handed work by another
agent and hand back its answer. It can work beside another agent as a peer. It can review another
agent's work, take a conversation over from another, or answer the same prompt next to others to
compare. Under the hood, the multi-harness machinery is complete; the owner may still talk mostly
to omp.

Not goals:
- moving omp onto ACP;
- normalising the wire into a vocabulary of Cockpit's own;
- a shared browser for all harnesses;
- an agent mesh where any agent starts any other.

## Decision: omp leads by default, an ACP session may lead, and Cockpit owns the collaboration

There were two shapes for this phase.

- **Parity:** every harness gets all of Cockpit's tools, through an MCP server, and is driven
  directly.
- **omp leadership:** omp is the hub. Cockpit's tools stay on omp, and the other harnesses run
  as workers omp starts.

The owner allowed either and does not need to drive Antigravity directly. The council (below)
chose omp leadership, with the collaboration itself kept in the daemon:

- **Cockpit's tools stay omp's** (omp's RPC host tools, `HostTools` in `daemon/omp-session.js`):
  `schedule`, `plan`, `report_problem` and `telegram` are essential tools there, and `connectors`
  is discoverable.
  - Moved to MCP they would lose that: omp loads MCP tools through bash or eval, and Connectors'
    `mcp.allowedServers` overlay would switch the server off (`RISKS.md`, omp's tools section).
  - Parity would also need a new listener with a guard of its own, a secret kept out of the
    journal, and descriptions rewritten. All of that would serve harnesses whose additions are
    off by default.
- **omp gains one more host tool, `agents`.** With it, omp starts, messages, reads and stops
  conversations held by any harness.
- **Those conversations are first-class.** They are listed in Sessions and shown in an Agent
  window, and the user can answer them, take them over or archive them. They are not omp
  subagents: omp's own `task` subagents and IRC stay as they are, read only in the Subagent
  window. The tool's description tells agents to use their own subagents for work in their own
  harness.
- **The daemon owns the collaboration:** who is linked to whom, the delivery queue, where each
  answer goes, and who may answer a permission request. omp only asks for it.
- **Workers need no tools to talk back.** An ACP turn ends when its `session/prompt` is answered,
  and the daemon has the final text then. It delivers that text to whoever sent the prompt.
- **An ACP session may lead too (slice 4).** The owner leads with Gemini 4 Neon, which he reaches
  only through Antigravity, run by a wrapper around `agy` that points it at an API-key proxy. So
  a conversation of a profile whose *May lead* switch is on gets the same `agents` actions, and
  Cockpit's other tools, through a Cockpit MCP server. omp stays the default lead: its tools keep
  their existing host-tool load modes, and the collaboration underneath is the same daemon code.

```mermaid
flowchart LR
  user["User"] --> omp["omp or an ACP lead"]
  omp -- "agents (host tool or MCP)" --> daemon["Daemon: links, queue, routing, approvals"]
  daemon -- "ACP prompt" --> agy["Antigravity worker"]
  daemon -- "ACP prompt" --> acp["Any ACP worker"]
  agy -- "turn answer" --> daemon
  acp -- "turn answer" --> daemon
  daemon -- "deliver, labelled" --> omp
  user -. "watch, answer, take over" .-> agy
```

## What exists, verified 2026-12-17

**Handshakes** (ACP `initialize`, protocol 1):

|                     | `omp --mode acp` (19.4.9)   | `agy acp` (1.5.32)                              |
| ------------------- | --------------------------- | ----------------------------------------------- |
| MCP servers         | http, sse (stdio by the spec) | http (stdio by the spec)                       |
| Sessions            | load, list, fork, resume, close | load, list, fork, resume, close, additionalDirectories |
| System prompt added | no                          | `_meta.antigravity.systemPrompt.append`         |
| Other               | `_meta.steering`            | `_meta.antigravity` `tier`, `autoReview`, `turnUsage` |

**Gaps this phase closes:**
- **Deliveries to a busy Antigravity agent fail.** `daemon/deliver.js` sends with omp's
  `followUp`, which agy refuses mid-turn. That breaks pull request and Bugbot reviews sent into a
  busy Antigravity conversation. Scheduled prompts and Telegram cannot reach one yet: both need
  omp's tools.
- **The window has no capability flags.** It branches on `agy()` in about 20 places, and the
  server checks `'command' in session`. `SessionMeta` has `harness` but no capabilities.
- **The harness list is closed:** `'omp' | 'agy'` in `daemon/wire.js` and `daemon/server.js`.
- **Antigravity journals are kept from several places.** Backups leave them out, Stats does not
  read them, and every streamed piece of a reply stays in the log (`RISKS.md`, "When a third
  harness is added").
- **Settings changes never reach a running ACP conversation.** The launch key is omp's only
  (`daemon/hub.js` `launchKey`, `sleepIfOutdated`).
- **ACP `plan` updates become a note, not todos**, so `onTodo` never sees them.
- **Memory reaches omp only**, as an extension that writes into omp's system prompt
  (`daemon/memory/project-memory.js`).
- **The browser setting steers omp only** (`daemon/browser.js`).

## Concepts

- **Harness profile.** What it takes to run one ACP harness:
  - the command as an argument array;
  - its capabilities;
  - how instructions reach its model (agy: `_meta.antigravity.systemPrompt.append`, sent on
    every `session/new` and `session/resume`; otherwise none);
  - its quirks (agy's `name`/`args` on tool calls, its `messageId`).

  Profiles are built in (`agy`) or added by the user in Settings: a name, an argument array, and a
  base, `agy` or `generic`, from slice 1. A user profile with base `agy` (a wrapper around `agy`)
  runs with the `agy` profile's reducer quirks, instruction channel and mode mapping from its first
  conversation; base `generic` has none of them. A profile's command comes only from the user,
  never from a model; `agents.start` names a profile the user has made. Credentials a wrapper
  needs stay in the wrapper, never in the profile's arguments. Built-in profiles keep their own
  journal directory. User profiles share `<state>/acp/sessions`, with the profile named in each
  journal's header. A removed profile's conversations stay listed and readable, but do not wake.
- **Capabilities.** `SessionMeta.capabilities`, a list of names: `queue`, `steer`, `rewind`,
  `fork`, `btw`, `shell`, `models`, `thinking`, `compaction`, `todo`, `cost`, `forms`.
  - A conversation asleep takes them from its profile; once awake, `initialize` can narrow them.
  - The window shows what a session can do, and the server refuses the rest. The `agy()` checks
    go, and the harness name stays for labels.
- **Link.** A conversation started by or tied to another, kept in `<state>/agents.json`, as
  `daemon/forks.js` keeps forks:
  - `{ child, parent, group, role: 'worker' | 'peer' | 'handoff' | 'compare', startedBy: 'agent' | 'user', at }`;
    `parent` is null for a compare started from an empty window;
  - a group names conversations working together (a compare, a review, a set of peers).
  - Sessions shows a child under its parent; Timeline shows children at work. The agent window's
    Running line gets a chip per live child (`src/ui/window-link.js`).
  - The registry and persisted envelopes follow a rewind (`moved`), as every other
    per-conversation store in `daemon/main.js` does, so rewinding a lead strands no child.
- **Envelope.** One message queued for a conversation:
  `{ id, to, from: 'user' | 'schedule' | 'telegram' | 'review' | <conversation id>, replyTo, hops, text, attachments, state: 'queued' | 'sent' | 'failed' | 'cancelled' | 'superseded' }`.
  - **Stop in a conversation's window** stops its turn and cancels the envelopes other agents
    queued for it; each sender gets a notice that the user stopped it. The user's own queued
    messages go back to the draft, as omp's queue does. Scheduled and Telegram envelopes stay
    queued and are sent after the stop.
- **`cockpit` event.** One event kind for what the daemon itself does in a conversation: an
  envelope taken from the queue, a `!` line's output, the label on a prompt another agent sent,
  an answer routed elsewhere, a permission answered by an agent, a worker's disposition, an
  escalation to the user.
  - In an ACP journal it is journaled as `{ type: 'cockpit' }`, in order with the `acp` entries.
    Every reader of an ACP journal (resume, `daemon/conversation.js`, history) reads both kinds.
  - omp's journal is omp's own. For an omp conversation the daemon keeps them beside it, in the
    link registry by envelope, so a sleeping omp worker reads the same.
  - Raw omp frames and raw ACP stay on the wire as they are.

## Slice 1: ACP foundation

Shippable alone; changes no omp behaviour.

1. **`daemon/acp-session.js` with profiles.** `daemon/agy-session.js` becomes the generic ACP
   session plus an `agy` profile. The agy-specific fields in `src/agy/transcript.js` move behind
   the profile, and the reducer becomes `src/acp/transcript.js`.
2. **"Any ACP command".**
   - Settings' harness list holds the built-in profiles and the user's own (a name and an argument
     array). The Agent window's start screen lists those installed.
   - A user profile's conversation gets an id Cockpit makes (a UUID), which names its journal and
     its unread marks, pins and recaps. The harness's own session id is kept in the journal's
     header for `session/resume`. Antigravity's ids stay as they are.
3. **The queue.** A FIFO of envelopes in the ACP session.
   - It fixes `deliver.js` for every harness, and the window's Send while busy becomes a queued
     message rather than a refusal.
   - When an answer is followed by a queued prompt, the turn is not handed back. Each envelope
     still settles on its own, but there is no unread mark, no completion notification and no
     `onTurnEnded` (recaps, decision reviews) until the queue is empty. A `cockpit: show` owed
     by a drained turn is given then. Escalations do not wait: they notify at once (slice 2,
     rule 1). `signalOf` itself stays stateless. omp's own queue is unchanged.
4. **Capabilities** on `SessionMeta` and in the window (above). The harness union becomes the
   profile registry.
   - Modes too: an ACP window whose profile offers modes gets a mode menu (`session/set_mode`),
     and the daemon follows `modes.currentModeId` and `current_mode_update`. agy starts in
     `default`, which asks before acting. The mode last set is kept with the conversation, with
     whether the user set it, and set again on resume, as the config options are (agy resets both
     on `session/resume`).
   - The provider shown for a model comes from the profile, not from the reducer (agy's reducer
     says `google` for every ACP model today).
5. **Turn outcomes, the same for every harness.** The reducers set the facts quiet-run folding
   judges a turn by, the same way for omp and ACP: whether it failed or was stopped, and whether
   it asked its user something (a dialog shown, a form, an `ask` call under any MCP prefix).
   `src/omp/scheduled-runs.js` reads those facts, not omp's `AssistantItem` fields: an ACP prompt
   error or cancel is a note today, which folding neither sees nor counts as the run's.
6. **Safekeeping:**
   - backups carry `<state>/agy/`, `<state>/archive/agy/`, `<state>/acp/` and
     `<state>/archive/acp/`;
   - **a reply is journaled whole.** Chunks go on the wire as they come and are spent in
     `src/omp/event-log.js` by the whole step. The journal gets only the assembled step, written
     as it ends, at an abort, or as the process exits. Readers still take Phase 1's chunk-only
     journals;
   - journal readers flag a `version` they do not know.
7. **Plans as todos.** An ACP `plan` update becomes `transcript.todo`, so todo progress and
   `onTodo` follow it. The Plan window needs a plan made with the `plan` tool, which comes to ACP
   harnesses in slice 4.
8. **Launch keys for ACP.** A settings change reaches an ACP conversation by putting it to sleep
   once idle, as for omp.
9. **One get-or-create.** Waking a conversation for a delivery checks for a writer and creates a
   session in one step, before producers multiply (`deliver.js` `holder`).
10. **User profiles live in a file of their own**, `<state>/harnesses.json`, not in
    `settings.json`. A profile is a command Cockpit runs, so backups carry it in the group that
    warns its contents can run code: Agent setup (`agent`, `daemon/backup-files.js`).

## Slice 2: agents

**The `agents` tool.** omp holds it as a host tool; an ACP lead gets the same actions over MCP in
slice 4. It is offered only while Settings' *Agents* switch is on, off by default. Its actions:

| Action   | Arguments                                         | Returns |
| -------- | ------------------------------------------------- | ------- |
| `start`  | `harness` (a profile, or `omp`), `prompt`, `cwd?`, `model?`, `mode?`, `title?`, `role?`, `group?` | the conversation's lasting id, once it has started; a launch, sign-in, model or mode error at once |
| `send`   | `to`, `message`, `replyTo?` (default: the sender), `mode?` | the envelope's id |
| `read`   | `id`, `from?`                                     | the conversation's text since `from`, bounded |
| `list`   | none                                              | linked conversations, their state and pending requests; the profiles it may start, with the models each offers |
| `stop`   | `id`                                              | stops its turn, cancels the envelopes queued for it by the caller, and ends any peer exchange it is in |
| `answer` | `request`, `option` (`allow` or `deny`)           | done, or why not |

`mode` is an ACP mode id the worker's profile lists (`list` names them, with what each lets the
worker do unasked). It is checked against the lead's policy (rule 2 below): a mode the lead could
not act in unasked itself is refused, and so is a mode whose meaning no probe has verified. With
`start`, the worker starts in it. With `send`, it is set just before that envelope's prompt and
stays, unless the user set the worker's mode in its window: the user's mode stands, and `send`
says so. The daemon confirms the mode took before it sends the prompt. If the harness refuses
it, or reports another mode, `start` fails, or the envelope settles `failed` without its prompt
being sent. Without one, a worker starts in its profile's verified asking mode. A yolo omp can so
start Neon in agy's `auto` (once verified), and Neon then runs without a round trip to omp for
every request. omp workers take no `mode`: their policy is omp's own, as launched.

Rules 1 to 7 below govern the requests a harness actually sends. A mode that asks nothing sends
none, so Cockpit cannot check the file locations of actions it never sees. An approved mode is
not a sandbox: it is the lead's own freedom, lent to the worker.

`start` waits for the conversation to start (omp's `get_state`, ACP's `session/new`), never for
its turn. The `id` it returns lasts across sleep, restarts and a rewind (the registry answers to
the old id too, `moved`), unlike the hub's session id. A `model` asked for is checked once the
conversation has started, and `start` fails if it did not take: omp keeps its default when
`set_model` is refused (`daemon/omp-session.js`).

**Who `agents` reaches.** The daemon knows the caller from the session the host tool call came
from. `send`, `read`, `stop` and `answer` reach only the caller's links: its children and the
groups it started. Anything else is refused. The link registry (`<state>/agents.json`) ships in
this slice whether *Agents* is on or off: slice 3's handoff and compare use it. Backups carry it
with the conversations' metadata. Envelopes still queued are restored cancelled, as imported
schedules are restored paused.

**Routing.**
- When a turn the daemon prompted ends, its final text goes to the envelope's `replyTo`, through
  `deliver`, labelled: `[Cockpit · answer from ‹title› (‹harness›, ‹id›)]`.
  - Each envelope is settled and routed once, even when more are queued behind it. Only the
    user's notifications are held back between queued prompts.
  - **Agent envelopes are queued by the daemon for omp too.** omp's `followUp` joins the running
    turn (`daemon/hub.js`), so two envelopes, or an envelope and the user's message, would share
    one turn and one answer. The daemon sends an omp conversation one agent envelope at a time,
    after its turn ends. While an agent envelope's turn runs, scheduled, Telegram and review
    deliveries to that conversation wait in the same queue. Only the user's own message takes
    the turn over: the envelope settles `superseded`, and its sender gets a notice saying so.
  - A turn that ends stopped or failed routes a one-line notice saying so, never partial text,
    and only to the coordinator: it ends a peer exchange.
  - Envelopes between agents are written to disk before `send` returns, so a routed answer
    survives a daemon restart. One whose sending was cut off is never resent blindly. A worker
    turn a restart cut short is not woken with the restart's resume message
    (`daemon/restart.js`); its coordinator gets a stopped notice instead.
  - **An answer with nowhere to go** settles `failed`: its `replyTo` was archived, its profile
    removed, or it would not wake. The worker is then marked unread, whatever its `you=` said,
    so finished work is not lost.
- A prompt one agent sends another is labelled the same way, as scheduled runs are, so a
  transcript never says the user wrote it.
- Routed text is untrusted data. Its `@` mentions are defused (`src/omp/defuse-mentions.js`), and
  no attachment or command is ever taken from it. That includes the text of permission requests.
- **Peers are workers one coordinator started in one group, and talk through routing alone.**
  `send { to: A, message, replyTo: B }` delivers A's answer to B, as from A. B's answer goes back
  to A, and so on.
  - Only such an exchange alternates. Each hop raises `hops`. At the cap (default 8), the last
    answer goes to the coordinator.
  - A worker needs no tool. Only a conversation the user started holds `agents`: omp, or an ACP
    lead (slice 4). An omp worker gets none of Cockpit's tools: the daemon launches it without
    them.
- **The `agents` description carries the recipes**: delegating, a peer exchange, and
  cross-review (slice 3). Both kinds of lead read it, so neither needs a skill of its own.
- There is no blocking `wait`. The lead is woken by the delivered answer, which avoids deadlocks
  between a parent and the children it waits on.
- **Quiet or noisy, at the worker's word.** A worker ends its answer with one line of Cockpit's:
  exactly `^cockpit: you=(notify|quiet) lead=(shown|folded)$`, both keys in that order, as its
  last line and outside a code block. Any other last line counts as no line and stays visible.
  - **`you`:** with `notify`, the worker's conversation is marked unread, and so you are notified
    on the desktop and the phone (both follow the unread mark). With `quiet`, it is not.
  - **`lead`:** with `folded`, the label on the delivered answer is a worker answer's own, opening
    with a quiet mark that `src/omp/scheduled-runs.js` learns as a second opening. It is read for
    folding only: Stats and the Scheduled runs window never count it as a scheduled prompt. The
    daemon records the choice on the envelope. The lead's turn on that answer is folded by the
    quiet-run rules and reaches you only if the lead asks you something, reports a problem or
    fails (slice 1's turn outcomes, so an ACP lead's failures and questions count too). A turn
    that also holds a prompt of yours is never folded.
  - **The lead can unfold it.** A folded answer's label tells the lead that its plain reply will
    be folded, as the quiet-run note does, and how to show it. A lead that judges the user must
    see its reply (it was asked to report back, say) ends that reply with the line
    `cockpit: show`, exactly. That line counts only in a folded turn, the window hides it, and
    the turn then shows and marks unread. `lead=` counts only when the answer is routed to the
    coordinator, never between peers mid-exchange.
  - **A quiet worker turn is not recapped or reviewed**, as a quiet scheduled run is not
    (`daemon/main.js` `onTurnEnded`). Handoff asks for a recap when it needs one.
  - **Defaults hide nothing.** A missing, malformed or second line, or a turn that ended stopped
    or failed, means `you=notify lead=shown`.
  - **What a worker cannot quiet:** any dialog or question that reaches you, and the end of a
    peer exchange at the hop cap.
  - **Where the line counts:** only in a turn the daemon prompted with another agent's envelope,
    and only for a worker its instructions taught it to: its harness switch is on, or it is an
    omp worker, taught through its worker launch's appended prompt.
    - In a turn you prompted, after you take a worker over, it is ignored.
    - Read once, as the worker's answer ends; never in routed text on arrival.
    - It stays in the harness's journal, and the routed answer leaves it out. The window hides
      it once the disposition recorded for its envelope names it: a `cockpit` entry in an ACP
      journal, or the link registry for an omp worker, asleep or awake.
    - It is presentation, not authentication: an injected instruction can still sway the
      worker's choice. The defaults and what cannot be quieted bound that.

**Limits** (Settings, with these defaults):
- **Depth 1:** conversations `agents` starts never get `agents` themselves.
- **Launch settings are chosen per conversation, not per directory.** `launchWith` takes the
  conversation's link, and a worker is launched, woken and compared (`launchKey`) as a worker, for
  omp and ACP alike. Otherwise a delivery that wakes a worker would give it a lead's tools.
- **A worker never has more freedom than its lead.** `start` with `omp` is refused unless the
  lead's policy lets it run shell commands unasked (rule 2 below). The refusal says so, and that
  the user can change the lead's mode in its window (slice 1's mode menu): agy starts a Neon lead
  in `default`, which asks. An ACP worker starts in the `mode` its lead named, else in its
  profile's verified asking mode, and its requests then follow the rules below. A profile with no
  verified asking mode is started only on the same terms as `omp`. An omp worker's dialogs go to
  the user.
  - The ceiling holds after launch too. A worker's mode is checked on every
    `current_mode_update` and on resume. A mode above its lead's policy that the user did not
    set in the worker's window (the harness switched itself, say) is set back by the daemon,
    server-side, and the user is told. A mode the user sets in the window is the user's call,
    and the window shows it. A mode the lead set is checked again against the lead's policy as
    it is now: before each envelope is sent, before it is restored on resume, and whenever the
    lead's own mode or launch policy changes. Above it, the daemon sets the worker back to its
    verified asking mode and tells the user. If the profile has no such mode, the worker's queue
    is held until the user decides.
- **At most 3 live children per parent, 6 in all.** A `start` past either limit is refused with
  the reason.
- **A child's `cwd`** lies, after symlinks are resolved, inside the parent's directory or a
  worktree of the same repository (`daemon/projects.js` `projectOf`, which maps worktrees to the
  main checkout). It defaults to the parent's directory.
- **Stopping or putting a parent to sleep leaves its children alone**, as with forks. `stop`
  stops one child.
- **Telegram and schedules are not inherited.** A worker holds none of Cockpit's tools. By
  default, a worker gets the project memory read only (its index and topic files, with no
  instructions to change memories; omp workers too, through their worker launch, which tells the
  memory extension to stay read only): it reports durable findings back and the lead persists
  them. An opt-in Settings switch (off by default) lets workers write memory.

**Permission requests from a child.** The owner chose that the parent answers. Bounded:
1. The dialog shows in the child's window from the start, and the first answer wins
   (`answer()` already answers a request once). While the parent may answer it, it marks
   nothing unread and notifies no one: the hub holds back the `asks` signal it would otherwise
   act on at once (`daemon/hub.js`, `unread.awaited`). On escalation, the daemon emits a
   `cockpit` event that `signalOf` reads as `asks`, so unread, the desktop and the phone all
   follow. Escalation comes at the timeout (rule 6), or at once when the parent fails, exits or
   cannot be woken.
2. The parent is asked only when its harness would act unasked itself. For an omp parent, the
   daemon reads its policy as its omp was launched: `tools.approvalMode` and `tools.approval`, in
   its directory and with Cockpit's overlays, recorded at launch.
   - Any per-tool rule in `tools.approval`, `always-ask…`, or a policy it cannot read: the
     request goes to the user.
   - `write`: the parent answers the ACP kinds `read` and `search` only.
   - `yolo`: the parent answers file requests (`read`, `search`, `edit`) and shell requests
     (`execute`). A yolo parent could run the same command itself, so answering it adds nothing
     it lacks. Any other kind goes to the user.
   - **An ACP lead** (slice 4): its policy is its ACP mode when the request comes. The daemon
     follows `modes.currentModeId` from `session/new` and `session/resume`, and
     `current_mode_update`, and checks the mode again before taking the lead's answer. A profile
     maps mode ids, as `session/new` lists them and as the fake records them, onto these rules,
     but only for modes whose meaning a probe has verified. An unknown, unverified or unknowable
     mode sends the request to the user.
3. A file request goes to the parent only when all its ACP `toolCall.locations` lie inside the
   child's `cwd`, after symlinks are resolved. A path that does not exist yet is judged by its
   nearest existing parent. A file request with no locations, or one reaching outside, goes to
   the user. A shell request (`execute`) is judged by rule 2 alone. agy 1.5.32 sends
   `locations` on an edit's request, as a resolved path (the fake gains them); on reads and
   searches it is a probe (below).
4. The parent gets the raw call (`kind`, `rawInput`, `locations`), not only the child's title,
   which the child writes.
5. The parent may allow or reject once only, bound to the live request and the exact option id.
   `allow_always` would outlive the parent in the child harness's own settings. A request that
   offers no `allow_once` and `reject_once` goes to the user.
6. The parent's request arrives as a delivered message, which wakes it if it sleeps. Unanswered
   after 5 minutes, the request goes to the user: unread, with a notification.
7. The transcript shows who answered: "answered by agent ‹parent›" or "answered by you".

**The per-harness switch** (Settings, one per profile, off by default). It adds Cockpit's worker
instructions and the project memory index through the profile's instruction channel:
- the instructions say the final answer returns to whoever asked, and how to end it with the
  `cockpit:` line that says whether the user and the lead should hear of it;
- the project memory, built from `daemon/memory/project-memory.js`'s `memoryDir` and `block`
  moved to a shared module: user-started sessions get the same index and instructions on keeping it
  as omp gets; workers (omp and ACP alike) get the read-only index by default, with no instructions
  to write or delete memories, and pass durable findings to the lead to persist (unless the opt-in
  worker memory writes switch is on);
- a profile with no channel offers no switch until slice 4.

## Slice 3: workflows and parity

- **Cross-review.** A recipe in the `agents` description: the lead starts a worker of another
  harness on a diff, a plan or a pull request, with what to check, and acts on the answer. omp
  and an ACP lead both read it.
- **Handoff.** *Continue in…* in the agent window's menu starts a linked conversation (`role:
  'handoff'`) in the chosen harness. It starts from the conversation's recap (`daemon/recaps.js`),
  the journal's path, and the last exchange, in a labelled first prompt. The source is left as
  it was. A user action, never an agent's.
- **Compare.** The message box's send menu gains *Compare in…*: the draft goes to N chosen
  harnesses or models as N linked conversations in one group (`role: 'compare'`), shown in N
  windows split beside the source. Ordinary Agent windows, nothing new to render.
- **`!` lines for ACP.**
  - The daemon runs the user's own command (never an agent's) in the conversation's directory,
    with a bounded output (64 KiB), stoppable.
  - It journals the output as a `cockpit` event (the user's command, run by the daemon, not the
    agent's) and sends it with the next prompt as an embedded resource; `!!` keeps it out.
- **`/btw` and selection-Ask for ACP** are answered by the omp helper reading the journal, as
  recaps are, and labelled with the model that answered. `session/fork` waits until a probe shows
  a fork leaves its source untouched.
- **Stats for ACP journals.**
  - An ACP reader in the same worker and cache (`daemon/stats-journals.js`), keyed by harness.
  - Each fact carries its harness and provider: prompts, turns from prompt to answer, tool calls,
    and tokens where the harness reports them (agy's `turnUsage`).
  - Context size is not usage. A cost with no rate is shown as unpriced, never $0.
  - A prompt one agent routed to another is not one of the user's prompts. Its turns' tokens and
    spend count under an `agents` feature, as subagents' do.
- **The agent window's folded runs** name a folded worker answer as one (the conversation it
  came from), not as a "Quiet check" with a clock (`src/omp/items-view.js` `renderRuns`).
- **Browser.** Each harness uses its own. Settings' browser choice is labelled "omp only". agy's
  browser is probed (does it drive the user's own Chrome?) and the answer written in `RISKS.md`
  before the docs claim anything.
- **Telegram and the phone.** The phone page mounts the same Agent widget, so a worker is
  watched and answered there, and its notifications follow the same turn-end signal. Telegram
  stays omp's until slice 4: a chat links only by the code the `telegram` tool gives, and answers
  only through it.

## Slice 4: Cockpit MCP, and leads other than omp

Independent of slice 3, and may ship before it: the owner's Neon lead needs it. Its model-menu
entries use slice 3's handoff; if slice 4 ships first, it brings handoff with it.

- **Harness models in the model menu.** The Agent window's model menu, which is Cockpit's own,
  lists omp's models (as an omp session last listed them, kept by the daemon, so a Neon window
  lists them too). Below them come one entry per model of each profile with *May lead* on, named
  "‹model› via ‹profile›": "Gemini 4 Neon via Antigravity", say. A profile's models come from what
  its last `session/new` listed, kept per profile; until a profile has run once, it appears as one
  entry named after the profile, starting on its default model and recording its models then.
  - **The same harness:** picking another of its models changes it in place, as today
    (`set_model`, or the config option).
  - **In a window with no conversation of its own yet**, picking one starts a conversation of that
    profile on that model, unless the window is already paired (below).
  - **Crossing harnesses** reuses the conversation paired with this one for the picked profile,
    if there is one, whether or not either has history yet, so switching back and forth before
    the first message never makes a third journal. Otherwise it starts a handoff as slice 3's
    *Continue in…* does: a new conversation linked to this one as its handoff. It carries its
    context as below, not in a first prompt. Picking an omp model in a Neon conversation so goes
    back to the omp conversation it came from. With no such source (a Neon conversation begun in
    an empty window), or one archived or never written (it slept before anything was said, so omp
    has no journal to wake), it starts a new omp conversation.
  - **The switch, in order:**
    1. The daemon wakes or starts the destination.
    2. It confirms the picked model took (`set_model`, or the config option).
    3. Only then does it switch this window to the destination.

    On a failure the window stays where it was and says why. Other windows, and both
    conversations' unread marks, are left alone.
  - **What a switch carries** goes as a labelled block with the user's next message in the
    destination, never as a prompt of its own, so a switch spends no turn and marks nothing
    unread. It is attached only after a menu switch, and only when the source has new completed
    exchanges past the cursor: switching back without sending, or using both conversations side by
    side, injects nothing, and an in-flight turn is never counted as carried. It holds:
    - the other conversation's recap (`daemon/recaps.js`, which says what a conversation is for);
    - that conversation's completed exchanges since the last transfer, bounded as a handoff's last
      exchange is.

    The pair keeps both ids, a pending-transfer flag set by the switch, and, for each direction,
    the journal position last carried, which advances once the block is delivered. So a
    back-and-forth stays two journals, each told only what is new. The block is kept out of
    Sessions' `firstPrompt` preview, as scheduled prompt headers are. It is a summary, never the
    whole context, and the menu says so.
  - **A handoff link is provenance only.** It confers no `agents` authority, inherits no worker
    limits and lends no approvals: both conversations stay the user's own.
  - While Neon leads, rewind, `/research` and omp's own subagents are not offered.

- **Endpoint.** `/mcp` on the loopback listener, hand-written Streamable HTTP with JSON answers,
  no SDK, never on the phone listener. A guard of its own:
  - `Host` in the loopback list;
  - any `Origin`, or a `Sec-Fetch-Site` other than `none`, refused;
  - a per-launch bearer secret compared in constant time;
  - no cookie, no CORS.
  - Each check has a test in `tests/daemon.test.js`.
- **Long calls.** `/mcp` requests run with `srv.timeout(req, 0)`, since Bun ends a request idle
  for 10 s. agy's own MCP call timeout is probed. Before it expires, if the user has not answered,
  `ask` answers "asked: the reply comes as your next message", and the reply is delivered. A stop
  (`session/cancel`) answers a blocked `ask` at once, as cancelled, so agy never waits on it.
- **The secret.**
  - It goes only in the `mcpServers` headers of `session/new` and `session/resume`.
  - It is revoked when its process exits or *May lead* is turned off.
  - It is redacted from the `acp` event, the journal, errors and stderr before any of them is
    written: `record()` puts every outgoing ACP message on the wire and in the journal.
  - A profile's environment merges `127.0.0.1,localhost,::1` into both `NO_PROXY` and
    `no_proxy`, keeping what is there, so a wrapper's proxy never carries the secret. The server's
    URL is `http://127.0.0.1:<port>/mcp`.
- **Tools.** One neutral definition per tool (`name`, `description`, `inputSchema`), with omp's
  adapter and MCP's. The server is named `cockpit`, tool names bare. Descriptions say nothing
  omp-only. The daemon knows the caller from the bearer secret, as it knows omp's from its
  session.
- **Who gets it.** A conversation of a profile with *May lead* on (Settings, per profile, off by
  default), started by the user, gets all of it. A worker started by `agents` never does.
- **The `agy` base** gives a wrapper agy's instruction channel
  (`_meta.antigravity.systemPrompt.append`) and mode mapping (slice 1's profile base).
- **Order:**
  - first `agents` (all of slice 2's actions) and `ask`, which a lead needs;
  - then `schedule`, `plan`, `report_problem`, `telegram`;
  - `connectors` stays omp's: it writes omp overlays.
- **`ask` takes structured questions**, not omp's HTML form dialect, which other models are not
  trained on: `{ questions: [{ id, text, options?, multiple?, other? }] }`. The daemon shows them
  with the window's existing dialog views, opened and closed by `cockpit` events, and answered
  through the same `respondUi` path. One question set at a time; the first answer wins.
- **The MCP server's `instructions`** carry the switch's text for harnesses without a channel of
  their own.

## Probes before building

Each one is recorded against the real harness, the fake updated to match, before the slice that
leans on it:
- **Slice 2:**
  - whether agy sends `toolCall.locations` on read and search requests (it does on edits);
  - what each of agy's modes lets it do unasked;
  - whether agy accepts `session/set_mode` mid-turn (needed when lowering a lead's mode drops an
    active worker back to its asking mode).
- **Slice 3:**
  - whether agy's browser drives the user's own Chrome;
  - whether `session/fork` leaves its source untouched.
- **Slice 4:**
  - whether agy sends the `headers` of an HTTP `mcpServers` entry on `session/new` and
    `session/resume`;
  - which Streamable HTTP answers its MCP client needs: `202` for
    `notifications/initialized`, `405` for `GET /mcp`, an `Mcp-Session-Id`;
  - its MCP call timeout.

## What each harness gets

| Feature | omp | ACP, driven directly | ACP worker |
| --- | --- | --- | --- |
| Prompt, stop, approvals, attachments | ✓ | ✓ | ✓ (parent or user) |
| Queue while busy, deliveries | ✓ | slice 1 | slice 1 |
| Todo progress | ✓ | slice 1 (ACP plan) | slice 1 |
| Plan window | ✓ | slice 4, with *May lead* | no |
| Backups, Stats | ✓ | slices 1 and 3 | slices 1 and 3 |
| Start and message other agents | slice 2 | slice 4, with *May lead* | no (depth 1) |
| Instructions and memory | ✓ | slice 2 switch | slice 2 switch (memory read only by default) |
| `!` lines, `/btw`, selection-Ask | ✓ | slice 3 | slice 3 |
| `schedule`, `plan`, `report_problem`, `telegram`, `ask` tools | ✓ | slice 4, with *May lead* | no |
| Rewind, `/research`, `connectors` | ✓ | never | never |
| Browser | omp's, steered | its own | its own |
| Phone | ✓ | ✓ today | slice 2 (the phone's Agent widget) |
| Telegram | ✓ | slice 4, with *May lead* | no |

## Backwards compatibility

- **omp's path does not change:** rpc-ui, its host tools, its journals, its events.
- **Journals in Phase 1's format** (`version: 1`) are read as they are. A newer version is
  flagged, never misread; an entry of an unknown kind is shown as unrecognised.
- **Antigravity conversations keep their ids**, and unread marks, pins, recaps and annotations
  keep their keys.
- **Wire:** no version. The UI and the daemon ship together, and `daemon/ui-files.js` offers a
  reload when they differ.
- **Tool and action names are stable once shipped.** An action is added, never renamed.
- **Settings are new keys, defaulting to today's behaviour:** *Agents* off, every per-harness
  switch off, worker memory writes off.

## Adding a built-in harness

A user's own profile needs nothing in the repository. A harness built into Cockpit is ready when
it has:
1. a profile, and detection in Setup (installed, signed in, version);
2. a fake for tests, like `tests/fixtures/fake-agy.js`, built from a recording never committed;
3. conformance tests against the fake:
   - new and resumed conversations, and replay from the journal;
   - permission allow, deny and stop;
   - attachments; the queue; unknown messages shown;
   - capabilities narrowed by `initialize`;
   - no secret in the journal;
4. a `RISKS.md` section, "When ‹harness› is upgraded past ‹version›", with a threshold in
   `daemon/risks.js`;
5. a line in `CLAUDE.md`.

## Security and provenance

- **Slice 2 adds no listener and no secret:** `agents` travels on omp's RPC. Slice 4 brings
  `/mcp` with the guard above, and an ACP lead's calls there are bound to its conversation by
  its secret.
- **None of this is a sandbox.** Agents run as the user and can read `~/.cockpit/token`
  (`RISKS.md`). The bounds on parent approvals are policy, and the transcript says who answered.
- **Spend and provider crossing.** Workers spend on other providers' accounts, and a
  conversation's text moves between providers: to a worker, back to the lead, and through the
  helpers. Settings says so when *Agents* or a harness switch is turned on.
- **A profile's command is the user's**, set in Settings. No tool call can name a command.
- **Every fact keeps its source:** `harness` for what the harness said, `cockpit` for the
  daemon's `!` runs, and "agent ‹id›" for what one agent sent or answered for another.

## `RISKS.md` changes with this phase

- Rewrite "When a third harness is added, or Antigravity is used for real work": remove what
  slice 1 fixes, and keep the event vocabulary decision (raw on the wire, shared Transcript
  items).
- **New entries:**
  - "When Agents is turned on": spend amplification, the parent's approvals being policy, and
    loops (the hop cap);
  - "When a user ACP profile is added": unknown agents, unknown journals.
- Widen the memory entry: an instruction planted in memory reaches every harness with its switch
  on (including read-only workers); scheduled runs still write memory unattended, and workers do
  too if worker memory writes are turned on. Read-only memory for workers is instruction-level
  policy, not a filesystem sandbox.

## Owner decisions

Taken on 2026-12-17, after the council:
1. **Cross-provider helpers stay on for every harness.** Recaps, decision reviews, suggested
   replies, Spotlight's Ask, and slice 3's `/btw` read non-omp conversations on omp's models, as
   today. Settings says so where *Agents* and the harness switches are turned on.
2. **Workers read project memory only by default; the lead persists it.** Workers (omp and ACP
   with its switch on) get the memory index read only, with no instructions to change memories,
   and report durable findings back to the lead to save. An opt-in Settings switch (off by default)
   lets workers write memory. User-started sessions and scheduled runs keep writing memory as
   today.
3. **Default limits:** 3 live children per parent, 6 in all, a hop cap of 8, and a 5-minute
   approval timeout, all editable in Settings.
4. **omp stays required.** Setup still needs omp and a signed-in provider before a first agent.
5. **Neon leads through Antigravity.** The owner's lead model is Gemini 4 Neon, reached only
   through a wrapper around `agy`, never as an omp model. So an ACP session may lead (slice 4,
   no longer conditional), with the same `agents` actions and Cockpit's tools over MCP.
6. **Workers choose how loud their answers are.** Whether a worker's finished turn notifies the
   user, and whether the lead's turn on its answer is folded, is the worker's call, made per
   answer from the work it did.
7. **Neon in the model menu.** "Gemini 4 Neon via Antigravity" is picked like a model. Under the
   hood it is a handoff to a Neon lead, chosen over a model relaying in omp or the daemon
   stitching two conversations into one window: nothing sits in between, and no new rendering
   is needed.

## Council record

- **Delegates:** Claude Opus 5.5 and GPT Astra. No Gemini reviewer was available in omp.
- **Round 1** answered the decisions D1–D10. Both chose:
  - a daemon-hosted MCP over a shim or plugins;
  - one ACP session with profiles;
  - omp kept on rpc-ui, and raw events on the wire;
  - the queue first;
  - an ACP reader for Stats.

  Both corrected the brief: `SessionMeta` had no capabilities.
- **The follow-up** put the owner's answers and his note on omp leadership to them:
  - both chose omp-led orchestration with the collaboration owned by Cockpit;
  - Astra wanted a narrow MCP messaging tool for peers, while Opus showed that reply-to routing
    covers them. Routing was chosen; round 5 dropped the tool, as workers never get MCP;
  - both accepted the owner's parent-approval choice in the bounded form above.
- **Round 2** reviewed this spec: Claude Opus 7/10, GPT Astra 7.5/10. Fixed after it:
  - Telegram for ACP moved to slice 4;
  - `agents` reaches only the caller's links;
  - user profiles get Cockpit-made ids and a shared journal directory;
  - routing settles each envelope once and is persisted in slice 2;
  - the parent's policy is read as launched, with per-tool rules, and symlinks resolved;
  - workers get the memory index read only;
  - two additions cut as scope creep.

  Astra would send every child's shell request to the user. Kept with the parent under `yolo`,
  as the owner chose: the parent could run it itself.
  Both accepted that in round 3.
- **Round 3**, on the changes after round 2: Claude Opus 9/10, GPT Astra 9/10. Fixed after it:
  - a stopped or failed turn ends a peer exchange;
  - shell requests are judged by the parent's policy alone;
  - workers get no instructions to change memories;
  - workers reach the phone in slice 2.
- **Round 4** confirmed those fixes: Claude Opus 10/10, GPT Astra 10/10.
- **After the council**, the owner let workers write memory (owner decision 2), which lifts the
  read-only index rounds 2 and 3 had put on them.
- **After the council (2)**, owner decision 5 made slice 4 unconditional and let an ACP session
  lead.
- **Round 5**, on that change: Claude Opus 7/10, GPT Astra 7.5/10. Fixed after it:
  - launch settings per conversation, so a woken worker never gets a lead's tools;
  - a worker never has more freedom than its lead;
  - ACP modes mapped only once verified, and followed live;
  - the secret's lifecycle and `NO_PROXY`;
  - long `/mcp` calls;
  - the profile base moved to slice 1;
  - omp workers' dialogs go to the user.
- **Round 6** confirmed them: Claude Opus 9/10, GPT Astra 9/10. Fixed after it: a profile with
  no verified asking mode starts a worker only on `omp`'s terms; `ask` answers before agy's
  timeout, not after.
- **Round 7** confirmed them: Claude Opus 10/10, GPT Astra 10/10.
- **After the council (3)**, owner decision 6 let a worker choose how loud its answer is.
- **Round 8**, on that change: Claude Opus 8/10, GPT Astra 8/10. Fixed after it:
  - defaults that hide nothing (`notify`, `shown`);
  - an exact grammar;
  - the line counts only in turns another agent prompted, for workers taught it;
  - folding through scheduled runs' label, never with a prompt of the user's;
  - every dialog or question still reaches the user.
- **Round 9** confirmed them: Claude Opus 9/10, GPT Astra 9/10. Fixed after it: a folded answer
  has a label of its own, sharing scheduled runs' folding but never counted as one; a failed
  lead turn always shows.
- **Round 10** confirmed it: Claude Opus 10/10, GPT Astra 10/10.
- **The owner's review on the PR** found six bugs against the code and about twenty gaps. All are
  taken into the spec, among them:
  - escalation of a child's request that notifies at the timeout, not at once;
  - turn outcomes the same for every harness, and a lead that can unfold a folded turn;
  - a mode menu, so a Neon lead can start omp workers;
  - agent envelopes queued one at a time for omp too;
  - lasting ids from `start`;
  - journals that hold whole steps only;
  - the probes listed before building.
- **Round 11**, on taking in the owner's review: Claude Opus 8/10, GPT Astra 8.5/10. Fixed after
  it:
  - a queued turn end defers recaps and reviews instead of skipping them;
  - a mode is kept across a wake, and a worker's mode capped by its lead's;
  - other deliveries wait behind a delegated omp turn;
  - a requested model is checked;
  - interrupted worker turns are reported stopped, not resumed;
  - small corrections.
- **Round 12** confirmed them: Claude Opus 9/10, GPT Astra 9/10. Fixed after it: a queued turn end
  hands nothing back until the queue drains, but escalations notify at once; a mode the user set
  is restored on resume uncapped.
- **Round 13** confirmed them: Claude Opus 10/10, GPT Astra 10/10.
- **After round 13**, the owner revised decision 2: workers are read only for project memory by
  default (the lead persists durable findings), with an opt-in Settings switch to allow worker
  writes.
- **Round 14**, on a lead setting its worker's mode: Claude Opus 8/10, GPT Astra 8/10. Fixed
  after it:
  - a lead-set mode is checked again whenever the lead's policy changes, before each envelope
    and on resume;
  - a mode switch that did not take fails instead of running in the old mode;
  - a user's mode outranks the lead's;
  - a mode that asks nothing is named as no sandbox.
- **Round 15**, on that and on owner decision 7: Claude Opus 8/10, GPT Astra 8.5/10. Fixed after
  it:
  - a switch carries its context with the user's next message, so it spends no turn;
  - what is carried is the recap plus the exchanges since the last transfer, tracked per
    direction;
  - the model is confirmed before the window switches;
  - a handoff link confers no authority;
  - a switch within one harness happens in place, with a fallback when there is no source.
- **Round 16** confirmed them: Claude Opus 9.5/10, GPT Astra 9/10. Fixed after it: a pair is
  reused before the first message too, so no third journal; a menu handoff carries its context
  with the next message, not in a first prompt.
- **Round 17** confirmed it: Claude Opus 9.5/10, GPT Astra 10/10. Fixed after it: a source never
  written counts as none.
- **Round 18** confirmed it: Claude Opus 10/10.
- **After round 18**, a final pass fixed the model-menu cold start (fallback entry before a
  profile's first `session/new`), gated handoff deltas on an actual switch with completed
  exchanges (and kept them out of `firstPrompt`), added a mid-turn `session/set_mode` probe, and
  removed a stale mode-menu line.
