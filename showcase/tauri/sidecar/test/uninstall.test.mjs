// Tests for BuddyOS safe uninstall planner (path safety, keep-data, purge confirmation, idempotency).
import assert from 'node:assert/strict';
import path from 'node:path';
import { planUninstall } from '../uninstall.mjs';

const home = path.resolve('C:/Users/TestUser');
const installDir = path.join(home, 'AppData', 'Local', 'BuddyOS');
const dataDir = path.join(home, 'BuddyOS', 'Data');
const unsafeDir = path.join(home, 'Documents', 'ImportantFiles');

// 1. keep-data preserves user data
const keep = planUninstall({ mode: 'keep-data', homeDir: home, installDir, dataDir, shortcuts: ['BuddyOS.lnk', 'Chrome.lnk'], registryKeys: ['HKCU\\Software\\com.buddyos.desktop', 'HKCU\\Software\\Other'] });
assert.equal(keep.blocked, false);
assert.deepEqual(keep.removePaths, [installDir]);
assert.deepEqual(keep.preservedPaths, [dataDir]);
assert.deepEqual(keep.shortcuts, ['BuddyOS.lnk']);
assert.deepEqual(keep.registryKeys, ['HKCU\\Software\\com.buddyos.desktop']);

// 2. purge-data without confirmation is blocked
const blocked = planUninstall({ mode: 'purge-data', confirmed: false, homeDir: home, installDir, dataDir });
assert.equal(blocked.blocked, true);

// 3. purge-data with confirmation removes app + data
const purge = planUninstall({ mode: 'purge-data', confirmed: true, homeDir: home, installDir, dataDir });
assert.equal(purge.blocked, false);
assert.deepEqual(purge.removePaths, [installDir, dataDir]);
assert.deepEqual(purge.preservedPaths, []);

// 4. Non-BuddyOS path rejected strictly
const safe = planUninstall({ mode: 'purge-data', confirmed: true, homeDir: home, installDir: unsafeDir, dataDir });
assert.equal(safe.rejected.length, 1);
assert.ok(!safe.removePaths.includes(unsafeDir));

console.log('UNINSTALL_TESTS_OK');
