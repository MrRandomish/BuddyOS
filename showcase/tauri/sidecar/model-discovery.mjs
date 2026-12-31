// BuddyOS Model Discovery (zero external dependencies).
// Discovers actually available models strictly from configured environment providers
// and optional strictly-validated loopback local endpoints (Ollama / LM Studio)
// without inventing availability, following redirects, SSRF-ing, or exposing credentials.
import { PROVENANCE } from './model-router.mjs';

function isLoopbackHostname(rawHost) {
  const h = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h === '::1') return true;
  if (/^127(?:\.\d{1,3}){3}$/.test(h)) {
    return h.split('.').every((oct) => Number(oct) >= 0 && Number(oct) <= 255);
  }
  const v4Mapped = h.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Mapped) return isLoopbackHostname(v4Mapped[1]);
  return false;
}

const PROVIDER_ENV_KEYS = Object.freeze([
  { provider: 'anthropic', envVar: 'ANTHROPIC_API_KEY', label: 'Anthropic' },
  { provider: 'openai', envVar: 'OPENAI_API_KEY', label: 'OpenAI' },
  { provider: 'gemini', envVar: 'GEMINI_API_KEY', label: 'Google Gemini' },
  { provider: 'google', envVar: 'GOOGLE_API_KEY', label: 'Google AI' },
  { provider: 'openrouter', envVar: 'OPENROUTER_API_KEY', label: 'OpenRouter' },
  { provider: 'groq', envVar: 'GROQ_API_KEY', label: 'Groq' },
  { provider: 'deepseek', envVar: 'DEEPSEEK_API_KEY', label: 'DeepSeek' },
]);

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_CATALOG_FIELDS = Object.freeze([
  'provider', 'id', 'available', 'local', 'source', 'providerReported',
  'contextWindow', 'maxOutputTokens', 'latencyMs', 'costPer1kTokens',
  'tools', 'vision', 'structuredOutput', 'audio', 'streaming', 'coding', 'reasoning',
]);

function sanitizeProbeUrl(rawUrl, { allowNonLoopback = false } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported_scheme' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'embedded_credentials_blocked' };
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (!loopback && !allowNonLoopback) {
    return { ok: false, reason: 'non_loopback_blocked' };
  }
  const safeOrigin = `${parsed.protocol}//${parsed.host}`;
  return { ok: true, origin: safeOrigin, url: `${safeOrigin}${parsed.pathname}`, loopback };
}

async function readBoundedJson(res) {
  const lenHeader = Number(res.headers?.get?.('content-length') ?? 0);
  if (Number.isFinite(lenHeader) && lenHeader > MAX_RESPONSE_BYTES) {
    throw new Error('response_too_large');
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error('response_too_large');
      }
      chunks.push(value);
    }
    const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    return JSON.parse(merged.toString('utf8'));
  }
  if (typeof res.text === 'function') {
    const txt = await res.text();
    if (Buffer.byteLength(txt, 'utf8') > MAX_RESPONSE_BYTES) {
      throw new Error('response_too_large');
    }
    return JSON.parse(txt);
  }
  return res.json();
}

function sanitizeCatalogModel(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (!entry.provider || !entry.id) return null;
  const clean = {};
  for (const key of ALLOWED_CATALOG_FIELDS) {
    if (entry[key] !== undefined) clean[key] = entry[key];
  }
  clean.provider = String(clean.provider).slice(0, 64);
  clean.id = String(clean.id).slice(0, 160);
  // Never trust `local: true` for known remote cloud providers
  const cloudProviders = new Set(['anthropic', 'openai', 'gemini', 'google', 'openrouter', 'groq', 'deepseek']);
  if (cloudProviders.has(clean.provider.toLowerCase())) {
    clean.local = false;
  }
  return clean;
}

/**
 * Inspect which remote providers have credentials present WITHOUT returning key values.
 */
export function discoverConfiguredProviders(env = process.env) {
  return PROVIDER_ENV_KEYS.map(({ provider, envVar, label }) => {
    const present = Boolean(env && typeof env[envVar] === 'string' && env[envVar].trim().length > 0);
    return {
      provider,
      label,
      envVar,
      configured: present,
      local: false,
    };
  });
}

