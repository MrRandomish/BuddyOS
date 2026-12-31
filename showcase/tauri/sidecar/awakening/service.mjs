// BuddyOS Awakening — Persistent Scheduler & Multi-Factor Awakening State Machine.
// Independent of the BuddyOS UI and AI providers: once confirmed, an alarm executes
// even when cloud APIs are offline.
// Persists state atomically via store.mjs writeJson/readJson (with .bak recovery).
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { dataPaths } from '../datadir.mjs';
import { normalizePersonality } from '../personalities.mjs';
import { readJson, writeJson } from '../store.mjs';
import { AwakeningAudioEngine } from './audio-engine.mjs';
import { LocalCameraVerifier } from './camera-verifier.mjs';
import { classifyVoiceAcknowledgement, generateChallenge, verifyChallengeAnswer } from './challenges.mjs';
import { computeNextOccurrence, computePrepTime, parseAlarmCommand } from './nlp-parser.mjs';
import { createDialogueSelector, getAwakeningVoiceConfig } from './personality-awakening.mjs';

export const ALARM_STATE = Object.freeze({
  IDLE: 'idle',
  PREPARING: 'preparing',
  RINGING: 'ringing',
  SNOOZED: 'snoozed',
  VERIFYING: 'verifying',
  BRIEFING: 'briefing',
});

const LATE_TRIGGER_WINDOW_MS = 10 * 60_000;
const MISSED_ALARM_GRACE_MS = 180 * 60_000;
const DEFAULT_CHECKIN_DELAY_MS = 3 * 60_000;
const DEFAULT_CHECKIN_WINDOW_MS = 90_000;

export class AwakeningService {
  constructor({
    stateFile = path.join(dataPaths().dir, 'awakening.json'),
    audioEngine = new AwakeningAudioEngine(),
    cameraVerifier = new LocalCameraVerifier({ permissionGranted: false }),
    onEvent = null,
    nowFn = () => Date.now(),
    randFn = Math.random,
    maxSnoozeCount = 2,
    snoozeDurationMin = 5,
    shrinkingSnooze = true,
  } = {}) {
    this.stateFile = stateFile;
    this.audio = audioEngine;
    this.camera = cameraVerifier;
    this.onEvent = onEvent;
    this.nowFn = nowFn;
    this.randFn = randFn;
    this.maxSnoozeCount = maxSnoozeCount;
    this.snoozeDurationMin = snoozeDurationMin;
    this.shrinkingSnooze = shrinkingSnooze;
    this.pickDialogue = createDialogueSelector();
    this._opChain = Promise.resolve();
    this.state = this._loadState();
  }

  _enqueue(fn) {
    const next = this._opChain.then(fn, fn);
    this._opChain = next.catch(() => {});
    return next;
  }

  _defaultState() {
    return {
      version: 1,
      mode: ALARM_STATE.IDLE,
      alarms: [],
      activeAlarmId: null,
      activeTriggerKey: null,
      activeStage: 0,
      activeStartedAt: null,
      snoozeUntil: null,
      snoozeStage: 0,
      snoozeCount: 0,
      currentChallenge: null,
      challengeStepsRemaining: 0,
      visionVerified: false,
      voiceAcknowledged: false,
      pendingCheckin: null,
      preppedKeys: [],
      triggeredKeys: [],
      missedAlarms: [],
      history: [],
      lastTickAt: null,
    };
  }

  _loadState() {
    const loaded = readJson(this.stateFile, { backup: true });
    if (!loaded || loaded.version !== 1 || !Array.isArray(loaded.alarms)) {
      return this._defaultState();
    }
    const base = this._defaultState();
    const validModes = new Set(Object.values(ALARM_STATE));
    return {
      ...base,
      ...loaded,
      mode: validModes.has(loaded.mode) ? loaded.mode : ALARM_STATE.IDLE,
      alarms: Array.isArray(loaded.alarms) ? loaded.alarms : [],
      preppedKeys: Array.isArray(loaded.preppedKeys) ? loaded.preppedKeys : [],
      triggeredKeys: Array.isArray(loaded.triggeredKeys) ? loaded.triggeredKeys : [],
      missedAlarms: Array.isArray(loaded.missedAlarms) ? loaded.missedAlarms : [],
      history: Array.isArray(loaded.history) ? loaded.history : [],
      snoozeCount: Number.isInteger(loaded.snoozeCount) && loaded.snoozeCount >= 0 ? loaded.snoozeCount : 0,
      activeStage: Number.isInteger(loaded.activeStage) && loaded.activeStage >= 0 ? Math.min(4, loaded.activeStage) : 0,
    };
  }

