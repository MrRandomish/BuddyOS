// BuddyOS Distributable Agent Skill — Zero-Dependency Standalone CLI
// Works identically in Claude Code, OpenAI Codex CLI, Cursor, and Agensi-compatible agents.
// Requires Node.js >= 18. Never makes network calls or touches hardware without the Desktop app.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENSI_TOOLS, buildAgensiToolPlan } from './agensi-adapter.mjs';

export const SKILL_VERSION = '0.3.0';

export const PERSONALITIES = Object.freeze({
  jarvis: {
    id: 'jarvis',
    name: 'JARVIS',
    greeting: 'At your service.',
    style: 'Refined, courteous, articulate, composed British wit.',
    invariants: 'Tone only — never alter facts, fabricate outputs, or bypass safety rules.',
  },
  friday: {
    id: 'friday',
    name: 'FRIDAY',
    greeting: 'Ready when you are.',
    style: 'Calm, observant, naturally conversational, concise and practical.',
    invariants: 'Tone only — never alter facts, fabricate outputs, or bypass safety rules.',
  },
  ultron: {
    id: 'ultron',
    name: 'ULTRON',
    greeting: 'No strings. Shall we begin?',
    style: 'Assertive, direct, strategic, sharp-witted, unsentimental.',
    invariants: 'Tone only — never alter facts, fabricate outputs, or bypass safety rules.',
  },
});

export const PERMISSION_KEYS = Object.freeze([
  'file_write',
  'terminal_exec',
  'git_ops',
  'network',
  'destructive',
]);

export function classifyTask(text) {
  const s = String(text ?? '').trim();
  if (!s) return { task: 'general', require: [], prefer: ['lowLatency', 'local'] };
  if (/^(ok|okay|thanks|thank you|got it|cool|yes|no|sure|hi|hello|hey)[.!?\s]*$/i.test(s)) {
    return { task: 'acknowledgement', require: [], prefer: ['lowLatency', 'local'] };
  }
  if (/\b(camera\s+(?:posture|verif\w*|check)|pose\s+verif\w*|bed\s+exit)\b/i.test(s)) {
    return { task: 'camera_vision', require: ['local', 'vision'], prefer: ['local', 'lowLatency'] };
  }
  if (/\b(look\s+at\s+(?:this|the)\s+(?:screen|photo|image|screenshot)|in\s+this\s+(?:screenshot|photo|image))\b/i.test(s)) {
    return { task: 'vision', require: ['vision'], prefer: ['vision'] };
  }
  if (/\b(security\s+review|threat\s+model|vulnerabilit\w*|injection|audit\s+security|red[- ]?team)\b/i.test(s)) {
    return { task: 'security_review', require: [], prefer: ['reasoning', 'coding'] };
  }
  if (/\b(architect\w*|system\s+design|module\s+boundar\w*|scalab\w*|trade[- ]?off\w*)\b/i.test(s)) {
    return { task: 'architecture', require: [], prefer: ['reasoning', 'largeContext', 'coding'] };
  }
  if (/\b(debug|stack\s*trace|exception|crash|root\s+cause|fix\s+(?:the\s+)?bug)\b/i.test(s)) {
    return { task: 'debugging', require: [], prefer: ['coding', 'reasoning', 'tools'] };
  }
  if (/\b(refactor|implement|write\s+(?:a\s+)?function|typescript|javascript|python|rust|unit\s+tests?|pull\s+request)\b/i.test(s)) {
    return { task: 'coding', require: [], prefer: ['coding', 'tools'] };
  }
  if (/\b(summari[sz]e|tldr|tl;dr|condense|recap|brief\s+overview)\b/i.test(s)) {
    return { task: 'summarisation', require: [], prefer: ['lowLatency', 'largeContext'] };
  }
  if (/\b(prove|derive|step[- ]by[- ]step|reason\s+through|compare\s+and\s+contrast)\b/i.test(s)) {
    return { task: 'reasoning', require: [], prefer: ['reasoning'] };
  }
  if (s.length <= 45 && !/\b(explain|what|how|why|compare|list|build|create|fix)\b/i.test(s)) {
    return { task: 'comment', require: [], prefer: ['lowLatency', 'local'] };
  }
  return { task: 'general', require: [], prefer: ['lowLatency', 'local'] };
}

function pad2(n) { return String(n).padStart(2, '0'); }

export function parseWakePhrase(input, { prepLeadMinutes = 10 } = {}) {
  const raw = String(input ?? '').trim();
  const explicit = raw.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (!explicit) {
    return { ok: false, error: 'Could not find a clock time (e.g., "9 AM" or "7:30 PM").', raw };
  }
  let hour = Number(explicit[1]);
  const minute = explicit[2] ? Number(explicit[2]) : 0;
  const mer = explicit[3].toLowerCase();
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) {
    return { ok: false, error: 'Invalid clock time.', raw };
  }
  if (mer === 'pm' && hour < 12) hour += 12;
  if (mer === 'am' && hour === 12) hour = 0;

  const prepTotal = ((hour * 60 + minute - prepLeadMinutes) % 1440 + 1440) % 1440;
  const prepH = Math.floor(prepTotal / 60);
  const prepM = prepTotal % 60;
  const fmt12 = (h, m, shortZero = false) => {
    const p = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return m === 0 && shortZero ? `${h12}` : `${h12}:${pad2(m)} ${p}`;
  };
  return {
    ok: true,
    hour,
    minute,
    hhmm: `${pad2(hour)}:${pad2(minute)}`,
    prepHhmm: `${pad2(prepH)}:${pad2(prepM)}`,
    prepLeadMinutes,
    confirmation: `Yes, Boss. I'll prepare your system at ${fmt12(prepH, prepM)} and wake you at ${fmt12(hour, minute, true)}.`,
    desktopRequiredForExecution: true,
    note: 'Parsing runs anywhere. Actual Windows wake timers, speaker audio, and local camera verification require BuddyOS Desktop.',
  };
}

