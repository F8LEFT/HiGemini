---
name: bugfix-and-triage
description: >-
  Use this skill when fixing a bug, adjusting selectors/prompts/HUD popover layout (L1),
  or handling a bugfix paired with a small bounded enhancement (L2) in HiGemini.
  Enforces Regression-First testing, Trusted Types safety, split fix/feat commits, and plugin sync.
---

# HiGemini Bugfix & Tiered Triage Workflow (L1–L2)

Classify every incoming fix or small adjustment before editing code (see [specs/README.md](../../../specs/README.md)).

## Step 0: Classify the Change Tier

| Tier | Criteria | Action |
| :--- | :--- | :--- |
| **L1 (Pure Bugfix / Tiny Tweak)** | Clear defect, selector/tooltip tweak, or prompt wording fix; no RPC/session schema break, no CDP attach boundary change | Follow **L1 Procedure** (no `specs/` folder) |
| **L2 (Bugfix + Small Enhancement)** | Fixes a defect plus adds bounded local resilience or UI convenience; no new subsystem | Follow **L2 Procedure** (Mini-Plan + split `fix` & `feat` commits) |
| **L3 / L4** | New feature workflow, new MCP tool/card, or core architecture/constitution change | Escalate to [sdd-feature](../sdd-feature/SKILL.md) |

---

## L1 Procedure: Pure Bugfix

1. **Confirm Root Cause**: Locate exact `file:line`, minimal diff surface, and reproduction case.
2. **Regression-First**: Add or update a `node:test` case under `tools/gemini-bridge/test/` that **fails without the fix and passes with it**.
3. **Minimal Safe Fix**: Apply the fix while respecting `AGENTS.md` (zero `innerHTML`/`DOMParser` in `hud.js`, `{ noDefaults: true }` on CDP, downward viewport-safe popovers).
4. **Verify & Sync**:
   - Run `node --check <modified-files>` and `npm --prefix tools/gemini-bridge test`.
   - If MCP App or `plugin/hi-gemini/` changed, run `build:mcp-app` and/or `install:plugin`, then verify with `npm --prefix tools/gemini-bridge run check`.
5. **Commit**: Single focused commit `fix(<scope>): <concise summary>`.

---

## L2 Procedure: Bugfix + Bounded Enhancement

1. **Confirm Mini-Plan**: State root cause (`file:line`), enhancement boundary, **Non-Goals**, fallback behavior, and independent rollback path.
2. **Strict Split Commits (`fix` then `feat`)**:
   - **Pass 1**: Implement bugfix + Regression-First test -> run full test gate -> commit `fix(<scope>): ...`.
   - **Pass 2**: Implement bounded enhancement + edge-case tests -> run `test` (+ `build:mcp-app` / `install:plugin` if applicable) -> commit `feat(<scope>): ...`.
3. **Live Daemon Check**: Restart/check daemon (`./scripts/doctor.sh`) when daemon RPC, hooks, or HUD scripts are modified.