  async _persist() {
    if (this.state.preppedKeys.length > 200) {
      this.state.preppedKeys = this.state.preppedKeys.slice(-200);
    }
    if (this.state.triggeredKeys.length > 200) {
      this.state.triggeredKeys = this.state.triggeredKeys.slice(-200);
    }
    if (this.state.history.length > 100) {
      this.state.history = this.state.history.slice(-100);
    }
    if (this.state.missedAlarms.length > 50) {
      this.state.missedAlarms = this.state.missedAlarms.slice(-50);
    }
    const enabled = this.state.alarms.filter((a) => a.enabled);
    const disabled = this.state.alarms.filter((a) => !a.enabled).slice(-50);
    this.state.alarms = [...enabled, ...disabled];
    await writeJson(this.stateFile, this.state, { backup: true });
  }

  _emit(type, payload = {}) {
    const evt = { type, at: new Date(this.nowFn()).toISOString(), mode: this.state.mode, ...payload };
    if (typeof this.onEvent === 'function') this.onEvent(evt);
    return evt;
  }

  _makeTriggerKey(alarmId, triggerMs) {
    const d = new Date(triggerMs);
    const p = (n) => String(n).padStart(2, '0');
    return `${alarmId}:${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /**
   * Schedule an alarm from natural language or structured parameters.
   */
  async scheduleFromText(text, { defaultPersonality = 'jarvis' } = {}) {
    const parsed = parseAlarmCommand(text, { now: new Date(this.nowFn()), defaultPersonality });
    if (parsed.intent === 'snooze') return this.snooze({ minutes: parsed.minutes });
    if (parsed.intent === 'list') return { ok: true, intent: 'list', alarms: this.listAlarms() };
    if (parsed.intent === 'cancel') {
      if (parsed.cancelAll) return this.cancelAll();
      if (parsed.alarmId) return this.cancelAlarm(parsed.alarmId);
      const match = this.state.alarms.find((a) =>
        a.enabled && parsed.time && a.hour === parsed.time.hour && a.minute === parsed.time.minute,
      );
      if (match) return this.cancelAlarm(match.id);
      return { ok: false, intent: 'cancel', message: 'No matching alarm found to cancel.' };
    }
    if (parsed.intent !== 'schedule') {
      return { ok: false, intent: parsed.intent, message: 'Could not understand the alarm command.' };
    }
    return this.createAlarm(parsed);
  }

  async createAlarm(spec) {
    const now = this.nowFn();
    const hour = Number(spec.hour);
    const minute = Number(spec.minute);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
      return { ok: false, error: 'Invalid hour (0-23) or minute (0-59).' };
    }
    const leadMinutes = Number(spec.prep?.leadMinutes ?? spec.prepLeadMinutes ?? 10);
    if (!Number.isFinite(leadMinutes) || leadMinutes < 0 || leadMinutes > 60) {
      return { ok: false, error: 'Invalid prep leadMinutes (0-60).' };
    }
    const repeat = spec.repeat || 'once';
    let weekdays = Array.isArray(spec.weekdays) ? spec.weekdays : null;
    if (!weekdays) {
      if (repeat === 'daily') weekdays = [0, 1, 2, 3, 4, 5, 6];
      else if (repeat === 'weekdays') weekdays = [1, 2, 3, 4, 5];
      else if (repeat === 'weekends') weekdays = [0, 6];
    }
    const personality = normalizePersonality(spec.personality);
    const nextTrigger = spec.nextTriggerAt
      ? new Date(spec.nextTriggerAt)
      : computeNextOccurrence({ hour, minute, weekdays, now: new Date(now) });
    if (Number.isNaN(nextTrigger.getTime())) {
      return { ok: false, error: 'Invalid nextTriggerAt timestamp.' };
    }
    const nextPrep = new Date(nextTrigger.getTime() - leadMinutes * 60_000);
    const prep = computePrepTime(hour, minute, leadMinutes);

    const alarm = {
      id: `alm_${randomBytes(4).toString('hex')}`,
      label: String(spec.label || 'Morning Awakening').slice(0, 60),
      hour,
      minute,
      hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      prep,
      repeat,
      weekdays,
      personality,
      cameraVerification: Boolean(spec.cameraVerification),
      requireChallenge: spec.requireChallenge !== false,
      enabled: true,
      nextPrepAt: nextPrep.toISOString(),
      nextTriggerAt: nextTrigger.toISOString(),
      createdAt: new Date(now).toISOString(),
    };

    this.state.alarms.push(alarm);
    await this._persist();
    const parsedConfirm = spec.confirmation
      || `Yes, Boss. I'll prepare your system at ${prep.hhmm} and wake you at ${alarm.hhmm}.`;
    this._emit('alarm_scheduled', { alarm });
    return { ok: true, intent: 'schedule', alarm, confirmation: parsedConfirm };
  }

