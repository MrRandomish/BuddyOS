# BuddyOS Checkpoint 2 Report

**Date:** 2026-12-28  
**Branch:** `master` (base commit `80cc63c95665c34a4953c3b2a7a9585eb7020e4c`)  
**Git discipline:** All changes remain **uncommitted** awaiting explicit authorization.

## 1. Completed Directory & Filename Renames

Renamed via `git mv` and updated **all** referencing imports, scripts, workflows, manifests, and tests (0 dangling path references remain):
- `showcase/roamies/` (26 files) → `showcase/buddyos/`
- `showcase/tauri/src-tauri/Roamies.entitlements` → `showcase/tauri/src-tauri/BuddyOS.entitlements`
- `showcase/tauri/src-tauri/hands-linux/roamies-hands` → `showcase/tauri/src-tauri/hands-linux/buddyos-hands`

Updated 34 referencing files across `showcase/desktop.html`, `showcase/onboarding/index.html`, `showcase/panel/index.html`, `showcase/tauri/build.sh`, `showcase/tauri/src-tauri/tauri.macos.conf.json`, `.github/workflows/ci.yml`, `.github/workflows/cross-platform-release.yml`, `.buddyos-feature-map.json`, `AGENTS.md`, `sidecar/{agents,countries,notch,sidekick}.mjs`, and 21 `sidecar/test/*.test.mjs` files.

**Paths still containing legacy names:** `30` → **`2`**
- `docs/ROAMIES_VS_BUDDYOS_AUDIT.md` (historical comparison report)
- `showcase/tauri/sidecar/scripts/patch-ggcoder.mjs` (active postinstall patch for `@kenkaiiii/ggcoder@5.109.0`)

## 2. GG Dependency Migration Map (Honest Status — Active Runtime Not Deleted)

| Package | Current Consumers | Replacement Scope Needed Before Removal |
| --- | --- | --- |
| `@kenkaiiii/gg-agent@5.109.0` | `agentrun.mjs`, `brain.mjs`, `sidekick.mjs` (`Agent`, `AgentStream`) | Native BuddyOS streaming multi-turn agent loop |
| `@kenkaiiii/gg-ai@5.109.0` | `brain.mjs` (`redactText`, `environmentSecrets`, `REDACTION_MARKER`), tests | Native secret redaction + provider error types + schema resolver |
| `@kenkaiiii/gg-core@5.109.0` | `agentrun.mjs`, `brain.mjs`, `catalogs.mjs`, `local.mjs`, `models.mjs`, `providers.mjs`, `sidekick.mjs` | Native model registry, `AuthStorage`, and `pointScale` helper |
| `@kenkaiiii/ggcoder@5.109.0` | `mcp.mjs` (`MCPClientManager`), `tools.mjs` (`createWebFetchTool`, `createWebSearchTool`, `runSideWebSearch`) | `@modelcontextprotocol/sdk` client + native `fetch`/readability web tools |

**Status:** Mapped and staged — **not removed yet** so zero existing functionality breaks.

## 3. Computer-Use Fixes & Form-Filling Implementation

### A. Self-Ignore Bug Fixed (`hands-win/src/win.rs`, `act.rs`)
- Renamed `is_roamies` → `is_buddyos` and fixed the exe list from `["roamies", "roamies-voice", "roamies-hands"]` to **`["buddyos", "buddyos-voice", "buddyos-hands"]`**. Previously, `buddyos-hands` failed to recognize BuddyOS itself as its own overlay/shell.

### B. Mixed-DPI Multi-Monitor Coordinate Fix (`hands-win/src/logic.rs`, `win.rs`)
- Added pure, unit-tested helpers: `MonitorSpec`, `px_rect_to_pt_multi`, `pt_to_px_multi`, `rect_to_px_multi`.
- Monitor origins are normalized by primary monitor scale while widths/heights use each monitor's own effective scale — preventing secondary mixed-DPI monitors from colliding onto the primary monitor in logical coordinate space.
- Wired `win.rs` (`Mon::pt`, `px_to_pt`, `pt_to_px`, `rect_to_px`) to these helpers.

### C. `OBSERVE → IDENTIFY → PLAN → EXECUTE → VERIFY` Form-Filling Pipeline
- Created **`showcase/tauri/sidecar/formfill.mjs`** (zero new dependencies):
  - `observeForm(controls, texts)` — extracts input types (`text`, `email`, `password`, `number`, `date`, `textarea`, `checkbox`, `radio`, `select`, `submit_button`), `required`/`optional`, values, and validation errors.
  - `planFormFill(form, data)` — normalized label matching with confidence threshold; skips ambiguous/unmatched fields; **never auto-fills passwords** and **never emits submit/confirm/pay/sign steps**.
  - `verifyFormFill(plan, afterControls, afterTexts)` — verifies populated values and flags mismatches + validation errors.
- Created **`showcase/tauri/sidecar/test/formfill.test.mjs`** (caught and fixed `email` vs `address` classification order bug in `classifyField`).
- Created **`showcase/tauri/sidecar/test/fixtures/dummy-form.html`** covering text, email, select, date, checkbox, radio, textarea, validation error, and Submit button.

## 4. Verification Results

| Test Suite | Result |
| --- | --- |
| `hands-win` unit tests (`cargo test`) | **PASS** — `12 passed; 0 failed` (includes single-150% DPI, mixed-DPI dual-monitor, negative-offset monitor, and form-submission risky guard tests) |
| `hands-win --self-test` | **PASS** — all checks `ok` |
| `formfill.test.mjs` | **PASS** (`FORMFILL_TESTS_OK`) |
| Playwright live dummy-form harness | **PASS** (`DUMMY_FORM_PLAYWRIGHT_PASS`: all 7 input types, validation error caught, `__submitted === false`) |
| Sidecar `npm test` (91 files) | **PASS** — **`ALL_TESTS_OK (91 files)`** *(after fixing `path.join(root, 'roamies', 'notch.js')` → `'buddyos'` in `notch-personality.test.mjs`)* |
| Legacy branding scan | `roamie`: `193` → `179` files; legacy tracked paths: `30` → `2` |

## 5. Remaining Work
- Full `npm test` verification completion (if not yet printed) and full Tauri desktop rebuild.
- Independent replacements for `@kenkaiiii/gg-{agent,ai,core,coder}` (separate staged checkpoints).
- Remaining internal `Roamie` JS globals / comments / `Roamies Arabic` font name inside `showcase/buddyos/` and `src-tauri/`.
- Removing the 1 unused `scale_at_px` dead-code warning in `hands-win/src/win.rs`.
- Live OCR (`ocr-find`) and physical dual-monitor testing.
