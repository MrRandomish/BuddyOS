# BuddyOS Alpha Completion — Release Readiness & Summary

## Completed in This Milestone
- **Real Windows Task Scheduler lifecycle** (`showcase/tauri/sidecar/awakening/windows-scheduler.mjs`): `queryScheduledTask`, `listBuddyOsScheduledTasks`, `registerScheduledTask` (strict `approved: true` gate, duplicate detection, UTF-16LE BOM temp XML with `flag: 'wx'`, `System32\schtasks.exe`, shell/LOLBin rejection, local-time `StartBoundary` conversion, post-create verification), `cancelScheduledTask` (confirmed-deleted verification), and `reconcileAlarmsWithScheduler`.
- **Real Windows Audio Discovery & Playback** (`showcase/tauri/sidecar/awakening/windows-audio.mjs`): Read-only `Win32_SoundDevice` discovery with UTF-8 output encoding, env-var-only `System.Media.SoundPlayer` playback (`shell: false`, temp WAV cleanup on `close`, `NaN`-safe timeout, `AbortSignal`), `createWindowsAudioEngine`, and user-confirmed `runSafeAudioTest`.
- **Real Windows Camera Discovery & Local Capture** (`showcase/tauri/sidecar/awakening/windows-camera.mjs`): Read-only PnP discovery sorting `Camera` ahead of `Image` scanners (detected `Integrated Camera [Camera]` on host), `ffmpeg_dshow` capture backend detection (detected `ffmpeg 8.0`), permission/window-TOCTOU-gated single-frame grayscale capture with DirectShow `:audio=` injection blocking, pixel-accurate `bboxAspect`, serialized `sampleAndEvaluate()`, and explicit accuracy disclosure (motion heuristic, not neural pose estimation).
- **Tauri Security Hardening**: Replaced `"csp": null` in `tauri.conf.json` with strict `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'self'`. Extracted all 3 inline `<script>` blocks into external files (`showcase/buddyos/boot.js`, `showcase/buddyos/font-doto.js`, `showcase/onboarding/autosound.js`) — verified 0 inline `<script>` tags remain across all HTML entrypoints. Added `showcase/tauri/src-tauri/capabilities/default.json` (`core:default`).
- **Panel UI Completion**: Moved `#privacy-data` into `<main class="body">` as `#pane-privacy`, added `#pane-awakening` with natural-language alarm scheduling, Windows power/audio/camera/agent/model diagnostics, local camera permission checkbox, non-blocking 4-second two-click audio test confirmation, Enter-to-schedule, and `alpha_diagnostics` live DOM rendering via `textContent`. Fixed `sidekick.mjs` routing to `send({ type: 'panel', msg: { kind: 'alpha_diagnostics', ... } })`.
- **Legacy `@kenkaiiii/gg-*` Reduction**: Migrated `catalogs.mjs` and `local.mjs` (plus their test suites) completely off `@kenkaiiii/gg-core` into `runtime/core-compat.mjs` (`catalogs ok`, `local: ok`). `@kenkaiiii/gg-ai` already has 0 imports.
- **Four Independent Critique-and-Repair Cycles**: Completed Cycle 1 (Windows/HW reliability), Cycle 2 (Security/Privacy), Cycle 3 (UX/Perf/Integration), and Cycle 4 (Hostile Red-Team — saved `desktop.html` from CSP inline-script breakage!).

## Verified Real Host Checks (Windows x64)
- Audio devices discovered: `Realtek High Definition Audio(SST) (OK)`, `FxSound Audio Enhancer (OK)`
- Cameras discovered: `Integrated Camera [Camera]`, `HP LaserJet MFP M227fdw (0F28AC) [Image]`
- Capture backend: `ffmpeg_dshow` (`ffmpeg 8.0`)
- Registered `\BuddyOS\` scheduled tasks: `0` (clean — zero unapproved alarms created)
- Tests: `WINDOWS_HARDWARE_TESTS_OK`, `AWAKENING_TESTS_OK`, `AGENT_ORCHESTRATOR_TESTS_OK`, `MODEL_DISCOVERY_ROUTER_TESTS_OK`, `catalogs ok`, `local: ok`, `UPDATER_TESTS_OK`, `UPDATER_M3_TESTS_OK (13/13)`, `safety tests: passed`, `hands-win` Rust `cargo test` (`13 passed; 0 failed`), `TAURI_JSON_VALID`.

## Remaining Items Before General Availability (Honest Disclosure)
- `@kenkaiiii/gg-agent` and `@kenkaiiii/gg-core` remain in `package.json` for `sidekick.mjs`, `brain.mjs`, `agentrun.mjs`, and `providers.mjs` pending full `AuthStorage`/OAuth/`Agent` facade cutover.
- Updater remains fail-closed (`pubkey: ""`, `endpoints: []`, `createUpdaterArtifacts: false`) awaiting release signing secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).
- `onboarding.js` `ALL` wizard array should include `'privacy'` so fresh installs display the consent step before AI chat.
- Long-lived `AwakeningService` background tick + physical speaker/camera verification + live `schtasks /Create` registration were intentionally not executed without explicit user confirmation.
