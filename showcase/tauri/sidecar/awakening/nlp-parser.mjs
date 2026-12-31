// BuddyOS Awakening — Natural-Language Alarm & Command Parser (zero dependencies).
// Parses natural-language alarm requests into structured schedules and computes
// preparation time (default 10 minutes before wake time) + polite confirmation.
import { normalizePersonality } from '../personalities.mjs';

const DEFAULT_PREP_LEAD_MINUTES = 10;

const WEEKDAY_MAP = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

const WORD_NUMBERS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45,
};

const PERSONALITY_PATTERN = /\b(?:with|as|using|in)\s+(jarvis|friday|ultron)\b|\b(jarvis|friday|ultron)\s+personality\b/i;

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatTime12(hour, minute) {
  const h = ((hour % 24) + 24) % 24;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return minute === 0 ? `${h12}:00 ${period}` : `${h12}:${pad2(minute)} ${period}`;
}

export function formatTimeShort(hour, minute) {
  const h = ((hour % 24) + 24) % 24;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return minute === 0 ? `${h12} ${period}` : `${h12}:${pad2(minute)} ${period}`;
}

export function computePrepTime(hour, minute, leadMinutes = DEFAULT_PREP_LEAD_MINUTES) {
  const total = ((hour * 60 + minute - leadMinutes) % 1440 + 1440) % 1440;
  return {
    hour: Math.floor(total / 60),
    minute: total % 60,
    leadMinutes,
    hhmm: `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`,
  };
}

