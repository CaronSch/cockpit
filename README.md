# Cockpit

```bash
curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh
```

**A modular, in-browser workbench for coding agents.**

Cockpit runs coding agents from a local daemon and shows them in your browser, and
optionally on your phone; each Agent window runs [omp](https://omp.sh). Everything is a window:
chats, past sessions, notes, pull requests and files are widgets you drag, split, stack and
resize on a snapping grid, as many as you like, side by side.

![Cockpit: an agent adds due dates to a small todo CLI; under its reply, the five decisions it took without asking; beside it, todo.js opened from a path in the reply](docs/screenshot.png)

| Window | What it does |
| --- | --- |
| **Agent** | Chat with an omp agent in a directory (a new window offers the directories of your latest conversations, one click to start there): streamed replies with tables, code blocks (each with a Copy button), math, Mermaid diagrams and Vega-Lite charts (each with Save, as SVG or PNG) and images; tool calls, approvals and questions; model, thinking level and slash commands; steer, stop, rewind or fork. Shows its todo progress and, under the conversation, what goes with it, each a click away in a tab of its own (or dragged out as a window): a running shell's command and live output, a subagent's work, a scheduled prompt to read and edit (its text and when it runs), and the agent's plan. In a shell's or a subagent's window, select text to **Ask** the agent what is running or why. `@` mentions files, `#` pull requests, `!` runs a shell command, and `.` alone tells the agent to carry on, as in omp's own editor, without a prompt in the chat; select reply text to comment on it or **Ask** about it (**C** / **A** while the buttons show). Files pasted or dropped show in your prompt as thumbnails. After each reply the empty message box suggests, greyed, what you might send next; **Tab** takes it (on a phone, a tap on it), as in omp's own editor. A reply longer than the window stays at its start as it comes in, to read from the top; the round arrow at the foot goes to its end. **⌘↑** / **⌘↓** (Ctrl elsewhere) jump to the agent's previous or next reply. `/fork <prompt>` forks the conversation in the background and sends the fork that prompt; dragging **Send** onto the grid forks it into a new window with the message instead. A fork copies the conversation as of the agent's last finished reply, gets a name of its own from its first prompt, and **Forks** lists a conversation's forks and the one it came from; related windows on screen share a colour in their title bars. `/research <question>` runs deep research: the agent hands the searching to cheap subagents, checks every quote they bring back against its page, and writes a sourced report under `~/research/`. With *Review decisions* on, each turn lists up to five decisions the agent took without you. Paths and pull requests in replies open with a click or drag out as windows. |
| **Sessions** | Every conversation in one list, with how each is doing (working, *done*, *needs you*); narrow to a workspace (the conversations started there, open or not) or a directory, and sort from its title bar (**View**). Click or drag one into an agent window; archive, restore, pin or mark unread. |
| **Timeline** | Split at now, and fitted to the window: in a short one, one row; in a taller one, the unread conversations, those that need you, and each day's scheduled prompts stack in columns, centred, with subagents under their session as room allows. Left: conversations with news you have not read (from the last week, each with how long ago), then agents at work with their running subagents under them (side by side while they fit; stacked once they would run past their side of the window), and those that need your answer in amber beside now, with the problems agents reported (`report_problem` tool) beside them until you dismiss them with × or the agent withdraws one whose problem is gone. Right: the prompts agents scheduled, soonest first, under Today / Tomorrow / the weekday. Agents schedule follow-ups themselves (`schedule` tool) instead of asking you to ping them, and their window lists what is scheduled; one missed while the Mac slept runs ten minutes after it wakes, and one that ran rings its conversation until you read it. Point at an unread one and click its × to mark it read; drag a label out of the window to delete the prompt (**Delete Task**) or archive the conversation (**Archive Session**). Click a conversation to show it, a scheduled one to edit its prompt and time. |
| **Spotlight** | **⌘K** (Ctrl+K) anywhere: search every conversation in plain words, floating; **Ask** (⌘↵) has an agent read your conversations and answer, naming the ones that do (a model call per question, up to a minute or two). Enter shows the conversation. |
| **Stats** | The chart icon in the top bar, floating: how hooked you are (a score, for fun), then who does what to whom (you and your agents both ways, agents and their models and tools, the workbench, your phone), when and where, and the records, with charts. Tokens, estimated cost and models come from every omp journal, all time; the rest Cockpit counts from the day it is installed. Read off the daemon's thread; nothing leaves the Mac. |
| **Connectors** | The plug icon in the top bar, floating: which MCP servers, skills and omp settings the agents Cockpit starts load, for all projects or one (a git repository and its worktrees), with how often each project's agents used each. omp's own config is never changed. **Suggest settings** has a model read a project's history and propose what to turn off or on, with reasons; nothing changes until you apply it. A new server or skill is on only where it was added. An agent that needs one that is off asks you, then turns it on for the project or for all of them. |
| **Notes** | Markdown notes with inline screenshots and files, kept in `~/.cockpit/scratchpads/`. |
| **Pull request** | A GitHub pull request beside its agent: description, conversation and diff with line comments. Comment on or ask about highlighted parts and send them to the agent as one review; **Bugbot** sends it Cursor Bugbot's findings. The list colours open and draft pull requests and filters by status and author. |
| **File** | A Markdown, JSON, text or code file with line numbers, opened from a path in a reply (at the line it names); Markdown shows rendered. |
| **Setup** | What this machine needs before a first agent, checked live: omp, a model provider (sign in through omp's login from the window), the agents' browser, GitHub's CLI, your phone (optional) and the daemon's switches. Opens by itself on a machine not set up yet. |

A window whose agent finished or asks something while you looked away gets a cyan border and
stays unread, everywhere, until you click or type in it; *Desktop notifications* in **Config**
tells you as well.

**Config** in the top bar holds the switches. Per browser: *Compact work* (on) folds each stretch
of the agent's thinking and tool calls into one line; *Only prompts and responses* hides the
agent's work in between; *Animated selection* glides between words as you select; *Desktop
notifications* (off) notifies you when an agent finishes or needs you. Kept by the daemon, for
every browser:

- *Compact idle conversations* (on): compacts a long conversation just before its prompt cache
  expires. A window dims when that point nears.
- *Review decisions* (off): lists, under each reply, the decisions the agent took without you.
- *I have ADHD* (off): agents answer by the [i-have-adhd](https://github.com/ayghri/i-have-adhd)
  rules.
- *Agents’ browser*: where agents open web pages: a separate Chrome (default), your own, or as
  omp is set up.
- *Phone access* (off): see **Phone** below.
- *Risk notices* (off): for developing Cockpit, see **Risks** below.
- *Accounts*: signs omp in to a model provider, or with another account (`omp login`).

**Workspaces.** A workspace is a named layout of windows, like a macOS desktop. The switcher in
the top bar names the one shown; point at it and it lists them all, with what each holds. Click
one to show it in this window instead (its agents keep running), **New workspace** adds one, and
the pencil or bin on a workspace you point at (or a right-click) renames or deletes it. **⌃⌥←** and **⌃⌥→** step to the workspace before or after,
**⌃⌥1**–**⌃⌥9** jump to one, from anywhere (a terminal too). Drag a window onto the switcher and
drop it on a workspace to move it there. Layouts are kept by the daemon
(`~/.cockpit/workspaces.json`), so they survive a browser restart; a reload shows the same
workspace, and two browser windows may show the same one, kept in step.

**Updates.** Every hour the daemon checks GitHub for a newer `main`. When there is one, the top bar
shows **Update**: it fast-forwards the checkout the daemon runs from, restarts the daemon (agents
cut short carry on, as after `bun run restart`) and reloads the page. While an agent is at work it
reads **Schedule update** instead: pressed, Cockpit updates the first time no agent is at work, and
the button reads **Update scheduled** until then (press it again to cancel); open pages then offer
**Reload**. Where updating would be more than a fast-forward of a clean `main` (another branch,
local changes or commits, or new dependencies to install), it shows **Manual update required**
instead, and its tooltip says why.

**Risks.** RISKS.md files the risks that bite only past a threshold. As the daemon starts and
once a day, it measures the thresholds this machine can: omp's, `gh`'s and Tailscale's versions
against those Cockpit was checked with, the size of `~/.cockpit`, omp's default model against the
one Cockpit's instructions were weighed for, and how many tokens agent sessions start with. While
one is crossed (or cannot be measured), `bun run risks` says so, and with Config's *Risk notices*
on, the top bar shows **RISKS.md: <names>** in the warning colour, which opens RISKS.md at that
section; its × hides them there (not from `bun run risks`) until what each measured changes.

**Phone.** Read and answer your agents from an Android phone over
[Tailscale](https://tailscale.com), as an app of its own. The phone gets the Sessions list and
one conversation at a time, live: reply, answer questions and approvals, stop the agent. Nothing
is hosted: it works while the Mac is awake and `bun start` runs, and only your own Tailscale
devices get in. Setting a phone up, once:

1. Sign in to Tailscale on the Mac and in the phone's Tailscale app with the same account. In
   Android's VPN settings, turn on **Always-on VPN** and **Block connections without VPN** for
   Tailscale.
2. Turn on **Phone access** (in Setup or Config). A popup opens with the rest; **Set up a
   phone**, beside the switch, opens it again.
3. **Send to** your phone sends it this Mac's certificate over Tailscale itself (Taildrop), so
   nothing on the way can swap it. The first time, the phone's Tailscale app asks for a folder
   to keep received files in: open the app and pick or create one inside Downloads (Android
   refuses Downloads itself). The certificate waits until then.
4. Search the phone's Settings for "CA certificate" and install `cockpit-phone.crt` from that
   folder. Check that its SHA-256 fingerprint, under **Trusted credentials → User**, is the one
   the popup shows.
5. Scan the popup's QR code with the phone's camera and open it in Chrome, which signs the
   phone in. In Chrome's menu, **Add to home screen → Install** makes the page an app.

The page is HTTPS from a certificate authority made for the Mac's Tailscale address alone and
dropped once it has signed, so it can vouch for nothing else, and nothing about the Mac is
published (Tailscale's own certificates would list its name publicly). Never go past a
certificate warning for that address: either the phone lacks this Mac's certificate, or
something else is answering for the Mac. A new Tailscale address for the Mac means a new
certificate to send and install.

## Getting started

### 1. Install

```bash
curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh
```

[`install.sh`](install.sh) installs what is missing and changes nothing else, so running it again
is safe:

- **[Bun](https://bun.sh)** 1.4.4 or later (omp's own minimum), which runs the daemon, omp and tests.
- **[omp](https://omp.sh)** 19.4.9 or later, the coding agent every Agent window runs, into
  `~/.local/bin` (an older one is updated with `omp update`). It is **not** a dependency of this
  repo: the daemon runs the `omp` on your `PATH`, else that one.
- **Cockpit**, cloned into `~/cockpit` (`COCKPIT_DIR` picks another directory), then `bun install`.
- **One set of global instructions**: an empty `~/.omp/agent/AGENTS.md` becomes the line
  `@~/.claude/CLAUDE.md`, so omp follows the same file as Claude Code (created empty if there is
  none). One with instructions of its own is left alone.

Optional, for pull request windows: GitHub's **[gh](https://cli.github.com)**, signed in
(`gh auth login`).

### 2. Start the daemon

```bash
cd ~/cockpit && bun start   # daemon on http://cockpit.localhost:4777
```

Open the URL `bun start` prints **once**. It carries an access token, which the browser
keeps as a cookie. Cookies and browser storage belong to one address, so the first visit at a
new one (say `cockpit.localhost` after `127.0.0.1`, which still works) needs that printed URL
once more.

### 3. Follow Setup

On a machine that has not been set up, the first screen opens the **Setup** window. Each step
says whether it is done; **Check again** after fixing one in a terminal.

1. **omp**: found, and its version; if not, or if it is older than 19.4.9, the installer's line again.
2. **A model provider**: agents need one, and omp cannot start a session without one.
   **Sign in…** runs omp's own `omp login` from the window: pick a provider by number (Claude
   Pro/Max, ChatGPT, GitHub Copilot…), finish signing in in the browser tab it opens, and answer
   any code it asks for in the window. Or set an API key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`…)
   in the shell that runs `bun start`, and restart it.
3. **Agents’ browser**: where agents open web pages (see Config above). The default keeps
   them out of your own Chrome.
4. **GitHub** (optional): whether `gh` is signed in.
5. **Your phone** (optional): whether Tailscale runs on this Mac; once it does, how to set the
   phone up and the **Phone access** switch, which opens the popup that sends the certificate
   and shows the sign-in QR code (see **Phone** above).
6. **Preferences**: the daemon's switches from Config.

Once omp runs with a model, **Start an agent** opens an Agent window: pick a directory (folders
are suggested as you type, from your home folder; Tab completes) and start chatting. From then on
new screens start empty; **＋ Widget → Setup** opens it again. Another provider or account can be
added later from **Config → Accounts**.

The daemon listens on loopback only, and also on the Mac's Tailscale address while Phone access
is on (see **Phone** above); it refuses requests from other sites.

| Option | Default |
| --- | --- |
| `--port <n>` / `COCKPIT_PORT` | `4777` |
| `--omp <path>` / `COCKPIT_OMP` | `omp` on `PATH`, else `~/.local/bin/omp` |
| `--cwd <dir>` / `COCKPIT_CWD` (the directory a new agent window suggests) | your home directory |
| `COCKPIT_STATE_DIR` (token, settings, notes, attachments, workspaces) | `~/.cockpit` |
| `COCKPIT_OMP_SESSIONS` (omp's session files) | `~/.omp/agent/sessions` |
| `--tailscale <path>` / `COCKPIT_TAILSCALE` (Phone access) | `tailscale` on `PATH` |
| `--remote-port <n>` / `COCKPIT_REMOTE_PORT` (Phone access) | the `--port` |

Pass flags through with `bun start --port 4800 --cwd ~/code/app`.

## Develop

```bash
bun run typecheck                  # tsc over JSDoc types
bun run test                       # the daemon's security checks and a few pure modules
bun run claude-md:check            # generated part of CLAUDE.md is current, the file within its budget
```

No build step: the UI is plain ES modules. Its runtime dependencies are Temml,
which turns agents' TeX math into MathML the browser typesets, Mermaid, Vega
and Vega-Lite, which draw the diagrams and charts agents write (loaded only when a
reply has one), and uqr, with which the daemon draws Phone access's QR code. CI runs the type
check, tests and CLAUDE.md check on every push to `main` and every pull request.

- [`CLAUDE.md`](CLAUDE.md): architecture, conventions, how to add a widget.
- [`RISKS.md`](RISKS.md): deferred risks and when they bite.
