// BuddyOS-native provider adapters, SSE parser, error normalization, locality guard, and fallback helper.
// Zero @kenkaiiii/* or external dependencies; uses native fetch() and Node built-ins only.

import { classifyProviderLocality } from '../privacy.mjs';
import { ProviderError } from './errors.mjs';
import { redactText } from './redact.mjs';

export const DEFAULT_BASE_URLS = Object.freeze({
  ollama: 'http://127.0.0.1:11434/v1',
  lmstudio: 'http://127.0.0.1:1234/v1',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  xai: 'https://api.x.ai/v1',
  deepseek: 'https://api.deepseek.com/v1',
  minimax: 'https://api.minimax.io/v1',
  moonshot: 'https://api.moonshot.ai/v1',
  glm: 'https://api.z.ai/api/paas/v4',
  huggingface: 'https://router.huggingface.co/v1',
  sakana: 'https://api.sakana.ai/v1',
  opencode: 'https://opencode.ai/inference/v1',
  'opencode-go': 'https://opencode.ai/inference/go/v1',
});

export const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
export const DEFAULT_TIMEOUT_MS = 60_000;

export const PROVIDER_ERROR_CODES = Object.freeze({
  AUTH_ERROR: 'AUTH_ERROR',
  RATE_LIMIT: 'RATE_LIMIT',
  TIMEOUT: 'TIMEOUT',
  SERVER_ERROR: 'SERVER_ERROR',
  CLIENT_ERROR: 'CLIENT_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
  ABORTED: 'ABORTED',
  STREAM_DISCONNECTED: 'STREAM_DISCONNECTED',
  MALFORMED_RESPONSE: 'MALFORMED_RESPONSE',
  LOCAL_ONLY_VIOLATION: 'LOCAL_ONLY_VIOLATION',
  REDIRECT_BLOCKED: 'REDIRECT_BLOCKED',
});

const RETRYABLE_ERROR_CODES = new Set([
  PROVIDER_ERROR_CODES.RATE_LIMIT,
  PROVIDER_ERROR_CODES.TIMEOUT,
  PROVIDER_ERROR_CODES.SERVER_ERROR,
  PROVIDER_ERROR_CODES.NETWORK_ERROR,
  PROVIDER_ERROR_CODES.STREAM_DISCONNECTED,
]);

function normalizeProviderId(provider) {
  return typeof provider === 'string' && provider.trim() ? provider.trim().toLowerCase() : 'custom';
}

function stripTrailingSlash(url) {
  return String(url).replace(/\/+$/, '');
}

function collectSecrets(config) {
  const secrets = [];
  if (typeof config?.apiKey === 'string' && config.apiKey.trim()) {
    secrets.push(config.apiKey.trim());
  }
  if (config?.headers && typeof config.headers === 'object') {
    for (const [k, v] of Object.entries(config.headers)) {
      if (typeof v === 'string' && v.trim() && /auth|key|token|secret|cookie/i.test(k)) {
        secrets.push(v.trim());
      }
    }
  }
  return secrets;
}

function safeMessage(message, secrets = []) {
  return redactText(String(message ?? 'Provider request failed'), { secrets });
}

function parseRetryAfter(headerValue, nowMs = Date.now()) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) {
    return { retryAfterMs: undefined, resetsAt: undefined };
  }
  const trimmed = headerValue.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      const retryAfterMs = Math.round(seconds * 1000);
      const resetsAt = Math.ceil((nowMs + retryAfterMs) / 1000);
      return { retryAfterMs, resetsAt };
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const retryAfterMs = Math.max(0, parsedDate - nowMs);
    const resetsAt = Math.ceil(parsedDate / 1000);
    return { retryAfterMs, resetsAt };
  }
  return { retryAfterMs: undefined, resetsAt: undefined };
}

