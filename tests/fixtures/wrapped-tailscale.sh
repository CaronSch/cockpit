#!/bin/sh
# The fake Tailscale (fake-tailscale.js) started as this script's child, as the Mac app's
# /usr/local/bin/tailscale starts the real CLI: a timeout that kills only this script leaves the
# CLI running (daemon/remote.js `run`). The exit after it keeps a shell from exec'ing it instead.
"$(dirname "$0")/fake-tailscale.js" "$@"
exit $?
