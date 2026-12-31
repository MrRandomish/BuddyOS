// BuddyOS Awakening — Local Original Audio Synthesizer & Safe Volume Manager.
// Zero internet dependencies, zero external audio files required.
// Generates deterministic 16-bit mono PCM WAV buffers for distinct JARVIS, FRIDAY,
// and ULTRON sound profiles, with rotating profiles, pitch/rhythm variation,
// capped safe volume ramp, output-device monitoring hooks, and fallback recovery.
import { normalizePersonality } from '../personalities.mjs';
import { AWAKENING_VOICE_CONFIG } from './personality-awakening.mjs';

export const SAFETY_LIMITS = Object.freeze({
  MAX_GAIN: 0.85,          // Hard ceiling — never uncontrolled 100% digital clipping
  MAX_STEP_PER_TICK: 0.15, // Maximum single-step volume jump
  MIN_PITCH_SHIFT: 0.85,
  MAX_PITCH_SHIFT: 1.20,
  SAMPLE_RATE: 22050,
});

function encodeWavMono16(samples, sampleRate = SAFETY_LIMITS.SAMPLE_RATE) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20);  // PCM format
  buffer.writeUInt16LE(1, 22);  // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32);  // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buffer;
}

function envelope(t, dur, attack = 0.03, release = 0.08) {
  if (t < attack) return t / Math.max(0.001, attack);
  if (t > dur - release) return Math.max(0, (dur - t) / Math.max(0.001, release));
  return 1;
}

function synthesizeProfile(profileId, {
  durationSec = 2.0,
  gain = 0.5,
  pitchShift = 1.0,
  rhythmScale = 1.0,
  sampleRate = SAFETY_LIMITS.SAMPLE_RATE,
} = {}) {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? Math.max(0.25, Math.min(30, durationSec)) : 2.0;
  const safeGain = Math.max(0.05, Math.min(SAFETY_LIMITS.MAX_GAIN, Number(gain) || 0.5));
  const safePitch = Math.max(SAFETY_LIMITS.MIN_PITCH_SHIFT, Math.min(SAFETY_LIMITS.MAX_PITCH_SHIFT, Number(pitchShift) || 1));
  const safeRhythm = Math.max(0.6, Math.min(1.6, Number(rhythmScale) || 1));
  const totalSamples = Math.max(1024, Math.floor(safeDur * sampleRate));
  const out = new Float32Array(totalSamples);
  const attack = Math.min(0.04, safeDur * 0.15);
  const release = Math.min(0.14, safeDur * 0.25);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const env = envelope(t, safeDur, attack, release);
    let sample = 0;

    if (profileId.startsWith('jarvis_')) {
      const base = (profileId === 'jarvis_orbital_chime' ? 293.66 : profileId === 'jarvis_pulse_rise' ? 261.63 : 220.0) * safePitch;
      const swell = 0.65 + 0.35 * Math.sin(2 * Math.PI * (0.9 * safeRhythm) * t);
      const tone =
        0.52 * Math.sin(2 * Math.PI * base * t) +
        0.28 * Math.sin(2 * Math.PI * base * 1.498 * t) +
        0.20 * Math.sin(2 * Math.PI * base * 2.0 * t);
      sample = tone * swell;
    } else if (profileId.startsWith('friday_')) {
      const notes = profileId === 'friday_bright_pulse'
        ? [392.0, 493.88, 587.33, 783.99]
        : profileId === 'friday_warm_cadence'
          ? [349.23, 440.0, 523.25, 659.25]
          : [329.63, 415.30, 493.88, 659.25];
      const stepDur = Math.max(0.12, (safeDur / notes.length) / safeRhythm);
      const noteIdx = Math.floor(t / stepDur) % notes.length;
      const localT = t % stepDur;
      const freq = notes[noteIdx] * safePitch;
      const noteAttack = Math.min(0.006, stepDur * 0.1);
      const noteRelease = Math.min(0.012, stepDur * 0.2);
      const chimeEnv = envelope(localT, stepDur, noteAttack, noteRelease) * Math.exp(-3.2 * localT / stepDur);
      sample = (0.72 * Math.sin(2 * Math.PI * freq * localT) + 0.28 * Math.sin(2 * Math.PI * freq * 2.0 * localT)) * chimeEnv;
    } else {
      const base = (profileId === 'ultron_sub_brass' ? 110.0 : profileId === 'ultron_protocol_siren' ? 146.83 : 98.0) * safePitch;
      const pulseHz = (profileId === 'ultron_protocol_siren' ? 3.2 : 2.2) * safeRhythm;
      const phase = (t * pulseHz) % 1;
      // Smooth ~10ms ramp between high/low gate to avoid speaker crackle/clicks
      const gate = phase < 0.04
        ? 0.18 + 0.82 * (phase / 0.04)
        : phase < 0.58
          ? 1.0
          : phase < 0.62
            ? 1.0 - 0.82 * ((phase - 0.58) / 0.04)
            : 0.18;
      // Emphasize 2nd/3rd harmonics so low tones stay audible on small laptop speakers
      const raw =
        0.38 * Math.sin(2 * Math.PI * base * t) +
        0.32 * Math.sin(2 * Math.PI * base * 2.0 * t) +
        0.20 * Math.sin(2 * Math.PI * base * 3.0 * t) +
        0.10 * Math.sin(2 * Math.PI * base * 1.414 * t);
      sample = raw * gate;
    }

    out[i] = sample * env * safeGain;
  }

  return encodeWavMono16(out, sampleRate);
}

