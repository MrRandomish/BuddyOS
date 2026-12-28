# BuddyOS Identity Audit

**Date:** 2026-12-28  
**Repository:** `C:\Users\rudra\Downloads\BuddyOS`  
**Baseline commit:** `80cc63c95665c34a4953c3b2a7a9585eb7020e4c` (`master`)

## 1. Exact Legacy Reference Inventory (Baseline)

| Search Term | Tracked Files Matching | Nature of References |
| --- | ---: | --- |
| `roamie` | `193` | Directory `showcase/roamies/` (26 JS files), `showcase/tauri/src-tauri/Roamies.entitlements`, `showcase/tauri/src-tauri/hands-linux/roamies-hands`, `docs/ROAMIES_VS_BUDDYOS_AUDIT.md`, comments, env fallbacks (`ROAMIES_BG`, `ROAMIES_HANDS`, `ROAMIES_DATA_DIR`), font names (`Roamies Arabic`), JS global `Roamie` |
| `kenkai` | `52` | Active npm runtime dependency scope `@kenkaiiii/*` (`gg-agent`, `gg-ai`, `gg-core`, `ggcoder`) + AGPL-3.0 legal attribution in `LICENSE`, `THIRD_PARTY_NOTICES.md`, `README.md`, and `website/` |
| `gg-agent` | `29` | **Active runtime dependency** imported by `sidekick.mjs`, `agentrun.mjs`, `brain.mjs` |
| `ggcoder` | `25` | **Active runtime dependency** imported by `mcp.mjs` (`MCPClientManager`), `tools.mjs` (`createWebFetchTool`, `createWebSearchTool`, `runSideWebSearch`), and patched by `scripts/patch-ggcoder.mjs` |
| `gg-ai` | `15` | **Active runtime dependency** imported by `brain.mjs` (`REDACTION_MARKER`, `environmentSecrets`, `redactText`) |
| `gg-core` | `24` | **Active runtime dependency** imported by `agentrun.mjs`, `brain.mjs`, `catalogs.mjs`, `local.mjs`, `models.mjs`, `providers.mjs`, `sidekick.mjs` |

## 2. Changes Applied in This Checkpoint

- Removed user-visible `"Using GG Coder? You're already in."` copy from:
  - `showcase/onboarding/index.html`
  - `showcase/onboarding/onboarding.js`
- Added `BUDDYOS_BG` as the primary environment variable in `showcase/tauri/src-tauri/hands-win/src/act.rs` (retaining `ROAMIES_BG` as a backwards-compatible fallback).

## 3. Why Full Deletion Was NOT Performed Blindly

1. **Runtime dependency reality:** `@kenkaiiii/gg-agent@5.109.0`, `@kenkaiiii/gg-ai@5.109.0`, `@kenkaiiii/gg-core@5.109.0`, and `@kenkaiiii/ggcoder@5.109.0` are **not** dead integrations or optional UI panels — they power the core multi-turn agent loop, provider routing, credential storage, secret redaction, web tools, and MCP client. Deleting them without first implementing an independent BuddyOS replacement would break BuddyOS completely.
2. **File/directory renames requiring coordinated checkpoint:** Renaming `showcase/roamies/` (26 files), `Roamies.entitlements`, `hands-linux/roamies-hands`, the `Roamie` JS global, and `Roamies Arabic` font names touches `desktop.html`, `build.sh`, `src-tauri/src/main.rs`, tests, and onboarding/panel assets — recommended as a dedicated isolated rename checkpoint with full sidecar + Tauri build testing.
3. **AGPL-3.0 legal obligation:** Upstream copyright notices and provenance in `LICENSE` and `THIRD_PARTY_NOTICES.md` cannot be stripped from derived AGPL-3.0 code without creating licensing risk.

## 4. Recommended Safe Next Checkpoints

1. Rename `showcase/roamies/` → `showcase/buddyos/`, `Roamies.entitlements` → `BuddyOS.entitlements`, `hands-linux/roamies-hands` → `hands-linux/buddyos-hands`, and internal `Roamie` globals with full regression verification.
2. Design and implement a native BuddyOS agent/provider/MCP/web layer if you want zero `@kenkaiiii/*` runtime dependencies.
3. Retain legally required copyright notices solely in `LICENSE` and `THIRD_PARTY_NOTICES.md`.
