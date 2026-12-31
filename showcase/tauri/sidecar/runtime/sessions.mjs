// Lightweight in-memory + atomic JSON-backed session persistence for BuddyOS.
// No external DB, disposable-path friendly, strips large binary/screenshot blobs
// before saving, redacts secrets, and bounds stored message history.
// Zero external dependencies.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactValue } from './redact.mjs';

export const SESSION_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_MESSAGES = 200;
export const DEFAULT_MAX_BLOB_CHARS = 2048;
export const DEFAULT_MAX_STRING_CHARS = 128 * 1024;

const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DATA_URL_RE = /^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,/i;
const BASE64_ONLY_RE = /^[A-Za-z0-9+/=\r\n]+$/;
const BLOB_FIELD_NAMES = new Set([
  'screenshot',
  'image',
  'images',
  'blob',
  'bytes',
  'buffer',
  'base64',
  'inlineData',
  'audio',
  'video',
  'frame',
  'thumbnail',
  'png',
  'jpeg',
  'webp',
]);

export function isValidSessionId(id) {
  if (typeof id !== 'string' || !SESSION_ID_RE.test(id)) return false;
  if (id.includes('..')) return false;
  return true;
}

function assertValidSessionId(id) {
  if (!isValidSessionId(id)) {
    throw new TypeError(`Invalid session id: "${String(id)}".`);
  }
}

function isBinaryObject(value) {
  return (
    Buffer.isBuffer(value) ||
    value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  );
}

function binaryByteLength(value) {
  if (Buffer.isBuffer(value)) return value.length;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return 0;
}

function stripStringBlob(str, { fieldName = '', maxBlobChars = DEFAULT_MAX_BLOB_CHARS, maxStringChars = DEFAULT_MAX_STRING_CHARS } = {}) {
  const dataUrlMatch = DATA_URL_RE.exec(str);
  if (dataUrlMatch) {
    const mime = dataUrlMatch[1] || 'application/octet-stream';
    const isBase64 = Boolean(dataUrlMatch[2]);
    if (isBase64 && (str.length >= 256 || /^(?:image|audio|video)\//i.test(mime) || mime === 'application/octet-stream')) {
      return `[stripped data URL: ${mime}, ${str.length} chars]`;
    }
  }

  if (
    str.length >= maxBlobChars &&
    (BLOB_FIELD_NAMES.has(fieldName) || BASE64_ONLY_RE.test(str.slice(0, Math.min(str.length, 4096))))
  ) {
    const looksBase64 = BASE64_ONLY_RE.test(str);
    if (looksBase64 || BLOB_FIELD_NAMES.has(fieldName)) {
      return `[stripped blob: ${str.length} chars]`;
    }
  }

  if (str.length > maxStringChars) {
    return `${str.slice(0, maxStringChars)}[truncated: ${str.length - maxStringChars} chars]`;
  }

  return str;
}

/**
 * Recursively strip large binary/screenshot/base64 blobs from any message or value
 * without mutating the source object.
 */
export function stripBinaryBlobs(value, options = {}, _fieldName = '', _seen = new WeakSet(), _depth = 0) {
  const maxBlobChars = options.maxBlobChars ?? DEFAULT_MAX_BLOB_CHARS;
  const maxStringChars = options.maxStringChars ?? DEFAULT_MAX_STRING_CHARS;
  const maxDepth = options.maxDepth ?? 20;

  if (typeof value === 'string') {
    return stripStringBlob(value, { fieldName: _fieldName, maxBlobChars, maxStringChars });
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (isBinaryObject(value)) {
    return `[stripped binary: ${binaryByteLength(value)} bytes]`;
  }
  if (_seen.has(value)) {
    return '[CIRCULAR]';
  }
  if (_depth >= maxDepth) {
    return '[DEPTH_LIMIT]';
  }
  if (value instanceof Date) {
    return value.toISOString();
  }

  _seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => stripBinaryBlobs(item, options, _fieldName, _seen, _depth + 1));
    }

    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (k === 'type' && (v === 'image' || v === 'image_url') && value.source?.type === 'base64') {
        out[k] = v;
        continue;
      }
      if (k === 'data' && value.type === 'base64' && typeof v === 'string' && v.length >= 128) {
        out[k] = `[stripped base64: ${v.length} chars]`;
        continue;
      }
      out[k] = stripBinaryBlobs(v, options, k, _seen, _depth + 1);
    }
    return out;
  } finally {
    _seen.delete(value);
  }
}