function getHeader(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') {
    return headers.get(name) ?? undefined;
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

function createNormalizedError(provider, message, options = {}) {
  const secrets = options.secrets ?? [];
  const err = new ProviderError(provider, safeMessage(message, secrets), {
    source: 'provider',
    statusCode: options.statusCode,
    resetsAt: options.resetsAt,
    requestId: options.requestId,
    hint: options.hint !== undefined ? safeMessage(options.hint, secrets) : undefined,
    cause: options.cause,
  });
  err.code = options.code ?? PROVIDER_ERROR_CODES.CLIENT_ERROR;
  err.retryable = Boolean(options.retryable);
  if (options.retryAfterMs !== undefined) {
    err.retryAfterMs = options.retryAfterMs;
  }
  if (options.locality !== undefined) {
    err.locality = options.locality;
  }
  return err;
}

/**
 * Normalize an HTTP response status + body (or thrown error) into a ProviderError
 * with `code`, `retryable`, optional `retryAfterMs`/`resetsAt`, and redacted text.
 */
export function normalizeProviderError(provider, input, context = {}) {
  const providerId = normalizeProviderId(provider);
  const secrets = context.secrets ?? [];

  if (input instanceof ProviderError && input.code) {
    return input;
  }

  // HTTP response mapping
  if (typeof context.statusCode === 'number' || typeof input?.status === 'number') {
    const statusCode = context.statusCode ?? input.status;
    const headers = context.headers ?? input?.headers;
    const requestId =
      context.requestId ??
      getHeader(headers, 'x-request-id') ??
      getHeader(headers, 'anthropic-request-id') ??
      getHeader(headers, 'x-goog-request-id');
    const retryAfterHeader = getHeader(headers, 'retry-after');
    const bodyText =
      typeof input === 'string'
        ? input
        : typeof context.bodyText === 'string'
          ? context.bodyText
          : typeof input?.message === 'string'
            ? input.message
            : '';
    const detail = extractErrorMessage(bodyText);

    if (statusCode === 401 || statusCode === 403) {
      return createNormalizedError(
        providerId,
        detail || `Authentication failed (${statusCode}) for provider "${providerId}".`,
        {
          code: PROVIDER_ERROR_CODES.AUTH_ERROR,
          statusCode,
          requestId,
          retryable: false,
          hint: `Check the API key or permissions configured for "${providerId}".`,
          secrets,
        },
      );
    }

    if (statusCode === 429) {
      const { retryAfterMs, resetsAt } = parseRetryAfter(retryAfterHeader, context.nowMs);
      const hint =
        retryAfterMs !== undefined
          ? `Rate limited by "${providerId}". Retry after ${Math.ceil(retryAfterMs / 1000)}s.`
          : `Rate limited by "${providerId}". Retry after a short delay.`;
      return createNormalizedError(
        providerId,
        detail || `Rate limit exceeded (429) for provider "${providerId}".`,
        {
          code: PROVIDER_ERROR_CODES.RATE_LIMIT,
          statusCode,
          requestId,
          resetsAt,
          retryAfterMs,
          retryable: true,
          hint,
          secrets,
        },
      );
    }

    if (statusCode === 408 || statusCode === 504) {
      return createNormalizedError(
        providerId,
        detail || `Request timed out (${statusCode}) for provider "${providerId}".`,
        {
          code: PROVIDER_ERROR_CODES.TIMEOUT,
          statusCode,
          requestId,
          retryable: true,
          hint: `The provider "${providerId}" took too long to respond.`,
          secrets,
        },
      );
    }

    if (statusCode >= 500 && statusCode <= 599) {
      return createNormalizedError(
        providerId,
        detail || `Provider "${providerId}" returned server error (${statusCode}).`,
        {
          code: PROVIDER_ERROR_CODES.SERVER_ERROR,
          statusCode,
          requestId,
          retryable: true,
          hint: `Temporary server error from "${providerId}".`,
          secrets,
        },
      );
    }

    return createNormalizedError(
      providerId,
      detail || `Provider "${providerId}" rejected the request (${statusCode}).`,
      {
        code: PROVIDER_ERROR_CODES.CLIENT_ERROR,
        statusCode,
        requestId,
        retryable: false,
        secrets,
      },
    );
  }

  // Thrown Error mapping
  const rawMessage = input instanceof Error ? input.message : String(input ?? 'Unknown error');
  const errName = input instanceof Error ? input.name : '';
  const errCode = input?.code ?? input?.cause?.code;

  if (errName === 'AbortError' || errCode === 'ABORT_ERR') {
    const isTimeout = context.timedOut === true || /timed?\s*out|timeout/i.test(rawMessage);
    if (isTimeout) {
      return createNormalizedError(
        providerId,
        rawMessage || `Request to "${providerId}" timed out.`,
        {
          code: PROVIDER_ERROR_CODES.TIMEOUT,
          statusCode: 408,
          retryable: true,
          cause: input,
          secrets,
        },
      );
    }
    return createNormalizedError(
      providerId,
      rawMessage || `Request to "${providerId}" was aborted.`,
      {
        code: PROVIDER_ERROR_CODES.ABORTED,
        retryable: false,
        cause: input,
        secrets,
      },
    );
  }

  if (errName === 'TimeoutError' || errCode === 'ETIMEDOUT' || /timed?\s*out|timeout/i.test(rawMessage)) {
    return createNormalizedError(
      providerId,
      rawMessage || `Request to "${providerId}" timed out.`,
      {
        code: PROVIDER_ERROR_CODES.TIMEOUT,
        statusCode: 408,
        retryable: true,
        cause: input,
        secrets,
      },
    );
  }

  return createNormalizedError(
    providerId,
    rawMessage || `Network failure contacting "${providerId}".`,
    {
      code: PROVIDER_ERROR_CODES.NETWORK_ERROR,
      retryable: true,
      hint: `Check network connectivity and base URL for "${providerId}".`,
      cause: input,
      secrets,
    },
  );
}

function extractErrorMessage(bodyText) {
  if (typeof bodyText !== 'string' || !bodyText.trim()) return '';
  const trimmed = bodyText.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed?.error?.message === 'string') return parsed.error.message;
    if (typeof parsed?.error === 'string') return parsed.error;
    if (typeof parsed?.message === 'string') return parsed.message;
    if (Array.isArray(parsed?.errors) && typeof parsed.errors[0]?.message === 'string') {
      return parsed.errors[0].message;
    }
  } catch {
    // Plain-text error body; return bounded snippet.
  }
  return trimmed.slice(0, 500);
}

