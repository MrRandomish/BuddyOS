# BuddyOS Alpha — Security Audit

Four genuine independent review cycles were executed, including a dedicated Security & Privacy audit (Cycle 2) and an adversarial Hostile Red-Team review (Cycle 4).

## Cycle 2 Fixes Applied (Security & Privacy)
- **SSRF & `local: true` bypass (`model-discovery.mjs`):** Added strict URL parsing, scheme allowlist (`http:`/`https:`), embedded-credential rejection, strict loopback enforcement (`localhost`, `127.0.0.0/8`, `::1`, IPv4-mapped `::ffff:127.*`), `redirect: 'error'`, streaming bounded JSON reads (2 MiB cap), and allowlist sanitization for `catalogModels` (never trusts `local: true` for known cloud providers).
- **Fail-closed permissions (`agent-orchestrator.mjs`):** Unrecognized permission names are now denied instead of dropped; mandatory permissions are derived from task capabilities/kind; `projectDir` is validated through `validateProjectDir()`; secrets are redacted *before* slicing prior outputs; `res?.error` is redacted; prior outputs are marked as untrusted data.
- **Task Scheduler XML & `powercfg` hardening (`windows-power.mjs`):** Sanitized `taskName` inside `buildTaskSchedulerXml` (prevents URI traversal), enforced strict `Number.isInteger(d)` + deduplication on weekdays, stripped XML 1.0 control chars, validated `startBoundary` ISO format, rejected NUL/UNC paths, switched XML prolog to `UTF-8`, and resolved `powercfg.exe` via full `System32` path.
- **Camera privacy hardening (`camera-verifier.mjs`):** Clamped window duration (`1s..30m`), removed spoofable external timestamp override from `evaluate()`, rolled back `active` if indicator callback throws, stripped raw media keys before calling adapters, prevented adapter output from clearing `permissionDenied`/`cameraUnavailable`, validated frame dimensions (`<= 4096`), and cleared state/history in `closeWindow()`.
- **Awakening state-machine hardening (`service.mjs`):** Serialized state mutations via `_enqueue()`, prevented concurrent alarms from clobbering active sessions, closed camera on snooze and `_resetActive()`, rejected expired/early check-ins, and gated `handleVoiceTranscript()` on `RINGING`.

## Cycle 4 P0 Fix Applied
- **First-run privacy consent deadlock (`sidekick.mjs`):** Stdin dispatcher previously dropped `privacy_consent` and `privacy_status` instead of forwarding to `onGuide(m)`. Fixed and also wired `analyze_models` to real `discoverModels()`.

## Remaining Security Items (Open / Documented)
- `showcase/tauri/src-tauri/tauri.conf.json` currently has `"csp": null` and unconfigured updater keys (awaiting production release signing keys).
- `showcase/tauri/sidecar/awakening/service.mjs` stores active `currentChallenge.expected` in plaintext JSON under `BuddyOS/Data/awakening.json`; `safety.mjs` should be extended to block reads of `awakening.json` or hash the expected answer in Beta.
- Full removal of `@kenkaiiii/gg-*` runtime imports in `sidekick.mjs`/`brain.mjs`/`agentrun.mjs`/`catalogs.mjs`/`local.mjs`/`providers.mjs` requires migrating stateful `AuthStorage`/OAuth/probe helpers into `runtime/`.
