// BuddyOS-native Model Capability Registry, Analyzer & Task Router (zero dependencies).
// Never infers unverified capabilities as confirmed; tracks explicit provenance per capability.

export const PROVENANCE = {
  PROVIDER: 'provider_metadata',
  MEASURED: 'measured',
  DOCUMENTED: 'documented',
  INFERRED: 'inferred',
  UNKNOWN: 'unknown',
};

export const TASK_PROFILES = {
  conversation: { label: 'Simple conversation', require: [], prefer: ['lowLatency', 'local'] },
  comment: { label: 'Short comment', require: [], prefer: ['lowLatency', 'local'] },
  acknowledgement: { label: 'Simple acknowledgement', require: [], prefer: ['lowLatency', 'local'] },
  general: { label: 'General question', require: [], prefer: ['lowLatency', 'local'] },
  summarisation: { label: 'Summarisation', require: [], prefer: ['lowLatency', 'largeContext'] },
  reasoning: { label: 'Complex reasoning', require: [], prefer: ['reasoning'] },
  coding: { label: 'Coding', require: [], prefer: ['coding', 'tools'] },
  debugging: { label: 'Debugging', require: [], prefer: ['coding', 'reasoning', 'tools'] },
  architecture: { label: 'Architecture design', require: [], prefer: ['reasoning', 'largeContext', 'coding'] },
  security_review: { label: 'Security review', require: [], prefer: ['reasoning', 'coding'] },
  agent_prompt: { label: 'Agent prompt construction', require: [], prefer: ['coding', 'reasoning', 'structuredOutput'] },
  camera_vision: { label: 'Camera verification (local)', require: ['local', 'vision'], prefer: ['local', 'lowLatency'] },
  long_document: { label: 'Long documents', require: ['minContext'], prefer: ['largeContext'] },
  vision: { label: 'Vision & screenshots', require: ['vision'], prefer: ['vision'] },
  structured_extraction: { label: 'Structured extraction', require: ['structuredOutput'], prefer: ['structuredOutput', 'lowLatency'] },
  tool_execution: { label: 'Tool execution', require: ['tools'], prefer: ['tools', 'lowLatency'] },
  local_private: { label: 'Local / private task', require: ['local'], prefer: ['local'] },
};

/**
 * Classify a user prompt into a routing task profile without spending AI tokens.
 * Specific task patterns run BEFORE the short-comment fallback so prompts like
 * "Fix the bug in auth.mjs" or "Look at this photo" are classified accurately.
 */
export function classifyPromptTask(text) {
  const s = String(text ?? '').trim();
  if (!s) return 'general';
  if (/^(ok|okay|thanks|thank you|got it|cool|yes|no|sure|hi|hello|hey)[.!?\s]*$/i.test(s)) return 'acknowledgement';
  if (/\b(camera\s+(?:posture|verif\w*|check)|pose\s+verif\w*|bed\s+exit)\b/i.test(s)) return 'camera_vision';
  if (/\b(look\s+at\s+(?:this|the)\s+(?:screen|photo|image|screenshot)|in\s+this\s+(?:screenshot|photo|image)|analy[sz]e\s+(?:this|the)\s+(?:screenshot|photo|image))\b/i.test(s)) return 'vision';
  if (/\b(security\s+review|threat\s+model|vulnerabilit\w*|injection|audit\s+security|red[- ]?team)\b/i.test(s)) return 'security_review';
  if (/\b(architect\w*|system\s+design|module\s+boundar\w*|scalab\w*|trade[- ]?off\w*)\b/i.test(s)) return 'architecture';
  if (/\b(debug|stack\s*trace|exception|crash|why\s+is\s+.*\bfail|root\s+cause|fix\s+(?:the\s+)?bug)\b/i.test(s)) return 'debugging';
  if (/\b(agent\s+prompt|delegate\s+to\s+(?:claude|antigravity|codex)|orchestrat\w*)\b/i.test(s)) return 'agent_prompt';
  if (/\b(refactor|implement|write\s+(?:a\s+)?function|typescript|javascript|python|rust|unit\s+test|pull\s+request)\b/i.test(s)) return 'coding';
  if (/\b(summari[sz]e|tldr|tl;dr|condense|recap|brief\s+overview)\b/i.test(s)) return 'summarisation';
  if (/\b(prove|derive|step[- ]by[- ]step|reason\s+through|compare\s+and\s+contrast|multi[- ]step)\b/i.test(s)) return 'reasoning';
  if (s.length <= 45 && !/\b(explain|what|how|why|compare|list|build|create|fix)\b/i.test(s)) return 'comment';
  return 'general';
}

function capEntry(value, source = PROVENANCE.UNKNOWN) {
  return { value, source };
}

