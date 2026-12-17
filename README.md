# Cockpit

**A modular, in-browser workbench for coding agents.**

Cockpit runs [omp](https://omp.sh) coding agents from a local daemon and shows them in your
browser, and on your phone if you like. Everything is a window: agents, sessions, notes, pull
requests, files and terminals are widgets you drag, split, stack and resize, side by side.

**[Try the live demo](https://caronsch.github.io/cockpit-www/)**: Cockpit replaying a recorded
session in your browser, nothing to install.

![Cockpit: an agent window beside a file and its scheduled runs](docs/screenshot.png)

- **Agents, rendered, not scraped.** Replies with tables, code, math, diagrams and charts; tool
  calls, approvals and questions as forms. Steer, stop, rewind or fork a conversation; open a
  running shell, a subagent or the agent's plan in a window of its own.
- **Know who needs you.** A window whose agent finished or asks something is highlighted until
  you look; the **Timeline** shows what is unread, at work and scheduled.
- **Agents that check back.** An agent schedules its own follow-ups (CI, a deploy, a daily report)
  instead of asking you to ping it; its quiet checks fold into one line.
- **Decisions, surfaced.** Under each reply, the decisions the agent took without asking you.
- **Every conversation, searchable.** **Search** (⌘K) finds any conversation in plain words, and
  **Ask** has an agent answer from them.
- **Pull requests beside their agent.** Comment on a diff and send your review, or Cursor
  Bugbot's, to the agent working on it.
- **Workspaces.** Named layouts as tabs in the top bar: ⌃⌥← / ⌃⌥→ or ⌃⌥1–9 switch, right-click or
  double-click renames, and dropping a window on a tab moves it there. Agents keep running in the
  ones not shown.
- **Your phone.** Start, read and answer conversations from an Android phone over
  [Tailscale](https://tailscale.com), with a buzz when an agent finishes or asks you something.

The top bar holds **Search** (⌘K), **Stats**, **Connectors**, **Settings** and **+ Window**.
Text size is in Settings, or ⌘+ / ⌘− / ⌘0 (the app's text, not the browser's zoom). **Update**
appears in the top bar when `main` moves on.

## Getting started

```bash
curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh
cd ~/cockpit && bun start   # http://cockpit.localhost:4777
```

[`install.sh`](install.sh) installs what is missing and nothing else, so rerunning it is safe:
[Bun](https://bun.sh) 1.4.4+, [omp](https://omp.sh) 19.4.9+ (into `~/.local/bin`), and Cockpit
into `~/cockpit` (`COCKPIT_DIR` picks another). An empty `~/.omp/agent/AGENTS.md` becomes
`@~/.claude/CLAUDE.md`, so omp follows Claude Code's instructions. For pull requests, install
[gh](https://cli.github.com) and run `gh auth login`.

Open the URL `bun start` prints **once**: it carries an access token the browser keeps as a cookie.
The daemon listens on loopback only and refuses other sites' requests.

A new machine opens on **Setup**, which checks each step live: omp, a model provider (**Sign in…**
runs `omp login`, or set `ANTHROPIC_API_KEY` and the like before `bun start`), the agents'
browser, GitHub and your phone. Then start an agent, pick a directory, and chat.

### Options

| Option | Default |
| --- | --- |
| `--port <n>` / `COCKPIT_PORT` | `4777` |
| `--omp <path>` / `COCKPIT_OMP` | `omp` on `PATH`, else `~/.local/bin/omp` |
| `--cwd <dir>` / `COCKPIT_CWD` (a new agent's suggested directory) | home |
| `COCKPIT_STATE_DIR` (token, settings, notes, workspaces) | `~/.cockpit` |
| `COCKPIT_OMP_SESSIONS` (omp's session files) | `~/.omp/agent/sessions` |
| `--tailscale <path>` / `COCKPIT_TAILSCALE` | `tailscale` on `PATH` |

e.g. `bun start --port 4800 --cwd ~/code/app`.

### Phone

Sign in to Tailscale on the Mac and the phone with the same account (MagicDNS on), and in
Android's VPN settings turn on **Always-on VPN** and **Block connections without VPN** for it.
Then turn on **Settings → Phone access**: a popup walks the phone through installing this Mac's
certificate and signing in with a QR code, which makes a passkey. The phone's fingerprint or face
then unlocks Cockpit and is asked again before anything is sent (**Fingerprint or face lasts** in
Settings lets one ask cover a few minutes). Only your own Tailscale devices get in, and only while
the Mac is awake and the daemon runs.

- **Never go past a certificate warning on the phone**: either it lacks this Mac's certificate, or
  something else is answering for the Mac. **New certificate** in the phone setup makes another.
- Lost the phone? **Forget passkeys** in the phone setup.
- The bell above the phone's session list turns on notifications, sent once the Mac has had no
  input for five minutes. They go through Google's push service, encrypted: Google sees when, not
  what.

### Backup and restore

**Settings → Backup & Restore** (on the Mac, or from Setup). Save the passphrase separately:
**there is no reset**, and keep a copy of the `.tar.gz.age` file off this machine. Restore verifies
an archive before changing anything; `age -d backup.tar.gz.age | tar -tzf -` lists it without
Cockpit.

- A backup holds project memory, omp journals and their files, notes, attachments, layouts, agent
  setup and conversation details; not your code, sign-ins, phone keys, running shells, apps or
  browser drafts (back up each browser profile for those). Journals may contain secrets.
- **Only restore your own backups:** agent settings, skills and extensions can run code.
- Stop other writers (standalone omp too) first. Merge adds missing records and keeps local
  conflicts; Replace also removes local-only files in the chosen categories. A restore ends
  terminal shells and restarts Cockpit; imported scheduled prompts wait for a new time; check
  Phone access and sign-ins afterwards.
- The original files are kept, unencrypted, in a private `rollback-*` folder in the state
  directory: remove it once you have checked the restore.

### Spend estimates

Spend is estimated as if every model were billed by the token: omp's recorded cost, else, for a
subscription or local model, the API price omp's small model looks up once (a web search, about
ten cents), kept in `~/.cockpit/model-rates.json` (remove an entry while the daemon is stopped to
look it up again). Nothing changes omp's billing.

### Version numbers

The release shown is counted from the checkout's first-parent history from 0.1.0: per merged PR,
major for a breaking change, minor for `feat` (or ten runtime paths), else patch.

## Develop

```bash
bun run typecheck         # tsc over JSDoc types
bun run test              # the daemon's security checks and a few pure modules
bun run claude-md:check   # CLAUDE.md's generated part is current and within budget
```

No build step: the UI is plain ES modules. CI runs all three on every push and pull request.
[`CLAUDE.md`](CLAUDE.md) holds the architecture and conventions; [`RISKS.md`](RISKS.md) the
deferred risks (`bun run risks` measures what this machine can).
