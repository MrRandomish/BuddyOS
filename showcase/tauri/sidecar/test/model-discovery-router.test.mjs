// Tests for BuddyOS Model Discovery & Upgraded Intelligent Router.
import assert from 'node:assert/strict';
import {
  discoverConfiguredProviders,
  discoverLocalModels,
  discoverModels,
} from '../model-discovery.mjs';
import {
  ModelRegistry,
  benchmarkModels,
  classifyPromptTask,
  executeWithFallback,
  routeTask,
} from '../model-router.mjs';

// 1. Env provider discovery — never leaks secret values
{
  const fakeEnv = { ANTHROPIC_API_KEY: 'sk-ant-super-secret', OPENAI_API_KEY: '' };
  const providers = discoverConfiguredProviders(fakeEnv);
  const anth = providers.find((p) => p.provider === 'anthropic');
  const oai = providers.find((p) => p.provider === 'openai');
  assert.equal(anth.configured, true);
  assert.equal(oai.configured, false);
  assert.ok(!JSON.stringify(providers).includes('sk-ant-super-secret'));
}

// 2. Local model probe (mocked Ollama + offline LM Studio)
{
  const local = await discoverLocalModels({
    fetchFn: async (url) => {
      if (String(url).includes(':11434')) {
        return { ok: true, json: async () => ({ models: [{ name: 'qwen2.5:3b' }] }) };
      }
      throw new Error('ECONNREFUSED');
    },
  });
  assert.equal(local.models.length, 1);
  assert.equal(local.models[0].id, 'qwen2.5:3b');
  assert.equal(local.models[0].local, true);
  assert.equal(local.probes.find((p) => p.server === 'lmstudio').reachable, false);

  const snapshot = await discoverModels({ env: {}, probeLocal: false });
  assert.equal(snapshot.counts.totalModels, 0);

  // SSRF protection: non-loopback endpoint blocked by default
  const blockedSsrf = await discoverLocalModels({
    ollamaUrl: 'http://169.254.169.254/latest/meta-data',
    lmStudioUrl: 'http://user:pass@127.0.0.1:1234',
    fetchFn: async () => { throw new Error('should never be called'); },
  });
  assert.equal(blockedSsrf.models.length, 0);
  assert.equal(blockedSsrf.probes.find((p) => p.server === 'ollama').reason, 'non_loopback_blocked');
  assert.equal(blockedSsrf.probes.find((p) => p.server === 'lmstudio').reason, 'embedded_credentials_blocked');

  // routeTask handles raw unanalyzed model objects directly from discoverLocalModels() without crashing
  const rawRouted = routeTask(local.models, { task: 'conversation', localOnly: true });
  assert.equal(rawRouted.selected?.id, 'qwen2.5:3b');
}

// 3. Task classification
assert.equal(classifyPromptTask('thanks'), 'acknowledgement');
assert.equal(classifyPromptTask('Nice work there'), 'comment');
assert.equal(classifyPromptTask('Perform a security review for prompt injection'), 'security_review');
assert.equal(classifyPromptTask('Design the system architecture and module boundaries'), 'architecture');
assert.equal(classifyPromptTask('Debug this stack trace crash'), 'debugging');
assert.equal(classifyPromptTask('Refactor this JavaScript function and add unit tests'), 'coding');
assert.equal(classifyPromptTask('Summarize this document briefly'), 'summarisation');
assert.equal(classifyPromptTask('Check camera posture verification'), 'camera_vision');

// 4. Fallback chain & honest substitution notice
{
  const reg = new ModelRegistry();
  const models = reg.analyzeAll([
    { provider: 'anthropic', id: 'claude-sonnet', coding: true, reasoning: true, tools: true, latencyMs: 500, costPer1kTokens: 0.003, providerReported: true },
    { provider: 'openai', id: 'gpt-4o', coding: true, reasoning: true, tools: true, latencyMs: 650, costPer1kTokens: 0.005, providerReported: true },
  ]);
  const route = routeTask(models, { task: 'coding' });
  assert.ok(route.fallbackChain.length >= 1);

  const result = await executeWithFallback(route, async (m) => {
    if (m.provider === 'anthropic') throw new Error('503 overloaded');
    return 'patched!';
  });
  assert.equal(result.ok, true);
  assert.equal(result.substituted, true);
  assert.match(result.substitutionNotice, /substituted compatible fallback/);
  assert.equal(result.modelUsed, 'openai:gpt-4o');
}

// 5. Budget-guarded benchmark harness
{
  const reg = new ModelRegistry();
  const models = reg.analyzeAll([
    { provider: 'a', id: 'm1' },
    { provider: 'b', id: 'm2' },
    { provider: 'c', id: 'm3' },
  ]);
  const bench = await benchmarkModels(models, async () => {}, { maxCalls: 2 });
  assert.equal(bench.ran, 2);
  assert.equal(bench.skipped, 1);
}

console.log('MODEL_DISCOVERY_ROUTER_TESTS_OK');
