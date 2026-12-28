// Verifies Fish Audio referral link updated to exact owner URL and old code removed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const onboarding = fs.readFileSync(new URL('../../../onboarding/onboarding.js', import.meta.url), 'utf8');
assert.ok(!onboarding.includes('o3gtlu'), 'old Fish Audio referral code must be removed');
assert.ok(onboarding.includes("const FISH_URL = 'https://fish.audio/?aff=ZN6JU2U3R63WY';"), 'new exact Fish Audio referral URL must be present');
console.log('FISH_REFERRAL_TEST_OK');