/**
 * Probe local model servers (Ollama / LM Studio) using strict loopback validation,
 * disabled redirects, bounded response size, and a short timeout.
 * Never throws; returns honest unreachable/blocked status if offline or invalid.
 */
export async function discoverLocalModels({
  ollamaUrl = 'http://127.0.0.1:11434',
  lmStudioUrl = 'http://127.0.0.1:1234',
  allowNonLoopback = false,
  timeoutMs = 1500,
  fetchFn = globalThis.fetch,
} = {}) {
  const models = [];
  const probes = [];

  if (typeof fetchFn !== 'function') {
    return { models, probes: [{ server: 'local', reachable: false, reason: 'fetch unavailable' }] };
  }

  const runProbe = async (server, rawBase, suffix, parseFn) => {
    const validated = sanitizeProbeUrl(`${String(rawBase).replace(/\/+$/, '')}${suffix}`, { allowNonLoopback });
    if (!validated.ok) {
      probes.push({ server, reachable: false, reason: validated.reason });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(100, Math.min(10_000, timeoutMs)));
    try {
      const res = await fetchFn(validated.url, { signal: controller.signal, redirect: 'error' });
      if (!res || !res.ok) {
        probes.push({ server, url: validated.url, reachable: false, status: res?.status ?? 0 });
        return;
      }
      const data = await readBoundedJson(res);
      const parsed = parseFn(data, validated.loopback);
      probes.push({ server, url: validated.url, reachable: true, loopback: validated.loopback, count: parsed.length });
      models.push(...parsed);
    } catch (err) {
      const reason = err?.name === 'AbortError'
        ? 'timeout'
        : err?.message === 'response_too_large'
          ? 'response_too_large'
          : 'unreachable';
      probes.push({ server, url: validated.url, reachable: false, reason });
    } finally {
      clearTimeout(timer);
    }
  };

  await Promise.all([
    runProbe('ollama', ollamaUrl, '/api/tags', (data, isLoopback) =>
      Array.isArray(data?.models)
        ? data.models.map((m) => ({
            provider: 'ollama',
            id: String(m.name || m.model || '').slice(0, 160),
            local: isLoopback,
            available: true,
            source: PROVENANCE.PROVIDER,
            streaming: true,
            costPer1kTokens: isLoopback ? 0 : undefined,
          })).filter((m) => m.id)
        : [],
    ),
    runProbe('lmstudio', lmStudioUrl, '/v1/models', (data, isLoopback) =>
      Array.isArray(data?.data)
        ? data.data.map((m) => ({
            provider: 'lmstudio',
            id: String(m.id || '').slice(0, 160),
            local: isLoopback,
            available: true,
            source: PROVENANCE.PROVIDER,
            streaming: true,
            costPer1kTokens: isLoopback ? 0 : undefined,
          })).filter((m) => m.id)
        : [],
    ),
  ]);

  return { models, probes };
}

/**
 * Full honest model discovery snapshot: configured env providers (boolean only),
 * live-probed local models, and allowlist-sanitized catalog entries.
 * Never invents model availability or leaks API keys.
 */
export async function discoverModels({
  env = process.env,
  catalogModels = [],
  probeLocal = true,
  localOpts = {},
} = {}) {
  const configuredProviders = discoverConfiguredProviders(env);
  const local = probeLocal
    ? await discoverLocalModels(localOpts)
    : { models: [], probes: [{ server: 'local', reachable: false, reason: 'skipped' }] };

  const supplied = (Array.isArray(catalogModels) ? catalogModels : [])
    .map(sanitizeCatalogModel)
    .filter(Boolean);
  const models = [...local.models, ...supplied];

  return {
    discoveredAt: new Date().toISOString(),
    configuredProviders,
    localProbes: local.probes,
    models,
    counts: {
      configuredRemoteProviders: configuredProviders.filter((p) => p.configured).length,
      localModels: local.models.length,
      catalogModels: supplied.length,
      totalModels: models.length,
    },
  };
}