/**
 * Resolve the effective base URL for a provider config.
 */
export function resolveBaseUrl(providerConfig = {}) {
  const providerId = normalizeProviderId(providerConfig.provider ?? providerConfig.id);
  const explicit =
    typeof providerConfig.baseUrl === 'string' && providerConfig.baseUrl.trim()
      ? providerConfig.baseUrl.trim()
      : '';
  if (explicit) return stripTrailingSlash(explicit);
  return DEFAULT_BASE_URLS[providerId] ?? '';
}

/**
 * Enforce the `localOnly` privacy guard using `classifyProviderLocality` from `../privacy.mjs`.
 * Throws a structured `ProviderError` (`code: 'LOCAL_ONLY_VIOLATION'`) if `localOnly` is true
 * and the provider/baseUrl is not strictly loopback/local.
 */
export function assertLocalOnlyAllowed(providerConfig = {}, localOnly = false) {
  const providerId = normalizeProviderId(providerConfig.provider ?? providerConfig.id);
  const baseUrl = resolveBaseUrl(providerConfig);
  const locality = classifyProviderLocality(providerId, baseUrl);
  if (localOnly === true && locality !== 'local') {
    throw createNormalizedError(
      providerId,
      `Blocked outbound request to ${locality} provider "${providerId}" because localOnly mode is enabled.`,
      {
        code: PROVIDER_ERROR_CODES.LOCAL_ONLY_VIOLATION,
        retryable: false,
        locality,
        hint: 'Switch to a local loopback provider (e.g. Ollama or LM Studio on 127.0.0.1/localhost) or disable localOnly.',
        secrets: collectSecrets(providerConfig),
      },
    );
  }
  return locality;
}

/**
 * Parse an SSE byte/string stream safely.
 * Handles partial chunks, CRLF/LF/CR endings, `[DONE]`, malformed JSON, comments, and AbortSignal.
 *
 * Yields objects of shape:
 * - `{ event: string, data: string, id?: string, retry?: number, json?: any, malformedJson?: boolean }`
 *
 * When `[DONE]` is received on a `data:` line, parsing terminates immediately.
 * If `strict: true`, malformed JSON throws a `ProviderError` (`code: 'MALFORMED_RESPONSE'`).
 */
