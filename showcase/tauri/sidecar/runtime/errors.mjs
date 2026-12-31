// BuddyOS-native error classes (drop-in replacement for @kenkaiiii/gg-ai ProviderError).
// Zero external dependencies.

import { REDACTION_MARKER, isSensitiveKey, redactText, redactValue } from './redact.mjs';

const STRIPPED_ERROR_FIELDS = new Set([
  'headers',
  'requestHeaders',
  'responseHeaders',
  'authorization',
  'cookie',
  'set-cookie',
  'requestBody',
  'responseBody',
  'body',
  'request',
  'response',
  'config',
  'env',
]);

const DEFAULT_CAUSE_DEPTH = 6;

function safeSerializeCause(cause, options, depth, seen) {
  if (cause === undefined || cause === null) return cause;
  if (typeof cause === 'string') return redactText(cause, options);
  if (typeof cause !== 'object') return cause;
  if (seen.has(cause)) return '[CIRCULAR]';
  if (depth >= DEFAULT_CAUSE_DEPTH) return '[DEPTH_LIMIT]';

  seen.add(cause);
  try {
    if (cause instanceof GGAIError) {
      return serializeError(cause, options, depth + 1, seen);
    }
    if (cause instanceof Error) {
      const out = {
        name: cause.name,
        message: redactText(cause.message, options),
      };
      if (cause.code !== undefined) out.code = cause.code;
      if (cause.cause !== undefined) {
        out.cause = safeSerializeCause(cause.cause, options, depth + 1, seen);
      }
      return out;
    }
    if (Array.isArray(cause)) {
      return cause.map((item) => safeSerializeCause(item, options, depth + 1, seen));
    }

    const out = {};
    for (const [k, v] of Object.entries(cause)) {
      if (STRIPPED_ERROR_FIELDS.has(k)) continue;
      if (k === 'cause') {
        out.cause = safeSerializeCause(v, options, depth + 1, seen);
      } else if (v !== null && v !== undefined && isSensitiveKey(k)) {
        out[k] = REDACTION_MARKER;
      } else {
        out[k] = redactValue(v, { ...options, maxDepth: Math.max(1, DEFAULT_CAUSE_DEPTH - depth) });
      }
    }
    return out;
  } finally {
    seen.delete(cause);
  }
}

/**
 * Safely serialize an error into a plain JSON-safe object with secrets redacted
 * and sensitive fields (headers, request/response bodies, env, config) stripped.
 */
export function serializeError(error, options = {}, _depth = 0, _seen = new WeakSet()) {
  if (error === null || error === undefined) {
    return { name: 'Error', message: String(error) };
  }
  if (typeof error !== 'object') {
    return { name: 'Error', message: redactText(String(error), options) };
  }

  const out = {
    name: typeof error.name === 'string' && error.name ? error.name : 'Error',
    message: redactText(error.message ?? '', options),
  };

  if (error instanceof GGAIError) {
    out.source = error.source;
    if (error.requestId !== undefined) out.requestId = error.requestId;
    if (error.hint !== undefined) {
      out.hint = typeof error.hint === 'string' ? redactText(error.hint, options) : redactValue(error.hint, options);
    }
  }

  if (error instanceof ProviderError) {
    out.provider = error.provider;
    if (error.statusCode !== undefined) out.statusCode = error.statusCode;
    if (error.resetsAt !== undefined) out.resetsAt = error.resetsAt;
  }

  if (error.code !== undefined && !STRIPPED_ERROR_FIELDS.has('code')) {
    out.code = error.code;
  }

  if (error.cause !== undefined) {
    out.cause = safeSerializeCause(error.cause, options, _depth + 1, _seen);
  }

  return out;
}

export class GGAIError extends Error {
  source;
  requestId;
  hint;

  constructor(message, options) {
    super(message, { cause: options?.cause });
    this.name = 'GGAIError';
    this.source = options?.source ?? 'buddyos';
    this.requestId = options?.requestId;
    this.hint = options?.hint;
  }

  toJSON(options) {
    return serializeError(this, options);
  }
}

export class ProviderError extends GGAIError {
  provider;
  statusCode;
  /** Unix seconds when a usage/rate limit resets, when the provider reports it. */
  resetsAt;

  constructor(provider, message, options) {
    super(message, {
      source: options?.source ?? 'provider',
      requestId: options?.requestId,
      hint: options?.hint,
      cause: options?.cause,
    });
    this.name = 'ProviderError';
    this.provider = provider;
    this.statusCode = options?.statusCode;
    this.resetsAt = options?.resetsAt;
  }

  toJSON(options) {
    return serializeError(this, options);
  }
}
