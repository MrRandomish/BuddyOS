// BuddyOS Awakening — Barrel export.
export {
  parseAlarmCommand,
  computePrepTime,
  computeNextOccurrence,
  formatAlarmConfirmation,
  formatTime12,
  formatTimeShort,
} from './nlp-parser.mjs';

export {
  parsePowerCfgOutput,
  probeWindowsPowerCapabilities,
  buildTaskSchedulerXml,
  buildScheduledTaskPlan,
} from './windows-power.mjs';

export {
  SAFETY_LIMITS,
  computeSafeVolumeStep,
  AwakeningAudioEngine,
} from './audio-engine.mjs';

export {
  AWAKENING_VOICE_CONFIG,
  getAwakeningVoiceConfig,
  createDialogueSelector,
  getAllAwakeningDialogue,
} from './personality-awakening.mjs';

export {
  VISION_STATE,
  analyzeFramePair,
  classifyVisionState,
  LocalCameraVerifier,
} from './camera-verifier.mjs';

export {
  classifyVoiceAcknowledgement,
  generateChallenge,
  verifyChallengeAnswer,
} from './challenges.mjs';

export {
  ALARM_STATE,
  AwakeningService,
} from './service.mjs';

export {
  queryScheduledTask,
  listBuddyOsScheduledTasks,
  registerScheduledTask,
  cancelScheduledTask,
  reconcileAlarmsWithScheduler,
} from './windows-scheduler.mjs';

export {
  listWindowsAudioDevices,
  playWavOnWindows,
  createWindowsAudioEngine,
  runSafeAudioTest,
} from './windows-audio.mjs';

export {
  listWindowsCameras,
  detectLocalCaptureBackend,
  captureSingleGrayFrame,
  WindowsCameraController,
} from './windows-camera.mjs';
