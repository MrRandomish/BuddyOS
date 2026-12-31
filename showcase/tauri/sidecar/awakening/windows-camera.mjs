// BuddyOS Awakening — Real Windows Camera Discovery & Local-Only Capture Adapter.
// PRIVACY INVARIANTS:
// - Explicit user permission required before activating camera.
// - Never uploads frames to cloud providers, never continuously records video.
// - Emits visible indicator state on start/stop.
// - Gracefully detects absence of camera / capture backend and reports honestly.
//
// ACCURACY NOTE:
// Built-in pure-JS frame differencing detects motion, vertical centroid shift, and
// bounding-box aspect ratio. It is NOT a neural human skeleton pose estimator.
// For higher-accuracy pose estimation, plug a local ONNX/MediaPipe adapter into
// `LocalCameraVerifier({ localModelAdapter })`.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { LocalCameraVerifier, VISION_STATE, analyzeFramePair } from './camera-verifier.mjs';

function getPowerShellExe() {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Discover real camera devices on Windows (read-only PnP query; does NOT turn on camera LED).
 */
export function listWindowsCameras({ platform = process.platform, execFn = spawnSync } = {}) {
  if (platform !== 'win32') {
    return { ok: false, cameras: [], platform, reason: 'non_windows_host' };
  }

  const ps = getPowerShellExe();
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$ErrorActionPreference = "Stop"',
    '$cams = Get-PnpDevice -Class Camera,Image -ErrorAction SilentlyContinue | Where-Object { $_.Present -eq $true } | Select-Object InstanceId, FriendlyName, Status, Class',
    'if ($cams) { $cams | ConvertTo-Json -Compress } else { "[]" }',
  ].join('; ');

  try {
    const res = execFn(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 7000,
      windowsHide: true,
      shell: false,
    });
    if (res?.error) {
      return { ok: false, cameras: [], error: String(res.error.message || res.error) };
    }
    if (res?.status !== 0) {
      return { ok: false, cameras: [], error: String(res?.stderr || `PnP camera query exited ${res?.status}`).trim() };
    }
    const out = String(res?.stdout || '').trim();
    if (!out || out === '[]') {
      return { ok: true, cameras: [], count: 0 };
    }
    const parsed = JSON.parse(out);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const cameras = list
      .filter((c) => c && (c.FriendlyName || c.InstanceId))
      .map((c, idx) => ({
        id: String(c.InstanceId || `cam_${idx}`).slice(0, 160),
        name: String(c.FriendlyName || `Camera ${idx + 1}`).slice(0, 128),
        status: String(c.Status || 'OK'),
        class: String(c.Class || 'Camera'),
        available: String(c.Status || 'OK').toUpperCase() === 'OK',
      }))
      // Sort actual webcams (`Camera`) ahead of scanners (`Image`)
      .sort((a, b) => (a.class === 'Camera' ? 0 : 1) - (b.class === 'Camera' ? 0 : 1));
    return { ok: true, cameras, count: cameras.length };
  } catch (err) {
    return { ok: false, cameras: [], error: String(err?.message || err) };
  }
}

/**
 * Check if local ffmpeg is available for single-frame DirectShow capture (no recording).
 */
export function detectLocalCaptureBackend({ execFn = spawnSync, platform = process.platform } = {}) {
  if (platform !== 'win32') {
    return { available: false, backend: null, reason: 'non_windows_host' };
  }
  try {
    const res = execFn('ffmpeg', ['-version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      shell: false,
    });
    if (res?.status === 0) {
      const firstLine = String(res.stdout || '').split(/\r?\n/)[0] || 'ffmpeg';
      return { available: true, backend: 'ffmpeg_dshow', version: firstLine.slice(0, 100) };
    }
  } catch {}
  return {
    available: false,
    backend: null,
    reason: 'ffmpeg not found on PATH; camera device discovery works, frame capture requires ffmpeg or a native MediaFoundation host.',
  };
}

/**
 * Capture a single local grayscale frame (160x120 raw luma bytes) via ffmpeg dshow.
 * Never writes video to disk and never transmits frames off-device.
 */
export function captureSingleGrayFrame({
  deviceName,
  width = 160,
  height = 120,
  permissionGranted = false,
  execFn = spawnSync,
  timeoutMs = 5000,
} = {}) {
  if (!permissionGranted) {
    return { ok: false, state: VISION_STATE.PERMISSION_DENIED, reason: 'explicit_permission_required' };
  }
  if (!deviceName || typeof deviceName !== 'string') {
    return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'missing_device_name' };
  }
  // Reject ':' and '=' to block FFmpeg DirectShow option chaining (e.g. `:audio=<mic>`)
  const safeName = deviceName.replace(/[\r\n\0:=]/g, '').trim();
  if (!safeName || /[:=]/.test(deviceName)) {
    return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'invalid_device_name' };
  }

  const safeW = Number.isFinite(Number(width)) ? Math.max(32, Math.min(320, Math.floor(Number(width)))) : 160;
  const safeH = Number.isFinite(Number(height)) ? Math.max(24, Math.min(240, Math.floor(Number(height)))) : 120;
  const safeTimeout = Number.isFinite(Number(timeoutMs)) ? Math.max(1500, Math.min(10_000, Number(timeoutMs))) : 5000;

  try {
    const res = execFn(
      'ffmpeg',
      [
        '-loglevel', 'error',
        '-f', 'dshow',
        '-i', `video=${safeName}`,
        '-frames:v', '1',
        '-vf', `scale=${safeW}:${safeH},format=gray`,
        '-f', 'rawvideo',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: safeTimeout,
        windowsHide: true,
        shell: false,
        maxBuffer: safeW * safeH + 4096,
        env: {
          SystemRoot: process.env.SystemRoot || 'C:\\Windows',
          WINDIR: process.env.WINDIR || 'C:\\Windows',
          PATH: process.env.PATH || '',
          TEMP: process.env.TEMP || '',
          TMP: process.env.TMP || '',
        },
      },
    );
    if (res?.error) {
      return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'capture_error', error: String(res.error.message || res.error) };
    }
    if (res?.status !== 0 || !Buffer.isBuffer(res?.stdout) || res.stdout.length < safeW * safeH) {
      return {
        ok: false,
        state: VISION_STATE.CAMERA_UNAVAILABLE,
        reason: 'frame_capture_failed',
        stderr: String(res?.stderr || '').trim().slice(0, 200),
      };
    }
    const frame = new Uint8Array(res.stdout.subarray(0, safeW * safeH));
    return { ok: true, frame, width: safeW, height: safeH, localOnly: true, recorded: false };
  } catch (err) {
    return {
      ok: false,
      state: VISION_STATE.CAMERA_UNAVAILABLE,
      reason: 'capture_error',
      error: String(err?.message || err),
    };
  }
}

