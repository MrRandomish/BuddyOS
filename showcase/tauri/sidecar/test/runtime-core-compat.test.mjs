// 1:1 parity test for BuddyOS-native runtime/core-compat.mjs vs @kenkaiiii/gg-core (5.109.0).
// Zero network calls. Run: node test/runtime-core-compat.test.mjs
import assert from 'node:assert/strict';
import * as gg from '@kenkaiiii/gg-core';
import * as compat from '../runtime/core-compat.mjs';

let checks = 0;
function check(label, fn) {
  fn();
  checks++;
}

// 1. Constants
check('LOCAL_API_KEY_PLACEHOLDER parity', () => {
  assert.equal(compat.LOCAL_API_KEY_PLACEHOLDER, gg.LOCAL_API_KEY_PLACEHOLDER);
});

check('OPENAI_CHATGPT_KEY parity', () => {
  assert.equal(compat.OPENAI_CHATGPT_KEY, gg.OPENAI_CHATGPT_KEY);
});

check('HIDDEN_PROVIDERS parity', () => {
  assert.deepEqual(compat.HIDDEN_PROVIDERS, gg.HIDDEN_PROVIDERS);
});

check('AUTH_PROVIDERS deep parity', () => {
  assert.deepEqual(compat.AUTH_PROVIDERS, gg.AUTH_PROVIDERS);
});

// 2. Key & provider helpers
const providers = [
  ...gg.AUTH_PROVIDERS.map((p) => p.value),
  'local',
  'unknown-provider',
];

check('apiKeyStorageKeys parity', () => {
  for (const p of providers) {
    assert.deepEqual(compat.apiKeyStorageKeys(p), gg.apiKeyStorageKeys(p), `apiKeyStorageKeys(${p})`);
  }
});

check('providerStorageKeys parity', () => {
  for (const p of providers) {
    assert.deepEqual(compat.providerStorageKeys(p), gg.providerStorageKeys(p), `providerStorageKeys(${p})`);
  }
});

check('storageKeyProvider parity', () => {
  const keys = [
    gg.OPENAI_CHATGPT_KEY,
    'kimi-code',
    'glm-coding',
    'xiaomi-credits',
    'gemini-api',
    'anthropic',
    'openai',
    'moonshot',
    'glm',
    'xiaomi',
    'gemini',
    'deepseek',
    'local:ollama',
    'custom-key',
  ];
  for (const k of keys) {
    assert.equal(compat.storageKeyProvider(k), gg.storageKeyProvider(k), `storageKeyProvider(${k})`);
  }
});

check('dualAuthProvider parity', () => {
  for (const p of providers) {
    const actual = compat.dualAuthProvider(p);
    const expected = gg.dualAuthProvider(p);
    if (actual && expected) {
      const { restoreHint: aHint, ...aRest } = actual;
      const { restoreHint: eHint, ...eRest } = expected;
      assert.deepEqual(aRest, eRest, `dualAuthProvider(${p})`);
      assert.ok(aHint && !/ggcoder/i.test(aHint), `dualAuthProvider(${p}) restoreHint must not mention ggcoder`);
    } else {
      assert.deepEqual(actual, expected, `dualAuthProvider(${p})`);
    }
  }
});

check('parseLocalModelId parity', () => {
  const ids = [
    'local/ollama/qwen3.5:4b',
    'local/nvidia/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    'local/lmstudio/gemma-4:12b',
    'local/',
    'local/ollama/',
    'local//model',
    'local/onlyone',
    'openai/gpt-6.2-sol',
    '',
  ];
  for (const id of ids) {
    assert.deepEqual(compat.parseLocalModelId(id), gg.parseLocalModelId(id), `parseLocalModelId(${id})`);
  }
  assert.equal(compat.parseLocalModelId(undefined), undefined);
});

// 3. Static MODELS & lookups
check('MODELS table deep parity', () => {
  assert.equal(compat.MODELS.length, gg.MODELS.length);
  assert.deepEqual(compat.MODELS, gg.MODELS);
});

check('getModel parity for all static models and unknown IDs', () => {
  for (const m of gg.MODELS) {
    assert.deepEqual(compat.getModel(m.id), gg.getModel(m.id), `getModel(${m.id})`);
  }
  assert.equal(compat.getModel('does-not-exist'), gg.getModel('does-not-exist'));
});

