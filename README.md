# Cockpit

```bash
curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh
```

**A modular, in-browser workbench for coding agents.**

Cockpit runs [omp](https://omp.sh) coding agents from a local daemon and shows them in your
browser, and optionally on your phone. Everything is a window: agents, past sessions, notes, pull
requests and files are widgets you drag, split, stack and resize on a snapping grid, side by side.

**[Try the live demo](https://caronsch.github.io/cockpit-www/)**: Cockpit's own interface
replaying a recorded session in your browser, with nothing to install.

![Cockpit: an agent adds due dates to a small todo CLI, then schedules a quiet check and a daily summary; under each reply, the decisions it took without asking, and the quiet check folded into one line; beside it, todo.js and the Scheduled runs window](docs/screenshot.png)

- **Agents, rendered, not scraped.** Each Agent window draws omp's event stream: replies with
  tables, code, math, Mermaid diagrams and Vega-Lite charts; tool calls, approvals and questions
  as forms; model, thinking level and slash commands. Steer, stop, rewind or fork a conversation.
  A running shell, a subagent or the agent's plan opens in a window of its own beside it.
- **Know who needs you.** A window whose agent finished or asks something gets a cyan border
  until you look; the **Timeline** shows what is unread, who is at work and what is scheduled;
  desktop notifications are a switch away.
- **Agents that check back.** An agent schedules its own follow-ups (CI still running, a deploy
  rolling out, a daily report) instead of asking you to ping it. Its own checks run quiet: folded
  into one line, nothing marked unread, all of them in a **Scheduled runs** window. What you asked
  for shows in full.
- **Decisions, surfaced.** Under each reply, the decisions the agent took without asking you.
- **Every conversation, searchable.** **Sessions** lists them all, live; **⌘K** searches them in
  plain words, and **Ask** has an agent answer from them.
- **Pull requests beside their agent.** Read a PR's diff, comment on lines, and send your review,
  or Cursor Bugbot's, to the agent working on it.
- **Workspaces.** Named layouts, like macOS desktops: **⌃⌥←** / **⌃⌥→** switch, and agents keep
  running in the ones not shown.
- **Your phone.** Start, read and answer your agents from an Android phone over
  [Tailscale](https://tailscale.com), as an app of its own, which can buzz when an agent finishes
  or asks you something while you're away from the Mac.

Long conversations left idle are compacted just before their prompt cache expires, so picking one
up again stays cheap. **Config** in the top bar holds the switches; **Update** appears there when
`main` moves on.

## Getting started

### 1. Install

```bash
curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh
```

[`install.sh`](install.sh) installs what is missing and changes nothing else, so running it again
is safe: [Bun](https://bun.sh) 1.4.4 or later, [omp](https://omp.sh) 19.4.9 or later (into
`~/.local/bin`; the daemon runs the `omp` on your `PATH`, else that one), and Cockpit itself, into
`~/cockpit` (`COCKPIT_DIR` picks another directory). An empty `~/.omp/agent/AGENTS.md` becomes
`@~/.claude/CLAUDE.md`, so omp follows the same instructions as Claude Code. For pull request
windows, also install GitHub's [gh](https://cli.github.com) and run `gh auth login`.

### 2. Start the daemon

```bash
cd ~/cockpit && bun start   # http://cockpit.localhost:4777
```

Open the URL `bun start` prints **once**: it carries an access token the browser keeps as a
cookie. The daemon listens on loopback only and refuses requests from other sites.

### 3. Follow Setup

A machine not set up yet opens on the **Setup** window, which checks each step live: omp, a model
provider (**Sign in…** runs `omp login` from the window, or set `ANTHROPIC_API_KEY` and the like
before `bun start`), where agents open web pages, GitHub, your phone, and the daemon's switches.
Then **Start an agent**, pick a directory, and chat.

### Backup and restore

On the Mac, open **Config → Backup & Restore** (or restore from **Setup**). Pick what to
include and save the passphrase separately: **there is no reset**. Keep a copy of the
`.tar.gz.age` download off this machine. Open it in Restore to verify it without changing
anything. To read it independently, use `age -d backup.tar.gz.age | tar -tzf -` to list
the files; extract a trusted copy into an empty folder with `-xzf -` instead.

Expand **Last export on this Mac** to see the archive’s suggested filename, encrypted
size, Cockpit version and included categories. All browsers share this record. It marks
when Cockpit took the snapshot, not whether the browser finished saving it.

Back up each browser profile separately if you want its drafts and preferences. Project
memory, omp journals and their files, notes, attachments, layouts, agent setup and
conversation details come from disk. This is not a backup of your code checkouts, sign-ins,
phone keys, running shells or installed applications. Links are skipped. Journals and
configuration may themselves contain secrets. Only restore your own trusted backups:
agent settings, skills and extensions can run code.

Stop other writers, including standalone omp, before restoring. Review the destination
folders (check out repositories separately) and any conflicts. Merge adds missing records
and keeps local conflicts by default. Replace also removes local-only files in selected
categories, except shared blobs. A restore ends terminal shells and restarts Cockpit.
Set a new time to resume each imported scheduled prompt. Check Phone access and sign in
again where needed. The private `rollback-*` directory under the state folder contains
the original files under their logical roots, `browser.json` and `undo.json` (entries
with `old: false` are additions). It is not encrypted: keep it private, then remove it
once you have checked the restore.

### Phone

Sign in to Tailscale on the Mac and in the phone's Tailscale app with the same account, and in
Android's VPN settings turn on **Always-on VPN** and **Block connections without VPN** for it.
Then turn on **Phone access** (in Setup or Config): a popup walks the phone through the rest,
installing this Mac's certificate (sent over Tailscale) and signing in with a QR code, which makes
a passkey on the phone. From then on the phone's fingerprint or face unlocks Cockpit, and is asked
again before anything is sent; **Fingerprint or face lasts** in Config lets one ask cover a few
minutes of sending. It needs MagicDNS on in Tailscale. Lost the phone? **Forget passkeys** in the
phone setup. Only your own Tailscale devices get in, and nothing is hosted: it works while the Mac
is awake and the daemon runs. Never go past a certificate warning on the phone: either it lacks
this Mac's certificate, or something else is answering for the Mac. If the phone lost it, or you
went past a warning once, **New certificate** in the phone setup makes another to send and install.

Tap the bell above the phone's session list to have it notified when an agent finishes or asks
you something, once the Mac has had no keyboard or mouse input for five minutes and you still
haven't read it. Notifications reach the phone through Google's push service (the only way to wake
a Chrome app), encrypted for the phone: Google sees when one is sent, not what it says.

### Options

| Option | Default |
| --- | --- |
| `--port <n>` / `COCKPIT_PORT` | `4777` |
| `--omp <path>` / `COCKPIT_OMP` | `omp` on `PATH`, else `~/.local/bin/omp` |
| `--cwd <dir>` / `COCKPIT_CWD` (the directory a new agent window suggests) | your home directory |
| `COCKPIT_STATE_DIR` (token, settings, notes, workspaces) | `~/.cockpit` |
| `COCKPIT_OMP_SESSIONS` (omp's session files) | `~/.omp/agent/sessions` |
| `--tailscale <path>` / `COCKPIT_TAILSCALE` (Phone access) | `tailscale` on `PATH` |

Pass flags through with `bun start --port 4800 --cwd ~/code/app`.

### Spend estimates

Cockpit estimates spend as if every model were billed by the token. Where omp
records a cost for a request, Cockpit uses it. For a model omp records at no
cost (a subscription such as OpenAI Codex, or a local model), the daemon looks
up the model's API price the first time it sees the model spend tokens: a
one-time web search by omp's small model, about ten cents. That uses the
vendor's own per-token price, or a comparable model's when there is none, and
is kept in `~/.cockpit/model-rates.json`. To look a model up again, remove its entry while the daemon is stopped.
Past turns with recorded token counts are priced too. These are estimates, not
charges, and they change none of omp's billing or budget settings.

### Version numbers

The Agent welcome card shows the release calculated from the checkout's first-parent
history, starting at 0.1.0. Each merged PR advances major for a breaking change (`!` or a
`BREAKING CHANGE:` footer), minor for `feat` or at least ten runtime paths, otherwise
patch. Use a squash or merge commit for one bump per PR. On rebase, adjacent commits
with the same `(#number)` count together; unmarked commits count individually. Without
the full history Cockpit falls back to the package version.

## Develop

```bash
bun run typecheck         # tsc over JSDoc types
bun run test              # the daemon's security checks and a few pure modules
bun run claude-md:check   # generated part of CLAUDE.md is current, the file within its budget
```

No build step: the UI is plain ES modules. CI runs all three on every push to `main` and every
pull request.

- [`CLAUDE.md`](CLAUDE.md): architecture, conventions, how to add a widget.
- [`RISKS.md`](RISKS.md): deferred risks and when they bite; `bun run risks` measures the ones
  this machine can.
