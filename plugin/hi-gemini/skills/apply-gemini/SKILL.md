---
name: apply-gemini
description: >-
  Read and execute a finalized design specification harvested from Gemini Web by
  Hi Gemini (.antigravity/specs/spec-<ts>.md or latest-spec.md) using its pre-parsed
  HiGemini Handoff Index, lazy constitution loading, and zero-rewrite L3 archiving.
---

# Apply Hi Gemini Design Spec (Index-First 3-Way Router)

Execute the finalized specification harvested by **Hi Gemini**.

## Step 1: Lock Target Spec & Read Pre-Parsed Index (Zero Blind Search)

1. **Resolve Spec Path**: If the user passed `@.antigravity/specs/spec-<ts>.md` (or a specific spec path), read **that exact file** via `read_file`. Otherwise fall back to `.antigravity/specs/latest-spec.md`. If missing, tell the user to click **`回传反重力`** on the **Hi Gemini** Floating Pill first.
2. **Parse `HiGemini Handoff Index`** (between `<!-- HIGEMINI_HANDOFF_INDEX_START -->` and `<!-- HIGEMINI_HANDOFF_INDEX_END -->`):
   - **Artifacts**: Only call `read_file` on `Canvas` or `Images` paths that are actually listed (skip if `none`). For `.png`, `.jpg`, `.jpeg`, or `.webp` images, read them visually before editing UI code.
   - **`Target-Files (Pre-Indexed)`**:
     - For `[MODIFY]` entries, read targeted line ranges around the listed `anchors` (`symbol@L<line>`).
     - For `[NEW]` entries, prepare to create them directly — **do NOT run workspace-wide `find` / `glob` / `grep`**.
     - Only perform a narrow local search if the index is missing/empty or a listed line anchor has drifted.

---

## Step 2: Lazy Constitution & 3-Way Routing

Inspect `SDD-Snapshot` (and `.agents/sdd-manifest.json` if needed), then enter **exactly one** route:

### Route 1: SDD Constitution Initialization
**Trigger**: The spec contains finalized definitions for **both** `.agents/sdd-manifest.json` and `AGENTS.md` (Pass 2 dual-compilation output).

1. Keep `AGENTS.md` strictly **≤ 30 lines**.
2. Create the pruned scaffold set listed in the spec (`AGENTS.md`, `docs/*`, `specs/README.md`, `specs/_templates/*`, `.agents/skills/*`, static purity guardrail test, and `.agents/sdd-manifest.json`).
3. Validate `.agents/sdd-manifest.json`, the guardrail test, and `executionWorkflow.verifyCommands`, then report created files and `AGENTS.md` line count.
4. If `.agents/sdd-manifest.json` defines `partnerSkill`, add a one-line closing note reminding the user they can return to the same Gemini tab and trigger HUD `🧠 @<partnerSkill> ▾ → 初始化 / 架构校准 Skill` for the Pass 2 cloud Partner Skill creation.

### Route 2: SDD Workspace L1–L4 Tiered Execution
**Trigger**: Route 1 does not apply, **and** `SDD-Snapshot` shows `initialized=true` (or `.agents/sdd-manifest.json` exists).

1. Read `AGENTS.md` (≤ 30 lines) and explicitly state the tier (**L1 / L2 / L3 / L4**) and reason.
2. **Token-Saving Lazy Loading**:
   - **L1 (Pure Bugfix / Tiny UX)** or **L2 (Bugfix + Bounded Enhancement)** with NO `L4宪章` tag in `Target-Files`: rely directly on `SDD-Snapshot` and `Verify-Gates` from the index header — **skip reading `docs/constitution.md` and `docs/architecture.md`**.
   - **L1**: Confirm root cause (`file:line`), apply **Regression-First** test, minimal diff, run `Verify-Gates`.
   - **L2**: Confirm boundaries/Non-Goals, keep changes separable into `fix(...)` and `feat(...)` commits (when committing), run regression + boundary tests and `Verify-Gates`.
   - **L3 (Standard Feature)**:
     - **Single-File Zero-Rewrite Archive**: Copy `Source-Spec` verbatim (e.g. `cp`) into `specs/<NNN-feature-slug>/spec.md`. Do NOT retype the whole spec in context; only split out `plan.md` / `tasks.md` for multi-week / multi-PR features when explicitly requested.
     - Implement strictly in `layerOrder` from `SDD-Snapshot`, run `Verify-Gates` (and `contractSyncCmd` if contracts changed), and update the milestone row in `specs/README.md`.
   - **L4 (Architecture / Pure Core / Constitution / Design System)**:
     - **Constitution & Guardrails First**: Read full `docs/*`, update `docs/*`, `AGENTS.md`, `.agents/sdd-manifest.json`, and guardrail tests **before** modifying business-layer code, then run `Verify-Gates`.
3. Report the chosen tier, affected files, archive path (if L3), and verification results.

### Route 3: Standard Non-SDD Workspace
**Trigger**: No `.agents/sdd-manifest.json` exists and the spec is not a constitution initialization output.

1. Follow `Target-Files` directly to implement the spec's actionable checklist using repository conventions.
2. Do NOT force-create `AGENTS.md`, `specs/`, or `.agents/sdd-manifest.json`.
3. Run the repository's relevant tests/checks and summarize the changes.
