// BuddyOS-native AuthStorage (zero external dependencies).
// Drop-in replacement for @kenkaiiii/gg-core's AuthStorage contract:
// - Stores credentials in a private JSON file (mode 0o600) using atomic temp-write + rename
// - Guards concurrent writers with an exclusive (`wx`) lockfile
// - Never logs or exposes secret tokens in errors
// - Supports API keys, OAuth tokens (with expiry check & refresh hook), and local endpoints
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { LOCAL_API_KEY_PLACEHOLDER, apiKeyStorageKeys, localAuthStorageKey, providerStorageKeys } from './core-compat.mjs';

const LEGACY_GG_AUTH = path.join(os.homedir(), '.gg', 'auth.json');
const BUDDYOS_AUTH = path.join(os.homedir(), '.buddyos', 'auth.json');
export const DEFAULT_AUTH_PATH = existsSync(LEGACY_GG_AUTH) ? LEGACY_GG_AUTH : BUDDYOS_AUTH;

function safeReadJson(file) {
  try {
    const raw = readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export class NativeAuthStorage {
  constructor(filePath = DEFAULT_AUTH_PATH) {
    this.path = path.resolve(filePath || DEFAULT_AUTH_PATH);
    this._cache = null;
    this._mtimeMs = -1;
    this._ino = -1;
  }

  _refreshCache() {
    try {
      const st = statSync(this.path);
      if (this._cache && st.mtimeMs === this._mtimeMs && st.ino === this._ino) {
        return this._cache;
      }
      this._cache = safeReadJson(this.path);
      this._mtimeMs = st.mtimeMs;
      this._ino = st.ino;
      return this._cache;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        this._cache = {};
        this._mtimeMs = -1;
        this._ino = -1;
        return this._cache;
      }
      return this._cache || {};
    }
  }

  _withLock(fn) {
    const dir = path.dirname(this.path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lockFile = `${this.path}.lock`;
    let acquired = false;
    const deadline = Date.now() + 2000;
    while (!acquired && Date.now() < deadline) {
      try {
        writeFileSync(lockFile, String(process.pid), { flag: 'wx', mode: 0o600 });
        acquired = true;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const st = statSync(lockFile);
          if (Date.now() - st.mtimeMs > 10_000) unlinkSync(lockFile);
        } catch {}
        // Brief busy wait without spawning timers
        const until = Date.now() + 10;
        while (Date.now() < until) {}
      }
    }
    if (!acquired) {
      throw new Error(`Could not acquire auth lockfile: ${lockFile}`);
    }
    try {
      return fn();
    } finally {
      try { unlinkSync(lockFile); } catch {}
    }
  }

  _saveAtomic(data) {
    const dir = path.dirname(this.path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, this.path);
    try {
      const st = statSync(this.path);
      this._cache = data;
      this._mtimeMs = st.mtimeMs;
      this._ino = st.ino;
    } catch {
      this._cache = data;
    }
  }

  async getCredentials(key) {
    const store = this._refreshCache();
    const entry = store[String(key || '')];
    if (!entry || typeof entry !== 'object') return null;
    return { ...entry };
  }

  getCredentialsSync(key) {
    const store = this._refreshCache();
    const entry = store[String(key || '')];
    return entry && typeof entry === 'object' ? { ...entry } : null;
  }

  async setCredentials(key, creds) {
    const k = String(key || '').trim();
    if (!k) throw new Error('Credential key is required.');
    this._withLock(() => {
      const data = { ...safeReadJson(this.path) };
      data[k] = {
        ...creds,
        updatedAt: Date.now(),
      };
      this._saveAtomic(data);
    });
  }

  async clearCredentials(key) {
    const k = String(key || '').trim();
    if (!k) return;
    this._withLock(() => {
      const data = { ...safeReadJson(this.path) };
      if (k in data) {
        delete data[k];
        this._saveAtomic(data);
      }
    });
  }

  async hasCredentials(key) {
    const c = await this.getCredentials(key);
    return Boolean(c && (c.accessToken || c.apiKey || c.refreshToken));
  }

  async hasApiKey(key) {
    const candidates = [...new Set([key, ...apiKeyStorageKeys(key)])];
    for (const k of candidates) {
      const c = await this.getCredentials(k);
      if (c && c.type !== 'oauth' && (c.accessToken || c.apiKey)) return true;
    }
    return false;
  }

  async hasProviderAuth(provider, keys = []) {
    const derived = [...new Set([...providerStorageKeys(provider), ...apiKeyStorageKeys(provider)])];
    const list = Array.isArray(keys) && keys.length ? keys : (derived.length ? derived : [provider]);
    for (const k of list) {
      if (await this.hasCredentials(k)) return true;
    }
    if (String(provider) === 'local') {
      return this.listKeys().some((k) => k.startsWith('local:'));
    }
    return false;
  }

  async resolveApiKey(key) {
    const candidates = [...new Set([key, ...apiKeyStorageKeys(key)])];
    for (const k of candidates) {
      const c = await this.getCredentials(k);
      if (c && c.type !== 'oauth' && (c.accessToken || c.apiKey)) {
        return { ...c, accessToken: c.accessToken || c.apiKey };
      }
    }
    return null;
  }

  async resolveCredentials(key, { storageKeys = null, refreshFn = null, skewMs = 60_000 } = {}) {
    const derived = [...new Set([...providerStorageKeys(key), ...apiKeyStorageKeys(key)])];
    const candidates = Array.isArray(storageKeys) && storageKeys.length
      ? storageKeys
      : [...new Set([key, ...derived])];

    for (const k of candidates) {
      const c = await this.getCredentials(k);
      if (!c) continue;
      const isExpired = typeof c.expiresAt === 'number' && Date.now() >= c.expiresAt - skewMs;
      if (isExpired && c.refreshToken && typeof refreshFn === 'function') {
        const refreshed = await refreshFn(c);
        if (refreshed && (refreshed.accessToken || refreshed.apiKey)) {
          const merged = { ...c, ...refreshed };
          await this.setCredentials(k, merged);
          return merged;
        }
        continue;
      }
      if (isExpired && !c.refreshToken) {
        continue;
      }
      return c;
    }
    return null;
  }

  async setLocalEndpoint(endpointId, baseUrlOrOpts, maybeApiKey) {
    const k = localAuthStorageKey(endpointId);
    const isObj = baseUrlOrOpts && typeof baseUrlOrOpts === 'object';
    const baseUrl = isObj ? baseUrlOrOpts.baseUrl : baseUrlOrOpts;
    const apiKey = isObj ? baseUrlOrOpts.apiKey : maybeApiKey;
    await this.setCredentials(k, {
      type: 'api_key',
      accessToken: apiKey && String(apiKey).trim() ? String(apiKey).trim() : LOCAL_API_KEY_PLACEHOLDER,
      baseUrl: String(baseUrl || '').trim(),
      local: true,
    });
  }

  async listProviders() {
    return this.listKeys();
  }

  async removeLocalEndpoint(endpointId) {
    await this.clearCredentials(localAuthStorageKey(endpointId));
  }

  listKeys() {
    return Object.keys(this._refreshCache());
  }

  legacySignIns() {
    return [];
  }

  takeLegacySignIn() {
    return null;
  }

  exists() {
    return existsSync(this.path);
  }
}
