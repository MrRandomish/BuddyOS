# BuddyOS Beta Readiness Assessment

## Verdict: **Pre-Beta Candidate** *(All P0 security/auth contracts repaired; awaiting final `sidekick.mjs`/`agentrun.mjs` `Agent` facade migration & release signing secrets for GA)*

## Two Independent Products Delivered
1. **BuddyOS Windows Desktop App** (`showcase/tauri/`): Tauri 2 + Node sidecar with JARVIS/FRIDAY/ULTRON personalities, offline wake words, local memory, Awakening system (NLP, Windows Task Scheduler lifecycle, real Windows audio discovery/playback, local PnP/dshow camera verifier), Agent Orchestrator, model discovery/routing, strict `script-src 'self'` CSP, per-window capability manifests, caller-window checks on all 18 custom `#[tauri::command]` handlers, and strict `sidecar_send` allowlisting (including Linux Wayland bridge).
2. **BuddyOS Distributable Agent Skill** (`skill/buddyos/` + `skill/dist/buddyos-skill-v0.3.0.zip`): Standalone, zero-dependency, Agensi.io/AgentSkills-spec compliant package (11 KB, no binaries, no `node_modules`) compatible with Claude Code, OpenAI Codex CLI, Cursor, and Agensi MCP hosts. Optional Agensi tool adapters (`elevenlabs-stt`, `elevenlabs-tts`, `perplexity-search`, `exa-search`, `web-fetch`, `pdf-fetch`) are approval-gated with zero hardcoded keys.

## Legacy `@kenkaiiii/*` Dependency Status
- **`@kenkaiiii/gg-ai`:** `0` imports remaining.
- **`catalogs.mjs`:** Migrated to `runtime/core-compat.mjs`.
- **`local.mjs`:** Migrated to `runtime/core-compat.mjs`.
- **`brain.mjs`:** Migrated to `runtime/providers.mjs`.
- **`providers.mjs`:** Migrated to `runtime/auth-storage.mjs` (`NativeAuthStorage`) + `runtime/core-compat.mjs`.
- **Remaining:** Only `agentrun.mjs` (`Agent`) and `sidekick.mjs` (`Agent` + ChatGPT OAuth) still import `@kenkaiiii/*`.

## Security & Privacy Highlights
- Mandatory first-run `privacy` step in `onboarding.js` cannot be bypassed by `stuckTimer`.
- `NativeAuthStorage`: preserves `~/.gg/auth.json` when present (fallback `~/.buddyos/auth.json`), exclusive `wx` lockfile (fail-closed on timeout), atomic temp+rename, `storageKeys` & variant fallback, separate `resolveApiKey()` vs `resolveCredentials()` (OAuth tokens never returned by `resolveApiKey()`), 2-arg & 3-arg `setLocalEndpoint()`.
- All 18 custom `#[tauri::command]` handlers in `src-tauri/src/main.rs` enforce caller-window checks (`is_overlay`, `is_guide_or_panel`, `ONBOARDING_LABEL`, `PANEL_LABEL`).
- `sidecar_send` and Linux Wayland forwarding enforce strict per-window message allowlists.
- Updater remains fail-closed (`pubkey: ""`, `endpoints: []`, `createUpdaterArtifacts: false`) with `diagnoseUpdaterConfig()` reporting exact setup steps.

## Honest Remaining Blockers for GA
1. Complete `Agent` streaming facade + ChatGPT OAuth migration for `agentrun.mjs` and `sidekick.mjs` before uninstalling `@kenkaiiii/gg-agent` and `@kenkaiiii/gg-core`.
2. Provision real `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` outside the repo and configure `plugins.updater.pubkey` + HTTPS `endpoints`.
3. Execute user-approved physical speaker playback, webcam capture, and `schtasks /Create` tests.
4. Do NOT publish `skill/dist/buddyos-skill-v0.3.0.zip` to Agensi.io until explicitly approved by the project owner.
