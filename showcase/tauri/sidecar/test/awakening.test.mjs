// Comprehensive tests for BuddyOS Awakening System:
// NLP parser, Windows powercfg/Task Scheduler dry-run, audio engine, personality dialogue,
// local camera verification, cognitive challenges, voice negation guard, and state machine.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALARM_STATE,
  AwakeningAudioEngine,
  AwakeningService,
  LocalCameraVerifier,
  SAFETY_LIMITS,
  VISION_STATE,
  analyzeFramePair,
  buildScheduledTaskPlan,
  buildTaskSchedulerXml,
  classifyVisionState,
  classifyVoiceAcknowledgement,
  computePrepTime,
  computeSafeVolumeStep,
  createDialogueSelector,
  generateChallenge,
  getAllAwakeningDialogue,
  getAwakeningVoiceConfig,
  parseAlarmCommand,
  parsePowerCfgOutput,
  probeWindowsPowerCapabilities,
  verifyChallengeAnswer,
} from '../awakening/index.mjs';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'buddyos-awakening-test-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

// 1. Natural-language alarm scheduling & exact Boss confirmation
{
  const now = new Date('2026-12-31T22:00:00');
  const parsed = parseAlarmCommand('Wake me up at 9 AM tomorrow.', { now });
  assert.equal(parsed.intent, 'schedule');
  assert.equal(parsed.hour, 9);
  assert.equal(parsed.minute, 0);
  assert.equal(parsed.prep.hhmm, '08:50');
  assert.equal(parsed.confirmation, "Yes, Boss. I'll prepare your system at 8:50 AM and wake you at 9.");

  const weekday = parseAlarmCommand('Set an alarm for 7:30 AM weekdays with Friday', { now });
  assert.equal(weekday.intent, 'schedule');
  assert.equal(weekday.repeat, 'weekdays');
  assert.deepEqual(weekday.weekdays, [1, 2, 3, 4, 5]);
  assert.equal(weekday.personality, 'friday');
  assert.equal(weekday.prep.hhmm, '07:20');

  const snooze = parseAlarmCommand('Snooze 5 minutes', { now });
  assert.equal(snooze.intent, 'snooze');
  assert.equal(snooze.minutes, 5);

  const cancel = parseAlarmCommand('Cancel all alarms', { now });
  assert.equal(cancel.intent, 'cancel');
  assert.equal(cancel.cancelAll, true);

  // Relative "set an alarm for 20 minutes" must NOT parse as 20:00
  const rel20 = parseAlarmCommand('Set an alarm for 20 minutes', { now });
  assert.equal(rel20.intent, 'schedule');
  assert.equal(rel20.hour, 22);
  assert.equal(rel20.minute, 20);

  const midnightPrep = computePrepTime(0, 5, 10);
  assert.equal(midnightPrep.hhmm, '23:55');
}

// 2. Windows power capability probe & safe DRY-RUN Task Scheduler XML
{
  const samplePowerCfg = `
The following sleep states are available on this system:
    Standby (S0 Low Power Idle) Network Connected
    Hibernate
    Fast Startup

The following sleep states are not available on this system:
    Standby (S3)
`;
  const states = parsePowerCfgOutput(samplePowerCfg);
  assert.equal(states.awake.supported, true);
  assert.equal(states.locked.supported, true);
  assert.equal(states.sleep.supported, true);
  assert.equal(states.sleep.mode, 'S0 Modern Standby');
  assert.equal(states.hibernate.supported, true);
  assert.equal(states.shutdown.supported, false);
  assert.equal(states.restart.supported, true);

  // Real read-only probe (does not modify any settings!)
  const realProbe = probeWindowsPowerCapabilities();
  assert.equal(realProbe.states.shutdown.supported, false);
  assert.ok(Array.isArray(realProbe.warnings));

  // taskName is strictly sanitized against URI traversal; args/description are XML-escaped
  const xml = buildTaskSchedulerXml({
    taskName: '..\\..\\Test<Wake>&"Task"',
    description: 'Prep <morning> & "wake"',
    command: 'C:\\BuddyOS\\node.exe',
    args: '--alarm "alm_1" & <x>',
    startBoundaryIso: '2027-01-01T08:50:00',
    weekdays: [1, 2, 3, 4, 5, 1, 99],
  });
  assert.ok(xml.includes('<WakeToRun>true</WakeToRun>'));
  assert.ok(!xml.includes('..\\..\\'));
  assert.ok(xml.includes('&lt;morning&gt; &amp; &quot;wake&quot;'));
  assert.ok(!xml.includes('<x>'));
  assert.ok(xml.includes('<Monday />'));
  assert.equal((xml.match(/<Monday \/>/g) || []).length, 1, 'weekdays must be deduplicated');
  assert.ok(!xml.includes('<undefined'));

  const plan = buildScheduledTaskPlan({ command: 'node.exe', args: 'wake.mjs' });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.applied, false);
  assert.equal(plan.requiresUserApproval, true);
}

