# BuddyOS Computer-Use Audit

**Date:** 2026-12-28  
**Component audited:** `showcase/tauri/src-tauri/hands-win/` + `showcase/tauri/sidecar/tools.mjs`  
**Host tested:** Windows 11 x64 (`150%` display scaling, logical `1280×720`)

## A. Can BuddyOS Actually See Your Screen?

| Layer | Implemented? | Evidence | Live Result |
| --- | --- | --- | --- |
| Window enumeration | **Yes** | `win.rs` (`EnumWindows`, `DwmGetWindowAttribute`) | **PASS** — returned Chrome & Antigravity with bounds `[0,0,1280,672]` |
| Screenshot acquisition | **Yes** | `capture.rs` (`PrintWindow` with `BitBlt` fallback) | **PASS** — captured `1280×720` JPEG (`180,165` bytes) |
| Accessibility tree inspection | **Yes** | `uia.rs` (`IUIAutomation` 16-property cached subtree) | Implemented (not tested against dummy form yet) |
| OCR text localisation | **Yes** | `ocr.rs` (`Windows.Media.Ocr.OcrEngine`) | Implemented; requires Windows OCR language pack installed |
| Visual element fitting | **Yes** | `capture.rs` (`refine`) + `logic.rs` (`fit_rect`) | Unit-tested in `--self-test` |
| Visual reasoning | **Partial** | Depends on active LLM supporting vision + receiving captured JPEG | Not built into local Rust helper |
| Continuous screen observation | **No** | On-demand single captures + `settle()` control-signature check | No streaming observer loop |

## B. Can BuddyOS Fill Forms?

**Existing primitives (`hands-win/src/act.rs`):**
- Verbs implemented: `focus`, `click`, `press_button`, `click_text`, `set`, `type`, `fill`, `choose` (dropdowns/comboboxes with virtualized scroll), `scroll`, `key`, `hover`, `wait`.
- Supports checkbox/radio selection by label, background UIA actions without borrowing the mouse when possible, and `hands_off()` safety blocking for terminals and password managers.

**Critical safety gap found & FIXED:**
- `logic.rs::risky_words()` previously blocked `delete`, `pay`, `purchase`, `buy`, `checkout`, `send`, `transfer`, `sign out`, `publish`, etc. — **but did NOT block form submission or commitment actions** such as `"Submit"`, `"Place order"`, `"Complete order"`, `"Confirm order"`, `"Confirm payment"`, `"Confirm purchase"`, `"Sign document"`, or `"E-sign"`.
- **Fixed:** Added those phrases to `risky_words()` in `logic.rs` and added unit test `act_test::risky_blocks_form_submissions_and_commitments`.

**Remaining form-filling gaps:**
- No high-level `fill_form` orchestrator to enumerate all fields, classify required/optional/date/file inputs, detect validation errors automatically, and produce a structured pre-submission summary for explicit user confirmation.
- File uploads and browser DOM-direct Playwright/CDP automation are not implemented in `hands-win`.

## C. Why Pinpointing Fails (Coordinate Accuracy Audit)

1. **DPI & Per-Monitor Awareness:** `main.rs` correctly sets `DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2`. On a **single** 150% monitor (`[0,0]`), `1920÷1.5 = 1280` and `1080÷1.5 = 720` round-trip consistently.
2. **Mixed-DPI multi-monitor bug identified (`win.rs`):**
   - `Mon::pt()` (`win.rs:43`) and `px_to_pt()` (`win.rs:78`) divide absolute physical coordinates (`r.left`, `r.top`) directly by the target monitor's scale `s` rather than translating relative to monitor origins. On mixed-DPI dual-monitor setups, a secondary monitor can project overlapping logical coordinates onto the primary monitor.
3. **Full-desktop capture limitation (`capture.rs:102`):** `pixels_of(None)` captures only `primary()`, omitting secondary monitors.
4. **No post-action screenshot diff verification:** `act.rs` checks UIA control signatures via `settle()`, but does not compare pre/post screenshots for canvas/custom-drawn apps.
5. **No `SetCursorPos` readback verification:** `act.rs::click()` assumes `SetCursorPos` moved the pointer to the requested coordinates.

## Recommended Next Upgrades

1. Fix mixed-DPI multi-monitor coordinate mapping in `win.rs` consistently with `src-tauri/src/main.rs` overlay positioning.
2. Build a controlled local dummy HTML/desktop form test harness and run automated fill + validation + stop-before-submit acceptance tests.
3. Add a lightweight `OBSERVE → IDENTIFY → PLAN → EXECUTE → VERIFY` wrapper tool in `sidecar/tools.mjs` that reports confidence and refuses ambiguous clicks.