export async function* parseSseStream(stream, options = {}) {
  const {
    signal,
    provider = 'unknown',
    strict = false,
    parseJson = true,
    onMalformed,
    onDone,
  } = options;

  const providerId = normalizeProviderId(provider);

  const throwIfAborted = () => {
    if (signal?.aborted) {
      throw normalizeProviderError(providerId, signal.reason ?? Object.assign(new Error('Stream aborted'), { name: 'AbortError' }));
    }
  };

  throwIfAborted();

  let reader;
  let iterator;
  const isWebStream = stream && typeof stream.getReader === 'function';
  if (isWebStream) {
    reader = stream.getReader();
  } else if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
    iterator = stream[Symbol.asyncIterator]();
  } else {
    throw createNormalizedError(providerId, 'SSE source is not a readable stream or async iterable.', {
      code: PROVIDER_ERROR_CODES.MALFORMED_RESPONSE,
      retryable: false,
    });
  }

  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = 'message';
  let eventId;
  let eventRetry;
  let dataLines = [];
  let sawDone = false;

  const buildEvent = () => {
    if (dataLines.length === 0) {
      eventName = 'message';
      eventId = undefined;
      eventRetry = undefined;
      return null;
    }
    const rawData = dataLines.join('\n');
    const name = eventName || 'message';
    const id = eventId;
    const retry = eventRetry;

    eventName = 'message';
    eventId = undefined;
    eventRetry = undefined;
    dataLines = [];

    if (rawData.trim() === '[DONE]') {
      sawDone = true;
      onDone?.();
      return { done: true, event: name, data: rawData };
    }

    const out = { event: name, data: rawData };
    if (id !== undefined) out.id = id;
    if (retry !== undefined) out.retry = retry;

    if (parseJson) {
      try {
        out.json = JSON.parse(rawData);
      } catch (err) {
        out.malformedJson = true;
        onMalformed?.({ event: name, data: rawData, error: err });
        if (strict) {
          throw createNormalizedError(
            providerId,
            `Malformed JSON in SSE event "${name}".`,
            {
              code: PROVIDER_ERROR_CODES.MALFORMED_RESPONSE,
              retryable: false,
              cause: err,
            },
          );
        }
      }
    }

    return out;
  };

  const processLine = (line) => {
    if (line === '') {
      return buildEvent();
    }
    if (line.startsWith(':')) {
      return null; // SSE comment / keep-alive
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'event') {
      eventName = value || 'message';
    } else if (field === 'id') {
      eventId = value;
    } else if (field === 'retry') {
      const n = Number(value);
      if (Number.isInteger(n) && n >= 0) eventRetry = n;
    }
    return null;
  };

  const onAbort = () => {
    if (reader) {
      reader.cancel(signal.reason).catch(() => {});
    }
  };
  signal?.addEventListener?.('abort', onAbort, { once: true });

  try {
    while (!sawDone) {
      throwIfAborted();
      let chunkResult;
      try {
        chunkResult = reader ? await reader.read() : await iterator.next();
      } catch (err) {
        if (signal?.aborted) {
          throw normalizeProviderError(providerId, signal.reason ?? err);
        }
        throw createNormalizedError(
          providerId,
          `Stream disconnected from "${providerId}": ${err?.message ?? err}`,
          {
            code: PROVIDER_ERROR_CODES.STREAM_DISCONNECTED,
            retryable: true,
            cause: err,
          },
        );
      }

      throwIfAborted();

      if (chunkResult.done) {
        // Flush decoder and any buffered trailing line/event.
        buffer += decoder.decode();
        if (buffer.length > 0) {
          const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
          for (const line of normalized.split('\n')) {
            const ev = processLine(line);
            if (ev?.done) return;
            if (ev) yield ev;
          }
          buffer = '';
        }
        const trailing = buildEvent();
        if (trailing?.done) return;
        if (trailing) yield trailing;
        return;
      }

      const raw = chunkResult.value;
      const text =
        typeof raw === 'string'
          ? raw
          : decoder.decode(raw, { stream: true });
      buffer += text;

      // Normalize \r\n and standalone \r without splitting a trailing \r before a future \n.
      let idx;
      while ((idx = findLineBreak(buffer)) !== -1) {
        const line = buffer.slice(0, idx.start);
        buffer = buffer.slice(idx.end);
        const ev = processLine(line);
        if (ev?.done) return;
        if (ev) yield ev;
      }
    }
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
    if (reader) {
      try {
        reader.releaseLock();
      } catch {
        // ignore if already released/cancelled
      }
    } else if (iterator && typeof iterator.return === 'function') {
      try {
        await iterator.return();
      } catch {
        // ignore
      }
    }
  }
}

function findLineBreak(buf) {
  for (let i = 0; i < buf.length; i++) {
    const ch = buf.charCodeAt(i);
    if (ch === 10) {
      // \n
      return { start: i, end: i + 1 };
    }
    if (ch === 13) {
      // \r: wait if it's the very last char in the chunk (could be \r\n split across chunks)
      if (i + 1 >= buf.length) return -1;
      if (buf.charCodeAt(i + 1) === 10) {
        return { start: i, end: i + 2 };
      }
      return { start: i, end: i + 1 };
    }
  }
  return -1;
}

// ── Adapters ────────────────────────────────────────────────────────────────

function normalizeMessages(messages = [], system) {
  const out = [];
  let systemText = typeof system === 'string' ? system : '';

  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'system') {
      const part = typeof msg.content === 'string' ? msg.content : '';
      systemText = systemText ? `${systemText}\n${part}` : part;
      continue;
    }
    out.push(msg);
  }
  return { system: systemText, messages: out };
}

