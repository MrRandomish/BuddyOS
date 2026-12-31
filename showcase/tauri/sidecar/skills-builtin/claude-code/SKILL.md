---
name: "Claude Code"
description: "Delegate coding, debugging, refactoring, and test-fixing tasks to the local Claude Code CLI without switching tools silently."
---

Use this built-in skill when the user explicitly asks to use Claude Code or when a terminal-first coding agent is the best fit for the task.

## Prerequisites
- Claude Code CLI (`claude` / `claude.exe`) must be installed locally and discoverable on `PATH` or in a standard install location (for example `%USERPROFILE%\.local\bin\claude.exe` or `%APPDATA%\npm\claude.cmd`).
- If Claude Code is not installed, report `not_installed` honestly and never silently switch to Antigravity or another coding agent.

## Workflow
1. Detect the local Claude Code executable (`detectClaudeCode`) using `--version` with a short timeout and `shell: false`.
2. If approval is required (`requireApproval: true`) and not yet granted (`approved: true`), stop and return `approval_required` before creating directories or launching processes.
3. Validate and prepare the target project directory (`prepareDevProject`). Create a new directory for a greenfield project or preserve an existing Git repository without overwriting files. Reject path traversal outside allowed roots.
4. Generate a structured engineering brief redacted of secrets and save it to `<projectDir>/.buddyos/CLAUDE_CODE_BRIEF.md`.
5. Build a safe CLI argument array (`buildClaudeArgs`) referencing `.buddyos/CLAUDE_CODE_BRIEF.md`. Never pass API keys as CLI arguments and never interpolate user input into a shell string.
   - Supported flags: `-p` / `--print` (non-interactive output), `--add-dir <dir>`, `--allowedTools <tools...>`, `--append-system-prompt <prompt>`.
6. Launch Claude Code with `shell: false` and a sanitized environment (`buildSafeLauncherEnv`).
7. Report honest status: return `launched_prompt_delivered` only when the process launcher succeeds. Never claim task completion before verified execution output confirms it.

## Guardrails
- Keep secrets, tokens, cookies, and private keys out of briefs and CLI arguments.
- Respect workspace boundaries and require explicit user approval before launching external coding agents when configured.
- In dry-run mode (`dryRun: true`), prepare the brief and return the exact command plan without spawning a process.
