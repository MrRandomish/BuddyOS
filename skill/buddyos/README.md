# BuddyOS Agent Skill (v0.3.0)

BuddyOS ships as **two independent products**:
1. **BuddyOS Desktop** (`showcase/tauri/`): Full Windows Tauri 2 desktop app with local personalities, offline wake words, local memory, Windows Task Scheduler wake timers, real speaker/webcam verification, and desktop capsule UI.
2. **BuddyOS Agent Skill** (`skill/buddyos/`): This portable, zero-dependency skill package installable in **Claude Code**, **OpenAI Codex CLI**, **Cursor**, and **Agensi.io**-compatible agents.

## Quick Start
```sh
node scripts/buddyos-skill.mjs diagnose
node scripts/buddyos-skill.mjs personality jarvis
node scripts/buddyos-skill.mjs route "Debug this stack trace crash"
node scripts/buddyos-skill.mjs orchestrate "Add unit tests for auth"
node scripts/buddyos-skill.mjs wake-parse "Wake me up at 9 AM tomorrow."
node scripts/buddyos-skill.mjs tools
```

## Supported Platforms
- **Claude Code:** Copy `skill/buddyos/` to `~/.claude/skills/buddyos/`.
- **OpenAI Codex CLI:** Copy `skill/buddyos/` to `~/.codex/skills/buddyos/`.
- **Cursor:** Add `SKILL.md` / `adapters/cursor.md` as a project rule under `.cursor/rules/buddyos.mdc`.
- **Agensi.io:** Upload the pre-built `skill/dist/buddyos-skill-v0.3.0.zip` via `https://agensi.io/dashboard/submit` (draft ready in `MARKETPLACE_LISTING.md` — not submitted automatically).

## Security & Privacy
Zero external dependencies, zero hardcoded keys, zero telemetry, optional Agensi MCP adapters gated behind explicit approval. See `PRIVACY_AND_SECURITY.md`.

## License
MIT — see `LICENSE`.
