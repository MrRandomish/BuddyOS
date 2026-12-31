// BuddyOS Privacy Policy metadata, consent validation, and provider locality classifier (zero dependencies).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRIVACY_POLICY_VERSION = '1.0.0';
export const PRIVACY_POLICY_EFFECTIVE_DATE = '2026-12-28';
const PRIVACY_POLICY_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'PRIVACY_POLICY.md');

export const PRIVACY_SUMMARY = Object.freeze({
  version: PRIVACY_POLICY_VERSION,
  effectiveDate: PRIVACY_POLICY_EFFECTIVE_DATE,
  title: 'Your privacy in BuddyOS',
  points: Object.freeze([
    'No developer-operated AI relay: prompts and screenshots go directly to the AI provider you configure.',
    'No built-in analytics, tracking, or automatic crash reporting. Optional telemetry defaults to off.',
    'Local data is stored under %USERPROFILE%\\BuddyOS\\Data (plaintext JSON for settings, memory, sessions, and logs; screenshots are not written to disk).',
    'Managed API secrets on Windows are encrypted with Windows DPAPI (CurrentUser) in Data\\secrets.json.',
    'Update checks require both an HTTPS endpoint and a cryptographic public key (fail-closed).',
    'You can remove history, memory, providers, or MCP servers anytime, or run uninstall with --keep-data or --purge-data --yes.',
  ]),
});

// Known hosted/cloud provider identifiers (case-insensitive).
const CLOUD_PROVIDERS = new Set([
  'openai',
  'anthropic',
  'gemini',
  'google',
  'openrouter',
  'xai',
  'deepseek',
  'moonshot',
  'kimi-code',
  'glm',
  'glm-coding',
  'minimax',
  'xiaomi',
  'xiaomi-credits',
  'sakana',
  'huggingface',
  'opencode',
  'opencode-go',
  'groq',
  'mistral',
  'cohere',
  'together',
  'fireworks',
  'perplexity',
  'bedrock',
  'azure',
  'azure-openai',
  'vertex',
]);

