// BuddyOS Awakening — Local Camera-Based Awakening Verification.
// PRIVACY INVARIANTS:
// - Camera activation is strictly limited to an authorized, clamped scheduled awakening window.
// - Explicit user permission is required; defaults to disabled/denied.
// - Zero cloud video uploads, zero continuous recording, zero frame persistence to disk.
// - Visible indicator state is emitted whenever the camera window opens/closes (rollback on throw).
// - CPU-capable pure-JS motion/posture analyzer with pluggable local pose-model adapter.

export const VISION_STATE = Object.freeze({
  NO_PERSON: 'no_person',
  PERSON_INACTIVE: 'person_inactive',
  PERSON_MOVING: 'person_moving',
  PERSON_SITTING_UP: 'person_sitting_up',
  PERSON_STANDING: 'person_standing',
  PERSON_LEFT_VIEW: 'person_left_view',
  CAMERA_UNAVAILABLE: 'camera_unavailable',
  PERMISSION_DENIED: 'permission_denied',
});

const MIN_WINDOW_MS = 1_000;
const MAX_WINDOW_MS = 30 * 60_000;
const RAW_MEDIA_KEYS = new Set(['frame', 'pixels', 'image', 'dataUrl', 'rawFrame', 'buffer']);

function stripRawMedia(obj) {
  const clean = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (!RAW_MEDIA_KEYS.has(k)) clean[k] = v;
  }
  return clean;
}

/**
 * Analyze a lightweight grayscale frame (Uint8Array of width*height luma values)
 * against a baseline/previous frame using pure-JS CPU math.
 */
