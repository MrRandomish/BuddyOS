// BuddyOS-native secret redaction helpers (drop-in replacement for @kenkaiiii/gg-ai redaction exports).
// Zero external dependencies.

export const REDACTION_MARKER = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';
const CIRCULAR = '[CIRCULAR]';
const DEPTH_LIMIT = '[DEPTH_LIMIT]';

const DEFAULT_MAX_STRING_LENGTH = 1e6;
const DEFAULT_MAX_DEPTH = 16;
const DEFAULT_MAX_KEYS = 200;
const DEFAULT_MAX_ARRAY_LENGTH = 500;

const SENSITIVE_NAME =
  /(?:^|[_-])(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|key|auth(?:orization)?|bearer|cookie|credential|private[_-]?key|password|passwd|secret)(?:$|[_-])/i;

// Broader matcher for object property names / HTTP headers (supports camelCase without
// flagging unrelated identifiers like tokenCount, maxTokens, primaryKey, or keyframe).
const SENSITIVE_OBJECT_KEY =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|private[-_]?key|client[-_]?secret|password|passwd|secret|bearer|credential|credentials|token)$/i;

const ENV_SECRET_ASSIGNMENT =
  /\b((?:[A-Z0-9]+_)*(?:API_?KEY|ACCESS_TOKEN|REFRESH_TOKEN|TOKEN|KEY|AUTH|AUTHORIZATION|BEARER|CREDENTIALS?|PASSWORD|PASSWD|SECRET))\b(\s*[=:]\s*)(["']?)(?!\$|process\.env|os\.environ|import\.meta|env\.)(?=[^\s,"';}]*\d)([^\s,"';}=$][^\s,"';}]{7,})\3/g;

const COMPACT_SECRET_ASSIGNMENT =
  /\b((?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|auth|authorization|credentials?|password|passwd|secret)|(?:[a-z0-9]+[_-])+key)=(["']?)(?!\$)([^\s,"'&;}=][^\s,"'&;}]{7,})\2/gi;

const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@:"'`<>]*:[^\s/?#"'`<>]+@/gi;
const URL_USERINFO_TO_FIRST_AT = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/@]+@/gi;