/**
 * Prepare a message for persistence: strip large binary/screenshot blobs
 * and optionally redact secrets.
 */
export function sanitizeMessageForStorage(message, options = {}) {
  const stripped = stripBinaryBlobs(message, options);
  if (options.redact === false) {
    return stripped;
  }
  return redactValue(stripped, options.redactOptions);
}

function boundMessages(messages, maxMessages, preserveSystem) {
  if (!Array.isArray(messages)) return [];
  if (messages.length <= maxMessages) return messages.slice();
  if (maxMessages <= 1) return messages.slice(-1);

  if (preserveSystem && messages[0]?.role === 'system') {
    return [messages[0], ...messages.slice(-(maxMessages - 1))];
  }
  return messages.slice(-maxMessages);
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function atomicWriteJsonSync(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = JSON.stringify(data, null, 2);
  try {
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw err;
  }
}

/**
 * Lightweight in-memory + atomic JSON-backed session store.
 * If `dir` is omitted or null, operates purely in memory.
 */
export class SessionStore {
  constructor({
    dir = null,
    maxMessages = DEFAULT_MAX_MESSAGES,
    maxBlobChars = DEFAULT_MAX_BLOB_CHARS,
    maxStringChars = DEFAULT_MAX_STRING_CHARS,
    preserveSystem = true,
    redact = true,
    redactOptions = undefined,
    autoSave = false,
    clock = () => Date.now(),
  } = {}) {
    if (!Number.isInteger(maxMessages) || maxMessages < 1) {
      throw new RangeError('maxMessages must be a positive integer.');
    }
    this._dir = dir ? path.resolve(dir) : null;
    this._maxMessages = maxMessages;
    this._maxBlobChars = maxBlobChars;
    this._maxStringChars = maxStringChars;
    this._preserveSystem = preserveSystem;
    this._redact = redact;
    this._redactOptions = redactOptions;
    this._autoSave = autoSave;
    this._clock = clock;
    /** @type {Map<string, object>} */
    this._sessions = new Map();
  }

  get dir() {
    return this._dir;
  }

  get maxMessages() {
    return this._maxMessages;
  }

  _filePath(id) {
    assertValidSessionId(id);
    if (!this._dir) return null;
    const resolved = path.resolve(this._dir, `${id}.json`);
    const prefix = this._dir.endsWith(path.sep) ? this._dir : `${this._dir}${path.sep}`;
    if (!resolved.startsWith(prefix)) {
      throw new Error(`Session path escapes storage directory for id "${id}".`);
    }
    return resolved;
  }

  _sanitize(msg) {
    return sanitizeMessageForStorage(msg, {
      maxBlobChars: this._maxBlobChars,
      maxStringChars: this._maxStringChars,
      redact: this._redact,
      redactOptions: this._redactOptions,
    });
  }

  _ensure(id, metadata = {}) {
    assertValidSessionId(id);
    let session = this._sessions.get(id);
    if (!session) {
      const now = this._clock();
      session = {
        version: SESSION_SCHEMA_VERSION,
        id,
        createdAt: now,
        updatedAt: now,
        metadata: this._sanitize(metadata ?? {}),
        messages: [],
      };
      this._sessions.set(id, session);
    }
    return session;
  }

  create(id = `sess_${crypto.randomBytes(6).toString('hex')}`, metadata = {}) {
    assertValidSessionId(id);
    const now = this._clock();
    const session = {
      version: SESSION_SCHEMA_VERSION,
      id,
      createdAt: now,
      updatedAt: now,
      metadata: this._sanitize(metadata ?? {}),
      messages: [],
    };
    this._sessions.set(id, session);
    if (this._autoSave && this._dir) {
      this.save(id);
    }
    return cloneJson(session);
  }

  has(id) {
    if (!isValidSessionId(id)) return false;
    if (this._sessions.has(id)) return true;
    if (!this._dir) return false;
    return fs.existsSync(this._filePath(id));
  }

  get(id) {
    assertValidSessionId(id);
    const session = this._sessions.get(id);
    return session ? cloneJson(session) : null;
  }

  getMessages(id) {
    assertValidSessionId(id);
    const session = this._sessions.get(id);
    return session ? cloneJson(session.messages) : [];
  }

  append(id, message) {
    const session = this._ensure(id);
    const sanitized = this._sanitize(message);
    session.messages.push(sanitized);
    session.messages = boundMessages(session.messages, this._maxMessages, this._preserveSystem);
    session.updatedAt = this._clock();
    if (this._autoSave && this._dir) {
      this.save(id);
    }
    return cloneJson(sanitized);
  }

  setMessages(id, messages) {
    if (!Array.isArray(messages)) {
      throw new TypeError('messages must be an array.');
    }
    const session = this._ensure(id);
    const sanitized = messages.map((msg) => this._sanitize(msg));
    session.messages = boundMessages(sanitized, this._maxMessages, this._preserveSystem);
    session.updatedAt = this._clock();
    if (this._autoSave && this._dir) {
      this.save(id);
    }
    return cloneJson(session.messages);
  }

  save(id) {
    assertValidSessionId(id);
    const session = this._sessions.get(id);
    if (!session) {
      throw new Error(`Session not found: "${id}".`);
    }
    if (!this._dir) {
      return { saved: false, reason: 'in_memory', messageCount: session.messages.length };
    }
    session.messages = boundMessages(
      session.messages.map((msg) => this._sanitize(msg)),
      this._maxMessages,
      this._preserveSystem,
    );
    session.updatedAt = this._clock();
    const filePath = this._filePath(id);
    atomicWriteJsonSync(filePath, session);
    return { saved: true, path: filePath, messageCount: session.messages.length };
  }

  load(id) {
    assertValidSessionId(id);
    if (!this._dir) {
      return this.get(id);
    }
    const filePath = this._filePath(id);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.messages)) {
      throw new Error(`Corrupt session file for id "${id}".`);
    }
    const restored = {
      version: typeof parsed.version === 'number' ? parsed.version : SESSION_SCHEMA_VERSION,
      id,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : this._clock(),
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : this._clock(),
      metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {},
      messages: boundMessages(
        parsed.messages.map((msg) => this._sanitize(msg)),
        this._maxMessages,
        this._preserveSystem,
      ),
    };
    this._sessions.set(id, restored);
    return cloneJson(restored);
  }

  restore(id) {
    return this.load(id);
  }

  delete(id) {
    assertValidSessionId(id);
    const hadMem = this._sessions.delete(id);
    let hadDisk = false;
    if (this._dir) {
      const filePath = this._filePath(id);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        hadDisk = true;
      }
    }
    return hadMem || hadDisk;
  }

  list() {
    const ids = new Set(this._sessions.keys());
    if (this._dir && fs.existsSync(this._dir)) {
      for (const entry of fs.readdirSync(this._dir)) {
        if (entry.endsWith('.json') && !entry.startsWith('.')) {
          const id = entry.slice(0, -5);
          if (isValidSessionId(id)) ids.add(id);
        }
      }
    }
    return [...ids].sort();
  }

  clear(id = undefined) {
    if (id !== undefined) {
      assertValidSessionId(id);
      const session = this._sessions.get(id);
      if (session) {
        session.messages = [];
        session.updatedAt = this._clock();
      }
      return;
    }
    this._sessions.clear();
  }
}

export function createSessionStore(options = {}) {
  return new SessionStore(options);
}
