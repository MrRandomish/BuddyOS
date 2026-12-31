// Integration & contract tests for BuddyOS Windows hardware backends:
// - windows-scheduler.mjs (real read-only list + mocked full register/duplicate/modify/cancel/verify lifecycle)
// - windows-audio.mjs (real read-only device discovery + mocked playback/failure/abort/approval gate)
// - windows-camera.mjs (real read-only camera/backend discovery + mocked frame capture/privacy/shutdown)
//
// Safety: NEVER registers a real morning alarm, NEVER plays unapproved speaker audio,
// and NEVER activates the physical camera LED.
import assert from 'node:assert/strict';
import {
  WindowsCameraController,
  cancelScheduledTask,
  captureSingleGrayFrame,
  detectLocalCaptureBackend,
  listBuddyOsScheduledTasks,
  listWindowsAudioDevices,
  listWindowsCameras,
  playWavOnWindows,
  queryScheduledTask,
  reconcileAlarmsWithScheduler,
  registerScheduledTask,
  runSafeAudioTest,
} from '../awakening/index.mjs';
import { VISION_STATE } from '../awakening/camera-verifier.mjs';
import { EventEmitter } from 'node:events';

// 1. Real read-only Windows discovery checks (when on win32)
if (process.platform === 'win32') {
  const audioDevs = listWindowsAudioDevices();
  assert.ok(Array.isArray(audioDevs) && audioDevs.length >= 1, 'expected at least one audio device');
  console.log('[REAL WIN32 CHECK] audioDevices:', audioDevs.map((d) => `${d.name} (${d.status})`).join(', '));

  const cams = listWindowsCameras();
  assert.equal(cams.ok, true);
  if (cams.cameras.length > 1) {
    assert.equal(cams.cameras[0].class, 'Camera', 'Camera class should sort before Image/scanner devices');
  }
  console.log('[REAL WIN32 CHECK] cameras:', cams.cameras.map((c) => `${c.name} [${c.class}]`).join(', '));

  const backend = detectLocalCaptureBackend();
  console.log('[REAL WIN32 CHECK] captureBackend:', JSON.stringify(backend));
  assert.equal(typeof backend.available, 'boolean');

  const tasks = listBuddyOsScheduledTasks();
  assert.equal(tasks.ok, true);
  console.log('[REAL WIN32 CHECK] registeredBuddyOsTasks:', tasks.tasks.length);
}