function escaped(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizedSecrets(secrets) {
  if (!secrets) return [];
  return [...new Set([...secrets].filter((value) => typeof value === 'string' && value.length >= 8 && value !== REDACTION_MARKER))]
    .sort((a, b) => b.length - a.length);
}

/** Whether an object property name or header name holds sensitive credentials. */
export function isSensitiveKey(key) {
  if (typeof key !== 'string' || !key) return false;
  return SENSITIVE_OBJECT_KEY.test(key) || SENSITIVE_NAME.test(key);
}

/** Collect sensitive environment variable values (length >= 8), deduped and sorted longest-first. */
export function environmentSecrets(env) {
  const values = new Set();
  for (const [name, value] of Object.entries(env ?? {})) {
    if (!value || value.length < 8 || value === REDACTION_MARKER || !SENSITIVE_NAME.test(name)) continue;
    values.add(value);
  }
  return [...values].sort((a, b) => b.length - a.length);
}

/** Redact credentials from arbitrary text without mutating its source. */
export function redactText(text, options = {}) {
  let result = String(text);
  result = result.replace(
    /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    REDACTION_MARKER,
  );
  result = result.replace(URL_USERINFO, `$1${REDACTION_MARKER}@`);
  result = result.replace(URL_USERINFO_TO_FIRST_AT, `$1${REDACTION_MARKER}@`);
  result = result.replace(
    /\b(authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;]+/gi,
    `$1${REDACTION_MARKER}`,
  );
  result = result.replace(
    /\b(bearer|basic)\s+(?![A-Za-z][a-z]{0,14}\b)[A-Za-z0-9+/_.=-]{8,}/gi,
    `$1 ${REDACTION_MARKER}`,
  );
  result = result.replace(/\b(cookie|set-cookie)(\s*:\s*)[^\s=;:]+=[^\r\n]*/gi, `$1$2${REDACTION_MARKER}`);
  result = result.replace(
    /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
    REDACTION_MARKER,
  );
  result = result.replace(
    /\b(?:sk-(?:ant-|proj-)?|xox[baprs]-|gh[pousr]_|github_pat_|AIza)[A-Za-z0-9_-]{12,}\b/g,
    REDACTION_MARKER,
  );
  result = result.replace(
    ENV_SECRET_ASSIGNMENT,
    (_match, name, separator, quote) => `${name}${separator}${quote}${REDACTION_MARKER}${quote}`,
  );
  result = result.replace(
    COMPACT_SECRET_ASSIGNMENT,
    (_match, name, quote) => `${name}=${quote}${REDACTION_MARKER}${quote}`,
  );
  for (const secret of normalizedSecrets(options.secrets)) {
    result = result.replace(new RegExp(escaped(secret), 'g'), REDACTION_MARKER);
  }
  const maxStringLength = options.maxStringLength ?? DEFAULT_MAX_STRING_LENGTH;
  if (result.length > maxStringLength) {
    result = `${result.slice(0, maxStringLength)}${TRUNCATED}`;
  }
  return result;
}

function shouldRedactKeyValue(key, value) {
  if (value === null || value === undefined || value === REDACTION_MARKER) return false;
  return isSensitiveKey(key);
}

/**
 * Recursively redact sensitive keys and secret-shaped string values without mutating the input.
 * Safe against cyclic references via WeakSet and bounded by depth, key count, and array length.
 */
export function redactValue(value, options = {}, _depth = 0, _seen = new WeakSet()) {
  if (typeof value === 'string') {
    return redactText(value, options);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }

  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const maxArrayLength = options.maxArrayLength ?? DEFAULT_MAX_ARRAY_LENGTH;

  if (_seen.has(value)) {
    return CIRCULAR;
  }
  if (_depth >= maxDepth) {
    return DEPTH_LIMIT;
  }

  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof RegExp) {
    return new RegExp(value.source, value.flags);
  }
  if (value instanceof URL) {
    return redactText(value.href, options);
  }

  _seen.add(value);
  try {
    if (Array.isArray(value)) {
      const limit = Math.min(value.length, maxArrayLength);
      const out = new Array(limit);
      for (let i = 0; i < limit; i++) {
        out[i] = redactValue(value[i], options, _depth + 1, _seen);
      }
      if (value.length > maxArrayLength) {
        out.push(TRUNCATED);
      }
      return out;
    }

    if (typeof Headers !== 'undefined' && value instanceof Headers) {
      const out = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= maxKeys) {
          out.__truncated__ = TRUNCATED;
          break;
        }
        out[k] = shouldRedactKeyValue(k, v) ? REDACTION_MARKER : redactText(v, options);
        count += 1;
      }
      return out;
    }

    if (value instanceof Map) {
      const out = {};
      let count = 0;
      for (const [k, v] of value.entries()) {
        if (count >= maxKeys) {
          out.__truncated__ = TRUNCATED;
          break;
        }
        const keyStr = String(k);
        out[keyStr] = shouldRedactKeyValue(keyStr, v)
          ? REDACTION_MARKER
          : redactValue(v, options, _depth + 1, _seen);
        count += 1;
      }
      return out;
    }

    if (value instanceof Set) {
      const out = [];
      let count = 0;
      for (const item of value) {
        if (count >= maxArrayLength) {
          out.push(TRUNCATED);
          break;
        }
        out.push(redactValue(item, options, _depth + 1, _seen));
        count += 1;
      }
      return out;
    }

    if (value instanceof Error) {
      const out = {
        name: value.name,
        message: redactText(value.message, options),
      };
      if (value.stack) {
        out.stack = redactText(value.stack, options);
      }
      if (value.cause !== undefined) {
        out.cause = redactValue(value.cause, options, _depth + 1, _seen);
      }
      const keys = Object.keys(value);
      let count = 0;
      for (const k of keys) {
        if (count >= maxKeys) {
          out.__truncated__ = TRUNCATED;
          break;
        }
        const v = value[k];
        out[k] = shouldRedactKeyValue(k, v)
          ? REDACTION_MARKER
          : redactValue(v, options, _depth + 1, _seen);
        count += 1;
      }
      return out;
    }

    const out = {};
    const keys = Object.keys(value);
    const limit = Math.min(keys.length, maxKeys);
    for (let i = 0; i < limit; i++) {
      const k = keys[i];
      const v = value[k];
      out[k] = shouldRedactKeyValue(k, v)
        ? REDACTION_MARKER
        : redactValue(v, options, _depth + 1, _seen);
    }
    if (keys.length > maxKeys) {
      out.__truncated__ = TRUNCATED;
    }
    return out;
  } finally {
    _seen.delete(value);
  }
}

/** Alias for recursive non-mutating object redaction. */
export function redactObject(obj, options = {}) {
  return redactValue(obj, options);
}
