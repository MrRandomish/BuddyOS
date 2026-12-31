// BuddyOS update manifest pre-validator & SHA-256 helper (zero dependencies).
//
// SECURITY BOUNDARY:
// JS manifest pre-validation is NOT cryptographic signature verification.
// Tauri's native Rust `tauri-plugin-updater` (minisign/Ed25519 verification against
// the embedded `pubkey` in `tauri.conf.json`) is the authoritative verification boundary
// before any update binary is installed.
import { createHash, timingSafeEqual } from 'node:crypto';

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const NUMERIC_ID_RE = /^\d+$/;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const SIGNATURE_CHARS_RE = /^[A-Za-z0-9+/=._\-\r\n]+$/;

export function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;

  const prerelease = match[4] ? match[4].split('.') : [];
  for (const id of prerelease) {
    // SemVer 2.0.0: numeric prerelease identifiers must not include leading zeroes.
    if (NUMERIC_ID_RE.test(id) && id.length > 1 && id.startsWith('0')) {
      return null;
    }
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
    build: match[5] || '',
    normalized: trimmed.replace(/^v/, ''),
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(String(a ?? ''));
  const pb = parseSemver(String(b ?? ''));
  if (!pa || !pb) {
    throw new TypeError(`Invalid semver comparison: ${String(a)} vs ${String(b)}`);
  }

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === bi) continue;

    const aNum = NUMERIC_ID_RE.test(ai);
    const bNum = NUMERIC_ID_RE.test(bi);
    if (aNum && bNum) return Number(ai) > Number(bi) ? 1 : -1;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

function isValidHttpsUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('https://')) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function validateUpdateManifest(
  manifest,
  { currentVersion, channel = 'stable', allowDowngrade = false, pubkey } = {},
) {
  if (typeof pubkey !== 'string' || !pubkey.trim()) {
    return { ok: false, error: 'missing_pubkey' };
  }
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, error: 'invalid_manifest' };
  }
  const { version, url, sha256, signature, channel: mChannel = 'stable' } = manifest;
  const parsedTarget = parseSemver(version);
  const parsedCurrent = parseSemver(currentVersion);
  if (!parsedTarget || !parsedCurrent) {
    return { ok: false, error: 'invalid_version' };
  }
  if (mChannel !== channel) {
    return { ok: false, error: 'channel_mismatch' };
  }
  if (!isValidHttpsUrl(url)) {
    return { ok: false, error: 'insecure_or_missing_url' };
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX_RE.test(sha256.trim())) {
    return { ok: false, error: 'invalid_sha256' };
  }
  const trimmedSig = typeof signature === 'string' ? signature.trim() : '';
  if (trimmedSig.length < 16 || !SIGNATURE_CHARS_RE.test(trimmedSig)) {
    return { ok: false, error: 'missing_or_invalid_signature' };
  }
  const cmp = compareSemver(parsedTarget.normalized, parsedCurrent.normalized);
  if (cmp < 0 && !allowDowngrade) {
    return { ok: false, error: 'downgrade_blocked' };
  }
  return {
    ok: true,
    updateAvailable: cmp > 0,
    version: parsedTarget.normalized,
    url,
    sha256: sha256.trim().toUpperCase(),
    signature: trimmedSig,
  };
}

export function verifyArtifactSha256(bytes, expectedSha256) {
  const actual = createHash('sha256').update(bytes).digest('hex').toUpperCase();
  const expected = String(expectedSha256 || '').trim().toUpperCase();
  if (!SHA256_HEX_RE.test(expected)) {
    return { ok: false, actual, expected };
  }
  const actualBuf = Buffer.from(actual, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (actualBuf.length !== expectedBuf.length) {
    return { ok: false, actual, expected };
  }
  return { ok: timingSafeEqual(actualBuf, expectedBuf), actual, expected };
}

export function shouldNotifyUpdate(latestVersion, lastNotifiedVersion) {
  if (!parseSemver(latestVersion)) return false;
  if (!lastNotifiedVersion) return true;
  if (!parseSemver(lastNotifiedVersion)) return true;
  return compareSemver(latestVersion, lastNotifiedVersion) > 0;
}

export function shouldStartInstall(inFlight, targetVersion, currentVersion) {
  if (inFlight) return false;
  if (!parseSemver(targetVersion) || !parseSemver(currentVersion)) return false;
  return compareSemver(targetVersion, currentVersion) > 0;
}

/**
 * Diagnose updater configuration health without fabricating keys or touching network.
 * Reports exact missing release secrets and instructions when unconfigured.
 */
export function diagnoseUpdaterConfig({ pubkey = '', endpoints = [], createUpdaterArtifacts = false } = {}) {
  const issues = [];
  const trimmedKey = typeof pubkey === 'string' ? pubkey.trim() : '';
  const hasPubkey = trimmedKey.length >= 16 && /^[A-Za-z0-9+/=_\-\r\n]+$/.test(trimmedKey);
  if (!hasPubkey) issues.push('plugins.updater.pubkey is missing or malformed (expected minisign/Ed25519 public key).');

  const epList = Array.isArray(endpoints) ? endpoints : [];
  if (epList.length === 0) {
    issues.push('plugins.updater.endpoints is empty.');
  } else {
    for (const ep of epList) {
      if (!isValidHttpsUrl(ep)) {
        issues.push(`Update endpoint is not a valid HTTPS URL: ${String(ep)}`);
      }
    }
  }

  if (createUpdaterArtifacts !== true) {
    issues.push('bundle.createUpdaterArtifacts is false.');
  }

  const configured = issues.length === 0;
  return {
    configured,
    failClosed: true,
    status: configured ? 'configured' : 'unconfigured',
    issues,
    requiredSecrets: [
      'TAURI_SIGNING_PRIVATE_KEY',
      'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
    ],
    setupInstructions: [
      'Generate a keypair outside the repo: `npx @tauri-apps/cli signer generate -w ~/.tauri/buddyos.key`',
      'Store the private key contents and password in GitHub Actions secrets TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD.',
      'Embed the public key string in showcase/tauri/src-tauri/tauri.conf.json under plugins.updater.pubkey.',
      'Set plugins.updater.endpoints to your HTTPS latest.json release endpoint and bundle.createUpdaterArtifacts to true.',
    ],
  };
}
