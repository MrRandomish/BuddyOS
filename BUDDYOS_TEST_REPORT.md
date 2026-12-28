# BuddyOS Test Report

**Date:** 2026-12-28  
**Environment:** Windows 11 x64 (`150%` scaling), Node.js `v26.5.0`, npm `11.17.0`, Rust `1.100.0` / Cargo `1.100.0`

## Verified Tests

| Check | Command | Result |
| --- | --- | --- |
| `hands-win` baseline unit tests | `cargo test --locked --manifest-path showcase/tauri/src-tauri/hands-win/Cargo.toml --bin buddyos-hands` | **PASS** — `9 passed; 0 failed` |
| `hands-win` post-fix unit tests | Same command (with `risky_blocks_form_submissions_and_commitments`) | **PASS** — `10 passed; 0 failed` |
| `hands-win` logic self-test | `cargo run --locked --manifest-path showcase/tauri/src-tauri/hands-win/Cargo.toml --bin buddyos-hands -- --self-test` | **PASS** — `57/57` `ok` checks |
| Live screen capture smoke test | `buddyos-hands.exe capture %TEMP%\buddyos-cu-audit-screen.jpg screen 1280` | **PASS** — `180,165` bytes, `bounds: [0,0,1280,720]`, `pixels: [1280,720]` |
| Live window enumeration | `buddyos-hands.exe windows` | **PASS** — returned Chrome & Antigravity with `[0,0,1280,672]` bounds |

## Not Executed in This Checkpoint

| Area | Status | Reason |
| --- | --- | --- |
| Sidecar test suite (90 files) | **NOT TESTED** | Fresh clone has no `node_modules/` installed yet (`npm ci` required) |
| Full Tauri shell build & `voice-win` tests | **NOT TESTED** | Deferred until dedicated rename/build checkpoint |
| Controlled dummy form fill acceptance test | **NOT TESTED** | Requires creating a local test form window and running interactive `act` steps |
| Live OCR (`ocr-find`) test | **NOT TESTED** | Not invoked in this checkpoint |
| Mixed-DPI multi-monitor test | **NOT TESTED** | Single 150% monitor available on this host |
| Full legacy branding removal | **PARTIAL** | Only onboarding GG Coder copy & `BUDDYOS_BG` env var updated; 193 `roamie` files and active `@kenkaiiii/*` runtime remain documented |