  listAlarms() {
    return this.state.alarms.filter((a) => a.enabled);
  }

  async cancelAlarm(id) {
    const alarm = this.state.alarms.find((a) => a.id === id);
    if (!alarm) return { ok: false, message: `Alarm '${id}' not found.` };
    alarm.enabled = false;
    if (this.state.activeAlarmId === id) {
      this._resetActive();
      this.camera.closeWindow('alarm_cancelled');
    }
    await this._persist();
    this._emit('alarm_cancelled', { alarmId: id });
    return { ok: true, alarmId: id, message: `Cancelled alarm ${alarm.hhmm}.` };
  }

  async cancelAll() {
    let count = 0;
    for (const a of this.state.alarms) {
      if (a.enabled) { a.enabled = false; count++; }
    }
    this._resetActive();
    this.camera.closeWindow('all_alarms_cancelled');
    await this._persist();
    this._emit('alarms_cleared', { count });
    return { ok: true, count, message: `Cancelled ${count} alarm(s).` };
  }

  _resetActive() {
    this.state.mode = ALARM_STATE.IDLE;
    this.state.activeAlarmId = null;
    this.state.activeTriggerKey = null;
    this.state.activeStage = 0;
    this.state.activeStartedAt = null;
    this.state.snoozeUntil = null;
    this.state.snoozeStage = 0;
    this.state.snoozeCount = 0;
    this.state.currentChallenge = null;
    this.state.challengeStepsRemaining = 0;
    this.state.visionVerified = false;
    this.state.voiceAcknowledged = false;
    this.state.pendingCheckin = null;
    this.camera.closeWindow('reset');
    if (typeof this.audio.resetGain === 'function') this.audio.resetGain();
  }

  /**
   * Recover state on process restart (interrupted alarm, expired snooze, pending check-in).
   */
  async recoverOnStartup() {
    const now = this.nowFn();
    const actions = [];

    if (this.state.mode === ALARM_STATE.VERIFYING && this.state.pendingCheckin) {
      if (now >= this.state.pendingCheckin.deadlineMs) {
        const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
        if (alarm) {
          this.state.mode = ALARM_STATE.RINGING;
          this.state.activeStage = 3;
          this.state.pendingCheckin = null;
          actions.push('resleep_retriggered');
          this._emit('resleep_detected', {
            alarmId: alarm.id,
            line: this.pickDialogue(alarm.personality, 'resleep'),
          });
        }
      } else {
        actions.push('checkin_restored');
      }
    } else if (this.state.mode === ALARM_STATE.SNOOZED && this.state.snoozeUntil) {
      const dueMs = new Date(this.state.snoozeUntil).getTime();
      if (now >= dueMs) {
        if (now - dueMs <= MISSED_ALARM_GRACE_MS) {
          this.state.mode = ALARM_STATE.RINGING;
          this.state.activeStage = Math.min(4, Math.max(2, this.state.snoozeStage || 2));
          this.state.snoozeUntil = null;
          actions.push('snooze_resumed');
        } else {
          this.state.missedAlarms.push({
            alarmId: this.state.activeAlarmId,
            scheduledAt: this.state.snoozeUntil,
            detectedAt: new Date(now).toISOString(),
            reason: 'snooze_expired_past_grace',
          });
          this._resetActive();
          actions.push('snooze_missed');
        }
      } else {
        actions.push('snooze_restored');
      }
    } else if (this.state.mode === ALARM_STATE.RINGING && this.state.activeAlarmId) {
      actions.push('ringing_restored');
    }

    // Check enabled alarms for missed triggers during downtime
    await this.tick(now);
    await this._persist();
    return { ok: true, mode: this.state.mode, actions };
  }