check('getModelsForProvider parity', () => {
  for (const p of providers) {
    assert.deepEqual(
      compat.getModelsForProvider(p),
      gg.getModelsForProvider(p),
      `getModelsForProvider(${p})`,
    );
  }
});

check('getAuthStorageKeys parity', () => {
  for (const m of gg.MODELS) {
    assert.deepEqual(
      compat.getAuthStorageKeys(m.provider, m.id),
      gg.getAuthStorageKeys(m.provider, m.id),
      `getAuthStorageKeys(${m.provider}, ${m.id})`,
    );
  }
  assert.deepEqual(
    compat.getAuthStorageKeys('openai', 'unknown-id'),
    gg.getAuthStorageKeys('openai', 'unknown-id'),
  );
});

check('getDefaultModel parity', () => {
  for (const p of providers) {
    assert.deepEqual(compat.getDefaultModel(p), gg.getDefaultModel(p), `getDefaultModel(${p})`);
  }
});

check('getSummaryModel parity', () => {
  for (const m of gg.MODELS) {
    assert.deepEqual(
      compat.getSummaryModel(m.provider, m.id),
      gg.getSummaryModel(m.provider, m.id),
      `getSummaryModel(${m.provider}, ${m.id})`,
    );
  }
  for (const p of providers) {
    assert.deepEqual(
      compat.getSummaryModel(p, 'nonexistent-model'),
      gg.getSummaryModel(p, 'nonexistent-model'),
      `getSummaryModel(${p}, nonexistent-model)`,
    );
  }
});

check('getSupportedThinkingLevels parity', () => {
  for (const m of gg.MODELS) {
    assert.deepEqual(
      compat.getSupportedThinkingLevels(m.provider, m.id),
      gg.getSupportedThinkingLevels(m.provider, m.id),
      `getSupportedThinkingLevels(${m.provider}, ${m.id})`,
    );
  }
  // Extra edge cases
  const extras = [
    ['openai', 'gpt-5-mini'],
    ['openai', 'gpt-5.6-turbo'],
    ['openai', 'gpt-6-luna'],
    ['anthropic', 'claude-opus-4-6'],
    ['anthropic', 'claude-3-5-sonnet'],
    ['moonshot', 'kimi-k2.7-code'],
    ['minimax', 'MiniMax-M3'],
    ['unknown', 'unknown-model'],
  ];
  for (const [p, id] of extras) {
    assert.deepEqual(
      compat.getSupportedThinkingLevels(p, id),
      gg.getSupportedThinkingLevels(p, id),
      `getSupportedThinkingLevels(${p}, ${id})`,
    );
  }
});

check('getLowestThinkingLevel parity', () => {
  for (const m of gg.MODELS) {
    assert.equal(
      compat.getLowestThinkingLevel(m.provider, m.id),
      gg.getLowestThinkingLevel(m.provider, m.id),
      `getLowestThinkingLevel(${m.provider}, ${m.id})`,
    );
  }
  assert.equal(
    compat.getLowestThinkingLevel('unknown', 'unknown-model'),
    gg.getLowestThinkingLevel('unknown', 'unknown-model'),
  );
});

check('getContextWindow parity (standard and Codex accountId)', () => {
  for (const m of gg.MODELS) {
    assert.equal(compat.getContextWindow(m.id), gg.getContextWindow(m.id), `getContextWindow(${m.id})`);
    assert.equal(
      compat.getContextWindow(m.id, { provider: 'openai', accountId: 'acct_123' }),
      gg.getContextWindow(m.id, { provider: 'openai', accountId: 'acct_123' }),
      `getContextWindow(${m.id}, codex)`,
    );
    assert.equal(
      compat.getContextWindow(m.id, { provider: 'openai' }),
      gg.getContextWindow(m.id, { provider: 'openai' }),
      `getContextWindow(${m.id}, openai no account)`,
    );
  }
  assert.equal(compat.getContextWindow('unknown-model'), gg.getContextWindow('unknown-model'));
});

