# BuddyOS Checkpoint 4 Report

**Date:** 2026-12-28  
**Branch:** `master` (base commit `80cc63c95665c34a4953c3b2a7a9585eb7020e4c`)  
**Git discipline:** All Checkpoint 1–4 changes remain **uncommitted** awaiting your explicit authorization.

## 1. Full Windows Tauri Production Build (NSIS) — **PASS**

Command: `bash showcase/tauri/build.sh`

| Stage | Result |
| --- | --- |
| `fetch-node.sh` (`node-v24.22.2-win-x64`) | **PASS** |
| `fetch-onnxruntime.sh` (`ONNX Runtime 1.31.0 win-x64`) | **PASS** |
| `sidecar/bundle.sh` | **PASS** (`sidekick.mjs`, `agentrun.mjs`, `cli.mjs`, `buddyos.cmd`) |
| `buddyos-voice v0.3.0` (release) | **PASS** (`1m 35s`) |
| `buddyos-hands v0.3.0` (release) | **PASS** (`0` warnings) |
| `buddyos v0.3.0` (release) | **PASS** (`9m 52s`, 3 minor pre-existing warnings in `src/main.rs`: unused `mut b`, `TRAY_ART`, `tray_image`) |
| NSIS installer (`makensis`) | **PASS** — `BuddyOS_0.3.0_x64-setup.exe` (`51,615,351` bytes / `49.22 MiB`) |
| Installer SHA-256 | `0D7E171844036DAD4057E32299AE85B244B828ED8DD6241DE4099CA0D8F7EFAE` |

*Note:* The newly built installer was NOT installed over your live BuddyOS installation or `%USERPROFILE%\BuddyOS\Data`, and did NOT overwrite any published archive under `C:\Users\rudra\Downloads\BuddyOS-Releases\`.

## 2. Live Foreground WinForms Computer-Use Test (Windows 11, 150% DPI)

Compiled a standalone disposable WinForms GUI executable (`BuddyOSCuTestForm.exe`, **not** `powershell.exe`) and ran `buddyos-hands.exe` live against it:

- **`windows`:** **PASS** — found `BuddyOSCuTestForm` (`frontApp: true`, bounds `[407, 156, 465, 352]`).
- **`ui window:<id> controls`:** **PASS** — returned all 10 controls accurately with 150%-scaled logical coordinates:
  - `id=1` `"Full name"` (`text field`)
  - `id=2` `"Country"` (`combo box`)
  - `id=4` `"Accept updates"` (`checkbox`)
  - `id=5` `"Standard plan"` (`radio`)
  - `id=6` `"Save draft"` (`button`)
- **`act` multi-step plan:** `ok: true`, with **ONE REAL BUG DISCOVERED**:
  - Step 1 (`fill id=1`): **`Full name = "Asha Rao"`** — **PASS**
  - Step 2 (`choose id=2 "India"`): **`chose "India" in Country (shows "India")`** — **PASS**
  - Step 3 (`click id=4 "Accept updates"`): **`clicked United States`** — **REAL BUG CAUGHT!** Expanding the WinForms `ComboBox` during Step 2 re-indexed UIA numeric control IDs so `id=4` shifted from `"Accept updates"` to `"United States"`.
  - Step 4 (`click id=5 "Standard plan"`): **`clicked Standard plan`** — **PASS**
  - Step 5 (`click id=6 "Save draft"`): **`clicked Save draft`** — **PASS**
- **`capture` post-action screenshot:** **PASS** — `698×529` JPEG (`25,203` bytes).

## 3. `window.Roamie` Scope & Identity Audit

- **Non-doc files still referencing `Roamie`:** `63` files (including 26 files in `showcase/buddyos/`, `desktop.html`, `onboarding.js`, `panel.css`, `panel.js`, 6 sidecar files, and tests). Deferred as a dedicated coordinated JS/Rust rename checkpoint so nothing breaks in `src-tauri/src/main.rs` or `buddyos-overlay.rs`.
- **Legacy font names (`Roamies Arabic`):** **`0`** remaining.
- **Legacy global (`ROAMIE_AUTOSOUND`):** **`0`** remaining.
- **Legacy tracked paths:** **`1`** remaining (`showcase/tauri/sidecar/scripts/patch-ggcoder.mjs`, actively required until `@kenkaiiii/ggcoder` is replaced).
- **Third-party attribution:** Preserved in `LICENSE` and `THIRD_PARTY_NOTICES.md`.

## 4. GG Dependency Migration Plan

Full API map and staged replacement architecture created in **`BUDDYOS_AGENT_ARCHITECTURE_MIGRATION_PLAN.md`**:
- Stage M1: Replace `ggcoder/web`, `gg-ai`, and `pointScale`
- Stage M2: Replace `ggcoder/mcp` with `@modelcontextprotocol/sdk` (removes `ggcoder`, `ink`, and `patch-ggcoder.mjs`)
- Stage M3: Replace `gg-core` (model registry & `AuthStorage`)
- Stage M4: Replace `gg-agent` (native BuddyOS streaming agent loop)

## 5. Recommended Next Immediate Fixes

1. Fix stale numeric UIA control ID re-resolution after `choose` in `hands-win/src/act.rs` (re-match subsequent `id` steps by `(role, label)` or require re-reading controls after dropdown expansion).
2. Clean up the 3 minor pre-existing Rust warnings in `src-tauri/src/main.rs` (`mut b`, `TRAY_ART`, `tray_image`).
3. Approve Checkpoint 1–4 commit and/or authorize starting Stage M1 of `BUDDYOS_AGENT_ARCHITECTURE_MIGRATION_PLAN.md`.