  /**
   * Evaluate preparation, trigger, duplicate protection, missed alarms, snooze, and check-ins.
   */
  tick(nowMs = this.nowFn()) {
    return this._enqueue(() => this._tickInner(nowMs));
  }

  async _tickInner(nowMs = this.nowFn()) {
    const events = [];
    this.state.lastTickAt = new Date(nowMs).toISOString();

    // 1. Resume expired snooze (do not return early so other alarms still evaluate)
    if (this.state.mode === ALARM_STATE.SNOOZED && this.state.snoozeUntil) {
      const dueMs = new Date(this.state.snoozeUntil).getTime();
      if (nowMs >= dueMs) {
        const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
        this.state.mode = ALARM_STATE.RINGING;
        this.state.activeStage = Math.min(4, Math.max(2, this.state.snoozeStage || 2));
        this.state.snoozeUntil = null;
        if (alarm?.cameraVerification && this.camera.permissionGranted) {
          this.camera.openWindow({ alarmId: alarm.id, startMs: nowMs });
        }
        const line = this.pickDialogue(alarm?.personality || 'jarvis', 'ringing', { stage: this.state.activeStage });
        const cue = await this.audio.playCue({ personality: alarm?.personality || 'jarvis', stage: this.state.activeStage });
        events.push(this._emit('alarm_resumed', { alarmId: alarm?.id, stage: this.state.activeStage, line, cue }));
        await this._persist();
      }
    }

    // 2. Check post-ack check-in timeout (do not return early)
    if (this.state.mode === ALARM_STATE.VERIFYING && this.state.pendingCheckin) {
      if (nowMs >= this.state.pendingCheckin.deadlineMs) {
        const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
        this.state.mode = ALARM_STATE.RINGING;
        this.state.activeStage = 3;
        this.state.pendingCheckin = null;
        const line = this.pickDialogue(alarm?.personality || 'jarvis', 'resleep');
        const cue = await this.audio.playCue({ personality: alarm?.personality || 'jarvis', stage: 3 });
        events.push(this._emit('resleep_detected', { alarmId: alarm?.id, stage: 3, line, cue }));
        await this._persist();
      }
    }

    // 3. Check enabled alarms for prep / trigger / missed
    for (const alarm of this.state.alarms) {
      if (!alarm.enabled) continue;
      const prepMs = new Date(alarm.nextPrepAt).getTime();
      const triggerMs = new Date(alarm.nextTriggerAt).getTime();
      const triggerKey = this._makeTriggerKey(alarm.id, triggerMs);

      // Preparation phase (deduplicated via preppedKeys)
      if (
        this.state.mode === ALARM_STATE.IDLE &&
        nowMs >= prepMs && nowMs < triggerMs &&
        !this.state.preppedKeys.includes(triggerKey)
      ) {
        this.state.preppedKeys.push(triggerKey);
        this.state.mode = ALARM_STATE.PREPARING;
        this.state.activeAlarmId = alarm.id;
        const voiceCfg = getAwakeningVoiceConfig(alarm.personality);
        const devices = await this.audio.listOutputDevices();
        const line = this.pickDialogue(alarm.personality, 'prep');
        events.push(this._emit('alarm_preparing', {
          alarmId: alarm.id,
          personality: alarm.personality,
          voiceCfg,
          audioReady: devices.some((d) => d.available !== false),
          cameraStatus: this.camera.getPrivacyStatus(),
          line,
        }));
        await this._persist();
        continue;
      }

      // Trigger phase (duplicate guard + never clobber an active ringing/snoozed/verifying alarm)
      if (nowMs >= triggerMs) {
        if (this.state.triggeredKeys.includes(triggerKey)) continue;
        const delayMs = nowMs - triggerMs;

        if (delayMs <= LATE_TRIGGER_WINDOW_MS) {
          const isBusy = this.state.mode === ALARM_STATE.RINGING ||
            this.state.mode === ALARM_STATE.SNOOZED ||
            this.state.mode === ALARM_STATE.VERIFYING;
          if (isBusy && this.state.activeAlarmId !== alarm.id) {
            continue;
          }
          this.state.triggeredKeys.push(triggerKey);
          this.state.mode = ALARM_STATE.RINGING;
          this.state.activeAlarmId = alarm.id;
          this.state.activeTriggerKey = triggerKey;
          this.state.activeStage = 1;
          this.state.activeStartedAt = new Date(nowMs).toISOString();
          this.state.snoozeUntil = null;
          this.state.snoozeStage = 0;
          this.state.snoozeCount = 0;
          this.state.pendingCheckin = null;
          this.state.visionVerified = false;
          this.state.voiceAcknowledged = false;
          this.state.currentChallenge = alarm.requireChallenge
            ? generateChallenge({ difficulty: 'medium', rand: this.randFn })
            : null;
          this.state.challengeStepsRemaining = alarm.requireChallenge ? 1 : 0;

          if (alarm.cameraVerification && this.camera.permissionGranted) {
            this.camera.openWindow({ alarmId: alarm.id, startMs: nowMs });
          }

          const line = this.pickDialogue(alarm.personality, 'ringing', { stage: 1 });
          const cue = await this.audio.playCue({ personality: alarm.personality, stage: 1 });
          events.push(this._emit('alarm_triggered', {
            alarmId: alarm.id,
            late: delayMs >= 90_000,
            stage: 1,
            line,
            cue,
            challenge: this.state.currentChallenge
              ? { type: this.state.currentChallenge.type, prompt: this.state.currentChallenge.prompt }
              : null,
          }));
          this._advanceAlarmSchedule(alarm, nowMs);
          await this._persist();
        } else {
          // Missed alarm
          this.state.triggeredKeys.push(triggerKey);
          this.state.missedAlarms.push({
            alarmId: alarm.id,
            scheduledAt: alarm.nextTriggerAt,
            detectedAt: new Date(nowMs).toISOString(),
            delayMinutes: Math.round(delayMs / 60_000),
            relevant: delayMs <= MISSED_ALARM_GRACE_MS,
          });
          const line = this.pickDialogue(alarm.personality, 'missed');
          events.push(this._emit('alarm_missed', {
            alarmId: alarm.id,
            delayMinutes: Math.round(delayMs / 60_000),
            line,
          }));
          this._advanceAlarmSchedule(alarm, nowMs);
          if (this.state.mode === ALARM_STATE.PREPARING && this.state.activeAlarmId === alarm.id) {
            this._resetActive();
          }
          await this._persist();
        }
      }
    }

    return events;
  }

