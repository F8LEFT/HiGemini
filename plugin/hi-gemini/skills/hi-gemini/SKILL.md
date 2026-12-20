---
name: hi-gemini
description: >-
  Launch Hi Gemini directly in the current conversation: auto-starts the
  singleton daemon, opens the conversation's bound Gemini Web tab in the right
  built-in browser, and attaches the Floating Pill HUD.
---

# Launch Hi Gemini

Call the `hi-gemini` MCP server's `open_hi_gemini` tool with `{"autoLaunch": true}` so the **Hi Gemini** daemon is auto-started and this conversation's bound Gemini Web tab opens directly in one step (no extra confirmation button needed). Briefly tell the user it is ready.
