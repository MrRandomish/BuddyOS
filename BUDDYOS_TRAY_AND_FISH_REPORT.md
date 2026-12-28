# BuddyOS Tray Behaviour & Fish Audio Referral Report

**Date:** 2026-12-28

## Workstream 5: Tray Icon Click Behaviour (Capsule Preserved)

- **File modified:** `showcase/tauri/src-tauri/src/main.rs` (`on_tray_icon_event`)
- **Change:** Changed left-click handler from `show_panel(..., toggle: true)` to **`show_panel(..., toggle: false)`** and added `TrayIconEvent::DoubleClick` support. Clicking or double-clicking the tray icon now **always opens/restores/focuses** the main BuddyOS window instead of hiding it, without creating duplicate windows.
- **Capsule untouched:** Zero modifications to `showcase/buddyos/notch.js`, `host.js`, `10-dither.js`, `agent.js`, `panel.css`, or any capsule appearance, dimensions, position, animation, or presence logic.

## Workstream 6: Fish Audio Referral Link

- **File modified:** `showcase/onboarding/onboarding.js` line 495
- **Before:** `const FISH_URL = 'https://fish.audio/?fpr=o3gtlu';`
- **After:** `const FISH_URL = 'https://fish.audio/?aff=ZN6JU2U3R63WY';`
- **Verification:** `showcase/tauri/sidecar/test/fish-referral.test.mjs` (`FISH_REFERRAL_TEST_OK`) confirms zero occurrences of `o3gtlu` and exact presence of the new URL.