// 3. Personality-specific dialogue & anti-echo hygiene
{
  const bank = getAllAwakeningDialogue();
  for (const p of ['jarvis', 'friday', 'ultron']) {
    const cfg = getAwakeningVoiceConfig(p);
    assert.ok(cfg.soundProfiles.length >= 3);
    assert.equal(cfg.escalationCurve.length, 4);
    for (const stage of [1, 2, 3, 4]) {
      for (const line of bank[p][stage]) {
        assert.ok(!/\bgood\s+morning\b/i.test(line), `${p} stage ${stage} contains echo risk phrase`);
        assert.ok(!/\bi['’]?m\s+awake\b/i.test(line), `${p} stage ${stage} contains echo risk phrase`);
        assert.ok(!/\bstop\s+the\s+alarm\b/i.test(line), `${p} stage ${stage} contains echo risk phrase`);
      }
    }
  }
  const pick = createDialogueSelector();
  const a = pick('jarvis', 'ringing', { stage: 1 });
  const b = pick('jarvis', 'ringing', { stage: 1 });
  assert.notEqual(a.text, b.text, 'dialogue selector should rotate non-repeating lines');
}

// 4. Audio engine synthesis, safe volume ramp, rotation & playback failure recovery
{
  assert.equal(computeSafeVolumeStep(0.1, 1.0), 0.25); // capped at +0.15 per step
  assert.equal(computeSafeVolumeStep(0.8, 1.0), SAFETY_LIMITS.MAX_GAIN);

  let failedFirst = false;
  const audio = new AwakeningAudioEngine({
    listDevicesFn: async () => [
      { id: 'bad_bt', name: 'Broken Headset', available: true },
      { id: 'speakers', name: 'Laptop Speakers', available: true },
    ],
    playFn: async ({ device }) => {
      if (device.id === 'bad_bt') { failedFirst = true; throw new Error('Device disconnected'); }
    },
  });

  const cue1 = await audio.playCue({ personality: 'ultron', stage: 1, durationSec: 0.4 });
  assert.equal(cue1.ok, true);
  assert.equal(failedFirst, true);
  assert.equal(cue1.deviceId, 'speakers', 'should recover to fallback output device');
  assert.ok(cue1.bytes > 44);
  assert.ok(cue1.gain <= SAFETY_LIMITS.MAX_GAIN);

  const cue2 = audio.synthesizeCue({ personality: 'ultron', stage: 2, durationSec: 0.3 });
  assert.notEqual(cue1.profileId, cue2.profileId, 'sound profiles should rotate');
  assert.equal(cue2.wav.subarray(0, 4).toString('ascii'), 'RIFF');

  audio.snapshotVolume({ level: 0.35, muted: false, deviceId: 'speakers' });
  assert.equal(audio.restoreVolume('other_dev').restored, false);
  assert.equal(audio.restoreVolume('speakers').restored, true);
}

// 5. Local camera verification — privacy gates, indicator, posture classification
{
  const indicators = [];
  let camNow = 1000;
  const cam = new LocalCameraVerifier({
    permissionGranted: false,
    nowFn: () => camNow,
    onIndicatorChange: (e) => indicators.push(e),
  });

  // Denied by default
  const deniedOpen = cam.openWindow({ alarmId: 'alm_1', startMs: camNow });
  assert.equal(deniedOpen.ok, false);
  assert.equal(deniedOpen.state, VISION_STATE.PERMISSION_DENIED);

  // Grant explicit permission and open authorized window
  cam.setPermission(true);
  const opened = cam.openWindow({ alarmId: 'alm_1', startMs: camNow, durationMs: 60_000 });
  assert.equal(opened.ok, true);
  assert.equal(opened.indicatorOn, true);
  assert.equal(opened.cloudUpload, false);
  assert.equal(opened.recording, false);
  assert.equal(indicators.at(-1).on, true);

  // Merely detecting a person inactive does NOT verify awake
  camNow = 2000;
  const inactive = await cam.evaluate({ personDetected: true, motionRatio: 0.005 });
  assert.equal(inactive.state, VISION_STATE.PERSON_INACTIVE);
  assert.equal(inactive.verified, false);

  // Sitting up increases confidence but does not yet verify standing/exit
  camNow = 3000;
  const sitting = await cam.evaluate({ personDetected: true, pose: 'sitting_up' });
  assert.equal(sitting.state, VISION_STATE.PERSON_SITTING_UP);
  assert.equal(sitting.verified, false);

  // Standing verifies awake
  camNow = 4000;
  const standing = await cam.evaluate({ personDetected: true, pose: 'standing' });
  assert.equal(standing.state, VISION_STATE.PERSON_STANDING);
  assert.equal(standing.verified, true);

  // Leaving bed view after presence detected
  camNow = 5000;
  const left = await cam.evaluate({ personDetected: false });
  assert.equal(left.state, VISION_STATE.PERSON_LEFT_VIEW);
  assert.equal(left.verified, true);

  // Outside window rejected
  camNow = 999_999;
  const expired = await cam.evaluate({ personDetected: true, pose: 'standing' });
  assert.equal(expired.ok, false);
  assert.equal(indicators.at(-1).on, false);

  // Pure-JS frame pair analyzer
  const w = 16;
  const h = 16;
  const f1 = new Uint8Array(w * h).fill(10);
  const f2 = new Uint8Array(w * h).fill(10);
  for (let y = 2; y < 12; y++) for (let x = 6; x < 9; x++) f2[y * w + x] = 200;
  const pair = analyzeFramePair(f1, f2, { width: w, height: h });
  assert.ok(pair.motionRatio > 0.05);
  assert.equal(
    classifyVisionState({ personDetected: true, motionRatio: pair.motionRatio, centroidY: pair.centroidY, bboxAspect: pair.bboxHeightRatio / pair.bboxWidthRatio }),
    VISION_STATE.PERSON_STANDING,
  );
}

// 6. Negation-guarded voice acknowledgement & cognitive challenges
{
  assert.equal(classifyVoiceAcknowledgement("I'm awake").intent, 'acknowledge');
  assert.equal(classifyVoiceAcknowledgement("Don't stop the alarm").intent, 'none');
  assert.equal(classifyVoiceAcknowledgement("Don't stop the alarm").negated, true);
  assert.equal(classifyVoiceAcknowledgement('Not awake yet').intent, 'none');
  assert.equal(classifyVoiceAcknowledgement("I'm awake? No, I'm not").intent, 'none');
  assert.equal(classifyVoiceAcknowledgement('Please do not under any circumstances at all stop the alarm').intent, 'none');
  assert.equal(classifyVoiceAcknowledgement('Give me 5 more minutes').intent, 'snooze');
  assert.equal(classifyVoiceAcknowledgement('Give me 5 more minutes').minutes, 5);

  const ch = generateChallenge({ difficulty: 'easy', type: 'math', rand: () => 0.1 });
  assert.equal(verifyChallengeAnswer(ch, ch.expected).correct, true);
  assert.equal(verifyChallengeAnswer(ch, '9999').correct, false);
}

// 7. Full AwakeningService lifecycle: prep -> trigger -> duplicate guard -> snooze -> escalate -> challenge -> check-in -> restart recovery -> missed alarm
{
  let fakeNow = new Date('2026-12-31T08:40:00').getTime();
  const events = [];
  const stateFile = path.join(TMP, 'awakening.json');

  const svc = new AwakeningService({
    stateFile,
    nowFn: () => fakeNow,
    randFn: () => 0.0,
    onEvent: (e) => events.push(e),
    audioEngine: new AwakeningAudioEngine(),
  });

  const scheduled = await svc.scheduleFromText('Wake me up at 9 AM tomorrow.');
  assert.equal(scheduled.ok, true);
  assert.equal(scheduled.alarm.hhmm, '09:00');
  assert.equal(scheduled.alarm.prep.hhmm, '08:50');

  // Move to prep window (8:50 AM next day)
  fakeNow = new Date('2027-01-01T08:50:00').getTime();
  await svc.tick();
  assert.equal(svc.state.mode, ALARM_STATE.PREPARING);
  assert.ok(events.some((e) => e.type === 'alarm_preparing'));

  // Move to trigger window (9:00 AM)
  fakeNow = new Date('2027-01-01T09:00:00').getTime();
  await svc.tick();
  assert.equal(svc.state.mode, ALARM_STATE.RINGING);
  assert.equal(svc.state.activeStage, 1);

  // Duplicate trigger guard
  const dup = await svc.tick();
  assert.equal(dup.length, 0);

  // Snooze (shrinking + escalating)
  const sn1 = await svc.snooze();
  assert.equal(sn1.ok, true);
  assert.equal(sn1.durationMin, 5);
  assert.equal(sn1.resumeStage, 2);
  assert.equal(svc.state.mode, ALARM_STATE.SNOOZED);

  // Restart recovery mid-snooze after expiry resumes at stage 2!
  fakeNow += 5 * 60_000 + 1000;
  const svc2 = new AwakeningService({ stateFile, nowFn: () => fakeNow, randFn: () => 0.0 });
  const rec = await svc2.recoverOnStartup();
  assert.ok(rec.actions.includes('snooze_resumed'));
  assert.equal(svc2.state.mode, ALARM_STATE.RINGING);
  assert.equal(svc2.state.activeStage, 2);

  // Voice ack alone keeps challenge required
  const voice = await svc2.handleVoiceTranscript("I'm awake");
  assert.equal(voice.voiceAcknowledged, true);
  assert.equal(voice.challengeRequired, true);

  // Solve cognitive challenge -> VERIFYING
  const expected = svc2.state.currentChallenge.expected;
  const solved = await svc2.submitChallengeAnswer(expected);
  assert.equal(solved.ok, true);
  assert.equal(svc2.state.mode, ALARM_STATE.VERIFYING);

  // Early check-in refused
  const early = await svc2.confirmCheckin(fakeNow + 10_000);
  assert.equal(early.ok, false);
  assert.equal(early.reason, 'too_early');

  // Timely check-in completes -> IDLE
  const done = await svc2.confirmCheckin(fakeNow + 3 * 60_000 + 5_000);
  assert.equal(done.ok, true);
  assert.equal(svc2.state.mode, ALARM_STATE.IDLE);

  // Missed alarm scenario (>10m late)
  const missedFile = path.join(TMP, 'awakening-missed.json');
  let mNow = new Date('2026-12-31T22:00:00').getTime();
  const mSvc = new AwakeningService({ stateFile: missedFile, nowFn: () => mNow });
  await mSvc.scheduleFromText('Wake me up at 9 AM tomorrow.');
  mNow = new Date('2027-01-01T10:30:00').getTime();
  const mEvents = await mSvc.tick();
  assert.ok(mEvents.some((e) => e.type === 'alarm_missed'));
  assert.equal(mSvc.state.missedAlarms.length, 1);
}

console.log('AWAKENING_TESTS_OK');
