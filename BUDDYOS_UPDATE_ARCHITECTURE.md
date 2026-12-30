# BuddyOS Update Architecture

**Date:** 2026-12-28  
**Implementation:** `showcase/tauri/sidecar/updater.mjs`  
**Tests:** `showcase/tauri/sidecar/test/updater.test.mjs` (`UPDATER_TESTS_OK`)

## Hosting & Discovery

- Hosted exclusively on **GitHub Releases** (`https://github.com/MrRandomish/BuddyOS/releases`) — never requires the developer's PC to stay online or expose any inbound port.
- Static HTTPS update manifest checked periodically and on demand (`buddyos update --check`).
- Duplicate notification suppression via `shouldNotifyUpdate(latestVersion, lastNotifiedVersion)`.

## Security Controls

1. **HTTPS only:** Rejects any non-`https://` artifact URL (`insecure_or_missing_url`).
2. **Channel & semver validation:** Blocks channel mismatches and downgrade attacks (`downgrade_blocked`) unless explicitly authorised.
3. **Cryptographic signature required:** Rejects manifests lacking valid signatures (`missing_or_invalid_signature`) — checksums alone are not treated as proof of authenticity.
4. **SHA-256 verification:** `verifyArtifactSha256(bytes, expectedSha256)` rejects corrupted downloads before any execution/install.
5. **Private keys outside repo:** Signing keys must reside only in GitHub Actions Secrets / hardware storage; never committed.

## Release Workflow

1. Build Windows/Linux/macOS artifacts in CI.
2. Run test suites.
3. Generate `SHA256SUMS.txt` and sign manifest with minisign/Tauri updater key.
4. Publish GitHub Release + signed update manifest.
