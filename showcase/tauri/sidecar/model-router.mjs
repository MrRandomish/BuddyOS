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
  reasoning: { label: 'Complex reasoning', require: [], prefer: ['reasoning'] },
  coding: { label: 'Coding', require: [], prefer: ['coding', 'tools'] },
  long_document: { label: 'Long documents', require: ['minContext'], prefer: ['largeContext'] },
  vision: { label: 'Vision & screenshots', require: ['vision'], prefer: ['vision'] },
  structured_extraction: { label: 'Structured extraction', require: ['structuredOutput'], prefer: ['structuredOutput', 'lowLatency'] },
  tool_execution: { label: 'Tool execution', require: ['tools'], prefer: ['tools', 'lowLatency'] },
  local_private: { label: 'Local / private task', require: ['local'], prefer: ['local'] },
};

function capEntry(value, source = PROVENANCE.UNKNOWN) {
  return { value, source };
}

/**
 * Analyze one model strictly from supplied metadata (zero token spend by default).
 * Unsupplied capabilities are explicitly marked `unknown` — never guessed from model name.
 */
export function analyzeModel(meta = {}) {
  const provider = String(meta.provider || 'unknown');
  const id = String(meta.id || '');
  const src = meta.source || (meta.providerReported ? PROVENANCE.PROVIDER : PROVENANCE.UNKNOWN);
  const local = meta.local === true || ['ollama', 'lmstudio', 'local'].includes(provider.toLowerCase());

  const boolCap = (v, s) => (typeof v === 'boolean' ? capEntry(v, s || src) : capEntry(null, PROVENANCE.UNKNOWN));
  const numCap = (v, s) => (typeof v === 'number' && Number.isFinite(v) ? capEntry(v, s || src) : capEntry(null, PROVENANCE.UNKNOWN));

  return {
    key: `${provider}:${id}`,
    provider,
    id,
    available: meta.available !== false,
    local: capEntry(local, meta.local !== undefined ? src : PROVENANCE.INFERRED),
    contextWindow: numCap(meta.contextWindow),
    maxOutputTokens: numCap(meta.maxOutputTokens),
    latencyMs: numCap(meta.latencyMs, meta.latencyMs !== undefined ? PROVENANCE.MEASURED : PROVENANCE.UNKNOWN),
    costPer1kTokens: numCap(meta.costPer1kTokens, meta.costPer1kTokens !== undefined ? PROVENANCE.DOCUMENTED : PROVENANCE.UNKNOWN),
    capabilities: {
      tools: boolCap(meta.tools),
      vision: boolCap(meta.vision),
      structuredOutput: boolCap(meta.structuredOutput),
      audio: boolCap(meta.audio),
      streaming: boolCap(meta.streaming),
      coding: boolCap(meta.coding),
      reasoning: boolCap(meta.reasoning),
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

  if (overrideKey) {
    const hit = models.find((m) => m.key === overrideKey && m.available);
    if (hit) {
      return { selected: hit, reason: `Manual override selected ${hit.key}.`, fallback: null, overridden: true };
    }
    return { selected: null, reason: `Requested override model '${overrideKey}' is unavailable.`, fallback: null, overridden: true };
  }

  if (!autoRouting) {
    const first = models.find((m) => m.available && (!localOnly || m.local.value === true)) || null;
    return {
      selected: first,
      reason: first ? 'Automatic routing disabled; selected first available model.' : 'No available model matches current restrictions.',
      fallback: null,
      overridden: false,
    };
  }

  const profile = TASK_PROFILES[task] || TASK_PROFILES.conversation;
  const required = [...profile.require];
  if (minContext > 0 && !required.includes('minContext')) required.push('minContext');
  if (localOnly && !required.includes('local')) required.push('local');

  const eligible = models.filter((m) => required.every((r) => meetsRequirement(m, r, minContext)));
  if (!eligible.length) {
    return {
      selected: null,
      reason: `No available model verified to satisfy required capability/constraint: ${required.join(', ')}.`,
      fallback: null,
      overridden: false,
    };
  }

  const score = (m) => {
    let s = 0;
    for (const pref of profile.prefer) {
      if (pref === 'local' && m.local.value === true) s += 25;
      else if (pref === 'lowLatency' && typeof m.latencyMs.value === 'number') s += Math.max(0, 30 - m.latencyMs.value / 100);
      else if (pref === 'largeContext' && typeof m.contextWindow.value === 'number') s += Math.min(40, m.contextWindow.value / 8000);
      else if (m.capabilities[pref]?.value === true) s += 40;
    }
    if (costSensitive && typeof m.costPer1kTokens.value === 'number') {
      s += m.costPer1kTokens.value === 0 ? 35 : Math.max(0, 20 - m.costPer1kTokens.value * 10);
    }
    const pIdx = preferredProviders.indexOf(m.provider);
    if (pIdx >= 0) s += Math.max(0, 20 - pIdx * 5);
    return s;
  };

  const ranked = [...eligible].sort((a, b) => score(b) - score(a));
  const best = ranked[0];
  const fallback = ranked[1] || null;
  const reasons = [];
  if (required.length) reasons.push(`meets ${required.join(', ')}`);
  if (best.local.value === true) reasons.push('local execution');
  if (typeof best.latencyMs.value === 'number') reasons.push(`${best.latencyMs.value}ms latency`);
  if (typeof best.contextWindow.value === 'number') reasons.push(`${best.contextWindow.value} ctx`);

  return {
    selected: best,
    reason: `Selected ${best.key} for ${profile.label}${reasons.length ? ` (${reasons.join(', ')})` : ''}.`,
    fallback,
    overridden: false,
  };
}
