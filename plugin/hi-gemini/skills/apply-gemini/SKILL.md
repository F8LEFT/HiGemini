---
name: apply-gemini
description: >-
  Read and execute the latest finalized design specification and visual assets
  harvested from Gemini Web by Hi Gemini into .antigravity/specs/latest-spec.md.
  Use when the user runs /apply-gemini or asks to apply the latest Hi Gemini spec.
---

# Apply Hi Gemini Design Spec

Execute the finalized architecture, UI, or bug-fix specification stored by **Hi Gemini**.

## Steps

1. Read `.antigravity/specs/latest-spec.md` using `read_file`.
2. Inspect the markdown for any referenced local visual assets under `.antigravity/specs/assets/` (for example `./assets/turn-*.png`, `./assets/turn-*.svg`, or `@.antigravity/specs/assets/...`).
3. For every `.png`, `.jpg`, `.jpeg`, or `.webp` asset referenced, call `read_file` on its full path inside the workspace so you visually inspect the design mockups or rendered diagrams before editing code.
4. Locate the target source files mentioned in the spec's actionable checklist and implement the changes faithfully, adhering strictly to existing project conventions.
5. Verify your changes with the project's relevant tests or checks, and summarize what was implemented and any deviations or open questions.

## Fallback

If `.antigravity/specs/latest-spec.md` does not exist yet, tell the user to click **`回传反重力`** on the **Hi Gemini** Floating Pill toolbar in Gemini Web first.