// 4. Runtime model registration & local thinking/default behavior
check('registerRuntimeModels / clearRuntimeModels parity', () => {
  const localReasoning = {
    id: 'local/ollama/qwen3.5:4b',
    name: 'qwen3.5:4b',
    provider: 'local',
    contextWindow: 32768,
    maxOutputTokens: 4096,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'high',
  };
  const localPlain = {
    id: 'local/ollama/gemma4:12b',
    name: 'gemma4:12b',
    provider: 'local',
    contextWindow: 16384,
    maxOutputTokens: 4096,
    supportsThinking: false,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'high',
  };
  try {
    gg.registerRuntimeModels([localReasoning, localPlain]);
    compat.registerRuntimeModels([localReasoning, localPlain]);

    assert.deepEqual(compat.getModel(localReasoning.id), gg.getModel(localReasoning.id));
    assert.deepEqual(compat.getModelsForProvider('local'), gg.getModelsForProvider('local'));
    assert.deepEqual(compat.getDefaultModel('local'), gg.getDefaultModel('local'));
    assert.deepEqual(
      compat.getSupportedThinkingLevels('local', localReasoning.id),
      gg.getSupportedThinkingLevels('local', localReasoning.id),
    );
    assert.equal(
      compat.getLowestThinkingLevel('local', localReasoning.id),
      gg.getLowestThinkingLevel('local', localReasoning.id),
    );
    assert.deepEqual(
      compat.getSupportedThinkingLevels('local', localPlain.id),
      gg.getSupportedThinkingLevels('local', localPlain.id),
    );
    assert.equal(
      compat.getLowestThinkingLevel('local', localPlain.id),
      gg.getLowestThinkingLevel('local', localPlain.id),
    );
    assert.equal(compat.getContextWindow(localReasoning.id), gg.getContextWindow(localReasoning.id));
  } finally {
    gg.clearRuntimeModels();
    compat.clearRuntimeModels();
  }
  assert.deepEqual(compat.getModelsForProvider('local'), gg.getModelsForProvider('local'));
});

// 5. setProviderCatalog override, collision drop, and restore
check('setProviderCatalog override, collision filtering, and restore parity', () => {
  const customCatalog = [
    // Valid openrouter row
    {
      id: 'acme/test-model',
      name: 'ACME Test',
      provider: 'openrouter',
      contextWindow: 128000,
      maxOutputTokens: 16384,
      supportsThinking: true,
      supportsImages: true,
      supportsVideo: false,
      costTier: 'medium',
      maxThinkingLevel: 'high',
      thinkingLevels: ['low', 'high'],
    },
    // Wrong provider — must be dropped
    {
      id: 'anthropic/wrong-provider',
      name: 'Wrong',
      provider: 'anthropic',
      contextWindow: 128000,
      maxOutputTokens: 16384,
      supportsThinking: false,
      supportsImages: false,
      supportsVideo: false,
      costTier: 'low',
      maxThinkingLevel: 'low',
    },
    // Collides with static Anthropic model — must be dropped
    {
      id: 'claude-opus-5-5',
      name: 'Collision',
      provider: 'openrouter',
      contextWindow: 128000,
      maxOutputTokens: 16384,
      supportsThinking: true,
      supportsImages: true,
      supportsVideo: false,
      costTier: 'high',
      maxThinkingLevel: 'max',
    },
  ];
  try {
    const ggInstalled = gg.setProviderCatalog('openrouter', customCatalog);
    const compatInstalled = compat.setProviderCatalog('openrouter', customCatalog);
    assert.deepEqual(compatInstalled, ggInstalled);
    assert.deepEqual(compat.getProviderCatalog('openrouter'), gg.getProviderCatalog('openrouter'));
    assert.deepEqual(compat.getModelsForProvider('openrouter'), gg.getModelsForProvider('openrouter'));
    assert.deepEqual(compat.getModel('acme/test-model'), gg.getModel('acme/test-model'));
    assert.deepEqual(
      compat.getSupportedThinkingLevels('openrouter', 'acme/test-model'),
      gg.getSupportedThinkingLevels('openrouter', 'acme/test-model'),
    );
    assert.equal(
      compat.getLowestThinkingLevel('openrouter', 'acme/test-model'),
      gg.getLowestThinkingLevel('openrouter', 'acme/test-model'),
    );
    // Static model of another provider stays intact
    assert.deepEqual(compat.getModel('claude-opus-5-5'), gg.getModel('claude-opus-5-5'));
  } finally {
    gg.setProviderCatalog('openrouter', undefined);
    compat.setProviderCatalog('openrouter', undefined);
  }
  assert.equal(compat.getProviderCatalog('openrouter'), gg.getProviderCatalog('openrouter'));
  assert.deepEqual(compat.getModelsForProvider('openrouter'), gg.getModelsForProvider('openrouter'));
});

console.log(`PASS runtime-core-compat: ${checks} parity checks passed against @kenkaiiii/gg-core ${'5.109.0'}`);
