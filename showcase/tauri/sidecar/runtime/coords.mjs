// BuddyOS-native coordinate scale detection and conversion helpers
// (drop-in replacement for @kenkaiiii/gg-core pointScale).
// Zero external dependencies.

const NORM1000_PATTERN = /qwen3[-_.]?vl|qwen3[._]?[56](?![\d])/i;

/**
 * The coordinate scale a vision model answers in, from its id.
 * Works on bare ids (`qwen3-vl:8b`), local ids (`local/lmstudio/qwen/qwen3.5-27b`),
 * and OpenRouter ids (`qwen/qwen3-vl-32b-instruct`).
 * @param {string} modelId
 * @returns {'pixels' | 'norm1000'}
 */
export function pointScale(modelId) {
  return NORM1000_PATTERN.test(String(modelId ?? '')) ? 'norm1000' : 'pixels';
}

/** Return true when `scale` is a finite number strictly greater than 0. */
export function isValidScale(scale) {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0;
}

/**
 * Validate a display scale factor (e.g. 1, 1.25, 1.5, 2).
 * Rejects `<= 0`, `NaN`, `Infinity`, and non-numbers with a RangeError unless `fallback` is given.
 */
export function validateScale(scale, fallback) {
  if (isValidScale(scale)) return scale;
  if (arguments.length >= 2) return fallback;
  throw new RangeError(`Invalid display scale: ${String(scale)} (expected a finite number > 0)`);
}

function validatePoint(point) {
  if (!point || typeof point !== 'object') {
    throw new TypeError('Invalid coordinate point (expected { x, y })');
  }
  const { x, y } = point;
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    throw new RangeError(`Invalid coordinate values: (${String(x)}, ${String(y)})`);
  }
  return { x, y };
}

/**
 * Convert a logical point `{ x, y }` to physical pixels for a given display scale.
 * Preserves negative coordinates for monitors positioned left of or above the primary display.
 */
export function logicalToPhysical(point, scale) {
  const { x, y } = validatePoint(point);
  const s = validateScale(scale);
  return {
    x: Math.round(x * s),
    y: Math.round(y * s),
  };
}

/**
 * Convert a physical pixel point `{ x, y }` to logical coordinates for a given display scale.
 * Preserves negative coordinates for multi-monitor layouts.
 */
export function physicalToLogical(point, scale) {
  const { x, y } = validatePoint(point);
  const s = validateScale(scale);
  return {
    x: x / s,
    y: y / s,
  };
}

/**
 * Deterministically convert a point from one monitor's local coordinate space to another's.
 * Each monitor descriptor specifies `{ x, y, scale }` where `(x, y)` is the monitor's logical
 * origin in the virtual desktop (may be negative) and `scale` is its DPI scale factor.
 */
export function convertMonitorPoint(point, fromMonitor, toMonitor) {
  const { x, y } = validatePoint(point);
  const fromOrigin = validatePoint(fromMonitor);
  const toOrigin = validatePoint(toMonitor);
  const fromScale = validateScale(fromMonitor.scale ?? 1);
  const toScale = validateScale(toMonitor.scale ?? 1);

  const virtualX = fromOrigin.x + x / fromScale;
  const virtualY = fromOrigin.y + y / fromScale;

  return {
    x: Math.round((virtualX - toOrigin.x) * toScale),
    y: Math.round((virtualY - toOrigin.y) * toScale),
  };
}