  _advanceAlarmSchedule(alarm, refMs) {
    if (alarm.repeat === 'once' || !Array.isArray(alarm.weekdays)) {
      alarm.enabled = false;
      return;
    }
    const next = computeNextOccurrence({
      hour: alarm.hour,
      minute: alarm.minute,
      weekdays: alarm.weekdays,
      now: new Date(refMs + 60_000),
    });
    const lead = alarm.prep?.leadMinutes ?? 10;
    alarm.nextTriggerAt = next.toISOString();
    alarm.nextPrepAt = new Date(next.getTime() - lead * 60_000).toISOString();
  }

  /**
   * Escalate an active ringing alarm to the next stage (1 -> 2 -> 3 -> 4).
   */
  async escalate() {
    if (this.state.mode !== ALARM_STATE.RINGING) {
      return { ok: false, reason: 'not_ringing' };
    }
    const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
    const nextStage = Math.min(4, this.state.activeStage + 1);
    this.state.activeStage = nextStage;
    const elapsedMin = this.state.activeStartedAt
      ? (this.nowFn() - new Date(this.state.activeStartedAt).getTime()) / 60_000
      : 0;
    const line = this.pickDialogue(alarm?.personality || 'jarvis', 'ringing', { stage: nextStage, elapsedMin });
    const cue = await this.audio.playCue({
      personality: alarm?.personality || 'jarvis',
      stage: nextStage,
      pitchShift: nextStage >= 3 ? 0.92 + (this.randFn() * 0.22) : 1.0,
    });
    await this._persist();
    this._emit('alarm_escalated', { alarmId: alarm?.id, stage: nextStage, line, cue });
    return { ok: true, stage: nextStage, line, cue };
  }

