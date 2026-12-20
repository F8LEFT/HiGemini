#!/usr/bin/env bash
# Optional convenience launcher: start Antigravity with CDP debugging enabled on port 19222 (Mode A).
set -euo pipefail

PORT="${GEMINI_BRIDGE_PORT_A:-19222}"
APP_PATH="/Applications/Antigravity.app"

if [[ -d "$APP_PATH" ]]; then
  open -a "$APP_PATH" --args "--remote-debugging-port=${PORT}" "--remote-debugging-address=127.0.0.1"
  echo "Launched Antigravity with --remote-debugging-port=${PORT} (Mode A)."
else
  echo "Antigravity.app not found at ${APP_PATH}. Set APP_PATH manually or launch your Antigravity binary with --remote-debugging-port=${PORT}." >&2
  exit 1
fi
