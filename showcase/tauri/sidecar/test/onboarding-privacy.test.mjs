// Regression tests for first-run privacy onboarding flow and updater diagnostics.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseUpdaterConfig } from '../updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');

// 1. Verify 'privacy' step is present in onboarding.js ALL array BEFORE 'ai' and 'chat'
const obJs = fs.readFileSync(path.join(repoRoot, 'showcase/onboarding/onboarding.js'), 'utf8');
const privacyIdx = obJs.indexOf("name: 'privacy'");
const aiIdx = obJs.indexOf("name: 'ai'");
const chatIdx = obJs.indexOf("name: 'chat'");
assert.ok(privacyIdx > 0, 'onboarding ALL array must include privacy step');
assert.ok(privacyIdx < aiIdx, 'privacy step must appear before ai step');
assert.ok(privacyIdx < chatIdx, 'privacy step must appear before chat step');
assert.ok(obJs.includes('isPrivacyAccepted()'), 'privacy step must gate continuation on explicit acceptance');
assert.ok(obJs.includes("type: 'privacy_consent'"), 'privacy step must emit privacy_consent IPC');

// 2. Verify updater diagnostic helper fails closed when unconfigured
const tauriCfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'showcase/tauri/src-tauri/tauri.conf.json'), 'utf8'));
const diag = diagnoseUpdaterConfig({
  pubkey: tauriCfg.plugins.updater.pubkey,
  endpoints: tauriCfg.plugins.updater.endpoints,
  createUpdaterArtifacts: tauriCfg.bundle.createUpdaterArtifacts,
});
assert.equal(diag.configured, false);
assert.equal(diag.failClosed, true);
assert.ok(diag.requiredSecrets.includes('TAURI_SIGNING_PRIVATE_KEY'));
assert.ok(diag.setupInstructions.length >= 3);

// 3. Verify configured updater passes cleanly (synthetic test key — never written to repo)
const diagOk = diagnoseUpdaterConfig({
  pubkey: 'synthetic-test-pubkey',
  endpoints: ['https://example.com/latest.json'],
  createUpdaterArtifacts: true,
});
assert.equal(diagOk.configured, true);
assert.equal(diagOk.issues.length, 0);

// 4. Verify insecure HTTP endpoint is rejected
const diagHttp = diagnoseUpdaterConfig({
  pubkey: 'synthetic-test-pubkey',
  endpoints: ['http://example.com/latest.json'],
  createUpdaterArtifacts: true,
});
assert.equal(diagHttp.configured, false);
assert.ok(diagHttp.issues.some((i) => /HTTPS/i.test(i)));

// 5. Verify per-window capabilities exist and default.json is removed
const capDir = path.join(repoRoot, 'showcase/tauri/src-tauri/capabilities');
assert.equal(fs.existsSync(path.join(capDir, 'default.json')), false);
for (const name of ['overlay.json', 'panel.json', 'onboarding.json']) {
  const cap = JSON.parse(fs.readFileSync(path.join(capDir, name), 'utf8'));
  assert.ok(Array.isArray(cap.windows) && cap.windows.length === 1);
}

console.log('ONBOARDING_PRIVACY_AND_CAPABILITIES_OK');