function buildOpenAiUrl(baseUrl) {
  const base = stripTrailingSlash(baseUrl || DEFAULT_BASE_URLS.openai);
  if (/\/chat\/completions$/i.test(base)) return base;
  if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

function buildAnthropicUrl(baseUrl) {
  const base = stripTrailingSlash(baseUrl || DEFAULT_BASE_URLS.anthropic);
  if (/\/messages$/i.test(base)) return base;
  if (/\/v\d+$/i.test(base)) return `${base}/messages`;
  return `${base}/v1/messages`;
}

function buildGeminiUrl(baseUrl, model, stream) {
  const base = stripTrailingSlash(baseUrl || DEFAULT_BASE_URLS.gemini);
  const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
  if (/:(?:streamGenerateContent|generateContent)/i.test(base)) return base;
  const encodedModel = encodeURIComponent(String(model || '').replace(/^models\//, ''));
  if (/\/models$/i.test(base)) return `${base}/${encodedModel}:${action}`;
  if (/\/v\d+(?:alpha|beta)?$/i.test(base)) return `${base}/models/${encodedModel}:${action}`;
  return `${base}/v1beta/models/${encodedModel}:${action}`;
}

export const openaiCompatibleAdapter = Object.freeze({
  id: 'openai-compatible',

  buildRequest(request = {}, config = {}) {
    const providerId = normalizeProviderId(config.provider ?? config.id ?? 'openai');
    const baseUrl = resolveBaseUrl(config) || DEFAULT_BASE_URLS.openai;
    const url = buildOpenAiUrl(baseUrl);
    const stream = request.stream === true;
    const model = request.model ?? config.model;

    const headers = {
      'content-type': 'application/json',
      ...(config.headers || {}),
    };
    if (typeof config.apiKey === 'string' && config.apiKey.trim()) {
      headers.authorization = `Bearer ${config.apiKey.trim()}`;
    }

    const messages = [];
    if (typeof request.system === 'string' && request.system.trim()) {
      messages.push({ role: 'system', content: request.system });
    }
    if (Array.isArray(request.messages)) {
      messages.push(...request.messages);
    }

    const body = {
      model,
      messages,
      stream,
    };
    if (typeof request.maxTokens === 'number') body.max_tokens = request.maxTokens;
    if (typeof request.temperature === 'number') body.temperature = request.temperature;
    if (Array.isArray(request.tools) && request.tools.length > 0) body.tools = request.tools;

    return {
      adapter: 'openai-compatible',
      provider: providerId,
      model,
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      stream,
    };
  },

  parseResponse(json) {
    const choice = json?.choices?.[0];
    const msg = choice?.message ?? {};
    const text = typeof msg.content === 'string' ? msg.content : '';
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const usage = json?.usage
      ? {
          inputTokens: json.usage.prompt_tokens ?? 0,
          outputTokens: json.usage.completion_tokens ?? 0,
          totalTokens: json.usage.total_tokens ?? 0,
        }
      : null;
    return {
      text,
      toolCalls,
      usage,
      finishReason: choice?.finish_reason ?? null,
      model: json?.model ?? null,
      raw: json,
    };
  },

  parseStreamEvent(sseEvent) {
    if (!sseEvent || sseEvent.malformedJson) {
      return { type: 'error', malformed: true, data: sseEvent?.data ?? '' };
    }
    const payload = sseEvent.json;
    if (!payload || typeof payload !== 'object') return { type: 'ignore' };

    if (payload.error) {
      return { type: 'error', message: payload.error.message ?? String(payload.error), raw: payload };
    }

    const choice = payload.choices?.[0];
    const delta = choice?.delta;
    if (typeof delta?.content === 'string' && delta.content.length > 0) {
      return { type: 'text', text: delta.content, finishReason: choice?.finish_reason ?? null };
    }
    if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) {
      return { type: 'tool_call', toolCalls: delta.tool_calls };
    }
    if (payload.usage) {
      return {
        type: 'usage',
        usage: {
          inputTokens: payload.usage.prompt_tokens ?? 0,
          outputTokens: payload.usage.completion_tokens ?? 0,
          totalTokens: payload.usage.total_tokens ?? 0,
        },
      };
    }
    if (choice?.finish_reason) {
      return { type: 'done', finishReason: choice.finish_reason };
    }
    return { type: 'ignore' };
  },
});

export const anthropicAdapter = Object.freeze({
  id: 'anthropic',

  buildRequest(request = {}, config = {}) {
    const providerId = normalizeProviderId(config.provider ?? config.id ?? 'anthropic');
    const baseUrl = resolveBaseUrl(config) || DEFAULT_BASE_URLS.anthropic;
    const url = buildAnthropicUrl(baseUrl);
    const stream = request.stream === true;
    const model = request.model ?? config.model;

    const headers = {
      'content-type': 'application/json',
      'anthropic-version': config.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION,
      ...(config.headers || {}),
    };
    if (typeof config.apiKey === 'string' && config.apiKey.trim()) {
      headers['x-api-key'] = config.apiKey.trim();
    }

    const { system, messages } = normalizeMessages(request.messages, request.system);
    const body = {
      model,
      max_tokens: request.maxTokens ?? 1024,
      messages: messages.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      })),
      stream,
    };
    if (system) body.system = system;
    if (typeof request.temperature === 'number') body.temperature = request.temperature;
    if (Array.isArray(request.tools) && request.tools.length > 0) body.tools = request.tools;

    return {
      adapter: 'anthropic',
      provider: providerId,
      model,
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      stream,
    };
  },

  parseResponse(json) {
    const blocks = Array.isArray(json?.content) ? json.content : [];
    const text = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
    const toolCalls = blocks.filter((b) => b?.type === 'tool_use');
    const usage = json?.usage
      ? {
          inputTokens: json.usage.input_tokens ?? 0,
          outputTokens: json.usage.output_tokens ?? 0,
          totalTokens: (json.usage.input_tokens ?? 0) + (json.usage.output_tokens ?? 0),
        }
      : null;
    return {
      text,
      toolCalls,
      usage,
      finishReason: json?.stop_reason ?? null,
      model: json?.model ?? null,
      raw: json,
    };
  },

  parseStreamEvent(sseEvent) {
    if (!sseEvent || sseEvent.malformedJson) {
      return { type: 'error', malformed: true, data: sseEvent?.data ?? '' };
    }
    const payload = sseEvent.json;
    if (!payload || typeof payload !== 'object') return { type: 'ignore' };
    const eventType = sseEvent.event && sseEvent.event !== 'message' ? sseEvent.event : payload.type;

    if (eventType === 'error' || payload.type === 'error') {
      return { type: 'error', message: payload.error?.message ?? 'Anthropic stream error', raw: payload };
    }
    if (eventType === 'content_block_delta' && payload.delta?.type === 'text_delta') {
      return { type: 'text', text: payload.delta.text ?? '' };
    }
    if (eventType === 'content_block_delta' && payload.delta?.type === 'input_json_delta') {
      return { type: 'tool_call', partialJson: payload.delta.partial_json ?? '', index: payload.index };
    }
    if (eventType === 'content_block_start' && payload.content_block?.type === 'tool_use') {
      return { type: 'tool_call', toolCall: payload.content_block, index: payload.index };
    }
    if (eventType === 'message_delta') {
      if (payload.usage) {
        return {
          type: 'usage',
          usage: {
            inputTokens: payload.usage.input_tokens ?? 0,
            outputTokens: payload.usage.output_tokens ?? 0,
            totalTokens: (payload.usage.input_tokens ?? 0) + (payload.usage.output_tokens ?? 0),
          },
          finishReason: payload.delta?.stop_reason ?? null,
        };
      }
      if (payload.delta?.stop_reason) {
        return { type: 'done', finishReason: payload.delta.stop_reason };
      }
    }
    if (eventType === 'message_stop') {
      return { type: 'done', finishReason: 'stop' };
    }
    return { type: 'ignore' };
  },
});