/**
 * High-level local webcam controller wired to LocalCameraVerifier.
 * Compares consecutive grayscale frames using CPU-only analyzeFramePair().
 */
export class WindowsCameraController {
  constructor({
    permissionGranted = false,
    deviceName = null,
    onIndicatorChange = null,
    captureFn = captureSingleGrayFrame,
    listCamerasFn = listWindowsCameras,
    verifier = null,
  } = {}) {
    this.deviceName = deviceName;
    this.captureFn = captureFn;
    this.listCamerasFn = listCamerasFn;
    this.prevFrame = null;
    this.verifier = verifier || new LocalCameraVerifier({ permissionGranted, onIndicatorChange });
    this._sampleChain = Promise.resolve();
  }

  getAccuracyDisclosure() {
    return {
      method: 'local_cpu_frame_diff_heuristic',
      neuralPoseModelLoaded: typeof this.verifier.localModelAdapter === 'function',
      limitations: [
        'Frame differencing estimates motion, vertical centroid shift, and bounding-box aspect ratio only.',
        'It is not a neural skeleton pose estimator and may confuse blanket movement with sitting up.',
        'Combine with voice acknowledgement and cognitive challenges for reliable awakening verification.',
      ],
    };
  }

  async discover() {
    const cams = await this.listCamerasFn();
    if (!this.deviceName && cams.cameras?.length > 0) {
      const preferred = cams.cameras.find((c) => c.class === 'Camera' && c.available !== false)
        || cams.cameras.find((c) => c.available !== false)
        || cams.cameras[0];
      this.deviceName = preferred.name;
    }
    return cams;
  }

  setPermission(granted) {
    return this.verifier.setPermission(granted);
  }

  openWindow(opts = {}) {
    this.prevFrame = null;
    return this.verifier.openWindow(opts);
  }

  closeWindow(reason = 'completed') {
    this.prevFrame = null;
    return this.verifier.closeWindow(reason);
  }

  sampleAndEvaluate() {
    const run = () => this._sampleAndEvaluateInner();
    const next = this._sampleChain.then(run, run);
    this._sampleChain = next.catch(() => {});
    return next;
  }

  async _sampleAndEvaluateInner() {
    if (!this.verifier.permissionGranted) {
      this.prevFrame = null;
      return { ok: false, state: VISION_STATE.PERMISSION_DENIED, verified: false };
    }
    if (!this.verifier.active || !this.verifier.isWithinWindow()) {
      this.prevFrame = null;
      if (this.verifier.active) this.verifier.closeWindow('window_expired');
      return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'window_not_open_or_expired', verified: false };
    }
    if (!this.deviceName) {
      await this.discover();
    }
    const shot = await this.captureFn({
      deviceName: this.deviceName,
      permissionGranted: this.verifier.permissionGranted,
    });
    if (!this.verifier.permissionGranted || !this.verifier.active || !this.verifier.isWithinWindow()) {
      this.prevFrame = null;
      if (this.verifier.active) this.verifier.closeWindow('window_expired');
      return { ok: false, state: VISION_STATE.CAMERA_UNAVAILABLE, reason: 'window_closed_during_capture', verified: false };
    }
    if (!shot?.ok) {
      this.prevFrame = null;
      return this.verifier.evaluate({ cameraUnavailable: true });
    }

    if (!this.prevFrame) {
      this.prevFrame = shot.frame;
      return this.verifier.evaluate({ personDetected: false, motionRatio: 0 });
    }

    const metrics = analyzeFramePair(this.prevFrame, shot.frame, { width: shot.width, height: shot.height });
    this.prevFrame = shot.frame;
    const personDetected = metrics.motionRatio >= 0.01;
    // Use real pixel aspect ratio instead of normalized ratio-of-ratios
    const bboxAspect = metrics.bboxWidthRatio > 0
      ? (metrics.bboxHeightRatio * shot.height) / (metrics.bboxWidthRatio * shot.width)
      : 0;

    return this.verifier.evaluate({
      personDetected,
      motionRatio: metrics.motionRatio,
      centroidY: metrics.centroidY,
      bboxAspect,
    });
  }
}
