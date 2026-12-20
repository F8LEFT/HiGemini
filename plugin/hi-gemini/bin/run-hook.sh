#!/usr/bin/env bash
# GUI-PATH-safe wrapper for Hi Gemini lifecycle hooks (SessionStart / Stop).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="${PLUGIN_ROOT:-$(cd "$SCRIPT_DIR/.." && pwd)}"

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
  printf '{}\n'
  exit 0
fi

export HI_GEMINI_BRIDGE_ROOT="${HI_GEMINI_BRIDGE_ROOT:-}"
export HI_GEMINI_WORKSPACE_ROOT="${HI_GEMINI_WORKSPACE_ROOT:-}"
exec "$NODE_BIN" "$PLUGIN_DIR/hooks/sync_session.mjs"
