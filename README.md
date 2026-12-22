# Cockpit

A modular, in-browser workbench for [omp](https://omp.sh) coding agents: agents, sessions, notes,
pull requests, files and terminals are windows you split, stack and arrange, on the Mac or your
phone. **[Live demo](https://caronsch.github.io/cockpit-www/)** (a recorded session, nothing to
install).

![Cockpit: an agent window beside a file and its scheduled runs](docs/screenshot.png)

## Install and run

```bash
curl -fsSL https://raw.githubusercontent.com/CaronSch/cockpit/main/install.sh | sh
cd ~/cockpit && bun start
```

[`install.sh`](install.sh) installs only what is missing, so rerunning it is safe:
[Bun](https://bun.sh), [omp](https://omp.sh) and Cockpit into `~/cockpit` (`COCKPIT_DIR` picks
another), and makes an empty `~/.omp/agent/AGENTS.md` follow `~/.claude/CLAUDE.md`. For pull
requests, install [gh](https://cli.github.com) and run `gh auth login`.

Open the URL `bun start` prints **once**: it carries an access token the browser keeps as a cookie.
The daemon listens on loopback only. A new machine opens on **Setup**, which checks omp, a model
sign-in, the agents' browser and GitHub; then start an agent in a directory and chat.

| Option | Default |
| --- | --- |
| `--port <n>` / `COCKPIT_PORT` | `4777` |
| `--omp <path>` / `COCKPIT_OMP` | `omp` on `PATH`, else `~/.local/bin/omp` |
| `--cwd <dir>` / `COCKPIT_CWD` (a new agent's suggested directory) | home |
| `COCKPIT_STATE_DIR` (token, settings, notes, workspaces) | `~/.cockpit` |
| `COCKPIT_OMP_SESSIONS` (omp's session files) | `~/.omp/agent/sessions` |
| `--tailscale <path>` / `COCKPIT_TAILSCALE` | `tailscale` on `PATH` |

### Start with the machine (Linux)

A systemd user service starts the daemon at boot, restarts it if it crashes, and takes over its own
restarts (`bun run restart`, Update). Save as `~/.config/systemd/user/cockpit.service`:

```ini
[Unit]
Description=Cockpit

[Service]
WorkingDirectory=%h/cockpit
# A user service starts with a bare PATH: list what agents need.
Environment=PATH=%h/.local/bin:%h/.bun/bin:/usr/local/bin:/usr/bin:/bin
# bun itself, not `bun start`, so the daemon knows systemd restarts it.
ExecStart=%h/.bun/bin/bun daemon/main.js
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
```

Then `systemctl --user enable --now cockpit`, and `sudo loginctl enable-linger $USER` to start it
before anyone logs in. Its output, sign-in link included: `journalctl --user -u cockpit`.

## Phone

Sign the Mac and an Android phone in to [Tailscale](https://tailscale.com) with the same account
(MagicDNS on), and on the phone turn on **Always-on VPN** and **Block connections without VPN** for
it. Then **Settings → Phone access** walks the phone through installing this Mac's certificate and
a sign-in QR code, which makes a passkey; its fingerprint or face then unlocks Cockpit and confirms
each send. Only your own Tailscale devices get in, while the Mac is awake and the daemon runs.

- **Never go past a certificate warning on the phone**: **New certificate** in the phone setup
  makes another.
- Lost the phone? **Forget passkeys** in the phone setup.
- The bell above the phone's sessions turns on notifications, sent once the Mac has been idle five
  minutes, through Google's push service, encrypted: Google sees when, not what.

## Backup and restore

**Settings → Backup & Restore** on the Mac. Keep the passphrase (**there is no reset**) and a copy
of the `.tar.gz.age` file off this machine. A backup holds omp journals, notes, attachments,
layouts, memory and agent setup; not your code, sign-ins or phone keys. **Only restore your own
backups**: agent settings can run code. Stop other omp instances first; restore verifies the
archive before changing anything, ends terminal shells, restarts Cockpit, and keeps the originals
in a `rollback-*` folder in the state directory until you remove it.

Contributing: [`CLAUDE.md`](CLAUDE.md) and [`RISKS.md`](RISKS.md).