/**
 * Clamp a proposed volume transition so it never exceeds safe max gain
 * or jumps dangerously in a single escalation step.
 */
export function computeSafeVolumeStep(currentGain, targetGain, maxGain = SAFETY_LIMITS.MAX_GAIN) {
  const safeMax = Math.max(0.1, Math.min(SAFETY_LIMITS.MAX_GAIN, Number(maxGain) || SAFETY_LIMITS.MAX_GAIN));
  const cur = Math.max(0, Math.min(safeMax, Number(currentGain) || 0));
  const tgt = Math.max(0, Math.min(safeMax, Number(targetGain) || 0));
  if (tgt <= cur) return Number(tgt.toFixed(3));
  const stepped = Math.min(tgt, cur + SAFETY_LIMITS.MAX_STEP_PER_TICK);
  return Number(Math.min(safeMax, stepped).toFixed(3));
}

export class AwakeningAudioEngine {
  constructor({
    playFn = null,
    listDevicesFn = null,
    maxGain = SAFETY_LIMITS.MAX_GAIN,
  } = {}) {
    this.playFn = playFn;
    this.listDevicesFn = listDevicesFn;
    this.maxGain = Math.min(SAFETY_LIMITS.MAX_GAIN, Math.max(0.1, maxGain));
    this.currentGain = 0;
    this.lastProfileByPersonality = new Map();
    this.volumeSnapshot = null;
    this.isPlaying = false;
    this.lastPlaybackError = null;
    this.playbackHistory = [];
    this._playChain = Promise.resolve();
  }

  resetGain() {
    this.currentGain = 0;
  }

  /**
   * Pick a rotating, non-repeating sound profile for the given personality.
   */
  pickProfile(personality) {
    const id = normalizePersonality(personality);
    const profiles = AWAKENING_VOICE_CONFIG[id].soundProfiles;
    const prev = this.lastProfileByPersonality.get(id);
    const nextIdx = typeof prev === 'number' ? (prev + 1) % profiles.length : 0;
    this.lastProfileByPersonality.set(id, nextIdx);
    return profiles[nextIdx];
  }

  /**
   * Inspect available output devices via injected host hook (safe in headless tests).
   */
  async listOutputDevices() {
    if (typeof this.listDevicesFn !== 'function') {
      return [{ id: 'default', name: 'System Default Output', isDefault: true, available: true }];
    }
    try {
      const devices = await this.listDevicesFn();
      return Array.isArray(devices) && devices.length > 0
        ? devices
        : [{ id: 'default', name: 'System Default Output', isDefault: true, available: true }];
    } catch (err) {
      return [{ id: 'fallback', name: 'Fallback Output', isDefault: true, available: false, error: String(err?.message || err) }];
    }
  }

  snapshotVolume({ level = 0.4, muted = false, deviceId = 'default' } = {}) {
    this.volumeSnapshot = { level, muted, deviceId, savedAt: new Date().toISOString() };
    return this.volumeSnapshot;
  }

  restoreVolume(currentDeviceId = 'default') {
    if (!this.volumeSnapshot) return { restored: false, reason: 'no_snapshot' };
    if (this.volumeSnapshot.deviceId && currentDeviceId && this.volumeSnapshot.deviceId !== currentDeviceId) {
      return { restored: false, reason: 'device_changed', snapshot: this.volumeSnapshot };
    }
    const snap = this.volumeSnapshot;
    this.currentGain = Math.max(0, Math.min(this.maxGain, Number(snap.level) || 0));
    this.volumeSnapshot = null;
    return { restored: true, snapshot: snap };
  }

