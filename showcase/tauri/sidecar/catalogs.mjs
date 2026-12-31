// OpenRouter's and OpenCode's model lists. gg-core ships only a few rows for each, so the Model menu showed just
// those; this reads the live lists and caches them so they survive restarts and offline starts.
import path from 'node:path';
import {
  OPENCODE_CATALOG_URLS, OPENROUTER_DEFAULT_BASE_URL, getProviderCatalog, parseOpenCodeCatalog, parseOpenRouterCatalog, setProviderCatalog,
} from './runtime/core-compat.mjs';
import { readJson, writeJson } from './store.mjs';
import { isPrivateAddress } from './safety.mjs';

export const CATALOG_PROVIDERS = ['openrouter', 'opencode', 'opencode-go'];
export const REFRESH_MS = 6 * 3600_000;
export const RETRY_MS = 10 * 60_000;
export const MAX_CATALOG_BYTES = 4 * 1024 * 1024;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const PRIVATE_NAME_RE = /(^|\.)(local|internal|localhost)$/i;

/** Validates a catalog base URL: allows http/https for loopback, requires https for
 *  public hosts, and rejects embedded credentials, file://, and private/metadata hosts. */
export function validateCatalogBaseUrl(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl)); } catch { return null; }
  if (u.username || u.password) return null;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const rawHost = u.hostname.toLowerCase();
  const host = rawHost.replace(/^\[|\]$/g, '');
  const isLoopback = LOOPBACK_HOSTS.has(rawHost) || LOOPBACK_HOSTS.has(host) || /^127\.\d+\.\d+\.\d+$/.test(host);
  if (isLoopback) return u.toString().replace(/\/+$/, '');
  if (u.protocol !== 'https:') return null;
  if (PRIVATE_NAME_RE.test(host)) return null;
  if ((/^[\d.]+$/.test(host) || host.includes(':')) && isPrivateAddress(host)) return null;
  return u.toString().replace(/\/+$/, '');
}

async function readJsonBounded(res, maxBytes = MAX_CATALOG_BYTES) {
  const cl = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.byteLength;
        if (total > maxBytes) { await reader.cancel().catch(() => {}); return null; }
        chunks.push(buf);
      }
    } finally {
      reader.releaseLock?.();
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  if (typeof res.text === 'function') {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return null;
    return JSON.parse(text);
  }
  const obj = await res.json();
  if (Buffer.byteLength(JSON.stringify(obj ?? null), 'utf8') > maxBytes) return null;
  return obj;
}

const OPENROUTER_FIELDS = ['id', 'name', 'context_length', 'supported_parameters', 'architecture', 'reasoning', 'top_provider', 'pricing'];
const parse = (p, body) => (p === 'openrouter' ? parseOpenRouterCatalog(body) : parseOpenCodeCatalog(p, body)).models;

/** → { load, refresh(provider), refreshStale(connected) }; the last two resolve true when the menu's list changed. */
export function createCatalogs({ auth, dir, fetch: doFetch = (...a) => fetch(...a), now = Date.now, timeoutMs = 15_000 }) {
  const nextRead = new Map(), inFlight = new Map();
  const file = (p) => path.join(dir, `${p}-models.json`);

  // Where the list comes from: OpenRouter's is the key's own endpoint (a custom base URL lists its own models).
  async function source(p) {
    if (p !== 'openrouter') return { url: OPENCODE_CATALOG_URLS[p], headers: {} };
    const creds = await auth.getCredentials('openrouter').catch(() => null);
    const rawBase = (creds?.baseUrl ?? OPENROUTER_DEFAULT_BASE_URL).replace(/\/+$/, '');
    const base = validateCatalogBaseUrl(rawBase);
    if (!base) return null;
    return { url: `${base}/models`, headers: creds?.accessToken ? { Authorization: `Bearer ${creds.accessToken}` } : {} };
  }

  function install(p, body) {
    const models = parse(p, body);
    // An empty answer never wipes a working list.
    if (!models.length) return false;
    const before = JSON.stringify(getProviderCatalog(p) ?? null);
    return JSON.stringify(setProviderCatalog(p, models)) !== before;
  }

  async function load() {
    for (const p of CATALOG_PROVIDERS) {
      const cached = readJson(file(p));
      const src = await source(p);
      if (!cached?.body || !src || cached.url !== src.url) continue;
      install(p, cached.body);
      nextRead.set(p, (Number(cached.syncedAt) || 0) + REFRESH_MS);
    }
  }

  async function read(p) {
    nextRead.set(p, now() + RETRY_MS);
    try {
      const src = await source(p);
      if (!src) return false;
      const { url, headers } = src;
      const res = await doFetch(url, {
        headers: { Accept: 'application/json', ...headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status >= 300 && res.status < 400) return false;
      if (!res.ok) return false;
      let body = await readJsonBounded(res, MAX_CATALOG_BYTES);
      if (body == null) return false;
      if (!parse(p, body).length) return false;
      // OpenRouter's answer is ~1 MB: keep only the rows that can call tools, and only the fields gg-core reads.
      if (p === 'openrouter') {
        const keep = new Set(parse(p, body).map((m) => m.id));
        body = { data: body.data.filter((r) => keep.has(r?.id?.trim?.())).map((r) => Object.fromEntries(OPENROUTER_FIELDS.filter((k) => k in r).map((k) => [k, r[k]]))) };
      }
      await writeJson(file(p), { url, syncedAt: now(), body });
      nextRead.set(p, now() + REFRESH_MS);
      return install(p, body);
    } catch {
      return false;
    }
  }

  const refresh = (p) => {
    let running = inFlight.get(p);
    if (!running) { running = read(p).finally(() => inFlight.delete(p)); inFlight.set(p, running); }
    return running;
  };

  const refreshStale = async (connected) => (await Promise.all(CATALOG_PROVIDERS
    .filter((p) => connected.includes(p) && (inFlight.has(p) || now() >= (nextRead.get(p) ?? 0)))
    .map(refresh))).some(Boolean);

  return { load, refresh, refreshStale };
}