/**
 * Analyze one model strictly from supplied metadata (zero token spend by default).
 * Unsupplied capabilities are explicitly marked `unknown` — never guessed from model name.
 */
export function analyzeModel(meta = {}) {
  const safe = meta && typeof meta === 'object' ? meta : {};
  const provider = String(safe.provider || 'unknown');
  const id = String(safe.id || '');
  const src = safe.source || (safe.providerReported ? PROVENANCE.PROVIDER : PROVENANCE.UNKNOWN);
  const local = safe.local === true || ['ollama', 'lmstudio', 'local'].includes(provider.toLowerCase());

  const boolCap = (v, s) => (typeof v === 'boolean' ? capEntry(v, s || src) : capEntry(null, PROVENANCE.UNKNOWN));
  const numCap = (v, s) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? capEntry(v, s || src) : capEntry(null, PROVENANCE.UNKNOWN));

  return {
    key: `${provider}:${id}`,
    provider,
    id,
    available: safe.available !== false,
    local: capEntry(local, safe.local !== undefined ? src : PROVENANCE.INFERRED),
    contextWindow: numCap(safe.contextWindow),
    maxOutputTokens: numCap(safe.maxOutputTokens),
    latencyMs: numCap(safe.latencyMs, safe.latencyMs !== undefined ? PROVENANCE.MEASURED : PROVENANCE.UNKNOWN),
    costPer1kTokens: numCap(safe.costPer1kTokens, safe.costPer1kTokens !== undefined ? PROVENANCE.DOCUMENTED : PROVENANCE.UNKNOWN),
    capabilities: {
      tools: boolCap(safe.tools),
      vision: boolCap(safe.vision),
      structuredOutput: boolCap(safe.structuredOutput),
      audio: boolCap(safe.audio),
      streaming: boolCap(safe.streaming),
      coding: boolCap(safe.coding),
      reasoning: boolCap(safe.reasoning),
    },
    tokensUsed: 0,
    analyzedAt: new Date().toISOString(),
  };
}

export class ModelRegistry {
  constructor() {
    this.entries = new Map();
  }
  upsert(meta) {
    const analyzed = analyzeModel(meta);
    this.entries.set(analyzed.key, analyzed);
    return analyzed;
  }
  analyzeAll(list = []) {
    return list.map((m) => this.upsert(m));
  }
  invalidate(key) {
    if (key) this.entries.delete(key);
    else this.entries.clear();
  }
  list() {
    return [...this.entries.values()];
  }
}

function meetsRequirement(entry, req, minContext) {
  if (!entry.available) return false;
  if (req === 'local') return entry.local.value === true;
  if (req === 'minContext') {
    return typeof entry.contextWindow.value === 'number' && entry.contextWindow.value >= minContext;
  }
  const c = entry.capabilities[req];
  return Boolean(c && c.value === true);
}

/**
 * Dynamically rank eligible models for a task without silently selecting unsupported
 * capabilities or violating local-only / cost-sensitive user preferences.
 */
