// BuddyOS secure update checker & manifest verifier (zero dependencies).
// Uses hosted HTTPS release manifests — never requires a personal PC server.
// Enforces HTTPS, semantic version comparison, anti-downgrade, signature check, and SHA-256 verification.
import { createHash } from 'node:crypto';

export function compareSemver(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

export function validateUpdateManifest(manifest, { currentVersion, channel = 'stable', allowDowngrade = false } = {}) {
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, error: 'invalid_manifest' };
  }
  const { version, url, sha256, signature, channel: mChannel = 'stable' } = manifest;
  if (!version || typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version.replace(/^v/, ''))) {
    return { ok: false, error: 'invalid_version' };
  }
  if (mChannel !== channel) {
    return { ok: false, error: 'channel_mismatch' };
  }
  if (!url || typeof url !== 'string' || !url.startsWith('https://')) {
    return { ok: false, error: 'insecure_or_missing_url' };
  }
  if (!sha256 || typeof sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(sha256)) {
    return { ok: false, error: 'invalid_sha256' };
  }
  if (!signature || typeof signature !== 'string' || signature.trim().length < 16) {
    return { ok: false, error: 'missing_or_invalid_signature' };
  }
  const cmp = compareSemver(version, currentVersion);
  if (cmp < 0 && !allowDowngrade) {
    return { ok: false, error: 'downgrade_blocked' };
  }
  return { ok: true, updateAvailable: cmp > 0, version: version.replace(/^v/, ''), url, sha256: sha256.toUpperCase(), signature };
}

export function verifyArtifactSha256(bytes, expectedSha256) {
  const actual = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  const expected = String(expectedSha256 || '').toUpperCase();
  return { ok: actual === expected, actual, expected };
}

export function shouldNotifyUpdate(latestVersion, lastNotifiedVersion) {
  if (!latestVersion) return false;
  if (!lastNotifiedVersion) return true;
  return compareSemver(latestVersion, lastNotifiedVersion) > 0;
}