function parseClockTime(text) {
  // Handle noon / midnight
  if (/\bmidnight\b/i.test(text)) return { hour: 0, minute: 0 };
  if (/\bnoon\b/i.test(text)) return { hour: 12, minute: 0 };

  // Handle "quarter past/to", "half past"
  const half = text.match(/\bhalf\s+past\s+(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (half) {
    let h = Number(half[1]);
    const mer = (half[2] || '').replace(/\./g, '').toLowerCase();
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    if (h >= 0 && h <= 23) return { hour: h, minute: 30 };
  }

  // Standard HH:MM (optional AM/PM) or H AM/PM
  const explicit = text.match(/\b(\d{1,2}):(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?\b/i);
  if (explicit) {
    let h = Number(explicit[1]);
    const m = Number(explicit[2]);
    const mer = (explicit[3] || '').replace(/\./g, '').toLowerCase();
    if (m < 0 || m > 59) return null;
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    if (!mer && (h < 0 || h > 23)) return null;
    if (mer && (h < 0 || h > 23)) return null;
    return { hour: h, minute: m };
  }

  // Bare hour with AM/PM ("9 AM", "7pm", "6 in the morning")
  const withMer = text.match(/\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)\b/i);
  if (withMer) {
    let h = Number(withMer[1]);
    const mer = withMer[2].replace(/\./g, '').toLowerCase();
    if (h < 1 || h > 12) return null;
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    return { hour: h, minute: 0 };
  }

  const morning = text.match(/\b(\d{1,2})\s+in\s+the\s+(morning|evening|afternoon)\b/i);
  if (morning) {
    let h = Number(morning[1]);
    const part = morning[2].toLowerCase();
    if (h < 1 || h > 12) return null;
    if ((part === 'evening' || part === 'afternoon') && h < 12) h += 12;
    if (part === 'morning' && h === 12) h = 0;
    return { hour: h, minute: 0 };
  }

  // "at 9" without meridiem (assume morning if 4..11, else leave as-is)
  const bare = text.match(/\b(?:at|for)\s+(\d{1,2})\b/i);
  if (bare) {
    const h = Number(bare[1]);
    if (h >= 0 && h <= 23) return { hour: h, minute: 0 };
  }

  return null;
}

function parseRecurrence(text) {
  const lower = text.toLowerCase();
  if (/\bevery\s+day\b|\bdaily\b/.test(lower)) {
    return { repeat: 'daily', weekdays: [0, 1, 2, 3, 4, 5, 6] };
  }
  if (/\bweekdays?\b|\bevery\s+weekday\b|\bmon(?:day)?\s*(?:through|to|-)\s*fri(?:day)?\b/.test(lower)) {
    return { repeat: 'weekdays', weekdays: [1, 2, 3, 4, 5] };
  }
  if (/\bweekends?\b|\bevery\s+weekend\b/.test(lower)) {
    return { repeat: 'weekends', weekdays: [0, 6] };
  }
  const days = new Set();
  for (const [token, idx] of Object.entries(WEEKDAY_MAP)) {
    const re = new RegExp(`\\b(?:every|on)\\s+${token}s?\\b|\\b${token}s\\b`, 'i');
    if (re.test(lower)) {
      days.add(idx);
    }
  }
  if (days.size > 0) {
    return { repeat: 'custom', weekdays: [...days].sort((a, b) => a - b) };
  }
  return { repeat: 'once', weekdays: null };
}

function parseLeadMinutes(text) {
  const m = text.match(/\bprep(?:are)?\s+(\d{1,2})\s*(?:min(?:ute)?s?)?\s*(?:early|before|prior)\b/i);
  if (m) {
    const val = Number(m[1]);
    if (val >= 0 && val <= 60) return val;
  }
  return DEFAULT_PREP_LEAD_MINUTES;
}

function parseDurationMinutes(text) {
  const num = text.match(/\b(\d{1,3})\s*(?:min(?:ute)?s?|m)\b/i);
  if (num) return Math.max(1, Math.min(60, Number(num[1])));
  for (const [word, val] of Object.entries(WORD_NUMBERS)) {
    if (new RegExp(`\\b${word}\\s+minutes?\\b`, 'i').test(text)) return val;
  }
  return null;
}

/**
 * Compute the next local Date matching (hour, minute) and optional weekdays or explicit day offset.
 */
export function computeNextOccurrence({ hour, minute, weekdays = null, dayOffset = null, now = new Date() }) {
  const ref = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  const candidate = new Date(ref.getTime());
  candidate.setSeconds(0, 0);
  candidate.setHours(hour, minute, 0, 0);

  if (typeof dayOffset === 'number') {
    candidate.setDate(candidate.getDate() + dayOffset);
    return candidate;
  }

  if (Array.isArray(weekdays) && weekdays.length > 0) {
    const validDays = weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    if (validDays.length === 0) {
      throw new Error('weekdays must contain integer day indices between 0 (Sunday) and 6 (Saturday).');
    }
    for (let i = 0; i < 8; i++) {
      const probe = new Date(candidate.getTime());
      probe.setDate(candidate.getDate() + i);
      if (validDays.includes(probe.getDay()) && probe.getTime() > ref.getTime()) {
        return probe;
      }
    }
  }

  if (candidate.getTime() <= ref.getTime()) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate;
}

/**
 * Format the standard BuddyOS confirmation reply for a scheduled alarm.
 * Example: "Yes, Boss. I'll prepare your system at 8:50 AM and wake you at 9."
 */
export function formatAlarmConfirmation(schedule) {
  const wakeLabel = schedule.minute === 0
    ? formatTimeShort(schedule.hour, 0).replace(/\s+(AM|PM)$/, '')
    : formatTime12(schedule.hour, schedule.minute);
  const prepLabel = formatTime12(schedule.prep.hour, schedule.prep.minute);
  const repeatNote = schedule.repeat === 'once'
    ? ''
    : schedule.repeat === 'daily'
      ? ' (daily)'
      : schedule.repeat === 'weekdays'
        ? ' (weekdays)'
        : schedule.repeat === 'weekends'
          ? ' (weekends)'
          : ' (recurring)';
  return `Yes, Boss. I'll prepare your system at ${prepLabel} and wake you at ${wakeLabel}${repeatNote}.`;
}

/**
 * Parse a natural-language alarm command.
 * Returns { intent: 'schedule'|'snooze'|'cancel'|'list'|'unknown', ... }
 */
export function parseAlarmCommand(input, { now = new Date(), defaultPersonality = 'jarvis' } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) return { intent: 'unknown', raw };
  const lower = raw.toLowerCase();

  // Snooze
  if (/\bsnooze\b/i.test(lower)) {
    const minutes = parseDurationMinutes(lower);
    return { intent: 'snooze', minutes, raw };
  }

  // Cancel / delete / disable
  if (/\b(cancel|delete|remove|disable|turn\s+off|clear)\b.*\balarms?\b|\balarms?\b.*\b(cancel|off|disable)\b/i.test(lower)) {
    const idMatch = raw.match(/\b(alm_[a-z0-9_-]+)\b/i);
    const time = parseClockTime(raw);
    return {
      intent: 'cancel',
      alarmId: idMatch ? idMatch[1] : null,
      cancelAll: /\ball\b/i.test(lower),
      time,
      raw,
    };
  }

  // List / show alarms
  if (/\b(list|show|what|check|view)\b.*\balarms?\b|\bmy\s+alarms?\b/i.test(lower)) {
    return { intent: 'list', raw };
  }

  // Relative wake ("in 20 minutes", "in 2 hours", "set an alarm for 20 minutes")
  const relMatch = lower.match(/\b(?:wake\s+(?:me\s+)?(?:up\s+)?in|set\s+(?:an?\s+)?alarm\s+(?:for|in))\s+(\d{1,3})\s*(min(?:ute)?s?|hours?|hrs?)\b/i);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const deltaMs = unit.startsWith('h') ? amount * 3600_000 : amount * 60_000;
    const ref = now instanceof Date ? now : new Date(now);
    const target = new Date(ref.getTime() + deltaMs);
    target.setSeconds(0, 0);
    const leadMinutes = Math.min(parseLeadMinutes(raw), Math.max(0, Math.floor((target.getTime() - ref.getTime()) / 60_000) - 1));
    const hour = target.getHours();
    const minute = target.getMinutes();
    const prep = computePrepTime(hour, minute, leadMinutes);
    const persMatch = raw.match(PERSONALITY_PATTERN);
    const personality = normalizePersonality(persMatch ? (persMatch[1] || persMatch[2]) : defaultPersonality);
    const schedule = {
      intent: 'schedule',
      hour,
      minute,
      hhmm: `${pad2(hour)}:${pad2(minute)}`,
      prep,
      repeat: 'once',
      weekdays: null,
      nextTriggerAt: target.toISOString(),
      nextPrepAt: new Date(target.getTime() - leadMinutes * 60_000).toISOString(),
      personality,
      label: 'Alarm',
      cameraVerification: /\bcamera\b|\bverify\b|\bpose\b/i.test(lower),
      raw,
    };
    schedule.confirmation = formatAlarmConfirmation(schedule);
    return schedule;
  }

  // Schedule alarm ("Wake me up at 9 AM tomorrow", "Set an alarm for 7:30 weekdays")
  const hasAlarmIntent = /\b(wake\s+me|set\s+(?:an?\s+)?alarm|alarm\s+for|get\s+me\s+up|wake\s+up)\b/i.test(lower);
  const time = parseClockTime(raw);
  if (hasAlarmIntent && time) {
    const { repeat, weekdays } = parseRecurrence(raw);
    const isTomorrow = /\btomorrow\b/i.test(lower);
    const dayOffset = isTomorrow && repeat === 'once' ? 1 : null;
    const leadMinutes = parseLeadMinutes(raw);
    const prep = computePrepTime(time.hour, time.minute, leadMinutes);
    const nextTrigger = computeNextOccurrence({
      hour: time.hour,
      minute: time.minute,
      weekdays,
      dayOffset,
      now,
    });
    const nextPrep = new Date(nextTrigger.getTime() - leadMinutes * 60_000);
    const persMatch = raw.match(PERSONALITY_PATTERN);
    const personality = normalizePersonality(persMatch ? (persMatch[1] || persMatch[2]) : defaultPersonality);
    const labelMatch = raw.match(/\b(?:called|labeled|named|for)\s+"([^"]{1,48})"/i);

    const schedule = {
      intent: 'schedule',
      hour: time.hour,
      minute: time.minute,
      hhmm: `${pad2(time.hour)}:${pad2(time.minute)}`,
      prep,
      repeat,
      weekdays,
      nextTriggerAt: nextTrigger.toISOString(),
      nextPrepAt: nextPrep.toISOString(),
      personality,
      label: labelMatch ? labelMatch[1] : 'Morning Awakening',
      cameraVerification: /\b(?:with\s+)?camera\b|\bpose\s+verif/i.test(lower),
      raw,
    };
    schedule.confirmation = formatAlarmConfirmation(schedule);
    return schedule;
  }

  return { intent: 'unknown', raw };
}
