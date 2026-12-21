#!/usr/bin/env bash
set -u

ok() {
  printf "[OK]   %s\n" "$1"
}

warn() {
  printf "[WARN] %s -> %s\n" "$1" "$2"
}

echo "=== HiGemini Environment & Runtime Doctor ==="

if [ -d ".git" ]; then
  ok "Git repository detected"
else
  warn "Git repository missing" "Run from HiGemini repository root"
fi

if command -v node >/dev/null 2>&1; then
  node_ver="$(node -v 2>/dev/null || echo "unknown")"
  node_ok="$(node -e 'process.exit(parseInt(process.versions.node.split(".")[0], 10) >= 20 ? 0 : 1)' 2>/dev/null && echo 1 || echo 0)"
  if [ "$node_ok" = "1" ]; then
    ok "Node.js ($node_ver)"
  else
    warn "Node.js ($node_ver, requires >= 20)" "Upgrade Node.js to v22+"
  fi
else
  warn "Node.js not installed" "Install Node.js 22+"
fi

if [ -d "tools/gemini-bridge/node_modules" ]; then
  ok "tools/gemini-bridge dependencies installed"
else
  warn "node_modules missing" "Run: npm --prefix tools/gemini-bridge install"
fi

if [ -f "AGENTS.md" ] && [ -f ".agents/sdd-manifest.json" ]; then
  ok "SDD Constitution & .agents/sdd-manifest.json present"
else
  warn "SDD governance files incomplete" "Verify AGENTS.md and .agents/sdd-manifest.json"
fi

if [ -d "$HOME/.gemini/config/plugins/hi-gemini" ]; then
  ok "Global plugin installed (~/.gemini/config/plugins/hi-gemini)"
else
  warn "Global plugin not installed" "Run: npm --prefix tools/gemini-bridge run install:plugin"
fi

if curl -fsS --max-time 1 "http://127.0.0.1:19224/health" >/dev/null 2>&1 || npm --prefix tools/gemini-bridge run check >/dev/null 2>&1; then
  ok "HiGemini daemon reachable (127.0.0.1:19224)"
else
  warn "HiGemini daemon not running" "Run: npm --prefix tools/gemini-bridge start (or open session jump card)"
fi

if curl -fsS --max-time 1 "http://127.0.0.1:19222/json/version" >/dev/null 2>&1; then
  ok "Mode A built-in browser CDP port reachable (127.0.0.1:19222)"
else
  warn "Mode A port 19222 unreachable" "Launch Antigravity via Mode A launcher configured in Plugins -> Hi Gemini"
fi
