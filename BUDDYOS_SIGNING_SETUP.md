# BuddyOS Local Signing Setup Guide (Tauri 2 Updater)

No private keys are generated, stored, or committed inside this repository.

## 1. Generate a Signing Keypair Locally (Outside the Repo)

```powershell
# Save outside C:\Users\rudra\Downloads\BuddyOS (e.g. %USERPROFILE%\.tauri\buddyos.key)
cargo tauri signer generate -w "$env:USERPROFILE\.tauri\buddyos.key"
```

Keep `buddyos.key` private and back it up securely. **Never** commit it or paste it into issues/chats.

## 2. Configure Public Key & Endpoint

In `showcase/tauri/src-tauri/tauri.conf.json` under `plugins.updater`:
- Set `pubkey` to the generated **public** key string (from `buddyos.key.pub`).
- Set `endpoints` to your HTTPS hosted manifest URL on GitHub Releases (e.g. `https://github.com/MrRandomish/BuddyOS/releases/latest/download/latest.json`).
- Set `bundle.createUpdaterArtifacts` to `true`.

## 3. Configure GitHub Actions Secrets

Add two repository secrets in **GitHub → Settings → Secrets and variables → Actions**:
- `TAURI_SIGNING_PRIVATE_KEY` — contents of `buddyos.key`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — password chosen in Step 1 (if any)

## 4. Security Notes

- Checksums (`SHA256SUMS.txt`) protect against corruption; **signatures** prove authenticity.
- Both `updater.mjs` and Tauri's native updater reject unsigned, HTTP, mismatched-channel, and downgrade manifests.