export function routeTask(models = [], opts = {}) {
  const {
    task = 'conversation',
    minContext = 0,
    localOnly = false,
    costSensitive = false,
    autoRouting = true,
    overrideKey = null,
    preferredProviders = [],
  } = opts;

  // Normalize raw model objects (e.g. directly from discoverModels()) so routeTask never crashes
  const normalized = (Array.isArray(models) ? models : []).map((m) =>
    m && typeof m === 'object' && m.capabilities && m.local && typeof m.local === 'object' && m.latencyMs && typeof m.latencyMs === 'object'
      ? m
      : analyzeModel(m),
  );

  if (overrideKey) {
    const hit = normalized.find((m) => m.key === overrideKey && m.available);
    if (hit && (!localOnly || hit.local.value === true)) {
      return { selected: hit, reason: `Manual override selected ${hit.key}.`, fallback: null, fallbackChain: [], substituted: false, overridden: true };
    }
    return {
      selected: null,
      reason: hit
        ? `Requested override model '${overrideKey}' violates localOnly constraint.`
        : `Requested override model '${overrideKey}' is unavailable.`,
      fallback: null,
      fallbackChain: [],
      substituted: false,
      overridden: true,
    };
  }

  const profile = TASK_PROFILES[task] || TASK_PROFILES.conversation;
  const required = [...profile.require];
  if (minContext > 0 && !required.includes('minContext')) required.push('minContext');
  if (localOnly && !required.includes('local')) required.push('local');

  if (!autoRouting) {
    const first = normalized.find((m) => required.every((r) => meetsRequirement(m, r, minContext))) || null;
    return {
      selected: first,
      reason: first ? 'Automatic routing disabled; selected first compatible available model.' : 'No available model matches current restrictions.',
      fallback: null,
      fallbackChain: [],
      substituted: false,
      overridden: false,
    };
  }

  const eligible = normalized.filter((m) => required.every((r) => meetsRequirement(m, r, minContext)));
  if (!eligible.length) {
    return {
      selected: null,
      reason: `No available model verified to satisfy required capability/constraint: ${required.join(', ')}.`,
      fallback: null,
      fallbackChain: [],
      substituted: false,
      overridden: false,
    };
  }

  const prefMap = new Map(preferredProviders.map((p, idx) => [p, idx]));
  const score = (m) => {
    let s = 0;
    for (const pref of profile.prefer) {
      if (pref === 'local' && m.local.value === true) s += 25;
      else if (pref === 'lowLatency' && typeof m.latencyMs.value === 'number') s += Math.max(0, 30 - m.latencyMs.value / 100);
      else if (pref === 'largeContext' && typeof m.contextWindow.value === 'number') s += Math.min(40, m.contextWindow.value / 8000);
      else if (m.capabilities[pref]?.value === true) s += 80;
      else if (m.capabilities[pref]?.value === false) s -= 50;
    }
    if (costSensitive && typeof m.costPer1kTokens.value === 'number') {
      s += m.costPer1kTokens.value === 0 ? 30 : Math.max(0, 25 - m.costPer1kTokens.value * 1000);
    }
    const pIdx = prefMap.get(m.provider);
    if (pIdx !== undefined) s += Math.max(0, 20 - pIdx * 5);
    return s;
  };

  const scored = eligible.map((m) => ({ model: m, score: score(m) }));
  scored.sort((a, b) => b.score - a.score);
  const ranked = scored.map((entry) => entry.model);
  const best = ranked[0];
  const fallback = ranked[1] || null;
  const fallbackChain = ranked.slice(1, 4);
  const reasons = [];
  if (required.length) reasons.push(`meets ${required.join(', ')}`);
  if (best.local.value === true) reasons.push('local execution');
  if (typeof best.latencyMs.value === 'number') reasons.push(`${best.latencyMs.value}ms latency`);
  if (typeof best.contextWindow.value === 'number') reasons.push(`${best.contextWindow.value} ctx`);

  return {
    selected: best,
    reason: `Selected ${best.key} for ${profile.label}${reasons.length ? ` (${reasons.join(', ')})` : ''}.`,
    fallback,
    fallbackChain,
    substituted: false,
    overridden: false,
  };
}

/**
 * Execute a routed call with compatible-model fallback and honest substitution reporting.
 */
export async function executeWithFallback(routeResult, callFn) {
  if (!routeResult || !routeResult.selected) {
    return {
      ok: false,
      modelUsed: null,
      substituted: false,
      error: routeResult?.reason || 'No eligible model selected.',
      attempts: [],
    };
  }
  const candidates = [routeResult.selected, ...(routeResult.fallbackChain || (routeResult.fallback ? [routeResult.fallback] : []))];
  const attempts = [];
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    try {
      const start = Date.now();
      const output = await callFn(model);
      const latencyMs = Date.now() - start;
      attempts.push({ key: model.key, ok: true, latencyMs });
      return {
        ok: true,
        modelUsed: model.key,
        substituted: i > 0,
        substitutionNotice: i > 0
          ? `Primary model ${candidates[0].key} failed; substituted compatible fallback ${model.key}.`
          : null,
        latencyMs,
        output,
        attempts,
      };
    } catch (err) {
      attempts.push({ key: model.key, ok: false, error: String(err?.message || err) });
    }
  }
  return {
    ok: false,
    modelUsed: null,
    substituted: false,
    error: `All ${candidates.length} candidate model(s) failed.`,
    attempts,
  };
}

/**
 * Budget-guarded lightweight benchmark harness for comparing model latency.
 * Runs strictly within maxCalls and never fabricates latency numbers.
 */
export async function benchmarkModels(models = [], probeFn, { maxCalls = 3 } = {}) {
  const results = [];
  const available = (Array.isArray(models) ? models : []).filter((m) => m && m.available !== false);
  const safeMax = Number.isFinite(maxCalls) && maxCalls >= 0 ? Math.floor(maxCalls) : 0;
  const cap = Math.min(safeMax, available.length);
  for (let i = 0; i < cap; i++) {
    const model = available[i];
    const started = performance.now();
    try {
      await probeFn(model);
      const elapsedMs = Math.round(performance.now() - started);
      results.push({ key: model.key, ok: true, latencyMs: elapsedMs, source: PROVENANCE.MEASURED });
    } catch (err) {
      results.push({ key: model.key, ok: false, latencyMs: null, error: String(err?.message || err) });
    }
  }
  return {
    ran: results.length,
    skipped: Math.max(0, available.length - cap),
    results,
  };
}
