// BuddyOS Awakening — Cognitive Challenges & Negation-Guarded Voice Intent Classifier.
// Zero dependencies. Enforces deny-by-default verification so spoken echo or partial
// phrases never accidentally dismiss an active alarm.

const NEGATION_PREFIX = /(?:don['’]?t|do\s+not|not|never|stop\s+saying|no\s+don['’]?t|cannot|can['’]?t)\b/i;
const TRAILING_NEGATION = /[?,;]\s*(?:no,?\s*)?i['’]?m\s+not\b|\bnot\s+yet\b|\bjust\s+kidding\b/i;

const ACK_PATTERNS = [
  /\bi['’]?m\s+awake\b/i,
  /\bi\s+am\s+awake\b/i,
  /\bi['’]?m\s+up\b(?!\s+(?:in\s+a\s+minute|later|soon|to\s+no\s+good))/i,
  /\bi\s+am\s+up\b/i,
  /\bgood\s+morning\b/i,
  /\bstop\s+the\s+alarm\b/i,
  /\bdismiss\s+(?:the\s+)?alarm\b/i,
  /\bturn\s+off\s+(?:the\s+)?alarm\b/i,
  /\bokay\s+i['’]?m\s+awake\b/i,
];

const SNOOZE_PATTERNS = [
  /\bsnooze\b/i,
  /\bgive\s+me\s+(?:\d+|five|ten|fifteen)\s+more\s+minutes?\b/i,
  /\bfive\s+more\s+minutes?\b/i,
  /\bten\s+more\s+minutes?\b/i,
  /\ba\s+few\s+more\s+minutes?\b/i,
];

const WORD_TO_NUM = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  fifteen: 15, twenty: 20, thirty: 30,
};

function isNegated(text, matchIndex) {
  const before = text.slice(Math.max(0, matchIndex - 80), matchIndex);
  const after = text.slice(matchIndex, Math.min(text.length, matchIndex + 60));
  return NEGATION_PREFIX.test(before) || TRAILING_NEGATION.test(after);
}

/**
 * Classify a transcribed voice utterance during an active alarm.
 * Returns { intent: 'acknowledge'|'snooze'|'none', minutes?: number, negated: boolean, matched?: string }.
 */
export function classifyVoiceAcknowledgement(transcript) {
  const text = String(transcript ?? '').trim();
  if (!text) return { intent: 'none', negated: false };

  for (const re of SNOOZE_PATTERNS) {
    const m = text.match(re);
    if (m) {
      if (isNegated(text, m.index ?? 0)) {
        return { intent: 'none', negated: true, matched: m[0] };
      }
      let minutes = null;
      const numMatch = text.match(/\b(\d{1,2})\s*(?:more\s+)?min/i);
      if (numMatch) minutes = Math.max(1, Math.min(30, Number(numMatch[1])));
      else {
        for (const [w, n] of Object.entries(WORD_TO_NUM)) {
          if (new RegExp(`\\b${w}\\b`, 'i').test(text)) { minutes = n; break; }
        }
      }
      return { intent: 'snooze', minutes, negated: false, matched: m[0] };
    }
  }

  for (const re of ACK_PATTERNS) {
    const m = text.match(re);
    if (m) {
      if (isNegated(text, m.index ?? 0)) {
        return { intent: 'none', negated: true, matched: m[0] };
      }
      return { intent: 'acknowledge', negated: false, matched: m[0] };
    }
  }

  return { intent: 'none', negated: false };
}

const PHRASES = {
  easy: ['awake and ready', 'systems online', 'rising now'],
  medium: ['morning protocol confirmed', 'focus restored now', 'ready for today'],
  hard: ['cognitive override verified', 'standing clear of bed', 'all systems fully operational'],
};

const REVERSE_WORDS = {
  easy: ['wake', 'rise', 'code', 'plan'],
  medium: ['system', 'focus', 'kernel', 'signal'],
  hard: ['protocol', 'chronicle', 'sentinel', 'architecture'],
};

/**
 * Deterministic-capable cognitive challenge generator.
 * Pass `rand` (() => 0..1) in tests for reproducible challenges.
 */
export function generateChallenge({
  difficulty = 'medium',
  type = null,
  rand = Math.random,
} = {}) {
  const safeRand = () => {
    const v = Number(rand());
    if (!Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(0.999999, v));
  };
  const level = ['easy', 'medium', 'hard'].includes(difficulty) ? difficulty : 'medium';
  const types = ['math', 'reverse_word', 'phrase'];
  const chosen = type && types.includes(type)
    ? type
    : types[Math.floor(safeRand() * types.length)];

  if (chosen === 'math') {
    if (level === 'easy') {
      const a = 4 + Math.floor(safeRand() * 9);
      const b = 3 + Math.floor(safeRand() * 9);
      return {
        type: 'math',
        difficulty: level,
        prompt: `What is ${a} + ${b}?`,
        expected: String(a + b),
        attempts: 0,
      };
    }
    if (level === 'medium') {
      const a = 12 + Math.floor(safeRand() * 19);
      const b = 7 + Math.floor(safeRand() * 14);
      const c = 2 + Math.floor(safeRand() * 5);
      return {
        type: 'math',
        difficulty: level,
        prompt: `What is (${a} + ${b}) - ${c}?`,
        expected: String(a + b - c),
        attempts: 0,
      };
    }
    const a = 13 + Math.floor(safeRand() * 12);
    const b = 4 + Math.floor(safeRand() * 6);
    const c = 6 + Math.floor(safeRand() * 14);
    return {
      type: 'math',
      difficulty: level,
      prompt: `What is ${a} × ${b} + ${c}?`,
      expected: String(a * b + c),
      attempts: 0,
    };
  }

  if (chosen === 'reverse_word') {
    const pool = REVERSE_WORDS[level];
    const word = pool[Math.floor(safeRand() * pool.length)];
    return {
      type: 'reverse_word',
      difficulty: level,
      prompt: `Spell "${word}" backwards.`,
      expected: word.split('').reverse().join(''),
      attempts: 0,
    };
  }

  const pool = PHRASES[level];
  const phrase = pool[Math.floor(safeRand() * pool.length)];
  return {
    type: 'phrase',
    difficulty: level,
    prompt: `Type or say the exact phrase: "${phrase}"`,
    expected: phrase,
    attempts: 0,
  };
}

/**
 * Verify a user response against a generated cognitive challenge.
 */
export function verifyChallengeAnswer(challenge, answer) {
  if (!challenge || !challenge.expected) return { correct: false, reason: 'no_challenge' };
  const normalizedExpected = String(challenge.expected).trim().toLowerCase().replace(/\s+/g, ' ');
  const normalizedActual = String(answer ?? '').trim().toLowerCase().replace(/[.!?,]/g, '').replace(/\s+/g, ' ');
  const correct = normalizedActual === normalizedExpected;
  return {
    correct,
    reason: correct ? 'matched' : 'mismatch',
  };
}
