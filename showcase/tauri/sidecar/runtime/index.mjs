// Public BuddyOS-native runtime API surface.
// Stable re-exports only; no circular imports.

export { GGAIError, ProviderError, serializeError } from './errors.mjs';
export {
  REDACTION_MARKER,
  environmentSecrets,
  isSensitiveKey,
  redactObject,
  redactText,
  redactValue,
} from './redact.mjs';
export {
  convertMonitorPoint,
  isValidScale,
  logicalToPhysical,
  physicalToLogical,
  pointScale,
  validateScale,
} from './coords.mjs';
export { resolveToolSchema, zodToJsonSchema } from './schema.mjs';
export {
  MAX_FETCH_LENGTH,
  SIDE_SEARCH_MODEL,
  createWebFetchTool,
  createWebSearchTool,
  htmlToCleanText,
  isBlockedUrl,
  readBoundedBody,
  resetWebSearchCache,
  runSideWebSearch,
  sliceHead,
  stripInvisibleUnicode,
} from './web.mjs';
