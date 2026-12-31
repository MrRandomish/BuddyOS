// Tests for BuddyOS NativeAuthStorage (zero @kenkaiiii/gg-core dependency).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NativeAuthStorage } from '../runtime/auth-storage.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'buddyos-auth-test-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));

const file = path.join(tmp, 'auth.json');
const auth = new NativeAuthStorage(file);

// Empty initially
assert.equal(await auth.getCredentials('openai'), null);
assert.equal(await auth.hasCredentials('openai'), false);

// API key save/read/resolve/clear
await auth.setCredentials('openai', { type: 'api_key', accessToken: 'sk-test-synthetic-123' });
assert.equal(await auth.hasCredentials('openai'), true);
assert.equal(await auth.hasApiKey('openai'), true);
assert.equal((await auth.resolveApiKey('openai')).accessToken, 'sk-test-synthetic-123');
assert.equal((await auth.listProviders()).includes('openai'), true);

// storageKeys resolution + variant fallback (e.g. gemini -> gemini-api)
await auth.setCredentials('gemini-api', { type: 'api_key', accessToken: 'AIza-synth' });
assert.equal(await auth.hasApiKey('gemini'), true);
assert.equal((await auth.resolveCredentials('gemini', { storageKeys: ['gemini-api'] })).accessToken, 'AIza-synth');

// Expired token without refresh returns null
await auth.setCredentials('expired-oauth', { type: 'oauth', accessToken: 'old', expiresAt: Date.now() - 5000 });
assert.equal(await auth.resolveCredentials('expired-oauth'), null);

// Expired token WITH refresh hook rotates and persists
let refreshed = false;
await auth.setCredentials('refresh-oauth', {
  type: 'oauth',
  accessToken: 'stale',
  refreshToken: 'rt-1',
  expiresAt: Date.now() - 5000,
});
const fresh = await auth.resolveCredentials('refresh-oauth', {
  refreshFn: async (c) => {
    assert.equal(c.refreshToken, 'rt-1');
    refreshed = true;
    return { accessToken: 'new-token', expiresAt: Date.now() + 3600_000 };
  },
});
assert.equal(refreshed, true);
assert.equal(fresh.accessToken, 'new-token');
assert.equal((await auth.resolveCredentials('refresh-oauth')).accessToken, 'new-token');
assert.equal(await auth.resolveApiKey('refresh-oauth'), null, 'resolveApiKey must not return oauth entries');

// Local endpoint helper (both 2-arg object and 3-arg positional matching local.mjs)
await auth.setLocalEndpoint('ollama', 'http://127.0.0.1:11434/v1', 'tok-local');
assert.equal(await auth.hasCredentials('local:ollama'), true);
assert.equal((await auth.getCredentials('local:ollama')).baseUrl, 'http://127.0.0.1:11434/v1');
await auth.removeLocalEndpoint('ollama');
assert.equal(await auth.hasCredentials('local:ollama'), false);

// Clear credentials
await auth.clearCredentials('openai');
assert.equal(await auth.hasCredentials('openai'), false);

console.log('AUTH_STORAGE_TESTS_OK');
