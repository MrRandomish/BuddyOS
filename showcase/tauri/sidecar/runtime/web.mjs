// BuddyOS-native web fetch, web search, and side search tools.
// Drop-in replacement for @kenkaiiii/ggcoder/web using native fetch() and optional lazy-loaded
// HTML/PDF helpers already present in BuddyOS node_modules (linkedom, @mozilla/readability,
// turndown, turndown-plugin-gfm, unpdf). Zero dependency on @kenkaiiii/* packages.

import { z } from 'zod';
import { redactText } from './redact.mjs';

// ── Shared text & safety utilities ──────────────────────────────────────────

export const MAX_FETCH_LENGTH = 20_000;
export const SIDE_SEARCH_MODEL = 'claude-haiku-5-5';

const MAX_OUTLINE_LINKS = 100;
const OUTLINE_DEFAULT_MAX_LENGTH = 2000;
const MAX_CACHED_PAGES = 32;
const OUTLINE_INDEX_HEADER = 'Links (fetch one with `follow`):';
const BLOCKED_URL_MESSAGE =
  'Error: URL blocked — requests to private/internal network addresses are not allowed.';

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_SEARCH_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 25 * 1024 * 1024;
const MAX_URLS = 10;
const MAX_CONCURRENCY = 5;
const PER_URL_MIN_BUDGET = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 3_000;
const PROBE_CONCURRENCY = 3;
const LONG_LLMS_THRESHOLD = 20_000;
const DEFAULT_LLMS_CANDIDATE_LIMIT = 6;
const CHAR_THRESHOLD = 250;
const SUMMARY_MAX_CHARS = 2_000;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const HONEST_USER_AGENT = 'BuddyOS/1.0 (+https://github.com/buddyos)';

const DOC_PATH_PATTERNS = [/\/docs?\b/i, /\/reference\b/i, /\/api\b/i, /\/guide/i, /\/learn\b/i];
const DOC_ROOT_SEGMENTS = new Set(['docs', 'doc', 'reference', 'api', 'guide', 'learn']);
const LOCALE_SEGMENT = /^[a-z]{2}(?:-[a-z]{2})?$/i;

const INVISIBLE_UNICODE = new RegExp(
  '[\\u200B\\u200E\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\u206A-\\u206F\\uFEFF\\u{E0000}-\\u{E007F}]',
  'gu',
);

const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff;

/** Surrogate-safe head slice so truncation never strands a lone UTF-16 surrogate. */
export function sliceHead(text, chars) {
  if (chars <= 0) return '';
  if (chars >= text.length) return text;
  const end = isHighSurrogate(text.charCodeAt(chars - 1)) ? chars - 1 : chars;
  return text.slice(0, end);
}

/**
 * Strip invisible Unicode tag/control characters that can smuggle hidden instructions,
 * preserving ZWNJ/ZWJ (U+200C/U+200D) and variation selectors.
 */
export function stripInvisibleUnicode(text) {
  let stripped = 0;
  const cleaned = String(text).replace(INVISIBLE_UNICODE, () => {
    stripped += 1;
    return '';
  });
  return { text: cleaned, stripped };
}

/**
 * Block requests to private/internal network addresses and URLs with embedded credentials to prevent SSRF.
 *
 * DNS-rebinding limitation:
 * Native `fetch()` resolves hostnames inside the runtime network stack after this check runs,
 * so `isBlockedUrl()` can only inspect the literal URL string (scheme, credentials, hostname,
 * IPv4/IPv6 literal ranges). It cannot prevent a domain name from resolving to a private IP at
 * connect time or rebinding between validation and socket connect. Mitigating DNS rebinding
 * completely requires pinning resolved IPs via a custom DNS-validating HTTP agent/dispatcher
 * or enforcing egress rules at the OS/firewall level.
 */
function isPrivateIpv4Octets(a, b) {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata (incl. 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isBlockedIpv6Literal(bare) {
  if (bare === '::1' || bare === '::') return true;
  if (bare.startsWith('fe80:') || bare.startsWith('fd') || bare.startsWith('fc')) return true;
  // IPv4-mapped IPv6: dotted quad (::ffff:127.0.0.1) or hex (::ffff:7f00:1)
  const mappedQuad = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (mappedQuad) {
    return isPrivateIpv4Octets(Number(mappedQuad[1]), Number(mappedQuad[2]));
  }
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1], 16);
    return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff);
  }
  return false;
}

export function isBlockedUrl(urlString) {
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    return true;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true;
  }
  // Block credentials embedded in URLs (e.g. https://user:pass@example.com)
  if (parsed.username || parsed.password) {
    return true;
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata.goog'
  ) {
    return true;
  }
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (bare.includes(':')) {
    return isBlockedIpv6Literal(bare);
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (ipv4) {
    return isPrivateIpv4Octets(Number(ipv4[1]), Number(ipv4[2]));
  }
  return false;
}

function checkNetworkPolicyUrl(urlString, getNetworkPolicy) {
  if (isBlockedUrl(urlString)) {
    return 'URL blocked — requests to private/internal network addresses are not allowed.';
  }
  const policy = typeof getNetworkPolicy === 'function' ? getNetworkPolicy() : getNetworkPolicy;
  if (!policy || policy.mode !== 'allowlist') return null;
  let host;
  try {
    host = new URL(urlString).hostname.toLowerCase();
  } catch {
    return 'URL blocked — invalid URL.';
  }
  const allow = Array.isArray(policy.allow) ? policy.allow : [];
  const permitted = allow.some((entry) => {
    const clean = String(entry).trim().toLowerCase().replace(/^\*\.?/, '');
    if (!clean) return false;
    return host === clean || host.endsWith(`.${clean}`);
  });
  return permitted ? null : `URL blocked by network allowlist (${host}).`;
}

// ── Lazy optional HTML & PDF extractors ─────────────────────────────────────

let htmlExtractorPromise = null;
async function loadHtmlExtractor() {
  if (!htmlExtractorPromise) {
    htmlExtractorPromise = (async () => {
      const [linkedom, readability, turndown, gfmMod] = await Promise.all([
        import('linkedom'),
        import('@mozilla/readability'),
        import('turndown'),
        import('turndown-plugin-gfm'),
      ]);
      if (!linkedom.parseHTML || !readability.Readability || !turndown.default || !gfmMod.gfm) {
        return null;
      }
      return {
        parseHTML: linkedom.parseHTML,
        Readability: readability.Readability,
        TurndownService: turndown.default,
        gfm: gfmMod.gfm,
      };
    })().catch(() => null);
  }
  return htmlExtractorPromise;
}

let linkedomPromise = null;
async function loadParseHTML() {
  if (!linkedomPromise) {
    linkedomPromise = import('linkedom')
      .then((m) => (typeof m.parseHTML === 'function' ? m.parseHTML : null))
      .catch(() => null);
  }
  return linkedomPromise;
}

let unpdfPromise = null;
async function loadUnpdf() {
  if (!unpdfPromise) {
    unpdfPromise = import('unpdf')
      .then((m) => (m.getDocumentProxy && m.extractText ? m : null))
      .catch(() => null);
  }
  return unpdfPromise;
}

function buildTurndown(mods) {
  const service = new mods.TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  service.use(mods.gfm);
  service.addRule('fencedPre', {
    filter: ['pre'],
    replacement(_content, node) {
      const code = (node.textContent ?? '').replace(/\n$/, '');
      return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
    },
  });
  service.addRule('bareAnchor', {
    filter(node) {
      return node.nodeName === 'A' && !node.getAttribute('href');
    },
    replacement(content) {
      return content;
    },
  });
  return service;
}

async function extractToMarkdown(html, url) {
  const mods = await loadHtmlExtractor();
  if (!mods) return null;
  let document;
  try {
    document = mods.parseHTML(html).document;
  } catch {
    return null;
  }
  try {
    if (!document.querySelector('base')) {
      const base = document.createElement('base');
      base.setAttribute('href', url);
      document.head?.appendChild(base);
    }
  } catch {
    // best-effort
  }
  let article;
  try {
    article = new mods.Readability(document, { charThreshold: CHAR_THRESHOLD }).parse();
  } catch {
    return null;
  }
  if (!article || !article.content || (article.length ?? 0) < CHAR_THRESHOLD) {
    return null;
  }
  let markdown;
  try {
    markdown = buildTurndown(mods).turndown(article.content);
  } catch {
    return null;
  }
  markdown = markdown.replace(/\n{3,}/g, '\n\n').trim();
  if (!markdown) return null;
  return { markdown, title: article.title ?? undefined };
}

// ── HTML cleanup ────────────────────────────────────────────────────────────