// Built-in local server identifiers (only considered local when no non-loopback baseUrl overrides them).
const BUILT_IN_LOCAL_PROVIDERS = new Set(['ollama', 'lmstudio']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isValidTimestamp = (v) => typeof v === 'string' && v.trim().length > 0 && Number.isFinite(Date.parse(v));

/**
 * Computes a deterministic SHA-256 hex digest for policy text (CRLF normalized to LF).
 */
export function computePolicyHash(text) {
  if (typeof text !== 'string') {
    throw new TypeError('Policy text must be a string.');
  }
  const normalized = text.replace(/\r\n/g, '\n');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Returns true if `config` contains a valid, accepted privacy consent record matching `requiredVersion`.
 * Missing, null, malformed, or outdated configs return false (fail-closed).
 */
export function hasValidPrivacyConsent(config, requiredVersion = PRIVACY_POLICY_VERSION) {
  if (!isPlainObject(config)) return false;
  const record = config.privacyConsent;
  if (!isPlainObject(record)) return false;
  if (record.accepted !== true) return false;
  if (typeof record.version !== 'string' || !record.version.trim()) return false;
  if (typeof requiredVersion !== 'string' || !requiredVersion.trim()) return false;
  if (record.version.trim() !== requiredVersion.trim()) return false;
  if (!isValidTimestamp(record.acceptedAt)) return false;
  return true;
}

/**
 * Returns true when the user must review and acknowledge the privacy policy (first run or material version bump).
 */
export function needsPrivacyReconsent(config, requiredVersion = PRIVACY_POLICY_VERSION) {
  return !hasValidPrivacyConsent(config, requiredVersion);
}

/**
 * Non-mutating helper that returns a shallow clone of `config` with a recorded privacy consent entry.
 * Optional `telemetry` defaults strictly to `false` and is stored separately from policy acknowledgement.
 */
export function recordPrivacyConsent(
  config,
  {
    version = PRIVACY_POLICY_VERSION,
    policyHash = null,
    telemetry = false,
    acceptedAt = new Date().toISOString(),
  } = {},
) {
  if (typeof version !== 'string' || !version.trim()) {
    throw new TypeError('Privacy consent version must be a non-empty string.');
  }
  if (!isValidTimestamp(acceptedAt)) {
    throw new TypeError('Privacy consent acceptedAt must be a valid timestamp string.');
  }
  if (policyHash !== null && (typeof policyHash !== 'string' || !policyHash.trim())) {
    throw new TypeError('Privacy consent policyHash must be a non-empty string or null.');
  }

  const base = isPlainObject(config) ? config : {};
  const consentRecord = {
    accepted: true,
    version: version.trim(),
    acceptedAt: acceptedAt.trim(),
    policyHash: policyHash === null ? null : policyHash.trim().toLowerCase(),
    telemetry: telemetry === true,
  };

  return {
    ...base,
    privacyConsent: consentRecord,
  };
}

/**
 * Gate for any AI processing turn: blocked until the required privacy policy version is acknowledged.
 */
export function canRunAiProcessing(config, requiredVersion = PRIVACY_POLICY_VERSION) {
  return hasValidPrivacyConsent(config, requiredVersion);
}

/**
 * Returns true iff `hostname` is a real loopback host (`localhost`, `127.0.0.0/8`, or `::1`).
 * Never trusts substrings like `localhost.evil.com` or `127.0.0.1.nip.io`.
 */
function isLoopbackHostname(rawHostname) {
  if (typeof rawHostname !== 'string') return false;
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost') return true;

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = host.split('.').map(Number);
    return octets.length === 4 && octets[0] === 127 && octets.every((n) => n >= 0 && n <= 255);
  }
  if (ipVersion === 6) {
    // Handles ::1 and expanded forms like 0:0:0:0:0:0:0:1 or ::ffff:127.x.x.x
    if (host === '::1') return true;
    const parts = host.split(':');
    if (parts.length === 8 && parts.slice(0, 7).every((p) => /^0{1,4}$/.test(p)) && /^0{0,3}1$/.test(parts[7])) {
      return true;
    }
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(host);
    if (v4Mapped) return isLoopbackHostname(v4Mapped[1]);
    return false;
  }
  return false;
}

/**
 * Classifies where AI provider traffic is sent: `'local' | 'cloud' | 'custom'`.
 * Strictly inspects real loopback hostnames when `baseUrl` is provided; never infers
 * locality from model or provider display names containing "local".
 */
export function classifyProviderLocality(provider, baseUrl) {
  const id = typeof provider === 'string' ? provider.trim().toLowerCase() : '';
  const hasBaseUrl = typeof baseUrl === 'string' && baseUrl.trim().length > 0;

  if (hasBaseUrl) {
    let parsed;
    try {
      parsed = new URL(baseUrl.trim());
    } catch {
      return 'custom';
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'custom';
    }
    if (isLoopbackHostname(parsed.hostname)) {
      return 'local';
    }
    if (CLOUD_PROVIDERS.has(id)) {
      return 'cloud';
    }
    return 'custom';
  }

  if (CLOUD_PROVIDERS.has(id)) {
    return 'cloud';
  }
  if (BUILT_IN_LOCAL_PROVIDERS.has(id)) {
    return 'local';
  }
  return 'custom';
}

function buildConsentErrorMessage({ route, requiredVersion, acceptedVersion }) {
  if (acceptedVersion && acceptedVersion !== requiredVersion) {
    return `Privacy Policy version ${requiredVersion} must be acknowledged before running AI route "${route}" (accepted version ${acceptedVersion} is outdated).`;
  }
  return `Privacy Policy version ${requiredVersion} must be acknowledged before running AI route "${route}".`;
}

function sanitizeSafeUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // Strip userinfo, query params, and fragments to avoid exposing tokens/keys in URLs.
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function hasNonEmptySecret(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (isPlainObject(value)) return Object.values(value).some((v) => typeof v === 'string' && v.trim().length > 0);
  return false;
}

function hasCredentialField(entry) {
  if (!isPlainObject(entry)) return false;
  if (entry.hasCredential === true || entry.hasKey === true || entry.authenticated === true) return true;
  if (hasNonEmptySecret(entry.apiKey)) return true;
  if (hasNonEmptySecret(entry.key)) return true;
  if (hasNonEmptySecret(entry.token)) return true;
  if (hasNonEmptySecret(entry.accessToken)) return true;
  if (hasNonEmptySecret(entry.credential)) return true;
  if (hasNonEmptySecret(entry.secret)) return true;
  if (hasNonEmptySecret(entry.headers)) return true;
  return false;
}

function formatSummaryFallback() {
  return [
    `# ${PRIVACY_SUMMARY.title}`,
    '',
    `- Version: ${PRIVACY_SUMMARY.version}`,
    `- Effective date: ${PRIVACY_SUMMARY.effectiveDate}`,
    '',
    ...PRIVACY_SUMMARY.points.map((point) => `- ${point}`),
    '',
  ].join('\n');
}

/**
 * Error thrown when an AI route attempts to execute without valid privacy consent.
 * Deliberately excludes prompt content, user data, and credential values.
 */
export class PrivacyConsentError extends Error {
  constructor(
    message,
    {
      route = 'unknown',
      requiredVersion = PRIVACY_POLICY_VERSION,
      acceptedVersion = null,
      locality = null,
    } = {},
  ) {
    const safeRoute = typeof route === 'string' && route.trim() ? route.trim() : 'unknown';
    const safeRequired =
      typeof requiredVersion === 'string' && requiredVersion.trim()
        ? requiredVersion.trim()
        : PRIVACY_POLICY_VERSION;
    const safeAccepted =
      typeof acceptedVersion === 'string' && acceptedVersion.trim()
        ? acceptedVersion.trim()
        : null;
    const safeLocality =
      locality === 'local' || locality === 'cloud' || locality === 'custom' ? locality : null;

    super(
      typeof message === 'string' && message.trim()
        ? message.trim()
        : buildConsentErrorMessage({
            route: safeRoute,
            requiredVersion: safeRequired,
            acceptedVersion: safeAccepted,
          }),
    );
    this.name = 'PrivacyConsentError';
    this.code = 'PRIVACY_CONSENT_REQUIRED';
    this.route = safeRoute;
    this.requiredVersion = safeRequired;
    this.acceptedVersion = safeAccepted;
    if (safeLocality !== null) {
      this.locality = safeLocality;
    }
  }

  toJSON() {
    const out = {
      name: this.name,
      code: this.code,
      message: this.message,
      route: this.route,
      requiredVersion: this.requiredVersion,
      acceptedVersion: this.acceptedVersion,
    };
    if (this.locality) {
      out.locality = this.locality;
    }
    return out;
  }
}

/**
 * Strictly asserts that `config` contains valid privacy consent matching `requiredVersion`.
 * Fail-closed on missing, null, malformed, outdated, or corrupt config.
 * Throws `PrivacyConsentError` without leaking prompt content or secrets.
 */
export function assertPrivacyConsent(config, context = {}) {
  const ctx = isPlainObject(context) ? context : {};
  const route = typeof ctx.route === 'string' && ctx.route.trim() ? ctx.route.trim() : 'unknown';
  const requiredVersion = ctx.requiredVersion !== undefined ? ctx.requiredVersion : PRIVACY_POLICY_VERSION;
  const locality = ctx.locality === 'local' || ctx.locality === 'cloud' || ctx.locality === 'custom' ? ctx.locality : null;
  const record = isPlainObject(config) && isPlainObject(config.privacyConsent) ? config.privacyConsent : null;
  const acceptedVersion =
    record && typeof record.version === 'string' && record.version.trim()
      ? record.version.trim()
      : null;

  if (!hasValidPrivacyConsent(config, requiredVersion)) {
    throw new PrivacyConsentError(undefined, {
      route,
      requiredVersion:
        typeof requiredVersion === 'string' && requiredVersion.trim()
          ? requiredVersion.trim()
          : PRIVACY_POLICY_VERSION,
      acceptedVersion,
      locality,
    });
  }

  return {
    ok: true,
    version: record.version.trim(),
    acceptedAt: record.acceptedAt.trim(),
    telemetry: record.telemetry === true,
  };
}

/**
 * Returns a safe, redacted privacy status summary suitable for UI panels and diagnostics.
 * Never returns raw API keys, tokens, auth headers, or environment secret values.
 */
export function getPrivacyStatus(config, { providers = [], mcpServers = [] } = {}) {
  const record = isPlainObject(config) && isPlainObject(config.privacyConsent) ? config.privacyConsent : null;
  const consentValid = hasValidPrivacyConsent(config, PRIVACY_POLICY_VERSION);
  const acceptedVersion =
    record && typeof record.version === 'string' && record.version.trim()
      ? record.version.trim()
      : null;
  const acceptedAt = record && isValidTimestamp(record.acceptedAt) ? record.acceptedAt.trim() : null;
  const policyHash =
    record && typeof record.policyHash === 'string' && /^[0-9a-f]{64}$/i.test(record.policyHash.trim())
      ? record.policyHash.trim().toLowerCase()
      : null;

  const safeProviders = (Array.isArray(providers) ? providers : []).map((entry) => {
    const item = isPlainObject(entry) ? entry : {};
    const id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim()
      : (typeof item.provider === 'string' && item.provider.trim() ? item.provider.trim() : 'unknown');
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
    const rawBaseUrl = typeof item.baseUrl === 'string' ? item.baseUrl : (typeof item.url === 'string' ? item.url : '');
    return {
      id,
      name,
      locality: classifyProviderLocality(id, rawBaseUrl),
      baseUrl: sanitizeSafeUrl(rawBaseUrl),
      hasCredential: hasCredentialField(item),
    };
  });

  const safeMcpServers = (Array.isArray(mcpServers) ? mcpServers : []).map((entry) => {
    const item = isPlainObject(entry) ? entry : {};
    const name = typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : (typeof item.id === 'string' && item.id.trim() ? item.id.trim() : 'unknown');
    const rawUrl = typeof item.url === 'string' ? item.url : '';
    const transport = typeof item.transport === 'string' && item.transport.trim()
      ? item.transport.trim().toLowerCase()
      : (rawUrl ? 'http' : 'stdio');
    const locality = rawUrl
      ? (classifyProviderLocality('', rawUrl) === 'local' ? 'local' : 'remote')
      : 'local';
    return {
      name,
      transport,
      locality,
      hasSecretEnv: item.hasSecretEnv === true || hasNonEmptySecret(item.env),
      hasSecretHeaders: item.hasSecretHeaders === true || hasNonEmptySecret(item.headers),
    };
  });

  return {
    policyVersion: PRIVACY_POLICY_VERSION,
    effectiveDate: PRIVACY_POLICY_EFFECTIVE_DATE,
    consentValid,
    needsReconsent: !consentValid,
    acceptedVersion,
    acceptedAt,
    policyHash,
    telemetry: record?.telemetry === true ? 'on' : 'off',
    providers: safeProviders,
    mcpServers: safeMcpServers,
  };
}

/**
 * Loads PRIVACY_POLICY.md offline from the repository root when available.
 * Falls back gracefully to a plain-text rendering of PRIVACY_SUMMARY without throwing.
 */
export function loadPrivacyPolicyText(policyPath = PRIVACY_POLICY_PATH) {
  try {
    if (typeof policyPath === 'string' && policyPath.trim()) {
      const text = readFileSync(policyPath, 'utf8');
      if (typeof text === 'string' && text.trim().length > 0) {
        return text;
      }
    }
  } catch {
    // Fall back to embedded summary when the markdown file is unavailable offline.
  }
  return formatSummaryFallback();
}
