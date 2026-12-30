// Tests for BuddyOS secure update checker & manifest verifier.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compareSemver, shouldNotifyUpdate, validateUpdateManifest, verifyArtifactSha256 } from '../updater.mjs';

const payload = Buffer.from('buddyos-test-binary');
const validSha = createHash('sha256').update(payload).digest('hex').toUpperCase();
const baseManifest = {
  version: '0.4.0',
  channel: 'stable',
  url: 'https://github.com/MrRandomish/BuddyOS/releases/download/v0.4.0/BuddyOS_0.4.0_x64-setup.exe',
  sha256: validSha,
  signature: 'sig_verified_placeholder_key_material',
};

assert.equal(compareSemver('0.4.0', '0.3.0'), 1);
assert.equal(compareSemver('0.3.0', '0.3.0'), 0);
assert.equal(compareSemver('0.2.0', '0.3.0'), -1);

// Valid upgrade
const ok = validateUpdateManifest(baseManifest, { currentVersion: '0.3.0' });
assert.equal(ok.ok, true);
assert.equal(ok.updateAvailable, true);

// Insecure HTTP rejected
assert.equal(validateUpdateManifest({ ...baseManifest, url: 'http://example.com/a.exe' }, { currentVersion: '0.3.0' }).error, 'insecure_or_missing_url');

// Missing signature rejected
assert.equal(validateUpdateManifest({ ...baseManifest, signature: '' }, { currentVersion: '0.3.0' }).error, 'missing_or_invalid_signature');

// Downgrade blocked
assert.equal(validateUpdateManifest({ ...baseManifest, version: '0.2.0' }, { currentVersion: '0.3.0' }).error, 'downgrade_blocked');

// Channel mismatch rejected
assert.equal(validateUpdateManifest({ ...baseManifest, channel: 'beta' }, { currentVersion: '0.3.0', channel: 'stable' }).error, 'channel_mismatch');

// Artifact SHA-256 verification (good + corrupt)
assert.equal(verifyArtifactSha256(payload, validSha).ok, true);
assert.equal(verifyArtifactSha256(Buffer.from('corrupted'), validSha).ok, false);

// Duplicate notification suppression
assert.equal(shouldNotifyUpdate('0.4.0', '0.3.0'), true);
assert.equal(shouldNotifyUpdate('0.4.0', '0.4.0'), false);

console.log('UPDATER_TESTS_OK');
