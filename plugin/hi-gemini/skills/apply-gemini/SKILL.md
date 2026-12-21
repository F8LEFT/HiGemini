---
name: apply-gemini
description: >-
  Read and execute the latest finalized design specification, Canvas prototype, and
  visual assets harvested from Gemini Web by Hi Gemini into .antigravity/specs/latest-spec.md.
  Automatically routes between SDD constitution initialization, L1-L4 tiered execution,
  and lightweight non-SDD direct implementation.
---

# Apply Hi Gemini Design Spec (SDD 3-Way Router)

Execute the finalized specification harvested by **Hi Gemini** into `.antigravity/specs/latest-spec.md`.

## Pre-Flight (Always Run First)

1. Read `.antigravity/specs/latest-spec.md` using `read_file`. If missing, instruct the user to click **`回传反重力`** on the **Hi Gemini** Floating Pill toolbar in Gemini Web first.
2. Check for any referenced visual assets under `.antigravity/specs/assets/` (`./assets/turn-*.png`, `./assets/turn-*.svg`, or `@.antigravity/specs/assets/...`). For every `.png`, `.jpg`, `.jpeg`, or `.webp` asset, call `read_file` on its full path inside the workspace so you inspect mockups/diagrams visually before editing code.
3. Check the header of `latest-spec.md` for a linked Canvas prototype artifact (e.g. `.antigravity/specs/canvas-*.<ext>`). If present, read it alongside the spec.

---

## Route Determination

Inspect the workspace and spec content, then enter **exactly one** route:

### Route 1: SDD Constitution Initialization
**Trigger**: The harvested spec contains finalized definitions for **both** `.agents/sdd-manifest.json` and `AGENTS.md` (Pass 2 dual-compilation output).

1. **Enforce `AGENTS.md` Context Budget**: Verify `AGENTS.md` is strictly **≤ 30 lines** (trim bloat while keeping links, non-negotiable red lines, L1–L4 summary, and verify commands).
2. **Materialize Scaffolds**: Create the pruned set of files listed in the spec's actionable checklist (e.g. `AGENTS.md`, `docs/*`, `specs/README.md`, `specs/_templates/*`, project-level `.agents/skills/*`, static purity guardrail test, and `.agents/sdd-manifest.json`). Do NOT create pruned/unneeded templates.
3. **Validate Immediately (Never Leave Dead Rules)**:
   - Run manifest validation against `.agents/sdd-manifest.json` (ensure valid JSON, `schemaVersion: "1.0"`, workspace-relative safe paths, zero `.env`/secret globs).
   - Run the newly created static purity guardrail test and the project's verification commands listed in `executionWorkflow.verifyCommands`.
4. Report created files, `AGENTS.md` line count, and verification pass/fail output.

### Route 2: SDD Workspace L1–L4 Tiered Execution
**Trigger**: Route 1 does not apply, **and** `.agents/sdd-manifest.json` already exists in the workspace root.

1. Read `AGENTS.md` and `.agents/sdd-manifest.json` first.
2. Classify the harvested spec into **L1–L4** (explicitly state the tier and reason):
   - **L1 (Pure Bugfix / Tiny UX)**: Confirm root cause (`file:line`), apply **Regression-First** (write a test that fails before the fix and passes after), implement minimal diff, run `executionWorkflow.verifyCommands`, commit `fix(...)` only when requested.
   - **L2 (Bugfix + Small Enhancement)**: Confirm boundaries/Non-Goals, keep changes cleanly separable into **Pass 1: `fix(...)`** and **Pass 2: `feat(...)`** commits (when committing), run regression + boundary tests and `verifyCommands`.
   - **L3 (Standard Feature)**:
     - Archive `.antigravity/specs/spec-<ts>.md` into `specs/<NNN-feature-slug>/spec.md`.
     - If a Canvas prototype artifact was harvested **and** `uiPrototype.carrier` includes `app-route`, mount/adapt it under `uiPrototype.routePattern` for visual sign-off before production wiring when applicable.
     - Maintain `plan.md` & `tasks.md` and implement strictly following `executionWorkflow.layerOrder`, running `executionWorkflow.contractSyncCmd` (if configured) whenever contracts change, then run `executionWorkflow.verifyCommands`.
   - **L4 (Architecture / Pure Core / Constitution / Design System)**:
     - **Constitution & Guardrails First**: Update `docs/*`, sync `.agents/sdd-manifest.json`, and update static purity/guardrail tests **before** modifying business-layer code, then run `verifyCommands`.
3. Report the chosen tier, affected files, contract/manifest checks, and verification results.

### Route 3: Standard Non-SDD Workspace
**Trigger**: No `.agents/sdd-manifest.json` exists in the workspace **and** the spec is not a constitution initialization output.

1. Keep the lightweight behavior unchanged: locate the target source files mentioned in the spec's actionable checklist (`【开发落地清单】`) and implement the changes directly following existing repository conventions.
2. Do NOT force-create `AGENTS.md`, `specs/`, or `.agents/sdd-manifest.json`.
3. Verify changes with the project's relevant tests/checks and summarize what was implemented plus any open questions.
