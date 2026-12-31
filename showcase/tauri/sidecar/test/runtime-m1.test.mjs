// Offline unit & parity tests for Stage M1/M1b BuddyOS-native runtime modules.
// Zero network calls; restores globalThis.fetch after every mock block.
// Run: node showcase/tauri/sidecar/test/runtime-m1.test.mjs

import assert from 'node:assert/strict';
import { z } from 'zod';
import * as runtime from '../runtime/index.mjs';
import { GGAIError, ProviderError, serializeError } from '../runtime/errors.mjs';
import {
  REDACTION_MARKER,
  environmentSecrets,
  isSensitiveKey,
  redactObject,
  redactText,
  redactValue,
} from '../runtime/redact.mjs';
import {
  convertMonitorPoint,
  isValidScale,
  logicalToPhysical,
  physicalToLogical,
  pointScale,
  validateScale,
} from '../runtime/coords.mjs';
import { resolveToolSchema, zodToJsonSchema } from '../runtime/schema.mjs';
import {
  MAX_FETCH_LENGTH,
  SIDE_SEARCH_MODEL,
  buildLlmsCandidates,
  canonicalSearchResultUrl,
  createWebFetchTool,
  createWebSearchTool,
  formatSideSearch,
  htmlToCleanText,
  isAdSearchResultUrl,
  isBlockedUrl,
  isDocsRoot,
  isSearchResultRelevant,
  normalizeDomain,
  parseSearchResults,
  readBoundedBody,
  resetWebSearchCache,
  runSideWebSearch,
  sliceHead,
  stripInvisibleUnicode,
} from '../runtime/web.mjs';
import { explain } from '../errors.mjs';
import { createTools } from '../tools.mjs';
import { leanTools } from '../lean.mjs';

const withMockFetch = async (mock, fn) => {
  const orig = globalThis.fetch;
  globalThis.fetch = mock;
  try {
    return await fn();
  } finally {
    globalThis.fetch = orig;
  }
};

