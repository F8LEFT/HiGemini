---
name: sdd-feature
description: >-
  Use this skill when designing or implementing an L3 standard feature or L4
  architecture/constitution change in HiGemini. Enforces Spec-First non-goals,
  layer-order implementation, static purity guardrails, and plugin installation sync.
---

# HiGemini L3 / L4 Spec-Driven Feature Workflow

For L1/L2 fixes or minor enhancements, use [bugfix-and-triage](../bugfix-and-triage/SKILL.md) instead.

## L4 Precondition (Constitution & Manifest First)

If the change modifies CDP host boundaries, L1 pure-core boundaries, session isolation rules, or SDD monitoring rules:
1. Update [docs/constitution.md](../../../docs/constitution.md), [docs/architecture.md](../../../docs/architecture.md), and [.agents/sdd-manifest.json](../../../.agents/sdd-manifest.json) first and confirm with the user.
2. Update `tools/gemini-bridge/test/domain-purity.test.mjs` (or related guardrail tests) before editing business modules.

## L3 Execution Steps

1. **Archive Single-File Spec (Zero-Rewrite)**:
   Copy the harvested spec verbatim into `specs/<NNN-feature-slug>/spec.md`. (Only create `plan.md` & `tasks.md` from `specs/_templates/` for multi-week / multi-PR features when explicitly requested.)
2. **Confirm Boundaries & Non-Goals**:
   Ensure Goal, explicit **Non-Goals**, and Host Safety / Trusted Types / Gateway checks are clear before coding.
3. **Implement in Dependency Order**:
   - `pure-core` (`context-sanitizer`, `transcript-parser`, `sdd-manifest-schema`, `repo-inspector`) + unit tests
   - `state-and-daemon` (`session-store`, `clipboard-helper`, `index`, `mode-resolver`, `gemini-sender`, harvester/injector) + integration tests
   - `hud-and-mcp-app` (`hud/*` without `innerHTML`/`DOMParser`, MCP App views + `npm --prefix tools/gemini-bridge run build:mcp-app`)
   - `plugin-sync-and-tests` (`plugin/hi-gemini/*` + `npm --prefix tools/gemini-bridge run install:plugin`)
4. **Close the Loop**:
   Run `npm --prefix tools/gemini-bridge test`, `npm --prefix tools/gemini-bridge run check`, and `./scripts/doctor.sh`; update the milestone table in [specs/README.md](../../../specs/README.md).
