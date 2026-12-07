#!/bin/bash
# Mezuzah Checker - PC program (Ubuntu). Keep this window open while you want the phone to sync.
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Please install Node.js first:  sudo apt install nodejs"; exit 1; }
# private Tailscale address on port 8443 (does not touch anything else this PC shares, and is not public)
command -v tailscale >/dev/null && { tailscale serve status 2>/dev/null | grep -q ":8443" || tailscale serve --bg --https=8443 8080 >/dev/null 2>&1 || echo "Run once:  sudo tailscale serve --bg --https=8443 8080"; }
# the סת"ם library (a separate app, ~/sofer-library): Qwen asks about marked letters with its halachot
[ -x "$HOME/sofer-library/start.sh" ] && "$HOME/sofer-library/start.sh" --no-open
(sleep 2; xdg-open http://localhost:8080/ >/dev/null 2>&1) &
node pc/server.js --port 8080