  /**
   * Snooze with shrinking duration and mandatory escalation on resume.
   */
  async snooze({ minutes = null } = {}) {
    if (this.state.mode !== ALARM_STATE.RINGING) {
      return { ok: false, reason: 'not_ringing', message: 'No active ringing alarm to snooze.' };
    }
    if (this.state.snoozeCount >= this.maxSnoozeCount) {
      return { ok: false, reason: 'max_snooze_reached', message: 'Maximum snooze limit reached. Complete verification to dismiss.' };
    }
    const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
    const base = this.snoozeDurationMin;
    let duration = base;
    if (this.shrinkingSnooze) {
      duration = this.state.snoozeCount === 0 ? base : Math.max(1, Math.round(base * 0.6));
    }
    if (typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0) {
      duration = Math.min(duration, Math.max(1, Math.round(minutes)));
    }
    this.state.snoozeCount += 1;
    this.state.snoozeStage = Math.min(4, this.state.activeStage + 1);
    this.state.snoozeUntil = new Date(this.nowFn() + duration * 60_000).toISOString();
    this.state.mode = ALARM_STATE.SNOOZED;
    this.camera.closeWindow('snoozed');
    const line = this.pickDialogue(alarm?.personality || 'jarvis', 'snooze');
    await this._persist();
    this._emit('alarm_snoozed', {
      alarmId: alarm?.id,
      durationMin: duration,
      resumeStage: this.state.snoozeStage,
      snoozeCount: this.state.snoozeCount,
      line,
    });
    return { ok: true, durationMin: duration, resumeStage: this.state.snoozeStage, snoozeUntil: this.state.snoozeUntil, line };
  }

  /**
   * Process a voice transcript through the negation-guarded classifier.
   */
  async handleVoiceTranscript(transcript) {
    if (this.state.mode !== ALARM_STATE.RINGING) {
      return { intent: 'none', negated: false, reason: 'not_ringing' };
    }
    const classified = classifyVoiceAcknowledgement(transcript);
    if (classified.intent === 'snooze') {
      return { ...classified, result: await this.snooze({ minutes: classified.minutes }) };
    }
    if (classified.intent === 'acknowledge') {
      this.state.voiceAcknowledged = true;
      await this._persist();
      const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
      const line = this.pickDialogue(alarm?.personality || 'jarvis', 'ack');
      return {
        ...classified,
        voiceAcknowledged: true,
        challengeRequired: Boolean(this.state.currentChallenge),
        challenge: this.state.currentChallenge
          ? { type: this.state.currentChallenge.type, prompt: this.state.currentChallenge.prompt }
          : null,
        line,
      };
    }
    return classified;
  }

  /**
   * Submit cognitive challenge answer to move into post-ack check-in or complete awakening.
   */
  async submitChallengeAnswer(answer) {
    if (this.state.mode !== ALARM_STATE.RINGING) {
      return { ok: false, reason: 'not_ringing' };
    }
    if (!this.state.currentChallenge) {
      return this._completeVerification();
    }
    const check = verifyChallengeAnswer(this.state.currentChallenge, answer);
    if (!check.correct) {
      this.state.currentChallenge.attempts += 1;
      if (this.state.currentChallenge.attempts >= 3) {
        const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
        this.state.currentChallenge = generateChallenge({ difficulty: 'hard', rand: this.randFn });
        await this._persist();
        return {
          ok: false,
          rotated: true,
          message: 'Three incorrect attempts — issuing a new harder challenge.',
          challenge: { type: this.state.currentChallenge.type, prompt: this.state.currentChallenge.prompt },
          personality: alarm?.personality || 'jarvis',
        };
      }
      await this._persist();
      return { ok: false, attempts: this.state.currentChallenge.attempts, message: 'Incorrect answer. Try again.' };
    }
    return this._completeVerification();
  }