export const geminiAdapter = Object.freeze({
  id: 'gemini',

  buildRequest(request = {}, config = {}) {
    const providerId = normalizeProviderId(config.provider ?? config.id ?? 'gemini');
    const baseUrl = resolveBaseUrl(config) || DEFAULT_BASE_URLS.gemini;
    const stream = request.stream === true;
    const model = request.model ?? config.model ?? 'gemini-2.0-flash';
    const url = buildGeminiUrl(baseUrl, model, stream);

    const headers = {
      'content-type': 'application/json',
      ...(config.headers || {}),
    };
    if (typeof config.apiKey === 'string' && config.apiKey.trim()) {
      // Pass API key via header instead of query string to avoid leaking secrets in URLs/logs.
      headers['x-goog-api-key'] = config.apiKey.trim();
    }

    const { system, messages } = normalizeMessages(request.messages, request.system);
    const body = {
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: Array.isArray(m.parts)
          ? m.parts
          : [{ text: typeof m.content === 'string' ? m.content : String(m.content ?? '') }],
      })),
    };
    if (system) {
      body.systemInstruction = { parts: [{ text: system }] };
    }
    const generationConfig = {};
    if (typeof request.maxTokens === 'number') generationConfig.maxOutputTokens = request.maxTokens;
    if (typeof request.temperature === 'number') generationConfig.temperature = request.temperature;
    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }

    return {
      adapter: 'gemini',
      provider: providerId,
      model,
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      stream,
    };
  },

  parseResponse(json) {
    const candidate = json?.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const text = parts
      .filter((p) => typeof p?.text === 'string')
      .map((p) => p.text)
      .join('');
    const toolCalls = parts
      .filter((p) => p?.functionCall)
      .map((p) => p.functionCall);
    const meta = json?.usageMetadata;
    const usage = meta
      ? {
          inputTokens: meta.promptTokenCount ?? 0,
          outputTokens: meta.candidatesTokenCount ?? 0,
          totalTokens: meta.totalTokenCount ?? 0,
        }
      : null;
    return {
      text,
      toolCalls,
      usage,
      finishReason: candidate?.finishReason ?? null,
      model: json?.modelVersion ?? null,
      raw: json,
    };
  },

  parseStreamEvent(sseEvent) {
    if (!sseEvent || sseEvent.malformedJson) {
      return { type: 'error', malformed: true, data: sseEvent?.data ?? '' };
    }
    const payload = sseEvent.json;
    if (!payload || typeof payload !== 'object') return { type: 'ignore' };
    if (payload.error) {
      return { type: 'error', message: payload.error.message ?? 'Gemini stream error', raw: payload };
    }
    const candidate = payload.candidates?.[0];
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const text = parts
      .filter((p) => typeof p?.text === 'string')
      .map((p) => p.text)
      .join('');
    if (text.length > 0) {
      return { type: 'text', text, finishReason: candidate?.finishReason ?? null };
    }
    const toolCalls = parts.filter((p) => p?.functionCall).map((p) => p.functionCall);
    if (toolCalls.length > 0) {
      return { type: 'tool_call', toolCalls };
    }
    if (payload.usageMetadata) {
      return {
        type: 'usage',
        usage: {
          inputTokens: payload.usageMetadata.promptTokenCount ?? 0,
          outputTokens: payload.usageMetadata.candidatesTokenCount ?? 0,
          totalTokens: payload.usageMetadata.totalTokenCount ?? 0,
        },
        finishReason: candidate?.finishReason ?? null,
      };
    }
    if (candidate?.finishReason) {
      return { type: 'done', finishReason: candidate.finishReason };
    }
    return { type: 'ignore' };
  },
});

