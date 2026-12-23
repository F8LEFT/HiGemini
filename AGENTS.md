# HiGemini Engineering Rules

Authoritative docs live in [docs/constitution.md](docs/constitution.md), [docs/architecture.md](docs/architecture.md), [specs/README.md](specs/README.md), and [.agents/sdd-manifest.json](.agents/sdd-manifest.json). Keep this file <= 30 lines; read full docs before L3/L4 changes.

## Non-Negotiable Architecture & Host Safety Rules
1. **Zero Agent Browser Quota**: Never invoke Antigravity's `/browser` sub-agent; connect directly via `playwright-core` CDP (`19222` Mode A primary; `19223` Mode B explicit fallback only, no silent auto-popup).
2. **Host Non-Intrusion**: Pass `{ noDefaults: true }` to `connectOverCDP` (never override OS/host color scheme); forbid `BrowserContext`-level `addInitScript` or `exposeBinding`; attach and inject HUD only on verified `gemini.google.com` targets.
3. **Trusted Types & Pure Core**: `tools/gemini-bridge/hud/hud.js` forbids `innerHTML`, `outerHTML`, `insertAdjacentHTML`, and `DOMParser`; L1 pure modules (`context-sanitizer`, `transcript-parser`, `sdd-manifest-schema`, `repo-inspector`, `handoff-indexer`) forbid `playwright-core`, DOM, or `session-store` imports (enforced by `domain-purity.test.mjs`).
4. **Non-Blocking HUD & Stateless Clipboard**: Keep HUD offset (`top: 58px`) without mutating Gemini native DOM and expand popovers downward within viewport bounds; zero background clipboard polling or disk hash files (read on-demand only while `UI走查` is expanded).
5. **Global State & Gateway-Safe Attachments**: Store runtime state in `~/.gemini/hi-gemini/` via atomic writes (write to `<workspace>/.antigravity/specs/` only on harvest); maintain 1:1 session isolation and upload selected transcripts (`>=1` turn) as sanitized `.md` attachments.
6. **Fail-Closed Path Sandbox**: Reject `..` traversal, external absolute paths, and `.env*` / credential files across `@项目` bundlers and SDD manifest loaders; permit only the active session's `~/.gemini/antigravity/brain/<conversationId>/` (`brain://`) artifacts under 3-layer filtering (deny `.system_generated/`, `browser_sandbox/`, hidden/sensitive files; drop `*.metadata.json`/`*.resolved*`/`*.tmp`/`*.lock`; allow `.md/.txt/.json/.csv/.png/.jpg/.jpeg/.webp/.svg/.pdf` ≤20MB).
7. **OS-Level Fill & BotGuard Safety**: Default `sender.autoSubmit: false` + `sender.osPaste: true` (manual `Enter`); forbid `execCommand('insertText')` and CDP clicks/keys on `.ql-editor` in fill-only mode. Use guarded macOS `CGEvent` click + per-file/text `⌘V` (JXA: `pb.clearContents;` property, global `delay()`).

## Tiered Change Workflow (L1–L4, see [specs/README.md](specs/README.md))
- **L1 (Pure Bugfix / Tiny Tweak)**: Confirm root cause (`file:line`), write a Regression-First test (fails without fix), minimal diff -> single commit `fix(...)`.
- **L2 (Bugfix + Bounded Enhancement)**: Confirm Mini-Plan (boundaries, Non-Goals, fallback/rollback) -> **split commits** (`fix(...)` first, then `feat(...)`) + regression & boundary tests.
- **L3 (Standard Feature)**: Archive harvested spec to specs/<NNN-feature>/spec.md (plan.md/tasks.md optional) -> Implement (pure-core -> state-and-daemon -> hud-and-mcp-app -> plugin-sync-and-tests) -> Verify & update [specs/README.md](specs/README.md).
- **L4 (Architecture / Host Boundary / Constitution)**: Update [docs/constitution.md](docs/constitution.md), [docs/architecture.md](docs/architecture.md), and [.agents/sdd-manifest.json](.agents/sdd-manifest.json) first + update guardrail tests before business code.

## Mandatory Verification & Sync Gates
- **Syntax & Unit/Guardrail Tests**: `node --check <modified-files>` and `npm --prefix tools/gemini-bridge test` (includes `domain-purity.test.mjs`).
- **MCP App Build** (when MCP App UI/server changes): `npm --prefix tools/gemini-bridge run build:mcp-app`.
- **Plugin & Daemon Sync** (when `plugin/`, skills, hooks, or daemon runtime change): `npm --prefix tools/gemini-bridge run install:plugin` and `npm --prefix tools/gemini-bridge run check`.
- **Environment & Live Smoke Check** (cross-layer CDP/HUD/harvester changes): run `./scripts/doctor.sh`, restart the live Mode A daemon after daemon/HUD edits, and inspect `~/.gemini/hi-gemini/last_send_debug.json` (`uploadChannel`, `osPasteDiagnostics`) when debugging sends.
- **Release Version Parity**: Keep all 7 version declarations aligned (`README.md`, `plugin.json`, `package.json`, `package-lock.json`, `mcp-app-server.mjs`, `client.mjs`, `launcher-client.mjs`; enforced by `domain-purity.test.mjs`).