  async _completeVerification() {
    const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
    const now = this.nowFn();
    this.state.currentChallenge = null;
    this.state.mode = ALARM_STATE.VERIFYING;
    this.state.pendingCheckin = {
      dueAtMs: now + DEFAULT_CHECKIN_DELAY_MS,
      deadlineMs: now + DEFAULT_CHECKIN_DELAY_MS + DEFAULT_CHECKIN_WINDOW_MS,
    };
    const line = this.pickDialogue(alarm?.personality || 'jarvis', 'checkin');
    await this._persist();
    this._emit('alarm_verifying', { alarmId: alarm?.id, line, checkinDueAt: new Date(this.state.pendingCheckin.dueAtMs).toISOString() });
    return { ok: true, mode: ALARM_STATE.VERIFYING, pendingCheckin: this.state.pendingCheckin, line };
  }

  /**
   * Evaluate a local camera observation and record verified wake status.
   */
  async submitCameraObservation(obs = {}) {
    if (this.state.mode !== ALARM_STATE.RINGING && this.state.mode !== ALARM_STATE.VERIFYING) {
      return { ok: false, reason: 'not_active' };
    }
    const res = await this.camera.evaluate(obs, this.nowFn());
    if (res.verified) {
      this.state.visionVerified = true;
      await this._persist();
      this._emit('camera_verified', { alarmId: this.state.activeAlarmId, state: res.state, awakeConfidence: res.awakeConfidence });
    }
    return res;
  }

  /**
   * Confirm the delayed post-acknowledgement awake check-in (refuses early or expired confirmation).
   */
  async confirmCheckin(nowMs = this.nowFn()) {
    if (this.state.mode !== ALARM_STATE.VERIFYING || !this.state.pendingCheckin) {
      return { ok: false, reason: 'no_pending_checkin' };
    }
    if (nowMs < this.state.pendingCheckin.dueAtMs) {
      return { ok: false, reason: 'too_early', dueAt: new Date(this.state.pendingCheckin.dueAtMs).toISOString() };
    }
    if (nowMs > this.state.pendingCheckin.deadlineMs) {
      const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
      this.state.mode = ALARM_STATE.RINGING;
      this.state.activeStage = 3;
      this.state.pendingCheckin = null;
      await this._persist();
      return { ok: false, reason: 'checkin_expired', resleep: true, alarmId: alarm?.id };
    }
    const alarm = this.state.alarms.find((a) => a.id === this.state.activeAlarmId);
    const line = this.pickDialogue(alarm?.personality || 'jarvis', 'verified');
    this.state.history.push({
      alarmId: alarm?.id,
      completedAt: new Date(nowMs).toISOString(),
      personality: alarm?.personality || 'jarvis',
      snoozeCount: this.state.snoozeCount,
      visionVerified: this.state.visionVerified,
      voiceAcknowledged: this.state.voiceAcknowledged,
    });
    this._resetActive();
    this.camera.closeWindow('verified');
    await this._persist();
    this._emit('alarm_verified', { alarmId: alarm?.id, line });
    return { ok: true, mode: ALARM_STATE.IDLE, line };
  }

  getStatus() {
    return {
      mode: this.state.mode,
      activeAlarmId: this.state.activeAlarmId,
      activeStage: this.state.activeStage,
      snoozeCount: this.state.snoozeCount,
      snoozeUntil: this.state.snoozeUntil,
      challenge: this.state.currentChallenge
        ? { type: this.state.currentChallenge.type, prompt: this.state.currentChallenge.prompt }
        : null,
      visionVerified: this.state.visionVerified,
      voiceAcknowledged: this.state.voiceAcknowledged,
      pendingCheckin: this.state.pendingCheckin,
      alarms: this.listAlarms(),
      missedAlarmsCount: this.state.missedAlarms.length,
      audio: this.audio.getStatus(),
      camera: this.camera.getPrivacyStatus(),
    };
  }
}