// ── 1. runtime/errors.mjs ───────────────────────────────────────────────────
{
  const base = new GGAIError('boom');
  assert.equal(base.name, 'GGAIError');
  assert.equal(base.message, 'boom');
  assert.equal(base.source, 'buddyos');
  assert.equal(base.requestId, undefined);
  assert.equal(base.hint, undefined);

  const cause = { code: 'subscription_sharing_usage_limit_exceeded', message: 'Usage limit reached' };
  const err = new ProviderError('openai', 'ChatGPT usage limit reached', {
    statusCode: 429,
    resetsAt: 1735689600,
    requestId: 'req_123',
    hint: 'Try again later',
    cause,
  });
  assert.ok(err instanceof Error);
  assert.ok(err instanceof GGAIError);
  assert.ok(err instanceof ProviderError);
  assert.equal(err.name, 'ProviderError');
  assert.equal(err.provider, 'openai');
  assert.equal(err.statusCode, 429);
  assert.equal(err.resetsAt, 1735689600);
  assert.equal(err.requestId, 'req_123');
  assert.equal(err.hint, 'Try again later');
  assert.equal(err.source, 'provider');
  assert.equal(err.cause, cause);

  // Verify parity with BuddyOS explain() in sidecar/errors.mjs
  const explained = explain('reply', err, { who: 'OpenAI' });
  assert.deepEqual([explained.code, explained.where], ['E2C', 'chatgpt']);
  const notEligible = explain(
    'reply',
    new ProviderError('openai', "ChatGPT plan use isn't available for this account or workspace.", {
      statusCode: 403,
      cause: { code: 'subscription_sharing_user_not_eligible' },
    }),
  );
  assert.deepEqual([notEligible.code, notEligible.where], ['E2D', 'model']);
  const unavail = explain(
    'reply',
    new ProviderError('openai', 'ChatGPT usage limit reached', {
      statusCode: 503,
      cause: { code: 'subscription_sharing_usage_unavailable' },
    }),
  );
  assert.equal(unavail.code, 'E2B');

  // Error scenario coverage + safe serialization + secret redaction
  const scenarios = [
    new GGAIError('Missing provider configuration', { source: 'config' }),
    new ProviderError('anthropic', 'Auth failed: Bearer sk-ant-api03-abcdefghijklmnop', { statusCode: 401 }),
    new ProviderError('openai', 'Rate limit exceeded', { statusCode: 429, resetsAt: 1735689999 }),
    new ProviderError('openai', 'Request timed out after 30000ms', { statusCode: 504 }),
    new ProviderError('google', 'Network failure: ECONNRESET', { cause: new TypeError('fetch failed') }),
    new ProviderError('openai', 'Invalid response JSON from upstream', { statusCode: 502 }),
    new GGAIError('Malformed output: expected object', { source: 'parser' }),
    new Error('Unknown error with https://user:secretpass@api.example.com/v1'),
  ];
  for (const s of scenarios) {
    const json = s instanceof GGAIError ? s.toJSON() : serializeError(s);
    const serialized = JSON.stringify(json);
    assert.ok(!serialized.includes('sk-ant-api03-abcdefghijklmnop'), 'API key redacted in serialized error');
    assert.ok(!serialized.includes('secretpass'), 'URL credentials redacted in serialized error');
    assert.equal(typeof json.name, 'string');
    assert.equal(typeof json.message, 'string');
  }

  // Nested causes + stripping sensitive fields (headers, requestBody, env, config)
  const nestedErr = new ProviderError('openai', 'Failed with key=AIzaSyDummyKey1234567890', {
    statusCode: 500,
    hint: 'Check token=ghp_1234567890abcdef',
    cause: {
      code: 'ECONNREFUSED',
      message: 'Connect failed for Bearer sk-proj-1234567890abcdef',
      headers: { Authorization: 'Bearer super-secret-header-token' },
      requestBody: { prompt: 'private user prompt' },
      body: { secret: 'should-be-stripped' },
      env: { OPENAI_API_KEY: 'sk-should-be-stripped' },
      config: { apiKey: 'should-be-stripped' },
      apiKey: 'should-be-redacted-in-place',
      cause: new Error('Root cause'),
    },
  });
  const safe = JSON.parse(JSON.stringify(nestedErr));
  assert.equal(safe.name, 'ProviderError');
  assert.equal(safe.provider, 'openai');
  assert.equal(safe.statusCode, 500);
  assert.ok(!safe.message.includes('AIzaSyDummyKey1234567890'));
  assert.ok(!safe.hint.includes('ghp_1234567890abcdef'));
  assert.equal(safe.cause.code, 'ECONNREFUSED');
  assert.ok(!safe.cause.message.includes('sk-proj-1234567890abcdef'));
  assert.equal(safe.cause.headers, undefined);
  assert.equal(safe.cause.requestBody, undefined);
  assert.equal(safe.cause.body, undefined);
  assert.equal(safe.cause.env, undefined);
  assert.equal(safe.cause.config, undefined);
  assert.equal(safe.cause.apiKey, REDACTION_MARKER);
  assert.equal(safe.cause.cause.message, 'Root cause');

  // Unknown non-Error serialization
  assert.deepEqual(serializeError(null), { name: 'Error', message: 'null' });
  assert.deepEqual(serializeError('plain sk-ant-api03-abcdefghijklmnop'), {
    name: 'Error',
    message: `plain ${REDACTION_MARKER}`,
  });

  // Cyclic cause safety
  const cyclicCause = { message: 'loop' };
  cyclicCause.cause = cyclicCause;
  const cyclicErr = new GGAIError('cycle', { cause: cyclicCause });
  assert.equal(cyclicErr.toJSON().cause.cause, '[CIRCULAR]');
}