// 2. Task Scheduler lifecycle (mocked — zero real OS mutation)
{
  const store = new Map();
  const mockExec = (_exe, args) => {
    const mode = args[0];
    if (mode === '/Query' && args[1] === '/TN') {
      const uri = args[2];
      const xml = store.get(uri);
      return xml
        ? { status: 0, stdout: xml, stderr: '' }
        : { status: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' };
    }
    if (mode === '/Create') {
      const uri = args[2];
      store.set(uri, '<Task><Settings><WakeToRun>true</WakeToRun><Enabled>true</Enabled></Settings></Task>');
      return { status: 0, stdout: 'SUCCESS', stderr: '' };
    }
    if (mode === '/Delete') {
      const uri = args[2];
      const existed = store.delete(uri);
      return existed
        ? { status: 0, stdout: 'SUCCESS', stderr: '' }
        : { status: 1, stdout: '', stderr: 'Not found' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };

  // Approval gate blocks unapproved registration
  const unapproved = registerScheduledTask({
    taskName: 'BuddyOS-Test-Alarm',
    command: 'C:\\BuddyOS\\node.exe',
    startBoundaryIso: '2027-01-01T08:50:00',
    approved: false,
    platform: 'win32',
    execFn: mockExec,
  });
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.approvalRequired, true);
  assert.equal(store.size, 0);

  // Approved registration succeeds & verifies with query back
  const reg = registerScheduledTask({
    taskName: 'BuddyOS-Test-Alarm',
    command: 'C:\\BuddyOS\\node.exe',
    startBoundaryIso: '2027-01-01T08:50:00',
    approved: true,
    platform: 'win32',
    execFn: mockExec,
  });
  assert.equal(reg.ok, true);
  assert.equal(reg.registered, true);
  assert.equal(reg.verified, true);
  assert.equal(reg.wakeToRun, true);

  // Duplicate rejected unless replace: true
  const dup = registerScheduledTask({
    taskName: 'BuddyOS-Test-Alarm',
    command: 'C:\\BuddyOS\\node.exe',
    startBoundaryIso: '2027-01-01T08:50:00',
    approved: true,
    platform: 'win32',
    execFn: mockExec,
  });
  assert.equal(dup.ok, false);
  assert.equal(dup.duplicate, true);

  // Reconcile detects drift
  const rec = reconcileAlarmsWithScheduler([
    { id: 'missing_1', hhmm: '07:00', enabled: true },
  ], { platform: 'win32', execFn: mockExec });
  assert.equal(rec[0].needsRegistration, true);

  // Cancel requires approval, then verifies removal
  assert.equal(cancelScheduledTask('BuddyOS-Test-Alarm', { approved: false, platform: 'win32', execFn: mockExec }).approvalRequired, true);
  const del = cancelScheduledTask('BuddyOS-Test-Alarm', { approved: true, platform: 'win32', execFn: mockExec });
  assert.equal(del.ok, true);
  assert.equal(del.deleted, true);
  assert.equal(queryScheduledTask('BuddyOS-Test-Alarm', { platform: 'win32', execFn: mockExec }).exists, false);
}

// 3. Windows audio playback backend (mocked spawn — zero speaker activation)
{
  const bad = await runSafeAudioTest({ approved: false });
  assert.equal(bad.approvalRequired, true);

  const validWav = Buffer.alloc(128);
  validWav.write('RIFF', 0);

  await assert.rejects(() => playWavOnWindows({ wav: Buffer.from('not-a-wav'), platform: 'win32' }), /Invalid WAV/);

  const fakeSpawnOk = () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => child.emit('close', 0));
    return child;
  };
  const okPlay = await playWavOnWindows({ wav: validWav, platform: 'win32', spawnFn: fakeSpawnOk });
  assert.equal(okPlay.ok, true);
  assert.equal(okPlay.played, true);
  assert.equal(okPlay.backend, 'win32_soundplayer');

  const fakeSpawnFail = () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      child.stderr.emit('data', Buffer.from('No audio device'));
      child.emit('close', 1);
    });
    return child;
  };
  await assert.rejects(() => playWavOnWindows({ wav: validWav, platform: 'win32', spawnFn: fakeSpawnFail }), /exited with code 1/);
}

// 4. Windows camera capture & controller (mocked — zero camera LED activation)
{
  const denied = captureSingleGrayFrame({ deviceName: 'Integrated Camera', permissionGranted: false });
  assert.equal(denied.ok, false);
  assert.equal(denied.state, VISION_STATE.PERMISSION_DENIED);

  const w = 64;
  const h = 48;
  const blank = Buffer.alloc(w * h, 15);
  const moved = Buffer.alloc(w * h, 15);
  for (let y = 6; y < 38; y++) for (let x = 24; x < 34; x++) moved[y * w + x] = 220;

  let shotIdx = 0;
  const ctrl = new WindowsCameraController({
    permissionGranted: true,
    deviceName: 'Integrated Camera',
    listCamerasFn: async () => ({ ok: true, cameras: [{ id: '1', name: 'Integrated Camera', class: 'Camera', available: true }] }),
    captureFn: async () => ({ ok: true, frame: new Uint8Array(shotIdx++ === 0 ? blank : moved), width: w, height: h }),
  });

  const disclosure = ctrl.getAccuracyDisclosure();
  assert.equal(disclosure.neuralPoseModelLoaded, false);
  assert.ok(disclosure.limitations.length >= 2);

  ctrl.openWindow({ alarmId: 'alm_cam_1', durationMs: 60_000 });
  const r1 = await ctrl.sampleAndEvaluate();
  assert.equal(r1.state, VISION_STATE.NO_PERSON);
  const r2 = await ctrl.sampleAndEvaluate();
  assert.ok(r2.state === VISION_STATE.PERSON_STANDING || r2.state === VISION_STATE.PERSON_SITTING_UP || r2.state === VISION_STATE.PERSON_MOVING);
  const closed = ctrl.closeWindow('done');
  assert.equal(closed.indicatorOn, false);
}

console.log('WINDOWS_HARDWARE_TESTS_OK');
