---
name: buddyos
description: Personal AI operating assistant skill providing JARVIS, FRIDAY, and ULTRON personalities, natural-language alarm/wake scheduling, Agent Orchestrator DAG wave planning, capability-aware model routing, local context memory, diagnostics, and optional Agensi MCP tool adapters (ElevenLabs, Perplexity, Exa, web/PDF fetch). Works standalone inside Claude Code, OpenAI Codex CLI, Cursor, and Agensi-compatible agents with zero external dependencies.
license: MIT
compatibility: Requires Node.js >= 18. Windows hardware features (wake timers, speaker playback, local webcam verification, offline wake words) require the optional BuddyOS Windows Desktop app.
metadata:
  version: "0.3.0"
  author: "BuddyOS Project"
  homepage: "https://github.com/rboost-pro/BuddyOS"
  products: "desktop,agent-skill"
allowed-tools: Bash(node:*)
---

# BuddyOS Agent Skill

BuddyOS is a personal AI operating assistant packaged as a portable, zero-dependency skill that works inside **Claude Code**, **OpenAI Codex CLI**, **Cursor**, and **Agensi.io**-compatible agents.

## When To Use This Skill
Invoke BuddyOS when the user wants:
- **Distinct assistant personalities** — `JARVIS` (composed, refined British wit), `FRIDAY` (warm, concise, practical), or `ULTRON` (sharp, strategic, direct) — while keeping facts, safety, and tool arguments strictly accurate.
- **Agent Orchestrator** — decompose complex engineering goals into dependency-ordered parallel waves, enforce fail-closed permissions (`file_write`, `terminal_exec`, `git_ops`, `network`, `destructive`), and generate context-aware, secret-redacted prompts.
- **Intelligent Model Routing** — classify tasks (`comment`, `acknowledgement`, `coding`, `debugging`, `architecture`, `security_review`, `vision`, `camera_vision`, `summarisation`) and match them against available local or remote models without inventing availability.
- **Awakening & Alarm Parsing** — convert natural-language requests like *"Wake me up at 9 AM tomorrow"* into structured preparation (`8:50 AM`) and wake (`9:00 AM`) schedules.
- **Lightweight Local Memory & Diagnostics** — inspect capabilities, store/recall non-sensitive notes, and report honestly which features run inside the coding agent vs. which require the BuddyOS Windows Desktop app.

## Quick Commands (Runnable Zero-Dependency CLI)
Run `scripts/buddyos-skill.mjs` directly with Node.js >= 18:

```sh
# Show active personality profile and voice metadata
node scripts/buddyos-skill.mjs personality jarvis

# Classify a prompt and recommend routing requirements (0 tokens)
node scripts/buddyos-skill.mjs route "Perform a security review for prompt injection"

# Decompose a development objective into dependency-ordered DAG waves
node scripts/buddyos-skill.mjs orchestrate "Add unit tests and run security audit"

# Parse a natural-language alarm command into prep + wake times
node scripts/buddyos-skill.mjs wake-parse "Wake me up at 9 AM tomorrow."

# Show BuddyOS skill capabilities and honest desktop-vs-agent boundaries
node scripts/buddyos-skill.mjs diagnose

# List optional Agensi MCP tool integrations (never mandatory, zero hardcoded keys)
node scripts/buddyos-skill.mjs tools
```

## Honesty & Safety Boundaries
- **Desktop vs. Skill:** Inside Claude Code, Codex, or Cursor, BuddyOS **cannot** directly register Windows Task Scheduler wake tasks, activate physical webcams, run offline wake-word detection, or play desktop speaker alarms. Those require the standalone **BuddyOS Windows Desktop** app.
- **Zero Hardcoded Credentials:** Never request, embed, or log raw API keys. Optional Agensi tools (`https://mcp.agensi.io`) require explicit user approval and opt-in connection.
- **Privacy First:** No telemetry, no continuous recording, no cloud video uploads.
- **Fail-Closed Permissions:** Agent Orchestrator denies unrecognized permission names and never claims an external agent executed work when only a prompt was generated.

See `references/desktop-vs-skill.md`, `references/platforms.md`, and `PRIVACY_AND_SECURITY.md` for full details.
