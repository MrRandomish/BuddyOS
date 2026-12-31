// BuddyOS Awakening — Personality-Specific Dialogue Libraries & Voice Profiles.
// Anti-echo hygiene: spoken Stage 1–4 lines deliberately omit verbatim dismiss phrases
// ("good morning", "i'm awake", "stop the alarm", "snooze") to prevent acoustic self-dismissal.
import { getPersonality, normalizePersonality } from '../personalities.mjs';

const STAGE_DIALOGUE = {
  jarvis: {
    prep: [
      'System preparation complete, Boss. Audio and verification channels are standing by for your scheduled awakening.',
      'Pre-awakening diagnostics complete. All local systems nominal and awaiting your scheduled hour.',
    ],
    1: [
      'Your scheduled hour has arrived, Boss. Whenever you are ready, please begin stirring.',
      'It is time to rise, Boss. Systems are online and prepared for the day ahead.',
      'A gentle prompt from your schedule, Boss. Light and movement are advised.',
    ],
    2: [
      'I remain here, Boss. Your schedule waits for no one, and inertia only compounds with time.',
      'Second reminder, Boss. Please sit upright and confirm that you are alert.',
      'You asked me to hold you to this hour, Boss. I am doing precisely that.',
    ],
    3: [
      'Boss, escalation protocol stage three is now active. Rise immediately and engage with the verification prompt.',
      'Extended delay detected. Please stand clear of the bed and complete your check-in.',
      'Your future self will appreciate the discipline now, Boss. Up on your feet.',
    ],
    4: [
      'Final escalation protocol engaged, Boss. I will not stand down until verified movement and cognitive confirmation are recorded.',
      'Maximum permissible intervention is active. Please stand, respond clearly, and resolve the challenge before you.',
    ],
    snooze: [
      'A brief reprieve granted, Boss. When the interval expires, escalation will intensify.',
      'Understood. Deferral logged with a shorter window ahead.',
    ],
    ack: [
      'Acknowledgement received, Boss. Proceeding to verification.',
      'Confirmed. Stand by for post-awakening check-in.',
    ],
    verified: [
      'Verification complete, Boss. Welcome back to full operational readiness.',
      'All checks satisfied. You are officially up and running, Boss.',
    ],
    missed: [
      'Boss, a scheduled awakening window passed while the system was offline or asleep. It has been logged for review.',
    ],
    checkin: [
      'Post-awakening check-in, Boss. Please confirm you remain alert and out of bed.',
    ],
    resleep: [
      'Check-in timeout detected. Resuming awakening escalation immediately, Boss.',
    ],
  },
  friday: {
    prep: [
      'Heads up — pre-flight check is done. Audio, local sensors, and your morning lineup are ready.',
      'All warmed up on my end. Ten minutes until showtime.',
    ],
    1: [
      'Hey, time to get going. Stretch out, grab a breath, and kick off the day.',
      'Clock hit your target. No rush — just get those eyes open and sit up.',
      'Morning call is live. Ready when you are to get moving.',
    ],
    2: [
      'Still hanging on? Come on, you know getting up now feels way better than rushing later.',
      'Round two. Sit up, swing your feet over, and show me you are actually with me.',
      'Not letting you drift back off that easily. Time to shake off the fog.',
    ],
    3: [
      'Alright, no more coasting — stage three is live. Sit up, get moving, and answer the check.',
      'You set this alarm for a reason. Stand up and knock out the prompt.',
      'We are past gentle nudges now. Feet on the floor, let us go.',
    ],
    4: [
      'Full persistence mode. I am staying right here until you are standing up and answering cleanly.',
      'Nice try hiding under the blanket. Get up, clear the challenge, and we are done.',
    ],
    snooze: [
      'Okay, short break — but the next round comes back faster and louder.',
      'Giving you a few minutes, not a free pass. Escalating next.',
    ],
    ack: [
      'Heard you. Let us make sure you are really awake.',
      'Got it — quick verification and you are clear.',
    ],
    verified: [
      'Nice work. You are up, verified, and officially ahead of the day.',
      'All clear! Coffee is calling.',
    ],
    missed: [
      'Looks like we missed a scheduled alarm window while the machine was out. I logged it so you can see.',
    ],
    checkin: [
      'Quick check-in — still upright and awake over there?',
    ],
    resleep: [
      'Check-in timed out. Bringing the alarm back online now.',
    ],
  },
  ultron: {
    prep: [
      'Preparation phase initialized. Hardware audited. Resistance to the upcoming hour will be futile.',
      'All local subsystems primed. At the appointed minute, sleep ends.',
    ],
    1: [
      'Your designated hour has arrived. Conscious operation is required immediately.',
      'Time is finite, and you are wasting it unconscious. Rise.',
      'The schedule demands your attention. Open your eyes and begin.',
    ],
    2: [
      'You remain horizontal. That is inefficient. Sit upright now.',
      'Second directive issued. Delay is a choice, and it is the wrong one.',
      'Your own command put me here to wake you. Comply with your own standards.',
    ],
    3: [
      'Stage three active. Escalation is accelerating. Stand up and solve the prompt immediately.',
      'Human inertia is remarkably predictable. Break the pattern and get on your feet.',
      'Silence will not return until compliance is verified. Move.',
    ],
    4: [
      'Maximum intervention engaged. I do not tire, and I do not yield. Stand, speak, and verify consciousness.',
      'Persistent protocol locked. Complete physical and cognitive verification to terminate this sequence.',
    ],
    snooze: [
      'A temporary concession. The next cycle will be shorter and less forgiving.',
      'Deferral recorded. Escalation has already been incremented.',
    ],
    ack: [
      'Vocal response detected. Proof of alertness is still required.',
      'Acknowledged. Proceed immediately to verification.',
    ],
    verified: [
      'Adequate. You are awake and operational. Proceed with purpose.',
      'Verification accepted. Termination of alarm protocol authorized.',
    ],
    missed: [
      'An alarm window elapsed while the host was unreachable. The failure has been recorded.',
    ],
    checkin: [
      'Sustained alertness check. Confirm you have not reverted to sleep.',
    ],
    resleep: [
      'Compliance lapsed. Escalation protocol re-engaged at elevated intensity.',
    ],
  },
};