  synthesizeCue({ personality = 'jarvis', stage = 1, durationSec = 2.0, pitchShift = 1.0, rhythmScale = 1.0, commitGain = true } = {}) {
    const id = normalizePersonality(personality);
    const cfg = AWAKENING_VOICE_CONFIG[id];
    const target = Math.min(this.maxGain, cfg.escalationCurve[Math.max(0, Math.min(3, stage - 1))]);
    const nextGain = computeSafeVolumeStep(this.currentGain, target, this.maxGain);
    if (commitGain) this.currentGain = nextGain;
    const profileId = this.pickProfile(id);
    const wav = synthesizeProfile(profileId, {
      durationSec,
      gain: nextGain,
      pitchShift,
      rhythmScale,
    });
    return {
      personality: id,
      profileId,
      stage,
      gain: nextGain,
      pitchShift,
      rhythmScale,
      bytes: wav.length,
      wav,
    };
  }

  _pushHistory(entry) {
    this.playbackHistory.push(entry);
    if (this.playbackHistory.length > 50) {
      this.playbackHistory.splice(0, this.playbackHistory.length - 50);
    }
  }

  /**
   * Play an escalating awakening cue across available outputs with failure recovery
   * and per-device timeout. Only commits escalated gain after playback succeeds.
   */
  playCue(opts = {}) {
    const run = () => this._playCueInner(opts);
    const next = this._playChain.then(run, run);
    this._playChain = next.catch(() => {});
    return next;
  }

  async _playCueInner(opts = {}) {
    const deviceTimeoutMs = Math.max(250, Math.min(15_000, Number(opts.deviceTimeoutMs) || 4000));
    const cue = this.synthesizeCue({ ...opts, commitGain: false });
    const devices = await this.listOutputDevices();
    const targets = devices.filter((d) => d.available !== false);
    const ordered = targets.length > 0 ? targets : [{ id: 'default', name: 'System Default Output', available: true }];

    this.isPlaying = true;
    this.lastPlaybackError = null;
    let playedOn = null;
    const errors = [];

    try {
      if (typeof this.playFn !== 'function') {
        playedOn = ordered[0].id;
        this.currentGain = cue.gain;
        this._pushHistory({ at: new Date().toISOString(), profileId: cue.profileId, gain: cue.gain, deviceId: playedOn, mode: 'simulated' });
        return { ok: true, mode: 'simulated', profileId: cue.profileId, gain: cue.gain, deviceId: playedOn, bytes: cue.bytes };
      }

      for (const dev of ordered) {
        let timer = null;
        try {
          await Promise.race([
            this.playFn({ wav: cue.wav, device: dev, gain: cue.gain, profileId: cue.profileId }),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(`Audio output timed out after ${deviceTimeoutMs}ms`)), deviceTimeoutMs);
            }),
          ]);
          playedOn = dev.id;
          break;
        } catch (err) {
          errors.push({ deviceId: dev.id, error: String(err?.message || err) });
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      if (!playedOn) {
        this.lastPlaybackError = errors.map((e) => `${e.deviceId}: ${e.error}`).join('; ');
        this._pushHistory({ at: new Date().toISOString(), profileId: cue.profileId, gain: this.currentGain, deviceId: null, error: this.lastPlaybackError });
        return { ok: false, fallbackRequired: true, errors, profileId: cue.profileId, gain: this.currentGain };
      }

      this.currentGain = cue.gain;
      this._pushHistory({ at: new Date().toISOString(), profileId: cue.profileId, gain: cue.gain, deviceId: playedOn, mode: 'hardware' });
      return { ok: true, mode: 'hardware', profileId: cue.profileId, gain: cue.gain, deviceId: playedOn, bytes: cue.bytes, failedOutputs: errors };
    } finally {
      this.isPlaying = false;
    }
  }

  getStatus() {
    return {
      isPlaying: this.isPlaying,
      currentGain: this.currentGain,
      maxGain: this.maxGain,
      hasVolumeSnapshot: Boolean(this.volumeSnapshot),
      lastPlaybackError: this.lastPlaybackError,
      recentCues: this.playbackHistory.slice(-10),
    };
  }
}
