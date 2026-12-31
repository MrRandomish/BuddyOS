# BuddyOS Alpha Hardening — Release Readiness

## Verdict: **Hardened Alpha / Pre-Production** *(Not yet GA until signing secrets & final 3 `gg-*` migrations complete)*

### Completed in This Milestone
- **First-run Privacy Onboarding (`showcase/onboarding/onboarding.js`):** Inserted `'privacy'` into `ALL` wizard array *before* `'ai'` and `'chat'` with `mandatory: true` so the 25-second `stuckTimer` can never bypass consent. Raised `ob_step` clamp from `8` → `9`.
- **Per-window Tauri Capabilities:** Deleted broad `capabilities/default.json` and added `capabilities/overlay.json`, `capabilities/panel.json`, and `capabilities/onboarding.json`.
- **Strict IPC Allowlist (`showcase/tauri/src-tauri/src/main.rs`):** Added `is_sidecar_msg_allowed()` enforcing caller-label message allowlists inside `sidecar_send` and the Linux Wayland `buddyos-overlay` forwarding path. Allowed overlay `agent_*` and `menu:stop` while removing spoofable `voice*`, `write_tap`, and `snap` from webview allowlists.
- **Legacy Dependency Reduction:** Migrated `brain.mjs` completely off `@kenkaiiii/gg-agent` onto `runtime/providers.mjs` (added 9 missing provider default base URLs to `DEFAULT_BASE_URLS` + fail-closed check against accidental `api.openai.com` fallback). `catalogs.mjs` and `local.mjs` were already migrated off `@kenkaiiii/gg-core`.
- **Updater Diagnostics (`showcase/tauri/sidecar/updater.mjs`):** Added `diagnoseUpdaterConfig()` with strict minisign/base64 `pubkey` format validation, HTTPS endpoint checks, and exact secret-setup instructions (zero fabricated keys).
- **Four Independent Critique-and-Repair Cycles:** Executed across legacy migration, privacy onboarding/updater, Tauri capabilities/IPC, and hostile red-team review.

### Verification Results
- `ONBOARDING_PRIVACY_AND_CAPABILITIES_OK`
- `brain tests: passed` (plus skill, feedback, lesson pass)
- `UPDATER_TESTS_OK` & `UPDATER_M3_TESTS_OK (13/13)`
- `catalogs ok` & `local: ok`
- `AWAKENING_TESTS_OK` & `WINDOWS_HARDWARE_TESTS_OK`
- `AGENT_ORCHESTRATOR_TESTS_OK` & `MODEL_DISCOVERY_ROUTER_TESTS_OK`
- `safety tests: passed` (all 20 sub-suites)