export function analyzeFramePair(prevFrame, currFrame, { width, height, threshold = 22 } = {}) {
  if (
    !prevFrame || !currFrame ||
    !Number.isInteger(width) || width <= 0 || width > 4096 ||
    !Number.isInteger(height) || height <= 0 || height > 4096
  ) {
    return { motionRatio: 0, activePixels: 0, centroidY: null, bboxHeightRatio: 0, bboxWidthRatio: 0 };
  }
  const total = width * height;
  if (prevFrame.length < total || currFrame.length < total || prevFrame.length !== currFrame.length) {
    return { motionRatio: 0, activePixels: 0, centroidY: null, bboxHeightRatio: 0, bboxWidthRatio: 0 };
  }
  const safeThreshold = Number.isFinite(threshold) && threshold >= 0 ? threshold : 22;

  const step = Math.max(1, Math.floor(Math.min(width, height) / 160));
  let active = 0;
  let sampled = 0;
  let sumY = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y += step) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += step) {
      sampled++;
      const diff = Math.abs(currFrame[rowOff + x] - prevFrame[rowOff + x]);
      if (diff >= safeThreshold) {
        active++;
        sumY += y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (active === 0) {
    return { motionRatio: 0, activePixels: 0, centroidY: null, bboxHeightRatio: 0, bboxWidthRatio: 0 };
  }

  return {
    motionRatio: active / Math.max(1, sampled),
    activePixels: active,
    centroidY: (sumY / active) / height,
    bboxHeightRatio: (maxY - minY + 1) / height,
    bboxWidthRatio: (maxX - minX + 1) / width,
  };
}

/**
 * Classify awakening posture/movement state from structured observation metrics.
 */
export function classifyVisionState(obs = {}, { wasPersonPresent = false } = {}) {
  if (obs.permissionDenied) return VISION_STATE.PERMISSION_DENIED;
  if (obs.cameraUnavailable) return VISION_STATE.CAMERA_UNAVAILABLE;

  const personDetected = obs.personDetected === true;
  if (!personDetected) {
    return wasPersonPresent ? VISION_STATE.PERSON_LEFT_VIEW : VISION_STATE.NO_PERSON;
  }

  if (obs.pose === 'standing') return VISION_STATE.PERSON_STANDING;
  if (obs.pose === 'sitting_up' || obs.pose === 'sitting') return VISION_STATE.PERSON_SITTING_UP;

  const motion = Number(obs.motionRatio ?? 0);
  const verticalShift = Number(obs.verticalShift ?? 0);
  const bboxAspect = Number(obs.bboxAspect ?? 0);

  if (bboxAspect >= 1.75 && obs.centroidY != null && obs.centroidY <= 0.55 && motion >= 0.015) {
    return VISION_STATE.PERSON_STANDING;
  }
  if ((verticalShift >= 0.10 || (obs.centroidY != null && obs.centroidY <= 0.58 && bboxAspect >= 1.15)) && motion >= 0.02) {
    return VISION_STATE.PERSON_SITTING_UP;
  }
  if (motion >= 0.025) {
    return VISION_STATE.PERSON_MOVING;
  }
  return VISION_STATE.PERSON_INACTIVE;
}

export class LocalCameraVerifier {
  #cloudUploadAllowed = false;
  #continuousRecordingAllowed = false;

  constructor({
    permissionGranted = false,
    localModelAdapter = null,
    onIndicatorChange = null,
    bedExitCountsAsAwake = true,
    nowFn = () => Date.now(),
  } = {}) {
    this.permissionGranted = Boolean(permissionGranted);
    this.localModelAdapter = localModelAdapter;
    this.onIndicatorChange = onIndicatorChange;
    this.bedExitCountsAsAwake = bedExitCountsAsAwake;
    this.nowFn = nowFn;
    this.active = false;
    this.authorizedWindow = null;
    this.lastState = VISION_STATE.NO_PERSON;
    this.wasPersonPresent = false;
    this.baselineCentroidY = null;
    this.history = [];
  }

  setPermission(granted) {
    this.permissionGranted = Boolean(granted);
    if (!this.permissionGranted && this.active) {
      this.closeWindow('permission_revoked');
    }
    return this.permissionGranted;
  }

  isWithinWindow(nowMs = this.nowFn()) {
    if (!this.authorizedWindow) return false;
    return nowMs >= this.authorizedWindow.startMs && nowMs <= this.authorizedWindow.endMs;
  }

  openWindow({ alarmId, startMs = this.nowFn(), durationMs = 20 * 60_000 } = {}) {
    if (!this.permissionGranted) {
      this.lastState = VISION_STATE.PERMISSION_DENIED;
      return { ok: false, state: VISION_STATE.PERMISSION_DENIED, indicatorOn: false };
    }
    if (!alarmId || typeof alarmId !== 'string') {
      return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'missing_alarm_id', indicatorOn: false };
    }
    const safeStart = Number.isFinite(startMs) ? startMs : this.nowFn();
    const safeDuration = Number.isFinite(durationMs)
      ? Math.max(MIN_WINDOW_MS, Math.min(MAX_WINDOW_MS, durationMs))
      : 20 * 60_000;

    if (this.active) {
      this.closeWindow('superseded');
    }

    this.authorizedWindow = { alarmId, startMs: safeStart, endMs: safeStart + safeDuration };
    this.wasPersonPresent = false;
    this.baselineCentroidY = null;
    this.history = [];

    if (typeof this.onIndicatorChange === 'function') {
      try {
        this.onIndicatorChange({ on: true, alarmId, mode: 'local_only_no_recording' });
      } catch (err) {
        this.authorizedWindow = null;
        this.active = false;
        return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'indicator_failed', indicatorOn: false, error: String(err?.message || err) };
      }
    }

    this.active = true;
    return {
      ok: true,
      indicatorOn: true,
      alarmId,
      localOnly: true,
      recording: this.#continuousRecordingAllowed,
      cloudUpload: this.#cloudUploadAllowed,
      expiresAt: new Date(this.authorizedWindow.endMs).toISOString(),
    };
  }

  closeWindow(reason = 'completed') {
    const wasActive = this.active;
    this.active = false;
    this.authorizedWindow = null;
    this.baselineCentroidY = null;
    this.wasPersonPresent = false;
    this.history = [];
    if (wasActive && typeof this.onIndicatorChange === 'function') {
      try {
        this.onIndicatorChange({ on: false, reason });
      } catch {}
    }
    return { ok: true, indicatorOn: false, reason };
  }

  /**
   * Process a single local observation (either structured metrics or local pose output).
   * Strictly rejects calls outside an authorized awakening window or without permission.
   */
  async evaluate(obs = {}) {
    const nowMs = this.nowFn();
    if (!this.permissionGranted) {
      return { ok: false, state: VISION_STATE.PERMISSION_DENIED, awakeConfidence: 0, verified: false };
    }
    if (!this.active || !this.isWithinWindow(nowMs)) {
      if (this.active) this.closeWindow('window_expired');
      return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'outside_authorized_window', awakeConfidence: 0, verified: false };
    }

    const base = stripRawMedia(obs);
    let enriched = { ...base };
    if (typeof this.localModelAdapter === 'function') {
      const modelOut = await this.localModelAdapter(base);
      if (modelOut && typeof modelOut === 'object') {
        const safeOut = stripRawMedia(modelOut);
        enriched = {
          ...enriched,
          ...safeOut,
          // Never allow adapter output to clear denial/unavailability flags
          permissionDenied: Boolean(base.permissionDenied || safeOut.permissionDenied),
          cameraUnavailable: Boolean(base.cameraUnavailable || safeOut.cameraUnavailable),
        };
      }
    }

    if (enriched.centroidY != null && this.baselineCentroidY == null && enriched.personDetected) {
      this.baselineCentroidY = enriched.centroidY;
    }
    if (enriched.centroidY != null && this.baselineCentroidY != null && enriched.verticalShift == null) {
      enriched.verticalShift = this.baselineCentroidY - enriched.centroidY;
    }

    const state = classifyVisionState(enriched, { wasPersonPresent: this.wasPersonPresent });
    if (
      state === VISION_STATE.PERSON_INACTIVE ||
      state === VISION_STATE.PERSON_MOVING ||
      state === VISION_STATE.PERSON_SITTING_UP ||
      state === VISION_STATE.PERSON_STANDING
    ) {
      this.wasPersonPresent = true;
    }

    this.lastState = state;
    this.history.push({ at: nowMs, state });
    if (this.history.length > 30) this.history.shift();

    const scoreMap = {
      [VISION_STATE.NO_PERSON]: 0.0,
      [VISION_STATE.PERSON_INACTIVE]: 0.05,
      [VISION_STATE.PERSON_MOVING]: 0.35,
      [VISION_STATE.PERSON_SITTING_UP]: 0.72,
      [VISION_STATE.PERSON_STANDING]: 0.95,
      [VISION_STATE.PERSON_LEFT_VIEW]: this.bedExitCountsAsAwake ? 0.80 : 0.25,
      [VISION_STATE.CAMERA_UNAVAILABLE]: 0.0,
      [VISION_STATE.PERMISSION_DENIED]: 0.0,
    };

    const awakeConfidence = scoreMap[state] ?? 0;
    const verified =
      state === VISION_STATE.PERSON_STANDING ||
      (this.bedExitCountsAsAwake && state === VISION_STATE.PERSON_LEFT_VIEW);

    return {
      ok: true,
      state,
      awakeConfidence,
      verified,
      indicatorOn: this.active,
      localOnly: true,
      recording: this.#continuousRecordingAllowed,
      cloudUpload: this.#cloudUploadAllowed,
    };
  }

  getPrivacyStatus() {
    return {
      permissionGranted: this.permissionGranted,
      cameraActive: this.active,
      indicatorOn: this.active,
      localOnly: true,
      cloudUploadAllowed: this.#cloudUploadAllowed,
      continuousRecordingAllowed: this.#continuousRecordingAllowed,
      lastState: this.lastState,
      windowExpiresAt: this.authorizedWindow ? new Date(this.authorizedWindow.endMs).toISOString() : null,
    };
  }
}
