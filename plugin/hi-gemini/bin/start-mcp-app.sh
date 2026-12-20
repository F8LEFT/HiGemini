#!/usr/bin/env bash
# GUI-PATH-safe launcher for Hi Gemini MCP App server.
# Never emits non-JSON-RPC output to stdout.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="${PLUGIN_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"
DATA_DIR="${PLUGIN_DATA:-$PLUGIN_DIR}"
mkdir -p "$DATA_DIR"
ERR_LOG="$DATA_DIR/mcp-server.err.log"

if [[ -f "$SCRIPT_DIR/paths.env" ]]; then
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/paths.env"
fi

resolve_node() {
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  if [[ -n "${HI_GEMINI_NODE_BIN:-}" && -x "${HI_GEMINI_NODE_BIN}" ]]; then
    printf '%s\n' "$HI_GEMINI_NODE_BIN"
    return 0
  fi
  local nvm_dir="${NVM_DIR:-$HOME/.nvm}"
  if [[ -d "$nvm_dir/versions/node" ]]; then
    local latest
    latest="$(ls -1 "$nvm_dir/versions/node" 2>/dev/null | sort -V | tail -n 1 || true)"
    if [[ -n "$latest" && -x "$nvm_dir/versions/node/$latest/bin/node" ]]; then
      printf '%s\n' "$nvm_dir/versions/node/$latest/bin/node"
      return 0
    fi
  fi
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [[ -x "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN="$(resolve_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "[hi-gemini] Could not locate node binary (PATH=$PATH)" >> "$ERR_LOG"
  exit 1
fi

BRIDGE_ROOT="${HI_GEMINI_BRIDGE_ROOT:-}"
WORKSPACE_ROOT="${HI_GEMINI_WORKSPACE_ROOT:-}"

if [[ -z "$BRIDGE_ROOT" || ! -f "$BRIDGE_ROOT/src/mcp-app-server.mjs" ]]; then
  echo "[hi-gemini] mcp-app-server.mjs not found under HI_GEMINI_BRIDGE_ROOT='$BRIDGE_ROOT'" >> "$ERR_LOG"
  exit 1
fi

if [[ -n "$WORKSPACE_ROOT" ]]; then
  exec "$NODE_BIN" "$BRIDGE_ROOT/src/mcp-app-server.mjs" --workspace "$WORKSPACE_ROOT" 2>> "$ERR_LOG"
else
  exec "$NODE_BIN" "$BRIDGE_ROOT/src/mcp-app-server.mjs" 2>> "$ERR_LOG"
fi