export function resolveAdapter(providerConfig = {}) {
  const explicit = String(providerConfig.adapter ?? providerConfig.protocol ?? '').trim().toLowerCase();
  if (explicit === 'anthropic' || explicit === 'anthropic-messages') return anthropicAdapter;
  if (explicit === 'gemini' || explicit === 'google') return geminiAdapter;
  if (explicit === 'openai' || explicit === 'openai-compatible') return openaiCompatibleAdapter;

  const providerId = normalizeProviderId(providerConfig.provider ?? providerConfig.id);
  if (providerId === 'anthropic') return anthropicAdapter;
  if (providerId === 'gemini' || providerId === 'google') return geminiAdapter;
  return openaiCompatibleAdapter;
}

function createAbortContext(outerSignal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  let timer;

  const onOuterAbort = () => {
    controller.abort(outerSignal.reason ?? Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  };

  if (outerSignal) {
    if (outerSignal.aborted) {
      onOuterAbort();
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
  }

  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(Object.assign(new Error(`Request timed out after ${timeoutMs}ms`), { name: 'AbortError' }));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup() {
      if (timer) clearTimeout(timer);
      outerSignal?.removeEventListener?.('abort', onOuterAbort);
    },
  };
}

/**
 * Invoke a single provider (streaming or non-streaming) with strict `localOnly` enforcement,
 * timeout/abort handling, and normalized `ProviderError` mapping.
 */
export async function invokeProvider(providerConfig, request = {}, options = {}) {
  const providerId = normalizeProviderId(providerConfig?.provider ?? providerConfig?.id);
  const localOnly = options.localOnly === true || request.localOnly === true;
  const secrets = collectSecrets(providerConfig);

  // Enforce localOnly BEFORE any network call or adapter invocation.
  const locality = assertLocalOnlyAllowed(providerConfig, localOnly);

  const adapter = resolveAdapter(providerConfig);
  const stream = request.stream === true || options.stream === true;
  const reqSpec = adapter.buildRequest({ ...request, stream }, providerConfig);
  const fetchFn = options.fetch ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw createNormalizedError(providerId, 'No fetch implementation available.', {
      code: PROVIDER_ERROR_CODES.NETWORK_ERROR,
      retryable: false,
      secrets,
    });
  }

  const timeoutMs = options.timeoutMs ?? providerConfig?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const abortCtx = createAbortContext(options.signal ?? request.signal, timeoutMs);

  let response;
  try {
    response = await fetchFn(reqSpec.url, {
      method: reqSpec.method,
      headers: reqSpec.headers,
      body: reqSpec.body,
      redirect: 'manual',
      signal: abortCtx.signal,
    });
  } catch (err) {
    abortCtx.cleanup();
    throw normalizeProviderError(providerId, err, {
      timedOut: abortCtx.wasTimedOut(),
      secrets,
    });
  }

  if (response.status >= 300 && response.status < 400) {
    try {
      await response.body?.cancel?.();
    } catch {
      // ignore cancel errors
    }
    abortCtx.cleanup();
    throw createNormalizedError(
      providerId,
      `Blocked HTTP ${response.status} redirect from provider "${providerId}" to prevent forwarding credentials.`,
      {
        code: PROVIDER_ERROR_CODES.REDIRECT_BLOCKED,
        statusCode: response.status,
        retryable: false,
        hint: `Check baseUrl for "${providerId}" and configure the final HTTPS endpoint directly.`,
        secrets,
      },
    );
  }

  if (!response.ok) {
    let bodyText = '';
    try {
      bodyText = await response.text();
    } catch {
      bodyText = '';
    }
    abortCtx.cleanup();
    throw normalizeProviderError(providerId, bodyText, {
      statusCode: response.status,
      headers: response.headers,
      secrets,
      nowMs: options.nowMs,
    });
  }

  if (!stream) {
    let rawText = '';
    try {
      rawText = await response.text();
    } catch (err) {
      abortCtx.cleanup();
      throw normalizeProviderError(providerId, err, {
        timedOut: abortCtx.wasTimedOut(),
        secrets,
      });
    }
    abortCtx.cleanup();

    let json;
    try {
      json = JSON.parse(rawText);
    } catch (err) {
      throw createNormalizedError(
        providerId,
        `Invalid JSON response from "${providerId}".`,
        {
          code: PROVIDER_ERROR_CODES.MALFORMED_RESPONSE,
          statusCode: response.status,
          retryable: false,
          cause: err,
          secrets,
        },
      );
    }

    const parsed = adapter.parseResponse(json);
    return {
      ...parsed,
      provider: providerId,
      adapter: adapter.id,
      locality,
      url: reqSpec.url,
    };
  }

  // Streaming mode: return an async iterable yielding normalized chunks and keeping cleanup bound.
  const streamIterable = (async function* () {
    try {
      const sseStream = parseSseStream(response.body, {
        signal: abortCtx.signal,
        provider: providerId,
        strict: options.strictSse === true,
        onMalformed: options.onMalformedSse,
      });
      for await (const sseEvent of sseStream) {
        const chunk = adapter.parseStreamEvent(sseEvent);
        if (chunk.type === 'ignore') continue;
        yield { ...chunk, provider: providerId, adapter: adapter.id };
      }
    } catch (err) {
      throw normalizeProviderError(providerId, err, {
        timedOut: abortCtx.wasTimedOut(),
        secrets,
      });
    } finally {
      abortCtx.cleanup();
    }
  })();

  return {
    provider: providerId,
    adapter: adapter.id,
    locality,
    url: reqSpec.url,
    stream: streamIterable,
  };
}

