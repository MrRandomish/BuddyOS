// BuddyOS Awakening — Real Windows Audio Device Discovery & Playback Backend.
// - Discovers real audio output devices via read-only Win32_SoundDevice CIM query.
// - Plays synthesized PCM WAV buffers via System.Media.SoundPlayer using env-var
//   parameter passing (ZERO command injection), shell: false, temp-file cleanup
//   in `finally`, and AbortSignal cancellation.
// - Never reports success merely because a WAV buffer was generated; verifies
//   actual player exit code and reports hardware failures honestly.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AwakeningAudioEngine } from './audio-engine.mjs';

function getPowerShellExe() {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Discover real Windows audio output devices (read-only CIM query).
 */
export function listWindowsAudioDevices({ platform = process.platform, execFn = spawnSync } = {}) {
  if (platform !== 'win32') {
    return [{ id: 'default', name: 'System Default Output', isDefault: true, available: false, reason: 'non_windows_host' }];
  }

  const ps = getPowerShellExe();
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$ErrorActionPreference = "Stop"',
    '$devs = Get-CimInstance -ClassName Win32_SoundDevice | Select-Object DeviceID, Name, Status',
    '$devs | ConvertTo-Json -Compress',
  ].join('; ');

  try {
    const res = execFn(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 6000,
      windowsHide: true,
      shell: false,
      env: {
        SystemRoot: process.env.SystemRoot || 'C:\\Windows',
        WINDIR: process.env.WINDIR || 'C:\\Windows',
        PATH: process.env.PATH || '',
        TEMP: os.tmpdir(),
        TMP: os.tmpdir(),
      },
    });
    if (res?.error) {
      return [{ id: 'default', name: 'System Default Output', isDefault: true, available: false, error: String(res.error.message || res.error) }];
    }
    if (res?.status !== 0 || !String(res?.stdout || '').trim()) {
      return [{ id: 'default', name: 'System Default Output', isDefault: true, available: false, error: String(res?.stderr || 'no_audio_devices_found').trim().slice(0, 200) }];
    }
    const parsed = JSON.parse(String(res.stdout).trim());
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const mapped = list
      .filter((d) => d && d.Name)
      .map((d, idx) => ({
        id: String(d.DeviceID || `audio_${idx}`).slice(0, 128),
        name: String(d.Name).slice(0, 128),
        status: String(d.Status || 'OK'),
        isDefault: idx === 0,
        available: String(d.Status || 'OK').toUpperCase() === 'OK',
      }));
    return mapped.length > 0
      ? mapped
      : [{ id: 'default', name: 'System Default Output', isDefault: true, available: true }];
  } catch (err) {
    return [{
      id: 'default',
      name: 'System Default Output',
      isDefault: true,
      available: false,
      error: String(err?.message || err),
    }];
  }
}

/**
 * Play a WAV Buffer synchronously/asynchronously via Windows SoundPlayer.
 * Path is passed strictly via BUDDYOS_WAV_PATH environment variable (never interpolated).
 */
export function playWavOnWindows({
  wav,
  timeoutMs = 10_000,
  platform = process.platform,
  signal = null,
  spawnFn = spawn,
  tempDir = os.tmpdir(),
} = {}) {
  return new Promise((resolve, reject) => {
    if (!Buffer.isBuffer(wav) || wav.length <= 44 || wav.subarray(0, 4).toString('ascii') !== 'RIFF') {
      reject(new Error('Invalid WAV buffer: missing RIFF header or PCM payload.'));
      return;
    }
    if (platform !== 'win32') {
      reject(new Error('Windows audio playback is only supported on win32 hosts.'));
      return;
    }
    if (signal?.aborted) {
      reject(new Error('Audio playback cancelled before start.'));
      return;
    }

    const tmpWav = path.join(tempDir, `buddyos-cue-${process.pid}-${randomBytes(4).toString('hex')}.wav`);
    try {
      fs.writeFileSync(tmpWav, wav, { flag: 'wx', mode: 0o600 });
    } catch (err) {
      reject(new Error(`Failed to stage temp WAV file: ${err?.message || err}`));
      return;
    }

    const safeTimeout = Number.isFinite(Number(timeoutMs))
      ? Math.max(500, Math.min(30_000, Number(timeoutMs)))
      : 10_000;
    const ps = getPowerShellExe();
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$ErrorActionPreference = "Stop"',
      '$p = $env:BUDDYOS_WAV_PATH',
      'if (-not (Test-Path -LiteralPath $p)) { throw "WAV file missing" }',
      '$player = New-Object System.Media.SoundPlayer $p',
      'try { $player.Load(); $player.PlaySync() } finally { $player.Dispose() }',
    ].join('; ');

    let settled = false;
    let timer = null;
    const clearTimerAndListener = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };
    const unlinkTmp = () => {
      try { fs.unlinkSync(tmpWav); } catch {}
    };

    const child = spawnFn(ps, ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        SystemRoot: process.env.SystemRoot || 'C:\\Windows',
        WINDIR: process.env.WINDIR || 'C:\\Windows',
        PATH: process.env.PATH || '',
        TEMP: tempDir,
        TMP: tempDir,
        BUDDYOS_WAV_PATH: tmpWav,
      },
    });

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimerAndListener();
      try { child.kill(); } catch {}
      reject(new Error('Audio playback aborted.'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      clearTimerAndListener();
      try { child.kill(); } catch {}
      reject(new Error(`Audio playback timed out after ${safeTimeout}ms.`));
    }, safeTimeout);

    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimerAndListener();
      unlinkTmp();
      reject(new Error(`Audio player spawn failed: ${err?.message || err}`));
    });

    child.on('close', (code) => {
      // Always unlink temp WAV after process closes (even if already aborted/timed out)
      clearTimerAndListener();
      unlinkTmp();
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolve({ ok: true, played: true, backend: 'win32_soundplayer', bytes: wav.length });
      } else {
        reject(new Error(`Audio player exited with code ${code}: ${stderr.trim().slice(0, 240)}`));
      }
    });
  });
}

/**
 * Create an AwakeningAudioEngine wired to real Windows audio discovery and playback.
 */
export function createWindowsAudioEngine(opts = {}) {
  return new AwakeningAudioEngine({
    listDevicesFn: () => listWindowsAudioDevices(),
    playFn: ({ wav }) => playWavOnWindows({ wav, timeoutMs: opts.playbackTimeoutMs ?? 8000 }),
    maxGain: opts.maxGain,
  });
}

/**
 * Safe user-confirmed audio test helper. Never runs automatically without `approved: true`.
 */
export async function runSafeAudioTest({
  personality = 'jarvis',
  stage = 1,
  durationSec = 0.6,
  approved = false,
  engine = createWindowsAudioEngine(),
} = {}) {
  if (approved !== true) {
    return {
      ok: false,
      played: false,
      approvalRequired: true,
      message: 'Explicit user confirmation (approved: true) is required to play a speaker test tone.',
    };
  }
  return engine.playCue({ personality, stage, durationSec });
}