const BOILERPLATE_SELECTOR_PATTERNS = [
  'script',
  'style',
  'noscript',
  'svg',
  'canvas',
  'iframe',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'nav',
  'footer',
  'header',
  'aside',
  'dialog',
  'cookie',
  'consent',
  'banner',
  'modal',
  'popup',
  'newsletter',
  'subscribe',
  'social',
  'share',
  'sidebar',
  'advert',
  'ads',
  'ad-',
  '-ad',
  'sponsor',
  'promo',
  'tracking',
  'analytics',
];

const BOILERPLATE_LINE_PATTERNS = [
  /^(advertisement|sponsored|promoted|ad)\b/i,
  /^skip to (main content|content|search|navigation)$/i,
  /^open (main )?menu$/i,
  /\b(cookie|privacy) (settings|preferences|policy)\b/i,
  /\b(accept|reject|manage) (all )?(cookies|preferences)\b/i,
  /\bsubscribe (to|for)\b/i,
  /\bsign up for (our )?(newsletter|emails?)\b/i,
  /^share (this|on)\b/i,
];

function removeElementsByTag(html, tagName) {
  return html.replace(new RegExp(`<${tagName}\\b[\\s\\S]*?<\\/${tagName}>`, 'gi'), ' ');
}

function removeBoilerplateElements(html) {
  let cleaned = html;
  for (const pattern of BOILERPLATE_SELECTOR_PATTERNS) {
    cleaned = cleaned.replace(
      new RegExp(
        `<([a-z][a-z0-9]*)\\b[^>]*(?:id|class|role|aria-label|data-testid|data-test|data-component)=["'][^"']*${pattern}[^"']*["'][^>]*>[\\s\\S]*?<\\/\\1>`,
        'gi',
      ),
      ' ',
    );
  }
  for (const tagName of [
    'script',
    'style',
    'noscript',
    'svg',
    'canvas',
    'iframe',
    'form',
    'nav',
    'footer',
    'header',
    'aside',
  ]) {
    cleaned = removeElementsByTag(cleaned, tagName);
  }
  return cleaned;
}

function decodeHTMLEntities(text) {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/');
}

export function htmlToCleanText(html) {
  const withUsefulBreaks = removeBoilerplateElements(html)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|section|article|main|h[1-6]|li|tr|blockquote)\s*>/gi, '\n');
  return decodeHTMLEntities(withUsefulBreaks.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && !BOILERPLATE_LINE_PATTERNS.some((pattern) => pattern.test(line)))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ── Outline rendering & cache ───────────────────────────────────────────────

class LinkNumbers {
  byUrl = new Map();
  used = new Set();
  ordered = [];
  next = 1;

  get size() {
    return this.byUrl.size;
  }

  reserve(links) {
    for (const link of links) {
      if (this.used.has(link.number)) continue;
      this.used.add(link.number);
      this.byUrl.set(link.url, link.number);
      this.ordered.push(link);
    }
  }

  numberFor(url) {
    const existing = this.byUrl.get(url);
    if (existing !== undefined) return existing;
    if (this.byUrl.size >= MAX_OUTLINE_LINKS) return null;
    while (this.used.has(this.next)) this.next++;
    const number = this.next++;
    this.used.add(number);
    this.byUrl.set(url, number);
    this.ordered.push({ number, url });
    return number;
  }

  all() {
    return this.ordered;
  }
}

function absoluteHttpUrl(href, base) {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;
  let resolved;
  try {
    resolved = new URL(trimmed, base);
  } catch {
    return null;
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
  resolved.hash = '';
  let self;
  try {
    self = new URL(base);
  } catch {
    return resolved.toString();
  }
  self.hash = '';
  if (resolved.href === self.href) return null;
  return resolved.href;
}

const MARKDOWN_LINK = /(!?)\[([^\]]*)\]\(\s*<?([^)<>\s]*)>?(?:\s+"[^"]*")?\s*\)/g;
const HTML_ANCHOR = /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;

function numberMarkdownLinks(markdown, base, numbers) {
  return markdown.replace(MARKDOWN_LINK, (_match, image, text, href) => {
    if (image) return '';
    const url = absoluteHttpUrl(href, base);
    if (!url) return text;
    const number = numbers.numberFor(url);
    return number === null ? text : `${text} [${number}]`;
  });
}

function numberHtmlAnchors(html, base, numbers) {
  return html.replace(HTML_ANCHOR, (_match, href, inner) => {
    const url = absoluteHttpUrl(decodeHTMLEntities(href), base);
    if (!url) return inner;
    const number = numbers.numberFor(url);
    return number === null ? inner : `${inner} [${number}]`;
  });
}

