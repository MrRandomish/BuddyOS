---
name: Antigravity
description: Open or start a software project in Antigravity IDE with a redacted engineering brief saved to .buddyos/ANTIGRAVITY_BRIEF.md.
---

# Antigravity Built-in Skill

Use this skill when the user explicitly asks to build, inspect, or edit software using **Antigravity**.

## Behavior

1. Verify Antigravity is installed via `PATH` (`agy`, `antigravity`) or standard install locations (on Windows: `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe`).
2. If Antigravity is **not installed**, return `status: "not_installed"` honestly. Never silently switch to Claude Code or another tool.
3. Require user approval before creating/modifying project folders or launching when `requireApproval` is enabled.
4. Prepare the target workspace without overwriting files in an existing Git repository, and reject path traversal outside allowed roots.
5. Generate and save a structured, secret-redacted engineering brief at `<projectDir>/.buddyos/ANTIGRAVITY_BRIEF.md`.
6. Launch `Antigravity.exe <projectDir>` with `shell: false` and a sanitized environment (unless `dryRun: true`).

## Honesty Guarantee

This desktop build of Antigravity does not expose a verified CLI prompt-injection shim on `PATH`. BuddyOS opens the workspace directory and saves the brief file, returning:

- `status`: `"launched_brief_saved"`
- `promptDelivered`: `false`
- `promptDeliveryMode`: `"brief_file"`

Tell the user plainly that the brief is ready at `.buddyos/ANTIGRAVITY_BRIEF.md` inside their project folder.