// ── 2. runtime/redact.mjs ───────────────────────────────────────────────────
{
  assert.equal(REDACTION_MARKER, '[REDACTED]');

  const secrets = environmentSecrets({
    OPENAI_API_KEY: 'super-secret-value-1234',
    ANTHROPIC_AUTH_TOKEN: 'another-long-secret',
    SHORT_TOKEN: 'tiny',
    NORMAL_VAR: 'not-a-secret-at-all',
    ALREADY_MASKED_SECRET: '[REDACTED]',
    DUP_SECRET: 'super-secret-value-1234',
    EMPTY_SECRET: undefined,
  });
  assert.deepEqual(secrets, ['super-secret-value-1234', 'another-long-secret']);

  assert.equal(redactText('Bearer sk-ant-api03-abcdefghijklmnop'), `Bearer ${REDACTION_MARKER}`);
  assert.equal(redactText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig456'), `Authorization: ${REDACTION_MARKER}`);
  assert.equal(redactText('https://user:pass123@example.com/path'), `https://${REDACTION_MARKER}@example.com/path`);
  assert.equal(redactText('Cookie: session_id=abc123def'), `Cookie: ${REDACTION_MARKER}`);
  assert.equal(redactText('token=ghp_1234567890abcdef'), `token=${REDACTION_MARKER}`);
  assert.equal(redactText('key=AIzaSyDummyKey1234567890'), `key=${REDACTION_MARKER}`);
  assert.equal(redactText('MY_API_KEY=abcd1234efgh5678'), `MY_API_KEY=${REDACTION_MARKER}`);
  assert.equal(redactText('api_key=mysecretvalue'), `api_key=${REDACTION_MARKER}`);
  assert.equal(redactText('access_token=tok_abcdef123456'), `access_token=${REDACTION_MARKER}`);
  assert.equal(redactText('refresh_token=ref_abcdef123456'), `refresh_token=${REDACTION_MARKER}`);
  assert.equal(redactText('password=correcthorsebatterystaple'), `password=${REDACTION_MARKER}`);
  assert.equal(
    redactText('-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----'),
    REDACTION_MARKER,
  );
  assert.equal(
    redactText('found my-custom-secret-value here', { secrets: ['my-custom-secret-value'] }),
    `found ${REDACTION_MARKER} here`,
  );
  assert.equal(redactText('abcdefghij', { maxStringLength: 4 }), 'abcd[TRUNCATED]');

  // Preserve normal code identifiers and prose
  const codeSnippet = 'const maxTokens = 1024; const tokenCount = countTokens(input); const bearer = false;';
  assert.equal(redactText(codeSnippet), codeSnippet);
  assert.equal(isSensitiveKey('apiKey'), true);
  assert.equal(isSensitiveKey('access_token'), true);
  assert.equal(isSensitiveKey('refreshToken'), true);
  assert.equal(isSensitiveKey('password'), true);
  assert.equal(isSensitiveKey('Authorization'), true);
  assert.equal(isSensitiveKey('maxTokens'), false);
  assert.equal(isSensitiveKey('tokenCount'), false);
  assert.equal(isSensitiveKey('primaryKey'), false);
  assert.equal(isSensitiveKey('keyframe'), false);

  // Non-mutating recursive object redaction
  const original = {
    apiKey: 'sk-ant-api03-abcdefghijklmnop',
    accessToken: 'acc_123456789',
    refreshToken: 'ref_123456789',
    password: 'my-secret-password',
    maxTokens: 2048,
    nested: {
      note: 'visit https://alice:hunter2@example.com/hook',
      headers: new Headers({ Authorization: 'Bearer tok_abcdef123456', 'Content-Type': 'application/json' }),
      list: ['ok', 'sk-proj-1234567890abcdef'],
    },
  };
  const redacted = redactObject(original);
  assert.equal(original.apiKey, 'sk-ant-api03-abcdefghijklmnop', 'original not mutated');
  assert.equal(original.nested.list[1], 'sk-proj-1234567890abcdef', 'nested original not mutated');
  assert.equal(redacted.apiKey, REDACTION_MARKER);
  assert.equal(redacted.accessToken, REDACTION_MARKER);
  assert.equal(redacted.refreshToken, REDACTION_MARKER);
  assert.equal(redacted.password, REDACTION_MARKER);
  assert.equal(redacted.maxTokens, 2048);
  assert.equal(redacted.nested.note, `visit https://${REDACTION_MARKER}@example.com/hook`);
  assert.equal(redacted.nested.headers.authorization, REDACTION_MARKER);
  assert.equal(redacted.nested.headers['content-type'], 'application/json');
  assert.deepEqual(redacted.nested.list, ['ok', REDACTION_MARKER]);

  // Cyclic objects + shared DAG references
  const shared = { label: 'shared-ok' };
  const cyclic = { name: 'root', a: shared, b: shared };
  cyclic.self = cyclic;
  const cyclicOut = redactValue(cyclic);
  assert.equal(cyclicOut.a.label, 'shared-ok');
  assert.equal(cyclicOut.b.label, 'shared-ok', 'DAG shared reference not misflagged as circular');
  assert.equal(cyclicOut.self, '[CIRCULAR]');

  // Depth / key / array bounds
  const deep = { l1: { l2: { l3: { l4: 'secret' } } } };
  assert.equal(redactValue(deep, { maxDepth: 2 }).l1.l2, '[DEPTH_LIMIT]');
  const wide = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}`, i]));
  const wideOut = redactValue(wide, { maxKeys: 3 });
  assert.equal(wideOut.__truncated__, '[TRUNCATED]');
  assert.equal(Object.keys(wideOut).length, 4);
  const longArr = [1, 2, 3, 4, 5];
  assert.deepEqual(redactValue(longArr, { maxArrayLength: 2 }), [1, 2, '[TRUNCATED]']);
}

// ── 3. runtime/coords.mjs ───────────────────────────────────────────────────
{
  assert.equal(pointScale('local/ollama/qwen3-vl:8b'), 'norm1000');
  assert.equal(pointScale('local/lmstudio/qwen3.5-27b'), 'norm1000');
  assert.equal(pointScale('qwen/qwen3-vl-32b-instruct'), 'norm1000');
  assert.equal(pointScale('qwen3.6-plus'), 'norm1000');
  assert.equal(pointScale('qwen3_5_72b'), 'norm1000');
  assert.equal(pointScale('qwen3.50-test'), 'pixels');
  assert.equal(pointScale('claude-sonnet-5-5'), 'pixels');
  assert.equal(pointScale('gpt-5.4'), 'pixels');
  assert.equal(pointScale(''), 'pixels');
  assert.equal(pointScale(undefined), 'pixels');
  assert.equal(pointScale(null), 'pixels');

  // Scale validation
  for (const good of [1, 1.25, 1.5, 2]) {
    assert.equal(isValidScale(good), true);
    assert.equal(validateScale(good), good);
  }
  for (const bad of [0, -1, -2, NaN, Infinity, -Infinity, '1.5', null, undefined]) {
    assert.equal(isValidScale(bad), false, `expected invalid scale: ${String(bad)}`);
    assert.throws(() => validateScale(bad), RangeError);
    assert.equal(validateScale(bad, 1), 1);
  }

  // 100%, 125%, 150%, 200% scaling + negative monitor coordinates
  assert.deepEqual(logicalToPhysical({ x: 100, y: 200 }, 1), { x: 100, y: 200 });
  assert.deepEqual(logicalToPhysical({ x: 100, y: 200 }, 1.25), { x: 125, y: 250 });
  assert.deepEqual(logicalToPhysical({ x: 100, y: 200 }, 1.5), { x: 150, y: 300 });
  assert.deepEqual(logicalToPhysical({ x: 100, y: 200 }, 2), { x: 200, y: 400 });
  assert.deepEqual(logicalToPhysical({ x: -1920, y: -100 }, 1.5), { x: -2880, y: -150 });
  assert.deepEqual(physicalToLogical({ x: -2880, y: -150 }, 1.5), { x: -1920, y: -100 });
  assert.throws(() => logicalToPhysical({ x: NaN, y: 0 }, 1), RangeError);
  assert.throws(() => logicalToPhysical(null, 1), TypeError);

  // Deterministic multi-monitor conversion
  const leftMonitor = { x: -1920, y: 0, scale: 1 };
  const primaryMonitor = { x: 0, y: 0, scale: 2 };
  assert.deepEqual(convertMonitorPoint({ x: 1920, y: 100 }, leftMonitor, primaryMonitor), { x: 0, y: 200 });
  assert.deepEqual(convertMonitorPoint({ x: 0, y: 200 }, primaryMonitor, leftMonitor), { x: 1920, y: 100 });
  assert.throws(() => convertMonitorPoint({ x: 0, y: 0 }, { x: 0, y: 0, scale: 0 }, primaryMonitor), RangeError);
}

// ── 4. runtime/web.mjs helpers ──────────────────────────────────────────────
{
  // SSRF checks
  for (const blocked of [
    'http://localhost:8080/x',
    'http://localhost./admin',
    'http://sub.localhost/secret',
    'http://127.0.0.1/admin',
    'http://127.4.5.6/',
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://0.0.0.0/',
    'http://0.1.2.3/',
    'http://10.0.0.1/',
    'http://100.64.0.1/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.10/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[fe80::1]/',
    'http://[fd00::1]/',
    'http://[fc00::1]/',
    'http://metadata.google.internal/',
    'http://metadata.goog/',
    'https://user:pass@example.com/private',
    'https://onlyuser@example.com/private',
    'file:///etc/passwd',
    'ftp://example.com/a',
    'not a url',
  ]) {
    assert.equal(isBlockedUrl(blocked), true, `expected blocked: ${blocked}`);
  }
  assert.equal(isBlockedUrl('https://example.com/page'), false);
  assert.equal(isBlockedUrl('http://172.32.0.1/'), false);
  assert.equal(isBlockedUrl('http://100.128.0.1/'), false);

  // Invisible Unicode stripping preserves ZWJ/ZWNJ
  const cleaned = stripInvisibleUnicode('A\u200BB\u{E0041}\u202EC\u200D\u200CD\uFEFF');
  assert.equal(cleaned.text, 'ABC\u200D\u200CD');
  assert.equal(cleaned.stripped, 4);

  // Surrogate-safe sliceHead
  const pair = 'a😀b';
  assert.equal(sliceHead(pair, 2), 'a');
  assert.equal(sliceHead(pair, 3), 'a😀');
  assert.equal(sliceHead(pair, 0), '');
  assert.equal(sliceHead(pair, 10), pair);

  // HTML cleanup
  const cleanHtml = htmlToCleanText(
    '<html><head><style>body{}</style><script>alert(1)</script></head>' +
      '<body><nav>Menu</nav><div class="cookie-banner">Accept cookies</div>' +
      '<h1>Hello &amp; Welcome</h1><p>Real content line.</p><footer>Bye</footer></body></html>',
  );
  assert.match(cleanHtml, /Hello & Welcome/);
  assert.match(cleanHtml, /Real content line\./);
  assert.doesNotMatch(cleanHtml, /alert\(1\)|Menu|Accept cookies|Bye/);

  // readBoundedBody
  const okBody = await readBoundedBody(new Response('hello'), 10);
  assert.equal(new TextDecoder().decode(okBody), 'hello');
  await assert.rejects(() => readBoundedBody(new Response('0123456789abcdef'), 5), /response too large/);

  // Docs helpers
  assert.equal(isDocsRoot('https://example.com/'), true);
  assert.equal(isDocsRoot('https://example.com/docs'), true);
  assert.equal(isDocsRoot('https://example.com/docs/en'), true);
  assert.equal(isDocsRoot('https://example.com/docs/guide/intro'), false);
  const cands = buildLlmsCandidates('https://docs.example.com/', 10_000);
  assert.ok(cands.some((c) => c.url === 'https://docs.example.com/llms.txt'));

  // Search URL helpers
  assert.equal(normalizeDomain('*.Example.COM'), 'example.com');
  assert.equal(normalizeDomain('https://Sub.Example.com/path'), 'sub.example.com');
  assert.equal(isAdSearchResultUrl('https://googleadservices.com/pagead/aclk?q=x'), true);
  assert.equal(isAdSearchResultUrl('https://example.com/a?gclid=123'), true);
  assert.equal(isAdSearchResultUrl('https://example.com/article'), false);
  assert.equal(
    canonicalSearchResultUrl('https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fp%3Fb%3D2%26utm_source%3Dx%26a%3D1#top'),
    'https://example.com/p?a=1&b=2',
  );
  assert.equal(
    isSearchResultRelevant({ title: 'Node.js Docs', url: 'https://nodejs.org', snippet: 'Official documentation' }, 'nodejs documentation'),
    true,
  );
  assert.equal(
    isSearchResultRelevant({ title: 'Cat Videos', url: 'https://cats.example', snippet: 'Funny cats' }, 'quantum compiler optimization'),
    false,
  );
}

// ── 5. runtime/web.mjs createWebFetchTool (offline mock) ────────────────────
{
  const fetchTool = createWebFetchTool(undefined, {
    guardUrl: async (u) => (u.includes('guarded.example') ? 'Blocked by guard' : null),
  });
  assert.equal(fetchTool.name, 'web_fetch');
  assert.equal(MAX_FETCH_LENGTH, 20_000);

  // SSRF block
  const ssrf = await fetchTool.execute({ url: 'http://127.0.0.1:9000/secret' }, { signal: new AbortController().signal });
  assert.match(ssrf, /URL blocked/);

  // guardUrl block
  const guarded = await fetchTool.execute({ url: 'https://guarded.example/x' }, { signal: new AbortController().signal });
  assert.equal(guarded, 'Blocked by guard');

  // follow before outline fails cleanly
  const noFollow = await fetchTool.execute({ follow: 1 }, { signal: new AbortController().signal });
  assert.match(noFollow, /no numbered links available/);

  await withMockFetch(async (url) => {
    const u = String(url);
    if (u === 'https://redir.example/start') {
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } });
    }
    if (u === 'https://redir.example/to-disallowed') {
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/payload' } });
    }
    if (u === 'https://page.example/timeout') {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'TimeoutError';
      throw err;
    }
    if (u === 'https://page.example/too-big') {
      return new Response('tiny', { status: 200, headers: { 'content-length': String(100 * 1024 * 1024) } });
    }
    if (u === 'https://page.example/article') {
      return new Response(
        '<html><head><title>Test Page</title></head><body>' +
          '<h1>Title</h1><p>Paragraph with \u200Bhidden text and <a href="/next">Next Page</a>.</p>' +
          '</body></html>',
        { status: 200, headers: { 'content-type': 'text/html' } },
      );
    }
    if (u === 'https://page.example/next') {
      return new Response('Followed plain text content.', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (u === 'https://page.example/long') {
      return new Response('0123456789'.repeat(5), { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (u === 'https://page.example/missing') {
      return new Response('Nope', { status: 404, statusText: 'Not Found' });
    }
    return new Response('unexpected', { status: 500, statusText: 'Error' });
  }, async () => {
    const signal = new AbortController().signal;

    // Redirect to private IP blocked
    const redir = await fetchTool.execute({ url: 'https://redir.example/start' }, { signal });
    assert.match(redir, /Redirect blocked/);

    // Redirect to disallowed host under allowlist policy blocked immediately
    const allowlistTool = createWebFetchTool({ mode: 'allowlist', allow: ['redir.example'] });
    const redirPolicy = await allowlistTool.execute({ url: 'https://redir.example/to-disallowed' }, { signal });
    assert.match(redirPolicy, /Redirect blocked.*allowlist/);

    // Timeout and oversized Content-Length errors reported cleanly
    const timedOut = await fetchTool.execute({ url: 'https://page.example/timeout' }, { signal });
    assert.match(timedOut, /timeout/i);
    const tooBig = await fetchTool.execute({ url: 'https://page.example/too-big' }, { signal });
    assert.match(tooBig, /response too large/i);

    // Outline + invisible unicode stripping + follow
    const outline = await fetchTool.execute({ url: 'https://page.example/article', format: 'outline' }, { signal });
    assert.match(outline, /Next Page \[1\]/);
    assert.match(outline, /\[1\] https:\/\/page\.example\/next/);
    assert.ok(!outline.includes('\u200B'), 'invisible unicode stripped');

    const followed = await fetchTool.execute({ follow: 1 }, { signal });
    assert.equal(followed, 'Followed plain text content.');

    // Offset pagination
    const part1 = await fetchTool.execute({ url: 'https://page.example/long', max_length: 12 }, { signal });
    assert.match(part1, /Continue with offset: 12/);
    const part2 = await fetchTool.execute({ url: 'https://page.example/long', offset: 12, max_length: 20 }, { signal });
    assert.match(part2, /\[Content truncated: chars 12–32 of 50/);

    // max_length cap note
    const capped = await fetchTool.execute({ url: 'https://page.example/next', max_length: 50_000 }, { signal });
    assert.match(capped, /max_length is capped at 20000/);

    // Multi-URL pool
    const multi = await fetchTool.execute({ urls: ['https://page.example/next', 'https://page.example/missing'] }, { signal });
    assert.match(multi, /## https:\/\/page\.example\/next\nFollowed plain text content\./);
    assert.match(multi, /## https:\/\/page\.example\/missing\nError: HTTP 404 Not Found/);
  });
}

// ── 6. runtime/web.mjs createWebSearchTool & runSideWebSearch (offline mock) ─
{
  resetWebSearchCache();

  // Parser check (DDG HTML)
  const ddgHtml = `
    <div class="result">
      <a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fdocs">Node.js Docs</a>
      <a class="result__snippet">Official Node.js documentation</a>
    </div>
    <div class="result">
      <a class="result__a" href="https://googleadservices.com/pagead/aclk?adurl=x">Sponsored Ad</a>
      <a class="result__snippet">Sponsored result</a>
    </div>
  `;
  const parsed = await parseSearchResults('DuckDuckGo', ddgHtml);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].url, 'https://nodejs.org/docs');

  // Side search hit
  const sideTool = createWebSearchTool(undefined, async (req) => ({
    text: formatSideSearch(req.query, [{ title: 'Example', url: 'https://example.com' }], 'Short summary.', req.maxResults),
    model: SIDE_SEARCH_MODEL,
    usage: { inputTokens: 10, outputTokens: 20 },
  }));
  const sideRes = await sideTool.execute({ query: 'test query' }, { signal: new AbortController().signal });
  assert.equal(sideRes.details.engine, 'anthropic');
  assert.match(sideRes.content, /Example.*Short summary\./s);

  // Fallback to keyless engine when sideSearch returns null
  let fetchCalls = 0;
  await withMockFetch(async () => {
    fetchCalls++;
    return new Response(ddgHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  }, async () => {
    const tool = createWebSearchTool(undefined, async () => null);
    const out1 = await tool.execute({ query: 'nodejs docs' }, { signal: new AbortController().signal });
    const out2 = await tool.execute({ query: 'nodejs docs' }, { signal: new AbortController().signal });
    assert.match(out1, /Node\.js Docs/);
    assert.equal(out1, out2);
    assert.equal(fetchCalls, 1, 'second identical search served from cache');
  });

  // runSideWebSearch missing key rejected
  await assert.rejects(() => runSideWebSearch({ query: 'hi', maxResults: 3 }, {}), /requires credentials\.apiKey/);

  // runSideWebSearch native fetch call
  await withMockFetch(async (url, init) => {
    assert.equal(String(url), 'https://proxy.example/v1/messages');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['x-api-key'], 'test-key');
    const sent = JSON.parse(init.body);
    assert.equal(sent.model, SIDE_SEARCH_MODEL);
    assert.deepEqual(sent.tools[0].allowed_domains, ['nodejs.org']);
    return new Response(
      JSON.stringify({
        content: [
          {
            type: 'web_search_tool_result',
            content: [{ type: 'web_search_result', title: 'Node Docs', url: 'https://nodejs.org/en', page_age: '2d' }],
          },
          { type: 'text', text: 'Node.js is a JS runtime.' },
        ],
        usage: { input_tokens: 12, output_tokens: 34, cache_read_input_tokens: 5 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }, async () => {
    const res = await runSideWebSearch(
      { query: 'what is node', maxResults: 5, includeDomains: ['nodejs.org'], excludeDomains: [] },
      { apiKey: 'test-key', baseUrl: 'https://proxy.example' },
    );
    assert.equal(res.model, SIDE_SEARCH_MODEL);
    assert.deepEqual(res.usage, { inputTokens: 12, outputTokens: 34, cacheRead: 5 });
    assert.match(res.text, /\[Node Docs\]\(https:\/\/nodejs\.org\/en\) · 2d/);
    assert.match(res.text, /Node\.js is a JS runtime\./);
  });
}

// ── 7. runtime/schema.mjs contract & edge cases ─────────────────────────────
{
  const complexSchema = z.object({
    query: z.string().describe('Search query'),
    mode: z.enum(['fast', 'deep']).describe('Search mode'),
    tags: z.array(z.string()).optional(),
    note: z.string().nullable().optional(),
    meta: z.object({
      page: z.number().int(),
      includeHidden: z.boolean().optional(),
    }),
  });
  const complexTool = { name: 'complex_tool', parameters: complexSchema };
  const resolved = resolveToolSchema(complexTool);
  assert.equal(resolved.type, 'object');
  assert.deepEqual(resolved.required, ['query', 'mode', 'meta']);
  assert.equal(resolved.properties.query.type, 'string');
  assert.equal(resolved.properties.query.description, 'Search query');
  assert.equal(resolved.properties.mode.description, 'Search mode');
  assert.deepEqual(resolved.properties.mode.enum, ['fast', 'deep']);
  assert.equal(resolved.properties.tags.type, 'array');
  assert.equal(resolved.properties.tags.items.type, 'string');
  assert.ok(resolved.properties.note, 'nullable optional field preserved');
  assert.equal(resolved.properties.meta.type, 'object');
  assert.deepEqual(resolved.properties.meta.required, ['page']);
  assert.equal(resolved.properties.meta.properties.page.type, 'integer');
  assert.equal(resolved.properties.meta.properties.includeHidden.type, 'boolean');
  assert.equal('$schema' in resolved, false, 'strips top-level $schema');

  // WeakMap cache returns same object for same schema instance
  assert.equal(zodToJsonSchema(complexSchema), zodToJsonSchema(complexSchema));

  // rawInputSchema precedence + empty properties normalization
  const rawTool = {
    name: 'raw_tool',
    rawInputSchema: { type: 'object' },
    parameters: z.object({ ignored: z.string() }),
  };
  assert.deepEqual(resolveToolSchema(rawTool), { type: 'object', properties: {} });

  // Self-contained schema contract across BuddyOS tools (full & lean)
  const noop = async () => {};
  const { tools } = createTools({
    allowActions: () => false,
    ui: () => {},
    ask: noop,
    openUrl: noop,
    onCommitments: noop,
    showList: noop,
    fmtWhen: String,
    commitmentsText: () => '',
    userName: 'Test',
    focus: { start: noop, stop: noop },
    jobs: { changed: noop, run: noop },
    skills: { changed: noop, used: noop },
  });
  const assertValidToolSchema = (tool, label) => {
    const schema = resolveToolSchema(tool);
    assert.equal(schema.type, 'object', `${label} type is object for ${tool.name}`);
    assert.ok(
      schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties),
      `${label} properties is plain object for ${tool.name}`,
    );
    assert.equal('$schema' in schema, false, `${label} strips $schema for ${tool.name}`);
    if (schema.required !== undefined) {
      assert.ok(Array.isArray(schema.required), `${label} required is array for ${tool.name}`);
      for (const reqKey of schema.required) {
        assert.ok(reqKey in schema.properties, `${label} required key "${reqKey}" exists in properties for ${tool.name}`);
      }
    }
    return schema;
  };
  const fullSchemas = new Map();
  for (const t of tools) {
    fullSchemas.set(t.name, assertValidToolSchema(t, 'full'));
  }
  const lean = leanTools(tools);
  assert.equal(lean.length, tools.length, 'leanTools preserves tool count');
  for (const t of lean) {
    const leanSchema = assertValidToolSchema(t, 'lean');
    const fullSchema = fullSchemas.get(t.name);
    assert.deepEqual(
      Object.keys(leanSchema.properties).sort(),
      Object.keys(fullSchema.properties).sort(),
      `lean preserves parameter keys for ${t.name}`,
    );
    assert.deepEqual(
      [...(leanSchema.required ?? [])].sort(),
      [...(fullSchema.required ?? [])].sort(),
      `lean preserves required keys for ${t.name}`,
    );
  }

  // Malformed inputs fail cleanly with TypeError
  assert.throws(() => resolveToolSchema(null), TypeError);
  assert.throws(() => resolveToolSchema({ name: 'empty' }), TypeError);
  assert.throws(() => resolveToolSchema({ name: 'bad_raw', rawInputSchema: 'not-an-object' }), TypeError);
  assert.throws(() => resolveToolSchema({ name: 'bad_params', parameters: 'not-a-schema' }), TypeError);
}

// ── 8. runtime/index.mjs public API contract ────────────────────────────────
{
  const expectedExports = [
    'GGAIError',
    'ProviderError',
    'serializeError',
    'REDACTION_MARKER',
    'environmentSecrets',
    'isSensitiveKey',
    'redactObject',
    'redactText',
    'redactValue',
    'pointScale',
    'isValidScale',
    'validateScale',
    'logicalToPhysical',
    'physicalToLogical',
    'convertMonitorPoint',
    'resolveToolSchema',
    'zodToJsonSchema',
    'MAX_FETCH_LENGTH',
    'SIDE_SEARCH_MODEL',
    'createWebFetchTool',
    'createWebSearchTool',
    'htmlToCleanText',
    'isBlockedUrl',
    'readBoundedBody',
    'resetWebSearchCache',
    'runSideWebSearch',
    'sliceHead',
    'stripInvisibleUnicode',
  ];
  for (const name of expectedExports) {
    assert.ok(name in runtime, `runtime/index.mjs exports ${name}`);
  }
}

console.log('runtime-m1 tests: passed');