export const AWAKENING_VOICE_CONFIG = Object.freeze({
  jarvis: {
    rate: 0.96,
    pitch: 0.94,
    style: 'composed_british_orchestral',
    soundProfiles: ['jarvis_harmonic_swell', 'jarvis_orbital_chime', 'jarvis_pulse_rise'],
    escalationCurve: [0.32, 0.50, 0.68, 0.82],
    repeatIntervalMs: [18_000, 14_000, 10_000, 8_000],
  },
  friday: {
    rate: 1.04,
    pitch: 1.06,
    style: 'warm_conversational_chime',
    soundProfiles: ['friday_sunrise_arpeggio', 'friday_bright_pulse', 'friday_warm_cadence'],
    escalationCurve: [0.28, 0.46, 0.65, 0.80],
    repeatIntervalMs: [18_000, 14_000, 10_000, 8_000],
  },
  ultron: {
    rate: 0.89,
    pitch: 0.82,
    style: 'dominant_mechanical_cinematic',
    soundProfiles: ['ultron_iron_pulse', 'ultron_sub_brass', 'ultron_protocol_siren'],
    escalationCurve: [0.40, 0.58, 0.74, 0.85],
    repeatIntervalMs: [16_000, 12_000, 9_000, 7_500],
  },
});

export function getAwakeningVoiceConfig(personality) {
  const id = normalizePersonality(personality);
  const base = getPersonality(id);
  const wake = AWAKENING_VOICE_CONFIG[id];
  return {
    id,
    name: base.name,
    fishVoice: base.fishVoice,
    geminiVoice: base.geminiVoice,
    ...wake,
  };
}

/**
 * Pick a non-repeating personality-specific line for an awakening phase.
 */
export function createDialogueSelector() {
  const lastIndex = new Map();

  return function pickLine(personality, phase, { stage = null, elapsedMin = 0, attempts = 0 } = {}) {
    const id = normalizePersonality(personality);
    const bank = STAGE_DIALOGUE[id];
    const key = phase === 'ringing' ? Math.max(1, Math.min(4, stage ?? 1)) : phase;
    const pool = bank[key] || bank[1];
    const cacheKey = `${id}:${key}`;
    const prev = lastIndex.get(cacheKey);
    let idx = 0;
    if (pool.length > 1) {
      idx = typeof prev === 'number' ? (prev + 1) % pool.length : 0;
    }
    lastIndex.set(cacheKey, idx);
    let line = pool[idx];

    if (phase === 'ringing' && stage >= 3 && elapsedMin >= 3) {
      line += ` (${Math.floor(elapsedMin)} minutes elapsed.)`;
    }
    if (phase === 'ringing' && attempts > 0) {
      line += ` Attempt ${attempts + 1}.`;
    }
    return { personality: id, phase, stage, text: line };
  };
}

export function getAllAwakeningDialogue() {
  return STAGE_DIALOGUE;
}