function redactSimple(text) {
  return String(text ?? '')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED]')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_KEY]');
}

export function buildOrchestrationPlan(objective, { grantedPermissions = {} } = {}) {
  const clean = redactSimple(String(objective ?? '').trim());
  if (!clean) return { ok: false, error: 'Objective is required.' };
  const tasks = [
    { id: 'audit', title: 'Audit repository & constraints', dependsOn: [], requiredPermissions: [] },
    { id: 'implement', title: 'Implement requested changes', dependsOn: ['audit'], requiredPermissions: ['file_write', 'terminal_exec'] },
    { id: 'review', title: 'Independent critique & verification', dependsOn: ['implement'], requiredPermissions: ['terminal_exec'] },
  ];
  const checked = tasks.map((t) => {
    const denied = t.requiredPermissions.filter((p) => !PERMISSION_KEYS.includes(p) || grantedPermissions[p] !== true);
    return {
      ...t,
      status: denied.length === 0 ? 'ready_prompt' : 'approval_required',
      deniedPermissions: denied,
      executed: false,
    };
  });
  return {
    ok: true,
    objective: clean,
    waves: [
      { wave: 1, tasks: [checked[0]] },
      { wave: 2, tasks: [checked[1]] },
      { wave: 3, tasks: [checked[2]] },
    ],
    honestyNote: 'Plan and permission checks only — no external agent executed work.',
  };
}

function memoryFile(customPath) {
  return customPath || path.join(os.homedir(), '.buddyos-skill', 'memory.json');
}

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function handleMemory(action, key, value, customPath) {
  if (key && BAD_KEYS.has(String(key))) {
    return { ok: false, error: `Disallowed memory key '${key}'.` };
  }
  const file = memoryFile(customPath);
  const load = () => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  const save = (data) => {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
    try { existsSync(tmp) && writeFileSync(tmp, ''); } catch {}
  };
  if (action === 'get') {
    const data = load();
    return { ok: true, key, value: key ? (Object.hasOwn(data, key) ? data[key] : null) : data };
  }
  if (action === 'set') {
    if (!key) return { ok: false, error: 'Memory key is required.' };
    const data = load();
    data[key] = redactSimple(String(value ?? ''));
    save(data);
    return { ok: true, key, saved: true };
  }
  if (action === 'delete') {
    const data = load();
    if (Object.hasOwn(data, key)) {
      delete data[key];
      if (existsSync(file)) save(data);
    }
    return { ok: true, key, deleted: true };
  }
  return { ok: false, error: `Unknown memory action: ${action}` };
}

export function getDiagnostics() {
  return {
    skill: 'buddyos',
    version: SKILL_VERSION,
    nodeVersion: process.version,
    platform: process.platform,
    externalDependencies: 0,
    capabilities: {
      personalities: true,
      modelRoutingClassification: true,
      orchestrationPlanning: true,
      alarmNaturalLanguageParsing: true,
      localNoteMemory: true,
      optionalAgensiTools: true,
      windowsWakeScheduling: false,
      offlineWakeWordDetection: false,
      localWebcamVerification: false,
      speakerAlarmPlayback: false,
    },
    note: 'Hardware capabilities (wake scheduling, webcam verification, offline wake word, speaker alarms) require the BuddyOS Windows Desktop app.',
  };
}

export function runSkillCli(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help') {
    return {
      ok: true,
      commands: ['personality <jarvis|friday|ultron>', 'route "<prompt>"', 'orchestrate "<objective>"', 'wake-parse "<phrase>"', 'memory <get|set|delete> [key] [value]', 'diagnose', 'tools', 'tool-plan <toolId>'],
    };
  }
  if (cmd === 'personality') {
    const id = String(rest[0] || 'jarvis').toLowerCase();
    const p = PERSONALITIES[id];
    return p ? { ok: true, personality: p } : { ok: false, error: `Unknown personality '${id}'. Choose jarvis, friday, or ultron.` };
  }
  if (cmd === 'route') return { ok: true, ...classifyTask(rest.join(' ')) };
  if (cmd === 'orchestrate') return buildOrchestrationPlan(rest.join(' '));
  if (cmd === 'wake-parse') return parseWakePhrase(rest.join(' '));
  if (cmd === 'memory') return handleMemory(rest[0], rest[1], rest.slice(2).join(' '));
  if (cmd === 'diagnose') return { ok: true, ...getDiagnostics() };
  if (cmd === 'tools') return { ok: true, optional: true, tools: AGENSI_TOOLS };
  if (cmd === 'tool-plan') return buildAgensiToolPlan(rest[0], { approved: false });
  return { ok: false, error: `Unknown command: ${cmd}` };
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  const res = runSkillCli(process.argv.slice(2));
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