/**
 * Controlled fallback wrapper:
 * - Respects `localOnly`: NEVER routes primary or any fallback to a cloud/custom non-loopback endpoint.
 * - Respects `pinned`: NEVER silently switches providers on user-pinned calls.
 * - Only falls back on retryable errors by default (or codes listed in `options.fallbackOn`).
 */
export async function invokeWithFallback(primaryConfig, request = {}, options = {}) {
  const {
    fallbacks = [],
    localOnly = request.localOnly === true,
    pinned = false,
    fallbackOn,
    onFallback,
    ...invokeOpts
  } = options;

  const canFallback = (err) => {
    if (!err || pinned) return false;
    if (err.code === PROVIDER_ERROR_CODES.ABORTED) return false;
    if (err.code === PROVIDER_ERROR_CODES.LOCAL_ONLY_VIOLATION) return false;
    if (Array.isArray(fallbackOn)) return fallbackOn.includes(err.code);
    return err.retryable === true || RETRYABLE_ERROR_CODES.has(err.code);
  };

  // Validate primary locality up front when localOnly is enabled.
  assertLocalOnlyAllowed(primaryConfig, localOnly);

  let primaryError;
  try {
    const result = await invokeProvider(primaryConfig, request, { ...invokeOpts, localOnly });
    return { ...result, fallbackUsed: false, attempts: [normalizeProviderId(primaryConfig.provider ?? primaryConfig.id)] };
  } catch (err) {
    primaryError = err;
  }

  if (pinned || !canFallback(primaryError) || !Array.isArray(fallbacks) || fallbacks.length === 0) {
    throw primaryError;
  }

  const attempts = [normalizeProviderId(primaryConfig.provider ?? primaryConfig.id)];
  let lastError = primaryError;
  let blockedNonLocal = null;

  for (const candidate of fallbacks) {
    const candidateId = normalizeProviderId(candidate?.provider ?? candidate?.id);
    if (localOnly === true) {
      const locality = classifyProviderLocality(candidateId, resolveBaseUrl(candidate));
      if (locality !== 'local') {
        blockedNonLocal = createNormalizedError(
          candidateId,
          `Blocked fallback to ${locality} provider "${candidateId}" because localOnly mode is enabled.`,
          {
            code: PROVIDER_ERROR_CODES.LOCAL_ONLY_VIOLATION,
            retryable: false,
            locality,
            cause: lastError,
            secrets: collectSecrets(candidate),
          },
        );
        continue;
      }
    }

    onFallback?.({ from: attempts[attempts.length - 1], to: candidateId, error: lastError });
    attempts.push(candidateId);
    try {
      const result = await invokeProvider(candidate, request, { ...invokeOpts, localOnly });
      return { ...result, fallbackUsed: true, attempts };
    } catch (err) {
      lastError = err;
      if (!canFallback(err)) {
        throw err;
      }
    }
  }

  if (blockedNonLocal) {
    throw blockedNonLocal;
  }
  throw lastError;
}
