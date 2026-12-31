# Agensi.io Marketplace Listing Draft — BuddyOS

> **STATUS: DRAFT ONLY — NOT SUBMITTED OR PUBLISHED.**

- **Name:** BuddyOS Personal AI Assistant & Orchestrator
- **Summary (<=300 chars):** Equip your coding agent with JARVIS, FRIDAY, and ULTRON personalities, fail-closed multi-wave agent orchestration, zero-token task routing, natural-language alarm parsing, and optional Agensi MCP tool adapters.
- **Categories:** Productivity, Developer Tools, Agent Orchestration
- **Suggested Pricing:** Free (MIT open core) or \$9–\$19 one-time for commercial bundle (70% creator share on Agensi).
- **Compatibility:** Node.js >= 18; Claude Code, OpenAI Codex CLI, Cursor, Agensi MCP hosts.

## What It Does
- **Switch** cleanly between `JARVIS`, `FRIDAY`, and `ULTRON` behavioural profiles without distorting facts or safety rules.
- **Classify** user prompts into 11 task profiles at zero token cost for intelligent model routing.
- **Decompose** development objectives into dependency-ordered DAG waves with fail-closed permission checks.
- **Parse** natural-language alarm schedules (`"Wake me up at 9 AM tomorrow."` → `08:50` prep / `09:00` wake).
- **Store** lightweight local key-value notes under `~/.buddyos-skill/memory.json` (mode `0600`).
- **Integrate** optionally with Agensi MCP tools (ElevenLabs, Perplexity, Exa, web/PDF fetch) behind explicit approval gates.

## Honest Limitations
Hardware-bound features (Windows Task Scheduler wake timers, offline wake-word detection, speaker playback, local webcam verification) require the separate **BuddyOS Windows Desktop** app.
