// Tests for BuddyOS-native model capability registry, analyzer, and task router.
import assert from 'node:assert/strict';
import { ModelRegistry, PROVENANCE, analyzeModel, routeTask } from '../model-router.mjs';

const reg = new ModelRegistry();
const models = reg.analyzeAll([
  { provider: 'ollama', id: 'llama3.2:3b', local: true, contextWindow: 8192, tools: false, vision: false, latencyMs: 120, costPer1kTokens: 0, providerReported: true },
  { provider: 'anthropic', id: 'claude-sonnet', local: false, contextWindow: 200000, tools: true, vision: true, structuredOutput: true, coding: true, reasoning: true, latencyMs: 900, costPer1kTokens: 0.003, providerReported: true },
  { provider: 'openai', id: 'gpt-4o-mini', local: false, contextWindow: 128000, tools: true, vision: true, structuredOutput: true, latencyMs: 450, costPer1kTokens: 0.0005, providerReported: true },
  { provider: 'custom', id: 'mystery-model' },
]);

// Unknown capabilities stay unknown — never guessed from model name
const mystery = models.find((m) => m.id === 'mystery-model');
assert.equal(mystery.capabilities.vision.source, PROVENANCE.UNKNOWN);
assert.equal(mystery.capabilities.tools.value, null);
assert.equal(mystery.tokensUsed, 0);

// Vision task never picks non-vision local model
const vPick = routeTask(models, { task: 'vision' });
assert.ok(vPick.selected && vPick.selected.capabilities.vision.value === true);

// Local-only + vision impossible -> explains why instead of silently using cloud
const lvPick = routeTask(models, { task: 'vision', localOnly: true });
assert.equal(lvPick.selected, null);
assert.match(lvPick.reason, /vision|local/i);

// Local-only conversation picks Ollama
const convLocal = routeTask(models, { task: 'conversation', localOnly: true });
assert.equal(convLocal.selected?.provider, 'ollama');

// Cost-sensitive tool execution prefers cheaper eligible model
const toolCost = routeTask(models, { task: 'tool_execution', costSensitive: true });
assert.equal(toolCost.selected?.id, 'gpt-4o-mini');

// Manual override respected
const ov = routeTask(models, { task: 'coding', overrideKey: 'ollama:llama3.2:3b' });
assert.equal(ov.selected?.key, 'ollama:llama3.2:3b');
assert.equal(ov.overridden, true);

// Missing override fails cleanly
const badOv = routeTask(models, { overrideKey: 'nope:missing' });
assert.equal(badOv.selected, null);

console.log('MODEL_ROUTER_TESTS_OK');
