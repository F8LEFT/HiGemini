# Technical Plan: <Feature Title>

- **Spec**: [spec.md](spec.md)
- **Tasks**: [tasks.md](tasks.md)
- **Constitution Check**: Aligned with [docs/constitution.md](../../docs/constitution.md) and [docs/architecture.md](../../docs/architecture.md)
- **Status**: Draft | Approved | Completed

## 1. Layer Impact & Exact File List

按单向依赖序标注本次修改涉及的具体文件：
- **L1 Pure Core** (`tools/gemini-bridge/src/{context-sanitizer,transcript-parser,sdd-manifest-schema,repo-inspector}.mjs`):
- **L2/L3 State & Daemon** (`tools/gemini-bridge/src/{session-store,clipboard-helper,index,mode-resolver,gemini-sender,antigravity-injector}.mjs`):
- **L4 HUD & MCP App** (`tools/gemini-bridge/hud/*`, MCP App views/scripts):
- **Plugin Hooks / Skills** (`plugin/hi-gemini/**`, `tools/gemini-bridge/config/*`):

## 2. State, RPC & Persistence Contracts

- `sessions.json` 字段变更与向后兼容默认值（确认保持原子写入）：
- 守护进程 HTTP/RPC（`127.0.0.1:19224`）或 MCP Tool Schema 变更：

## 3. Verification & Guardrail Tests

- **Pure Core & Unit Tests** (`tools/gemini-bridge/test/*.test.mjs`):
- **Static Guardrail Check** (`domain-purity.test.mjs`):
- **Sync & Live Smoke Commands**: `npm --prefix tools/gemini-bridge test`, `npm --prefix tools/gemini-bridge run build:mcp-app`, `npm --prefix tools/gemini-bridge run install:plugin`, `./scripts/doctor.sh`.

## 4. Risks & Rollback

说明潜在竞态/宿主兼容风险及独立回滚方式。