function compactBlankLines(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function truncate(content, maxLength) {
  if (content.length <= maxLength) return content;
  return sliceHead(content, maxLength) + '\n\n[Content truncated]';
}

async function renderOutline(text, isHtml, finalUrl, opts) {
  const numbers = opts.numbers ?? new LinkNumbers();
  let heading = '';
  let body;
  if (!isHtml) {
    body = numberMarkdownLinks(text, finalUrl, numbers);
  } else {
    const extracted = await extractToMarkdown(text, finalUrl).catch(() => null);
    if (extracted) {
      heading = extracted.title ? `# ${extracted.title}\n\n` : '';
      body = numberMarkdownLinks(extracted.markdown, finalUrl, numbers);
    } else {
      body = htmlToCleanText(numberHtmlAnchors(removeBoilerplateElements(text), finalUrl, numbers));
    }
  }
  const rendered = truncate(compactBlankLines(heading + body), opts.maxLength);
  const shown = numbers.all().filter((link) => rendered.includes(`[${link.number}]`));
  let output = rendered;
  if (shown.length > 0) {
    const index = shown.map((link) => `[${link.number}] ${link.url}`).join('\n');
    output += `\n\n${OUTLINE_INDEX_HEADER}\n${index}`;
    if (numbers.size >= MAX_OUTLINE_LINKS) {
      output += `\n[link index truncated at ${MAX_OUTLINE_LINKS}; further links left as plain text]`;
    }
  }
  opts.onRender?.(finalUrl, output, [...shown]);
  return output;
}

const cacheKey = (url, maxLength) => `${maxLength}\u0000${url}`;

function cacheGet(cache, key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(cache, key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_CACHED_PAGES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

// ── Fetch pipeline ──────────────────────────────────────────────────────────

function headersForFormat(format, honestUserAgent = false) {
  const accept =
    format === 'html' || format === 'outline'
      ? 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5'
      : format === 'markdown'
        ? 'text/markdown,text/plain;q=0.9,text/html;q=0.8,*/*;q=0.5'
        : 'text/plain,text/html;q=0.9,*/*;q=0.5';
  return {
    'User-Agent': honestUserAgent ? HONEST_USER_AGENT : BROWSER_USER_AGENT,
    Accept: accept,
    'Accept-Language': 'en-US,en;q=0.9',
  };
}

function byteLimitForResponse(contentType, url) {
  const path = url.toLowerCase().split('?')[0];
  return contentType.includes('application/pdf') || path.endsWith('.pdf')
    ? MAX_PDF_BYTES
    : MAX_RESPONSE_BYTES;
}

function looksLikePdf(contentType, url, head) {
  if (contentType.includes('application/pdf')) return true;
  const magic =
    head.length >= 4 && head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46;
  return url.toLowerCase().split('?')[0].endsWith('.pdf') && magic;
}

function combinedSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function requestHop(url, signal, format, honestUserAgent = false) {
  // Note: native fetch() performs DNS resolution after isBlockedUrl(); see isBlockedUrl() comment
  // above regarding DNS-rebinding limitations.
  return await fetch(url, {
    headers: headersForFormat(format, honestUserAgent),
    redirect: 'manual',
    signal: combinedSignal(signal, REQUEST_TIMEOUT_MS),
  });
}

async function fetchOne(url, signal, format, getNetworkPolicy, guardUrl) {
  let currentUrl = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    signal?.throwIfAborted();
    const blocked = checkNetworkPolicyUrl(currentUrl, getNetworkPolicy);
    if (blocked) return { ok: false, error: `Error: ${blocked}` };
    const guarded = guardUrl ? await guardUrl(currentUrl) : null;
    if (guarded) return { ok: false, error: guarded };
    signal?.throwIfAborted();

    let response = await requestHop(currentUrl, signal, format);
    if (response.status === 403 && response.headers.get('cf-mitigated') === 'challenge') {
      response.body?.cancel().catch(() => undefined);
      response = await requestHop(currentUrl, signal, format, true);
    }
    if (response.status >= 300 && response.status < 400) {
      response.body?.cancel().catch(() => undefined);
      const location = response.headers.get('location');
      if (!location) {
        return { ok: false, error: `Error: HTTP ${response.status} redirect without Location header` };
      }
      let redirectUrl;
      try {
        redirectUrl = new URL(location, currentUrl).toString();
      } catch {
        return { ok: false, error: 'Error: Invalid redirect Location header' };
      }
      if (isBlockedUrl(redirectUrl)) {
        return {
          ok: false,
          error: 'Error: Redirect blocked — target URL is private/internal or unsupported.',
        };
      }
      const redirectPolicyError = checkNetworkPolicyUrl(redirectUrl, getNetworkPolicy);
      if (redirectPolicyError) {
        return { ok: false, error: `Error: Redirect blocked — ${redirectPolicyError}` };
      }
      currentUrl = redirectUrl;
      continue;
    }

    const contentLengthHeader = response.headers.get('content-length');
    const contentLength = contentLengthHeader ? Number(contentLengthHeader) : null;
    const contentType = response.headers.get('content-type') ?? '';
    const responseByteLimit = byteLimitForResponse(contentType, currentUrl);
    if (contentLength !== null && Number.isFinite(contentLength) && contentLength > responseByteLimit) {
      response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        error: `Error: response too large (${contentLength} bytes; limit ${responseByteLimit}).`,
      };
    }

    return {
      ok: true,
      response: {
        status: response.status,
        statusText: response.statusText,
        contentType,
        contentLength: contentLength !== null && Number.isFinite(contentLength) ? contentLength : null,
        body: response,
        finalUrl: currentUrl,
      },
    };
  }
  return { ok: false, error: `Error: too many redirects (>${MAX_REDIRECTS})` };
}

export async function readBoundedBody(response, maxBytes = MAX_RESPONSE_BYTES) {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel('response too large');
        throw new Error(`response too large (${totalBytes} bytes; limit ${maxBytes})`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/\{#[^}]*\}\s*$/, '')
    .replace(/[`*_[\]()]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function findSection(content, section) {
  const wanted = slugify(section);
  if (!wanted) return null;
  for (const match of content.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    const heading = match[1] ?? '';
    const explicit = /\{#([^}]+)\}\s*$/.exec(heading)?.[1];
    if (slugify(heading) === wanted || (explicit !== undefined && slugify(explicit) === wanted)) {
      return match.index ?? null;
    }
  }
  return null;
}

function windowContent(content, opts) {
  let text = content;
  let note = '';
  if (opts.section) {
    const at = findSection(text, opts.section);
    if (at === null) note = `[No heading matches #${opts.section}; showing the page from the top]\n\n`;
    else text = text.slice(at);
  }
  const total = text.length;
  let start = Math.min(Math.max(0, opts.offset), total);
  if (start > 0 && start < total && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start++;
  if (opts.offset > 0 && start >= total) {
    return `${note}[offset ${opts.offset} is past the end of the page (${total} chars)]`;
  }
  const rest = text.slice(start);
  if (rest.length <= opts.maxLength) {
    return start > 0 ? `${note}[chars ${start}–${total} of ${total}]\n\n${rest}` : note + rest;
  }
  const head = sliceHead(rest, opts.maxLength);
  const end = start + head.length;
  return `${note}${head}\n\n[Content truncated: chars ${start}–${end} of ${total}. Continue with offset: ${end}]`;
}

async function processPdf(bytes, opts) {
  if (bytes.byteLength > MAX_PDF_BYTES) {
    return `Error: PDF too large (${bytes.byteLength} bytes; limit ${MAX_PDF_BYTES}).`;
  }
  const unpdf = await loadUnpdf();
  if (!unpdf) {
    return "PDF detected but the optional 'unpdf' dependency is not installed.";
  }
  try {
    const pdf = await unpdf.getDocumentProxy(bytes);
    const { totalPages, text } = await unpdf.extractText(pdf, { mergePages: true });
    return `[PDF · ${totalPages} page${totalPages === 1 ? '' : 's'}]\n\n${windowContent(String(text).trim(), opts)}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error extracting PDF text: ${msg}`;
  }
}

async function processHtmlOrText(response, text, opts) {
  const prefix = text.trimStart().slice(0, 512);
  const genericContentType =
    !response.contentType ||
    /application\/octet-stream|binary\/octet-stream|text\/plain/i.test(response.contentType);
  const isHtml =
    response.contentType.includes('html') ||
    (genericContentType && /^(?:<!doctype\s+html|<html\b|<head\b|<body\b)/i.test(prefix));

  if (opts.format === 'outline') {
    return await renderOutline(text, isHtml, response.finalUrl, opts);
  }
  if (opts.format === 'html' || !isHtml) {
    return windowContent(text, opts);
  }
  if (opts.format === 'text') {
    return windowContent(htmlToCleanText(text), opts);
  }
  const extracted = await extractToMarkdown(text, response.finalUrl).catch(() => null);
  if (extracted) {
    const heading = extracted.title ? `# ${extracted.title}\n\n` : '';
    return windowContent(heading + extracted.markdown, opts);
  }
  return windowContent(htmlToCleanText(text), opts);
}

async function fetchAndProcess(url, opts, signal) {
  if (isBlockedUrl(url)) return BLOCKED_URL_MESSAGE;
  try {
    const result = await fetchOne(url, signal, opts.format, opts.getNetworkPolicy, opts.guardUrl);
    if (!result.ok) return result.error;
    const { response } = result;
    if (!(response.status >= 200 && response.status < 300)) {
      return `Error: HTTP ${response.status} ${response.statusText}`;
    }
    const bytes = await readBoundedBody(
      response.body,
      byteLimitForResponse(response.contentType, response.finalUrl),
    );
    if (looksLikePdf(response.contentType, response.finalUrl, bytes.slice(0, 4))) {
      return await processPdf(bytes, opts);
    }
    const text = new TextDecoder().decode(bytes);
    return await processHtmlOrText(response, text, opts);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return `Error fetching ${url}: ${msg}`;
  }
}

function isDocish(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname.toLowerCase().startsWith('docs.')) return true;
  return DOC_PATH_PATTERNS.some((p) => p.test(parsed.pathname));
}

function addLlmsFileCandidates(candidates, baseUrl, host, maxLength, priorityBase) {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  candidates.push({ url: `${base}llms.txt`, label: `llms.txt for ${host}`, kind: 'llms', priority: priorityBase });
  candidates.push({
    url: `${base}llms-ctx.txt`,
    label: `llms-ctx.txt for ${host}`,
    kind: 'llms-ctx',
    priority: priorityBase + 2,
  });
  if (maxLength >= LONG_LLMS_THRESHOLD) {
    candidates.push({
      url: `${base}llms-full.txt`,
      label: `llms-full.txt for ${host}`,
      kind: 'llms-full',
      priority: priorityBase + 3,
    });
    candidates.push({
      url: `${base}llms-ctx-full.txt`,
      label: `llms-ctx-full.txt for ${host}`,
      kind: 'llms-ctx',
      priority: priorityBase + 4,
    });
  }
}

export function isDocsRoot(url) {
  const segments = new URL(url).pathname.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  const docRootIndex = segments.findIndex((segment) => DOC_ROOT_SEGMENTS.has(segment.toLowerCase()));
  if (docRootIndex !== 0) return false;
  const rest = segments.slice(1);
  return rest.length === 0 || (rest.length === 1 && LOCALE_SEGMENT.test(rest[0] ?? ''));
}

export function buildLlmsCandidates(url, maxLength) {
  const parsed = new URL(url);
  const candidates = [];
  const root = isDocsRoot(url);
  if (root) addLlmsFileCandidates(candidates, parsed.origin, parsed.host, maxLength, 10);
  const pathSegments = parsed.pathname.split('/').filter(Boolean);
  const docRootIndex = pathSegments.findIndex((segment) => DOC_ROOT_SEGMENTS.has(segment.toLowerCase()));
  if (root && docRootIndex >= 0) {
    const rootPath = pathSegments
      .slice(0, docRootIndex + 1)
      .map(encodeURIComponent)
      .join('/');
    addLlmsFileCandidates(candidates, `${parsed.origin}/${rootPath}/`, parsed.host, maxLength, 20);
  }
  const pageMarkdownUrl = new URL(parsed.href);
  pageMarkdownUrl.hash = '';
  if (pageMarkdownUrl.pathname.endsWith('/')) {
    pageMarkdownUrl.pathname += 'index.html.md';
  } else if (!pageMarkdownUrl.pathname.endsWith('.md')) {
    pageMarkdownUrl.pathname += '.md';
  }
  candidates.push({
    url: pageMarkdownUrl.href,
    label: `Markdown source for ${pageMarkdownUrl.host}${pageMarkdownUrl.pathname}`,
    kind: 'page-md',
    priority: 15,
  });
  const seen = new Set();
  return candidates
    .sort((a, b) => a.priority - b.priority)
    .filter((candidate) => {
      if (seen.has(candidate.url)) return false;
      seen.add(candidate.url);
      return true;
    });
}

function looksLikeHtmlErrorPage(text) {
  const trimmed = text.trim().slice(0, 4000).toLowerCase();
  if (/^(<!doctype html|<html\b)/i.test(trimmed)) return true;
  if (/<title>\s*(404|not found|error)\b/i.test(trimmed)) return true;
  const tagMatches = trimmed.match(/<\/?[a-z][^>]*>/g) ?? [];
  return tagMatches.length > 20 && tagMatches.join('').length > trimmed.length * 0.25;
}

function looksLikeMarkdownDocument(text, contentType, candidate) {
  const trimmed = text.trim();
  const minimumLength = candidate.kind === 'page-md' ? 80 : 120;
  if (trimmed.length <= minimumLength) return false;
  if (looksLikeHtmlErrorPage(trimmed)) return false;
  if (/text\/plain|text\/markdown|markdown/i.test(contentType)) return true;
  if (/^---\s*[\s\S]{0,1200}?---\s*\n#\s+/m.test(trimmed)) return true;
  if (/^#\s+\S+/m.test(trimmed)) return true;
  const markdownLinks = trimmed.match(/\[[^\]]+\]\([^)]+\)/g) ?? [];
  const listItems = trimmed.match(/^\s*[-*]\s+\S+/gm) ?? [];
  return candidate.kind !== 'page-md' && markdownLinks.length + listItems.length >= 3;
}

async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function runner() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(runners);
  return results;
}

async function tryLlmsResource(url, opts, signal) {
  let candidates;
  try {
    candidates = buildLlmsCandidates(url, opts.maxLength);
  } catch {
    return null;
  }
  const limit = opts.maxLength >= LONG_LLMS_THRESHOLD ? candidates.length : DEFAULT_LLMS_CANDIDATE_LIMIT;
  const eligible = candidates.slice(0, limit).filter((c) => !isBlockedUrl(c.url));
  const probes = await runPool(eligible, PROBE_CONCURRENCY, async (candidate) => {
    try {
      const probeSignal = combinedSignal(signal, PROBE_TIMEOUT_MS);
      const result = await fetchOne(candidate.url, probeSignal, 'markdown', opts.getNetworkPolicy, opts.guardUrl);
      if (!result.ok || result.response.status !== 200) return null;
      const bytes = await readBoundedBody(result.response.body);
      const text = new TextDecoder().decode(bytes);
      if (!looksLikeMarkdownDocument(text, result.response.contentType, candidate)) return null;
      return `[${candidate.label}]\nSource: ${result.response.finalUrl}\n\n${windowContent(text.trim(), opts)}`;
    } catch {
      return null;
    }
  });
  return probes.find((p) => p !== null) ?? null;
}

async function fetchWithPreferredDocs(url, opts, signal) {
  if (
    opts.format !== 'html' &&
    opts.format !== 'outline' &&
    opts.preferLlmsTxt &&
    !isBlockedUrl(url) &&
    isDocish(url)
  ) {
    const llms = await tryLlmsResource(url, opts, signal);
    if (llms) return llms;
  }
  return await fetchAndProcess(url, opts, signal);
}

function sectionOf(url) {
  try {
    const hash = new URL(url).hash.slice(1);
    return hash ? decodeURIComponent(hash) : null;
  } catch {
    return null;
  }
}

async function fetchPage(url, opts, signal, cache) {
  if (opts.format !== 'outline') {
    const raw = await fetchWithPreferredDocs(url, { ...opts, section: sectionOf(url) }, signal);
    return stripInvisibleUnicode(raw).text;
  }
  if (isBlockedUrl(url)) return BLOCKED_URL_MESSAGE;
  const policyError = checkNetworkPolicyUrl(url, opts.getNetworkPolicy);
  if (policyError) return `Error: ${policyError}`;
  const guarded = opts.guardUrl ? await opts.guardUrl(url) : null;
  if (guarded) return guarded;

  const requestKey = cacheKey(url, opts.maxLength);
  const hit = cacheGet(cache, requestKey);
  if (hit) {
    opts.numbers?.reserve(hit.links);
    return stripInvisibleUnicode(hit.text).text;
  }
  let rendered;
  const result = await fetchWithPreferredDocs(
    url,
    {
      ...opts,
      onRender: (finalUrl, text, links) => {
        rendered = { text, links };
        cacheSet(cache, cacheKey(finalUrl, opts.maxLength), rendered);
      },
    },
    signal,
  );
  if (rendered) cacheSet(cache, requestKey, rendered);
  return stripInvisibleUnicode(result).text;
}

const fetchParameters = z
  .object({
    url: z.string().optional(),
    urls: z.array(z.string()).max(MAX_URLS).optional().describe('Fetched concurrently'),
    follow: z.number().int().positive().optional().describe('Link number from the last outline'),
    max_length: z
      .number()
      .optional()
      .describe(`Default 10000, max ${MAX_FETCH_LENGTH} (${OUTLINE_DEFAULT_MAX_LENGTH} for outline)`),
    format: z.enum(['markdown', 'text', 'html', 'outline']).optional(),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Continue a truncated page from this character (single url)'),
    prefer_llms_txt: z.boolean().optional(),
  })
  .refine(
    (v) => [Boolean(v.url), Boolean(v.urls && v.urls.length > 0), v.follow !== undefined].filter(Boolean).length === 1,
    { message: 'Provide exactly one of `url`, `urls`, or `follow`.' },
  );

/** Create the BuddyOS-native `web_fetch` tool. */
export function createWebFetchTool(getNetworkPolicy, options = {}) {
  const { guardUrl } = options;
  const pageCache = new Map();
  let followTargets = new Map();

  return {
    name: 'web_fetch',
    description: 'Fetch pages/PDFs as Markdown. format outline numbers links; then `follow: N`.',
    parameters: fetchParameters,
    async execute(args, context) {
      const format = args.format ?? 'markdown';
      const requested = args.max_length ?? (format === 'outline' ? OUTLINE_DEFAULT_MAX_LENGTH : 10_000);
      const maxLength = Math.min(requested, MAX_FETCH_LENGTH);
      const capNote =
        requested > MAX_FETCH_LENGTH
          ? `\n\n[max_length is capped at ${MAX_FETCH_LENGTH}; fetch fewer URLs or a narrower page instead of raising it]`
          : '';
      const preferLlmsTxt = args.prefer_llms_txt !== false;
      const numbers = format === 'outline' ? new LinkNumbers() : undefined;

      let followUrl;
      if (args.follow !== undefined) {
        followUrl = followTargets.get(args.follow);
        if (!followUrl) {
          return followTargets.size === 0
            ? 'Error: no numbered links available — fetch a page with format: "outline" first.'
            : `Error: link [${args.follow}] is not in the last outline (known: ${[...followTargets.keys()].join(', ')}).`;
        }
      }

      const remember = (output) => {
        if (numbers) {
          followTargets = new Map(numbers.all().map((link) => [link.number, link.url]));
        }
        return output;
      };

      const signal = context?.signal;
      if (!followUrl && args.urls && args.urls.length > 0) {
        if (args.offset) return 'Error: `offset` continues one page; use it with `url`, not `urls`.';
        const urls = args.urls;
        const perUrlBudget = Math.max(PER_URL_MIN_BUDGET, Math.floor(maxLength / urls.length));
        const opts = {
          maxLength: perUrlBudget,
          format,
          offset: 0,
          section: null,
          preferLlmsTxt,
          getNetworkPolicy,
          guardUrl,
          numbers,
        };
        const sections = await runPool(urls, MAX_CONCURRENCY, (u) => fetchPage(u, opts, signal, pageCache));
        return remember(urls.map((u, i) => `## ${u}\n${sections[i]}`).join('\n\n')) + capNote;
      }

      const url = followUrl ?? args.url;
      if (!url) return 'Error: provide either `url`, `urls`, or `follow`.';
      const opts = {
        maxLength,
        format,
        offset: args.offset ?? 0,
        section: null,
        preferLlmsTxt,
        getNetworkPolicy,
        guardUrl,
        numbers,
      };
      return remember(await fetchPage(url, opts, signal, pageCache)) + capNote;
    },
  };
}

// ── Web search ──────────────────────────────────────────────────────────────

const USER_AGENTS = [
  BROWSER_USER_AGENT,
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
];

const RATE_LIMIT_PATTERNS = [
  'you appear to be a bot',
  'unusual traffic',
  'captcha',
  'rate limit',
  'too many requests',
  'blocked',
  'access denied',
  'sorry, you have been blocked',
  'anomaly-modal',
  'unfortunately, bots use duckduckgo',
  'challenge-form',
];

const ENGINES = ['DuckDuckGo', 'DuckDuckGoLite', 'Brave', 'Bing', 'Google'];
const ENGINE_ATTEMPT_TIMEOUT_MS = 8_000;
const SEARCH_CACHE_TTL_MS = 60_000;
const SEARCH_CACHE_MAX_ENTRIES = 100;

export function normalizeDomain(domain) {
  const trimmed = String(domain).trim().replace(/^\*\.?/, '');
  if (!trimmed) return null;
  try {
    return new URL(`https://${trimmed.replace(/^https?:\/\//i, '')}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function normalizeDomains(domains) {
  if (!domains) return [];
  const out = [];
  for (const d of domains) {
    const n = normalizeDomain(d);
    if (n) out.push(n);
  }
  return out;
}

const hostMatchesDomain = (hostname, domain) => {
  const host = hostname.toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
};

const AD_URL_PATTERNS = [
  /(?:^|\.)googleadservices\.com$/i,
  /(?:^|\.)adservice\.google\./i,
  /(?:^|\.)doubleclick\.net$/i,
  /(?:^|\.)googlesyndication\.com$/i,
  /(?:^|\.)adsystem\.com$/i,
  /(?:^|\.)adnxs\.com$/i,
  /(?:^|\.)taboola\.com$/i,
  /(?:^|\.)outbrain\.com$/i,
  /(?:^|\.)ads\.twitter\.com$/i,
  /(?:^|\.)ads\.linkedin\.com$/i,
  /(?:^|\.)awin1\.com$/i,
  /(?:^|\.)shareasale\.com$/i,
  /(?:^|\.)cj\.com$/i,
  /(?:^|\.)impact\.com$/i,
  /(?:^|\.)linksynergy\.com$/i,
];

const SPAM_HOST_PATTERNS = [/coupon/i, /promo-code/i, /deals/i, /discount/i];
const AD_QUERY_KEYS = new Set(['ad_domain', 'ad_provider', 'ad_type', 'adurl', 'adurlurl', 'gclid', 'gbraid', 'wbraid', 'msclkid']);
const TRACKING_QUERY_KEYS = new Set([
  ...AD_QUERY_KEYS,
  'fbclid',
  'igshid',
  'yclid',
  'mc_cid',
  'mc_eid',
  '_hsenc',
  '_hsmi',
  'vero_id',
  'ref',
  'ref_src',
  'source',
  'spm',
  'scid',
  'campaign',
  'affiliate',
  'aff',
  'tag',
]);
const REDIRECT_QUERY_KEYS = ['uddg', 'url', 'q', 'u', 'to', 'target', 'dest', 'destination', 'redirect', 'redirect_url', 'r', 'u3', 'adurl'];
const AD_PATH_PATTERNS = [/^\/y\.js$/i, /^\/aclk$/i, /^\/aclick$/i, /^\/pagead\//i];

function cleanHTML(text) {
  return decodeHTMLEntities(String(text).replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseHttpUrl(rawURL, base = 'https://duckduckgo.com') {
  try {
    const parsed = new URL(rawURL, base);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function getNestedRedirectUrl(parsed) {
  for (const key of REDIRECT_QUERY_KEYS) {
    const value = parsed.searchParams.get(key);
    if (!value) continue;
    const nested = parseHttpUrl(value);
    if (nested) return nested.href;
  }
  return null;
}

function normalizeSearchUrl(rawURL, depth = 0) {
  if (depth > 4) return null;
  const expanded = rawURL.startsWith('//') ? `https:${rawURL}` : rawURL;
  const parsed = parseHttpUrl(expanded);
  if (!parsed) return null;
  const nested = getNestedRedirectUrl(parsed);
  if (nested) {
    const unwrapped = normalizeSearchUrl(nested, depth + 1);
    if (unwrapped) return unwrapped;
  }
  return parsed;
}

export function isAdSearchResultUrl(rawURL) {
  const parsed = parseHttpUrl(rawURL);
  if (!parsed) return true;
  const hostname = parsed.hostname.toLowerCase();
  if (AD_URL_PATTERNS.some((p) => p.test(hostname))) return true;
  if (AD_PATH_PATTERNS.some((p) => p.test(parsed.pathname))) return true;
  for (const key of parsed.searchParams.keys()) {
    if (AD_QUERY_KEYS.has(key.toLowerCase())) return true;
  }
  for (const key of REDIRECT_QUERY_KEYS) {
    const nestedURL = parsed.searchParams.get(key);
    if (nestedURL && parseHttpUrl(nestedURL) && isAdSearchResultUrl(nestedURL)) return true;
  }
  return false;
}

export function canonicalSearchResultUrl(rawURL) {
  const parsed = normalizeSearchUrl(rawURL);
  if (!parsed) return null;
  if (isAdSearchResultUrl(parsed.href)) return null;
  parsed.hash = '';
  const keptParams = [...parsed.searchParams.entries()]
    .filter(([key]) => {
      const lower = key.toLowerCase();
      return !lower.startsWith('utm_') && !TRACKING_QUERY_KEYS.has(lower);
    })
    .sort(([aK, aV], [bK, bV]) => aK.localeCompare(bK) || aV.localeCompare(bV));
  parsed.search = '';
  for (const [key, value] of keptParams) parsed.searchParams.append(key, value);
  return parsed.href;
}

const isAdSearchResult = (result) =>
  isAdSearchResultUrl(result.url) ||
  /\b(sponsored|advertisement|promoted result|exclusive discounts|limited-time offer)\b/i.test(
    `${result.title} ${result.snippet}`,
  );

const isCommerceQuery = (query) =>
  /\b(buy|price|coupon|discount|deal|sale|review|best|cheap|shopping|product)\b/i.test(query);

function isSpammySearchResult(result, query) {
  if (isCommerceQuery(query)) return false;
  if (
    /\b(coupon code|promo code|exclusive deal|limited-time offer|best price|shop now|buy now|sale ends|discount code|cashback|affiliate disclosure)\b/i.test(
      `${result.title} ${result.snippet}`,
    )
  ) {
    return true;
  }
  try {
    const parsed = new URL(result.url);
    return SPAM_HOST_PATTERNS.some((p) => p.test(`${parsed.hostname}${parsed.pathname}`));
  } catch {
    return true;
  }
}

const RELEVANCE_STOP_WORDS = new Set(['a', 'an', 'and', 'current', 'for', 'latest', 'of', 'official', 'the', 'to']);

function relevanceTokens(text) {
  return new Set(
    (String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (token) => token.length > 1 && !RELEVANCE_STOP_WORDS.has(token),
    ),
  );
}

export function isSearchResultRelevant(result, query) {
  const queryTokens = relevanceTokens(query);
  if (queryTokens.size === 0) return true;
  const resultTokens = relevanceTokens(`${result.title} ${result.snippet} ${result.url}`);
  let matches = 0;
  for (const token of queryTokens) {
    if (resultTokens.has(token)) matches += 1;
  }
  return matches >= (queryTokens.size >= 3 ? 2 : 1);
}

function resultHost(rawURL) {
  try {
    return new URL(rawURL).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function passesDomainFilters(result, filters) {
  const host = resultHost(result.url);
  if (filters.includeDomains.length > 0) {
    if (!host || !filters.includeDomains.some((d) => hostMatchesDomain(host, d))) return false;
  }
  if (filters.excludeDomains.length > 0) {
    if (host && filters.excludeDomains.some((d) => hostMatchesDomain(host, d))) return false;
  }
  return true;
}

const emptyFilterStats = () => ({ ads: 0, spam: 0, duplicates: 0, domainFiltered: 0 });

function filterSearchResults(results, maxResults, filters, query) {
  const filtered = [];
  const seenUrls = new Set();
  const stats = emptyFilterStats();
  for (const result of results) {
    const canonicalUrl = canonicalSearchResultUrl(result.url);
    if (!canonicalUrl || isAdSearchResult({ ...result, url: canonicalUrl })) {
      stats.ads++;
      continue;
    }
    const normalized = { ...result, url: canonicalUrl };
    if (!isSearchResultRelevant(normalized, query)) continue;
    if (isSpammySearchResult(normalized, query)) {
      stats.spam++;
      continue;
    }
    if (!passesDomainFilters(normalized, filters)) {
      stats.domainFiltered++;
      continue;
    }
    if (seenUrls.has(canonicalUrl)) {
      stats.duplicates++;
      continue;
    }
    seenUrls.add(canonicalUrl);
    filtered.push(normalized);
    if (filtered.length >= maxResults) break;
  }
  return { results: filtered, stats };
}

function domainScopeSuffix(filters) {
  if (filters.includeDomains.length > 0) {
    return ' ' + filters.includeDomains.map((d) => `site:${d}`).join(' OR ');
  }
  if (filters.excludeDomains.length > 0) {
    return ' ' + filters.excludeDomains.map((d) => `-site:${d}`).join(' ');
  }
  return '';
}

const GOOGLE_QDR = { day: 'd', week: 'w', month: 'm', year: 'y' };
const DDG_DF = { day: 'd', week: 'w', month: 'm', year: 'y' };
const BING_FILTER = { day: 'ex1:"ez1"', week: 'ex1:"ez2"', month: 'ex1:"ez3"' };

function buildSearchRequest(engine, query, filters) {
  const scopedQuery = query + domainScopeSuffix(filters);
  const encoded = encodeURIComponent(scopedQuery);
  const ua = USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
  const time = filters.timeRange;
  const headers = {
    'User-Agent': ua,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
  };
  let url;
  let method = 'GET';
  let body;
  switch (engine) {
    case 'DuckDuckGo':
      url = `https://html.duckduckgo.com/html/?q=${encoded}${time ? `&df=${DDG_DF[time]}` : ''}`;
      break;
    case 'DuckDuckGoLite': {
      url = 'https://lite.duckduckgo.com/lite/';
      method = 'POST';
      const params = new URLSearchParams({ q: scopedQuery });
      if (time) params.set('df', DDG_DF[time]);
      body = params.toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      break;
    }
    case 'Brave':
      url = `https://search.brave.com/search?q=${encoded}&source=web`;
      headers.Accept = 'text/html';
      break;
    case 'Bing':
      url = `https://www.bing.com/search?q=${encoded}&setlang=en-US&cc=US`;
      if (time && BING_FILTER[time]) url += `&filters=${encodeURIComponent(BING_FILTER[time])}`;
      headers.Accept = 'text/html';
      break;
    case 'Google':
      url = `https://www.google.com/search?q=${encoded}&hl=en&gl=us${time ? `&tbs=qdr:${GOOGLE_QDR[time]}` : ''}`;
      break;
  }
  return { url, headers, method, body };
}

function abortableDelay(ms, signal) {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timeout);
      reject(signal.reason);
    };
    const timeout = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function awaitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

function isLoopbackHostname(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.+$/, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (bare === '::1') return true;
  const mappedQuad = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (mappedQuad) return Number(mappedQuad[1]) === 127;
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(bare);
  if (mappedHex) return ((Number.parseInt(mappedHex[1], 16) >> 8) & 0xff) === 127;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) return Number(ipv4[1]) === 127;
  return false;
}

function validateSideSearchBaseUrl(rawBaseUrl, allowLoopback = false) {
  const candidate = rawBaseUrl || 'https://api.anthropic.com';
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('runSideWebSearch rejected invalid credentials.baseUrl');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`runSideWebSearch rejected unsupported baseUrl protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('runSideWebSearch rejected baseUrl containing embedded credentials');
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (loopback) {
    if (!allowLoopback) {
      throw new Error('runSideWebSearch rejected loopback baseUrl (set allowLoopback: true to allow)');
    }
    return parsed.toString().replace(/\/+$/, '');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('runSideWebSearch requires https:// for non-loopback baseUrl');
  }
  if (isBlockedUrl(parsed.toString())) {
    throw new Error('runSideWebSearch rejected private/internal/metadata baseUrl');
  }
  return parsed.toString().replace(/\/+$/, '');
}

async function fetchWithRetry(url, headers, signal, method = 'GET', body, maxAttempts = 2) {
  let lastError = new Error('No attempts made');
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await abortableDelay(250 * 2 ** (attempt - 1), signal);
    let currentUrl = url;
    let currentMethod = method;
    let currentBody = body;
    let nonRetryable = false;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (isBlockedUrl(currentUrl)) {
          nonRetryable = true;
          throw new Error('Redirect blocked — target URL is private/internal or unsupported.');
        }
        const response = await fetch(currentUrl, {
          method: currentMethod,
          headers,
          redirect: 'manual',
          ...(currentBody ? { body: currentBody } : {}),
          signal,
        });
        if (response.status >= 300 && response.status < 400) {
          response.body?.cancel?.().catch(() => undefined);
          const location = response.headers.get('location');
          if (!location) {
            nonRetryable = true;
            throw new Error(`HTTP ${response.status} redirect without Location header`);
          }
          let redirectUrl;
          try {
            redirectUrl = new URL(location, currentUrl).toString();
          } catch {
            nonRetryable = true;
            throw new Error('Invalid redirect Location header');
          }
          if (isBlockedUrl(redirectUrl)) {
            nonRetryable = true;
            throw new Error('Redirect blocked — target URL is private/internal or unsupported.');
          }
          currentUrl = redirectUrl;
          if (response.status === 301 || response.status === 302 || response.status === 303) {
            currentMethod = 'GET';
            currentBody = undefined;
          }
          continue;
        }
        const bytes = await readBoundedBody(response, MAX_SEARCH_RESPONSE_BYTES);
        return { data: new TextDecoder().decode(bytes), statusCode: response.status };
      }
      nonRetryable = true;
      throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (signal?.aborted || nonRetryable || /response too large/i.test(lastError.message)) {
        throw lastError;
      }
    }
  }
  throw lastError;
}

function isRateLimited(statusCode, html) {
  if ([429, 403, 503].includes(statusCode)) return true;
  const lower = html.toLowerCase();
  return RATE_LIMIT_PATTERNS.some((p) => lower.includes(p));
}

function getAttributeValue(html, attribute) {
  const match = html.match(new RegExp(`${attribute}=["']([^"']+)["']`, 'i'));
  return match?.[1] ?? '';
}

function isSponsoredBlock(html) {
  return (
    /\b(Sponsored|Ads?|Promoted)\b/i.test(cleanHTML(html)) ||
    /\b(b_ad|b_adlabel|uEierd|pla-unit|commercial-unit-desktop-top)\b/i.test(html) ||
    /(?:class|id|aria-label|data-testid|data-text-ad)=['"][^'"]*\b(?:ad|ads|sponsored|promoted)\b/i.test(html)
  );
}

function unwrapDDGRedirect(rawURL) {
  if (rawURL.includes('uddg=')) {
    try {
      const uddg = new URL(rawURL, 'https://duckduckgo.com').searchParams.get('uddg');
      if (uddg) return uddg;
    } catch {
      // fall through
    }
  }
  return rawURL.startsWith('//') ? `https:${rawURL}` : rawURL;
}

function unwrapBingRedirect(rawURL) {
  let parsed;
  try {
    parsed = new URL(rawURL, 'https://www.bing.com');
  } catch {
    return rawURL;
  }
  const encodedURL = parsed.searchParams.get('u');
  if (!encodedURL) return parsed.href;
  try {
    const base64URL = encodedURL.startsWith('a1') ? encodedURL.slice(2) : encodedURL;
    return Buffer.from(base64URL, 'base64url').toString('utf8');
  } catch {
    return parsed.href;
  }
}

function unwrapGoogleRedirect(rawURL) {
  let parsed;
  try {
    parsed = new URL(rawURL, 'https://www.google.com');
  } catch {
    return rawURL;
  }
  if (parsed.pathname === '/url') {
    const resultURL = parsed.searchParams.get('q') ?? parsed.searchParams.get('url');
    if (resultURL) return resultURL;
  }
  return parsed.href;
}

function parseDDGResults(html) {
  const results = [];
  const blockRegex = /<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\bresult\b|<\/body>|$)/g;
  for (const block of html.matchAll(blockRegex)) {
    const blockHTML = block[1];
    if (isSponsoredBlock(blockHTML)) continue;
    const linkMatch = blockHTML.match(/<a[^>]*class="[^"]*(?:result__a|result__title)[^"]*"[^>]*>[\s\S]*?<\/a>/i);
    if (!linkMatch) continue;
    const unwrapped = unwrapDDGRedirect(getAttributeValue(linkMatch[0], 'href'));
    const url = canonicalSearchResultUrl(unwrapped) ?? unwrapped;
    const title = cleanHTML(linkMatch[0]);
    const snippetMatch = blockHTML.match(/<[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/i);
    if (url && title) results.push({ title, url, snippet: snippetMatch ? cleanHTML(snippetMatch[1]) : '' });
  }
  if (results.length > 0) return results;
  const fallback = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gs;
  for (const [linkHTML, rawURL, rawTitle] of html.matchAll(fallback)) {
    if (isSponsoredBlock(linkHTML)) continue;
    const unwrapped = unwrapDDGRedirect(rawURL);
    const url = canonicalSearchResultUrl(unwrapped) ?? unwrapped;
    const title = cleanHTML(rawTitle);
    if (url && title) results.push({ title, url, snippet: '' });
  }
  return results;
}

function parseBraveResults(html) {
  const results = [];
  const blockRegex = /<div[^>]*class="snippet[^"]*"[^>]*>(.*?)<\/div>\s*<\/div>/gs;
  const linkRegex = /<a[^>]*href="([^"]*)"[^>]*class="[^"]*result-header[^"]*"[^>]*>(.*?)<\/a>/s;
  const descRegex = /<p[^>]*class="[^"]*snippet-description[^"]*"[^>]*>(.*?)<\/p>/s;
  for (const block of html.matchAll(blockRegex)) {
    const blockHTML = block[1];
    if (isSponsoredBlock(blockHTML)) continue;
    const linkMatch = blockHTML.match(linkRegex);
    if (!linkMatch) continue;
    const url = canonicalSearchResultUrl(linkMatch[1]) ?? linkMatch[1];
    const title = cleanHTML(linkMatch[2]);
    const descMatch = blockHTML.match(descRegex);
    if (url && title) results.push({ title, url, snippet: descMatch ? cleanHTML(descMatch[1]) : '' });
  }
  return results;
}

function parseBingResults(html) {
  const results = [];
  const blockRegex = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<p[^>]*>([\s\S]*?)<\/p>)?[\s\S]*?<\/li>/g;
  for (const [blockHTML, rawURL, rawTitle, rawSnippet = ''] of html.matchAll(blockRegex)) {
    if (isSponsoredBlock(blockHTML)) continue;
    const unwrapped = unwrapBingRedirect(decodeHTMLEntities(rawURL));
    const url = canonicalSearchResultUrl(unwrapped) ?? unwrapped;
    const title = cleanHTML(rawTitle);
    if (url && title) results.push({ title, url, snippet: cleanHTML(rawSnippet) });
  }
  return results;
}

function parseGoogleResults(html) {
  const results = [];
  const regexes = [
    /<div[^>]*class="[^"]*\bg\b[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]*class="[^"]*\bg\b|<\/body>|$)/g,
    /<div[^>]*data-hveid="[^"]+"[^>]*>([\s\S]*?)(?=<div[^>]*data-hveid="[^"]+"|<\/body>|$)/g,
  ];
  for (const regex of regexes) {
    for (const block of html.matchAll(regex)) {
      const blockHTML = block[1];
      if (isSponsoredBlock(blockHTML)) continue;
      const titleMatch = blockHTML.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
      const linkMatch = blockHTML.match(/<a[^>]*href="([^"]+)"[^>]*>/i);
      if (!titleMatch || !linkMatch) continue;
      const snippetMatch = blockHTML.match(
        /<div[^>]*(?:class="[^"]*(?:VwiC3b|yDYNvb)[^"]*"|data-sncf="[^"]*")[^>]*>([\s\S]*?)<\/div>/i,
      );
      const unwrapped = unwrapGoogleRedirect(decodeHTMLEntities(linkMatch[1]));
      const url = canonicalSearchResultUrl(unwrapped) ?? unwrapped;
      const title = cleanHTML(titleMatch[1]);
      if (url && title) results.push({ title, url, snippet: snippetMatch ? cleanHTML(snippetMatch[1]) : '' });
    }
    if (results.length > 0) break;
  }
  return results;
}

const domText = (el) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function parseDOMResults(engine, html) {
  const parseHTML = await loadParseHTML();
  if (!parseHTML) return [];
  const { document } = parseHTML(html);
  const selectors = {
    DuckDuckGo: { links: 'a.result__a', block: '.result', snippet: '.result__snippet' },
    DuckDuckGoLite: { links: 'a.result-link, a.result__a', block: 'tr, .result', snippet: '.result-snippet, .result__snippet' },
    Brave: { links: 'a.result-header', block: '.snippet', snippet: '.snippet-description' },
    Bing: { links: 'li.b_algo h2 a', block: 'li.b_algo', snippet: '.b_caption p, p' },
    Google: { links: 'a:has(h3)', block: '.g, [data-hveid]', snippet: '.VwiC3b, .yDYNvb, [data-sncf]' },
  };
  const config = selectors[engine];
  const results = [];
  for (const link of document.querySelectorAll(config.links)) {
    const block = link.closest(config.block);
    if (block && isSponsoredBlock(block.outerHTML)) continue;
    const rawURL = link.getAttribute('href') ?? '';
    const transformed =
      engine === 'DuckDuckGo' || engine === 'DuckDuckGoLite'
        ? unwrapDDGRedirect(rawURL)
        : engine === 'Bing'
          ? unwrapBingRedirect(rawURL)
          : engine === 'Google'
            ? unwrapGoogleRedirect(rawURL)
            : rawURL;
    const url = canonicalSearchResultUrl(transformed) ?? transformed;
    const title = domText(link.querySelector('h3')) || domText(link);
    const siblingSnippet = link.nextElementSibling?.matches?.(config.snippet) ? link.nextElementSibling : null;
    const snippet = domText(block?.querySelector(config.snippet) ?? siblingSnippet);
    if (url && title) results.push({ title, url, snippet });
  }
  return results;
}

function parseRegexResults(engine, html) {
  switch (engine) {
    case 'DuckDuckGo':
    case 'DuckDuckGoLite':
      return parseDDGResults(html);
    case 'Brave':
      return parseBraveResults(html);
    case 'Bing':
      return parseBingResults(html);
    case 'Google':
      return parseGoogleResults(html);
  }
}

export async function parseSearchResults(engine, html) {
  try {
    const domResults = await parseDOMResults(engine, html);
    if (domResults.length > 0) return domResults;
  } catch {
    // fall through to regex parser
  }
  return parseRegexResults(engine, html);
}

const searchCache = new Map();
const searchesInFlight = new Map();

function searchCacheKey(query, maxResults, filters) {
  return JSON.stringify({
    query: query.trim().replace(/\s+/g, ' ').toLowerCase(),
    maxResults,
    includeDomains: [...filters.includeDomains].sort(),
    excludeDomains: [...filters.excludeDomains].sort(),
    timeRange: filters.timeRange ?? null,
  });
}

function pruneSearchCache(now) {
  for (const [key, entry] of searchCache) {
    if (entry.expiresAt <= now) searchCache.delete(key);
  }
  while (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldestKey = searchCache.keys().next().value;
    if (!oldestKey) break;
    searchCache.delete(oldestKey);
  }
}

export function resetWebSearchCache() {
  searchCache.clear();
  searchesInFlight.clear();
}

async function performSearch(query, maxResults, filters, signal, getNetworkPolicy) {
  for (const engine of ENGINES) {
    try {
      const { url, headers, method, body } = buildSearchRequest(engine, query, filters);
      if (checkNetworkPolicyUrl(url, getNetworkPolicy)) continue;
      const attemptSignal = combinedSignal(signal, ENGINE_ATTEMPT_TIMEOUT_MS);
      const { data: html, statusCode } = await fetchWithRetry(url, headers, attemptSignal, method, body);
      if (isRateLimited(statusCode, html)) continue;
      const results = await parseSearchResults(engine, html);
      const filtered = filterSearchResults(results, maxResults, filters, query);
      if (filtered.results.length > 0) {
        return { results: filtered.results, engine, stats: filtered.stats };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return { results: [], engine: 'DuckDuckGo', stats: emptyFilterStats() };
}

async function cachedSearch(query, maxResults, filters, callerSignal, getNetworkPolicy) {
  const key = searchCacheKey(query, maxResults, filters);
  const now = Date.now();
  pruneSearchCache(now);
  const cached = searchCache.get(key);
  if (cached && cached.expiresAt > now) {
    searchCache.delete(key);
    searchCache.set(key, cached);
    return cached.value;
  }
  let pending = searchesInFlight.get(key);
  if (!pending) {
    const sharedSignal = AbortSignal.timeout(ENGINES.length * ENGINE_ATTEMPT_TIMEOUT_MS);
    pending = performSearch(query, maxResults, filters, sharedSignal, getNetworkPolicy)
      .then((value) => {
        if (value.results.length > 0) {
          pruneSearchCache(Date.now());
          searchCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, value });
        }
        return value;
      })
      .finally(() => searchesInFlight.delete(key));
    searchesInFlight.set(key, pending);
  }
  return await awaitWithSignal(pending, callerSignal);
}

const searchParameters = z
  .object({
    query: z.string().describe('Search query'),
    max_results: z.number().optional().describe('Max results to return (default: 5, max: 20)'),
    include_domains: z
      .array(z.string())
      .optional()
      .describe('Only return results from these domains (mutually exclusive with exclude_domains)'),
    exclude_domains: z
      .array(z.string())
      .optional()
      .describe('Drop results from these domains (mutually exclusive with include_domains)'),
    time_range: z
      .enum(['day', 'week', 'month', 'year'])
      .optional()
      .describe('Restrict results to a recency window'),
  })
  .refine((v) => !(v.include_domains?.length && v.exclude_domains?.length), {
    message: 'include_domains and exclude_domains are mutually exclusive.',
  });

function filtersFooter(filters) {
  const parts = [];
  if (filters.includeDomains.length > 0) parts.push(`site:${filters.includeDomains.join(',')}`);
  if (filters.excludeDomains.length > 0) parts.push(`-site:${filters.excludeDomains.join(',')}`);
  if (filters.timeRange) parts.push(`past ${filters.timeRange}`);
  return parts.length > 0 ? ` · ${parts.join(' · ')}` : '';
}

function statsFooter(stats) {
  const parts = [];
  if (stats.ads > 0) parts.push(`filtered ${stats.ads} ad${stats.ads === 1 ? '' : 's'}`);
  if (stats.spam > 0) parts.push(`filtered ${stats.spam} spam result${stats.spam === 1 ? '' : 's'}`);
  if (stats.duplicates > 0) parts.push(`${stats.duplicates} duplicate${stats.duplicates === 1 ? '' : 's'}`);
  if (stats.domainFiltered > 0) parts.push(`filtered ${stats.domainFiltered} by domain`);
  return parts.length > 0 ? ` · ${parts.join(' · ')}` : '';
}

/** Create the BuddyOS-native `web_search` tool. */
export function createWebSearchTool(getNetworkPolicy, sideSearch) {
  return {
    name: 'web_search',
    description:
      'Search the web and return results. Use for current information, recent events, or facts ' +
      'beyond your knowledge cutoff. Supports include_domains / exclude_domains scoping (mutually ' +
      'exclusive) and a time_range recency filter (day|week|month|year).',
    parameters: searchParameters,
    async execute(args, context) {
      const maxResults = Math.min(args.max_results ?? 5, 20);
      const filters = {
        includeDomains: normalizeDomains(args.include_domains),
        excludeDomains: normalizeDomains(args.exclude_domains),
        ...(args.time_range ? { timeRange: args.time_range } : {}),
      };
      const signal = context?.signal;
      if (sideSearch) {
        try {
          const side = await sideSearch({
            query: args.query,
            maxResults,
            includeDomains: filters.includeDomains,
            excludeDomains: filters.excludeDomains,
            ...(filters.timeRange ? { timeRange: filters.timeRange } : {}),
            signal,
          });
          if (side) {
            return {
              content: side.text,
              details: { engine: 'anthropic', model: side.model, usage: side.usage },
            };
          }
        } catch (error) {
          signal?.throwIfAborted();
        }
      }

      const { results, engine, stats } = await cachedSearch(args.query, maxResults, filters, signal, getNetworkPolicy);
      if (results.length === 0) {
        const policy = typeof getNetworkPolicy === 'function' ? getNetworkPolicy() : getNetworkPolicy;
        if (policy?.mode === 'allowlist') {
          const allowed = policy.allow?.length > 0 ? policy.allow.join(', ') : '(none)';
          return (
            `No search results: every search engine host is blocked by the network allowlist ` +
            `(allowed: ${allowed}), or the engines returned nothing. Ask the user to add a ` +
            `search engine host to the networkAllow setting.`
          );
        }
        return `No search results found for: "${args.query}". All search engines were unavailable or returned no results.`;
      }

      let output = `Web search results for: "${args.query}"\n\n`;
      for (let i = 0; i < results.length; i++) {
        output += `${i + 1}. [${results[i].title}](${results[i].url})\n`;
        if (results[i].snippet) output += `   ${results[i].snippet}\n`;
        output += '\n';
      }
      output += `(${results.length} results from ${engine}${statsFooter(stats)}${filtersFooter(filters)})`;
      return output;
    },
  };
}

// ── Side search via Anthropic server web_search tool (native fetch) ─────────

function hitsOf(block) {
  if (block?.type !== 'web_search_tool_result') return [];
  const content = block.content;
  if (!Array.isArray(content)) {
    const code = content?.error_code;
    throw new Error(`web search failed: ${typeof code === 'string' ? code : 'unknown error'}`);
  }
  const hits = [];
  for (const item of content) {
    if (item?.type !== 'web_search_result' || typeof item.url !== 'string') continue;
    hits.push({
      title: typeof item.title === 'string' ? item.title : item.url,
      url: item.url,
      ...(typeof item.page_age === 'string' ? { pageAge: item.page_age } : {}),
    });
  }
  return hits;
}

export function formatSideSearch(query, hits, summary, maxResults) {
  const shown = hits.slice(0, maxResults);
  let out = `Web search results for: "${query}"\n\n`;
  shown.forEach((hit, i) => {
    out += `${i + 1}. [${hit.title}](${hit.url})${hit.pageAge ? ` · ${hit.pageAge}` : ''}\n`;
  });
  const trimmed = String(summary ?? '').trim();
  if (trimmed) {
    const capped = trimmed.length > SUMMARY_MAX_CHARS ? `${trimmed.slice(0, SUMMARY_MAX_CHARS)}…` : trimmed;
    out += `\nSummary of the results:\n${capped}\n`;
  }
  out += `\n(${shown.length} results via Anthropic web search; open a page with web_fetch for details)`;
  return out;
}

/**
 * Run Anthropic's server-side web_search tool directly via native fetch(),
 * keeping raw search result pages out of the main model's context.
 */
export async function runSideWebSearch(request, credentials) {
  if (!credentials?.apiKey) {
    throw new Error('runSideWebSearch requires credentials.apiKey');
  }
  const base = validateSideSearchBaseUrl(credentials.baseUrl, credentials.allowLoopback === true);
  const endpoint = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;

  const searchTool = {
    type: 'web_search_20250305',
    name: 'web_search',
    max_uses: 1,
    ...(request.includeDomains?.length > 0 ? { allowed_domains: request.includeDomains } : {}),
    ...(request.excludeDomains?.length > 0 ? { blocked_domains: request.excludeDomains } : {}),
  };
  const recency = request.timeRange ? ` Prefer results from the past ${request.timeRange}.` : '';
  const body = {
    model: SIDE_SEARCH_MODEL,
    max_tokens: 1_024,
    messages: [
      {
        role: 'user',
        content:
          `Search the web once for: ${request.query}${recency}\n\n` +
          'Then state, in at most 150 words, the facts from the results that answer the query, ' +
          'naming the result title each fact comes from. No preamble.',
      },
    ],
    tools: [searchTool],
  };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': credentials.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: combinedSignal(request.signal, REQUEST_TIMEOUT_MS),
  });

  if (response.status >= 300 && response.status < 400) {
    try {
      await response.body?.cancel?.();
    } catch {
      // ignore cancel errors
    }
    throw new Error(
      `Anthropic side search redirect blocked (HTTP ${response.status}) to prevent forwarding credentials.`,
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const safeErr = errText
      ? redactText(errText, { secrets: [credentials.apiKey] }).slice(0, 200)
      : '';
    throw new Error(`Anthropic side search failed (HTTP ${response.status})${safeErr ? `: ${safeErr}` : ''}`);
  }

  const data = await response.json();
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const hits = [];
  let summary = '';
  for (const part of blocks) {
    if (part?.type === 'web_search_tool_result') hits.push(...hitsOf(part));
    else if (part?.type === 'text' && typeof part.text === 'string') summary += part.text;
  }

  const inputTokens = Number(data?.usage?.input_tokens ?? 0);
  const outputTokens = Number(data?.usage?.output_tokens ?? 0);
  const cacheRead = Number(data?.usage?.cache_read_input_tokens ?? 0);
  const usage = {
    inputTokens,
    outputTokens,
    ...(cacheRead > 0 ? { cacheRead } : {}),
  };

  return {
    text: formatSideSearch(request.query, hits, summary, request.maxResults ?? 5),
    usage,
    model: SIDE_SEARCH_MODEL,
  };
}
