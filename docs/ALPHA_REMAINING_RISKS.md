# BuddyOS — Remaining Risks (Post-Hardening)

1. **Two files still import `@kenkaiiii/*`:** `agentrun.mjs` and `sidekick.mjs` still require the streaming `Agent` facade and ChatGPT OAuth (`loginChatGPT`/`revokeChatGPTSignIn`) before `@kenkaiiii/gg-agent` and `@kenkaiiii/gg-core` can be uninstalled from `package.json`. (`catalogs.mjs`, `local.mjs`, `brain.mjs`, and `providers.mjs` are fully migrated.)
2. **Updater signing secrets pending:** `tauri.conf.json` remains fail-closed (`pubkey: ""`, `endpoints: []`, `createUpdaterArtifacts: false`). Use `diagnoseUpdaterConfig()` for exact setup steps; never commit private signing keys.
3. **Physical hardware tests pending explicit approval:** Real read-only discovery ran on Windows (audio, camera, `ffmpeg_dshow`, `powercfg`, `schtasks`). Physical speaker tones, webcam LED capture, and `schtasks /Create` registration were intentionally not triggered without approval.
4. **Agensi marketplace publication pending approval:** `skill/dist/buddyos-skill-v0.3.0.zip` and `skill/buddyos/MARKETPLACE_LISTING.md` are prepared locally and marked `published: false`.
5. **Hardware/OS limits:** Software cannot wake a completely shut-down PC; battery wake timers (`RTCWAKE` DC) are disabled on this Windows host.
