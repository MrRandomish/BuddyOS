// BuddyOS-native, zero-GG-dependency drop-in replacements for pure registry,
// storage-key, and model-metadata helpers currently imported from @kenkaiiii/gg-core (5.109.0).
//
// NOTE — Stateful / network-backed @kenkaiiii/gg-core exports NOT implemented here
// (must be migrated separately before @kenkaiiii/gg-core can be uninstalled):
//   - AuthStorage           (file-locked ~/.gg/auth.json credential store & refresh)
//   - loginChatGPT          (PKCE OAuth browser flow, callback server, token exchange)
//   - revokeChatGPTSignIn   (ChatGPT OAuth revocation & cleanup)
//   - ollamaServedContext   (live HTTP probe to Ollama for served context length)
//   - probeEndpoint         (live HTTP discovery for Ollama/LM Studio/OpenAI-compatible)
//   - toModelInfo           (local probe -> ModelInfo enrichment)
//   - parseOpenRouterCatalog / parseOpenCodeCatalog (live gateway catalog parsers)
//   - CHATGPT_USAGE_URL, OPENCODE_CATALOG_URLS, OPENROUTER_DEFAULT_BASE_URL,
//     DEFAULT_LOCAL_ENDPOINTS, localAuthStorageKey

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Placeholder token stored for local endpoints with no API key; never sent on the wire. */
export const LOCAL_API_KEY_PLACEHOLDER = 'local';

/** Auth-storage slot for ChatGPT plan OAuth credentials (dual-auth with `openai`). */
export const OPENAI_CHATGPT_KEY = 'openai-chatgpt';

const KIMI_CODE_KEY = 'kimi-code';
const GLM_CODING_PLAN_KEY = 'glm-coding';
const GLM_CODING_PLAN_BASE_URL = 'https://api.z.ai/api/coding/paas/v4';
const XIAOMI_CREDITS_KEY = 'xiaomi-credits';
const GEMINI_API_KEY = 'gemini-api';
const GEMINI_API_KEY_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const LOCAL_ID_PREFIX = 'local/';

/** Providers currently hidden from user-facing surfaces (empty in gg-core 5.109.0). */
export const HIDDEN_PROVIDERS = Object.freeze([]);

function isHiddenProvider(provider) {
  return HIDDEN_PROVIDERS.includes(provider);
}

function apiKeyDetails(label, billing, when = '') {
  return { apikey: { method: 'apikey', label, billing, when } };
}

const ALL_AUTH_PROVIDERS = [
  {
    value: 'anthropic',
    label: 'Anthropic',
    description: 'Claude Fable 5.2, Fable 5.2 Fast, Opus 5.5, Opus 5.5 Fast, Sonnet 5.5, Haiku 5.5',
    methods: ['oauth', 'apikey'],
    apiKeyLabel: 'Anthropic',
    methodDetails: {
      oauth: {
        method: 'oauth',
        label: 'Sign in with Claude',
        billing: 'Uses your Claude Pro or Max plan.',
        when: "Runs through Anthropic's Claude Code, which GG Coder downloads once (about 140 MB) the first time you pick this.",
        requires: 'A Claude Pro or Max subscription.',
      },
      apikey: {
        method: 'apikey',
        label: 'Anthropic API key',
        billing: 'Pay-per-token from an Anthropic Console key.',
        when: 'No subscription needed. Used only while you are not signed in with Claude.',
      },
    },
  },
  {
    value: 'openai',
    label: 'OpenAI',
    description: 'GPT-6.2 Astra, GPT-6.2 Astra Fast, GPT-6.2 Sol, GPT-6.2 Sol Fast, GPT-6.1 Terra, GPT-6.1 Terra Fast, GPT-6 Luna, GPT-6 Luna Fast',
    methods: ['oauth', 'apikey'],
    apiKeyLabel: 'OpenAI',
    methodDetails: {
      oauth: {
        method: 'oauth',
        label: 'Continue with ChatGPT',
        billing: 'Uses your ChatGPT plan.',
        when: 'Signs in through OpenAI. Manage what GG Coder may use at chatgpt.com/settings/usage.',
        requires: 'A ChatGPT plan.',
      },
      apikey: {
        method: 'apikey',
        label: 'OpenAI API key',
        billing: 'Pay-per-token from an OpenAI Platform key.',
        when: "No subscription needed. Covers you while your ChatGPT plan's usage is out.",
      },
    },
  },
  {
    value: 'gemini',
    label: 'Gemini',
    description: 'Gemini 4 Hydrogen, 4 Argon, 4 Carbon, 3.8 Flash, 3.6 Flash, 3.5 Flash Lite, 3.1 Flash Lite, 3.5 Flash, 3.1 Pro (Preview)',
    methods: ['apikey'],
    apiKeyLabel: 'Gemini',
    apiKeyBaseUrl: GEMINI_API_KEY_BASE_URL,
    apiKeyVariants: [
      {
        key: GEMINI_API_KEY,
        label: 'Google AI Studio',
        kind: 'payg',
        billing: 'Pay-per-token from a Google AI Studio key.',
        baseUrl: GEMINI_API_KEY_BASE_URL,
      },
    ],
    methodDetails: apiKeyDetails('Gemini API key', 'Pay-per-token from a Google AI Studio key.'),
  },
  {
    value: 'xai',
    label: 'xAI (Grok)',
    description: 'Grok 4.7',
    methods: ['apikey'],
    apiKeyLabel: 'xAI',
    methodDetails: apiKeyDetails(
      'xAI API key',
      'Pay-per-token from console.x.ai credits.',
      'SuperGrok and X Premium usage is only offered in apps xAI partners with.',
    ),
  },
  {
    value: 'moonshot',
    label: 'Kimi (Moonshot)',
    description: 'Kimi K3, K2.8 Preview (Kimi Code plan), K2.7 Code, K2.7 Code HighSpeed',
    methods: ['apikey'],
    apiKeyLabel: 'Kimi',
    apiKeyVariants: [
      {
        key: KIMI_CODE_KEY,
        label: 'Kimi Code plan',
        kind: 'plan',
        billing: 'Uses your Kimi Code plan. Create the key in the Kimi Code Console.',
      },
      {
        key: 'moonshot',
        label: 'Moonshot API',
        kind: 'payg',
        billing: 'Pay-per-token from platform.moonshot.ai.',
      },
    ],
    methodDetails: apiKeyDetails(
      'Kimi API key',
      'A Kimi Code plan key uses your plan; a Moonshot key is pay-per-token.',
    ),
  },
  {
    value: 'glm',
    label: 'Z.AI (GLM)',
    description: 'GLM-5.4 (Coding Plan), GLM-5.3 (API key), GLM-5.3-Flash',
    methods: ['apikey'],
    apiKeyLabel: 'Z.AI',
    apiKeyVariants: [
      {
        key: GLM_CODING_PLAN_KEY,
        label: 'GLM Coding Plan',
        kind: 'plan',
        billing: 'Uses your GLM Coding Plan.',
        baseUrl: GLM_CODING_PLAN_BASE_URL,
      },
      {
        key: 'glm',
        label: 'Z.AI API',
        kind: 'payg',
        billing: 'Pay-per-token from your Z.AI account balance.',
      },
    ],
    methodDetails: apiKeyDetails(
      'Z.AI API key',
      'A GLM Coding Plan key uses your plan; a Z.AI API key is pay-per-token.',
    ),
  },
  {
    value: 'minimax',
    label: 'MiniMax',
    description: 'MiniMax M3.1 Flash, M3',
    methods: ['apikey'],
    apiKeyLabel: 'MiniMax',
    methodDetails: apiKeyDetails(
      'MiniMax API key',
      'An M Plan key uses your plan; a pay-as-you-go key is pay-per-token.',
      'The key you paste decides which one is billed.',
    ),
  },
  {
    value: 'xiaomi',
    label: 'Xiaomi (MiMo)',
    description: 'MiMo-V2.6-Pro, MiMo-V2.6-Flash, MiMo-V2.6-Pro-UltraSpeed \u00b7 Token Plan or API Credits',
    methods: ['apikey'],
    apiKeyLabel: 'Xiaomi MiMo',
    apiKeyBaseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
    apiKeyVariants: [
      {
        key: 'xiaomi',
        label: 'Token Plan',
        kind: 'plan',
        billing: 'Uses your MiMo Token Plan.',
        baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1',
      },
      {
        key: XIAOMI_CREDITS_KEY,
        label: 'API Credits',
        kind: 'payg',
        billing: 'Pay-per-token from MiMo API Credits.',
        baseUrl: 'https://api.xiaomimimo.com/v1',
      },
    ],
    methodDetails: apiKeyDetails(
      'Xiaomi MiMo API key',
      'A Token Plan key uses your plan; an API Credits key is pay-per-token.',
    ),
  },
  {
    value: 'deepseek',
    label: 'DeepSeek',
    description: 'DeepSeek V4 Pro, V4.1 Flash',
    methods: ['apikey'],
    apiKeyLabel: 'DeepSeek',
    methodDetails: apiKeyDetails('DeepSeek API key', 'Pay-per-token from platform.deepseek.com.'),
  },
  {
    value: 'sakana',
    label: 'Sakana (Fugu)',
    description: 'Fugu, Fugu Max, Fugu Ultra',
    methods: ['apikey'],
    apiKeyLabel: 'Sakana',
    methodDetails: apiKeyDetails('Sakana API key', 'Pay-per-token from your Sakana API account.'),
  },
  {
    value: 'opencode-go',
    label: 'OpenCode Go',
    description: 'Kimi K3, GLM-5.3, GLM-5.3-Flash and more Go models',
    methods: ['apikey'],
    apiKeyLabel: 'OpenCode',
    methodDetails: apiKeyDetails(
      'OpenCode API key',
      'Uses your OpenCode Go subscription.',
      'Create a personal API key in the OpenCode Console, in a workspace subscribed to Go.',
    ),
  },
  {
    value: 'opencode',
    label: 'OpenCode',
    description: 'Kimi K3, GLM-5.3, GLM-5.3-Flash and more paid Console models',
    methods: ['apikey'],
    apiKeyLabel: 'OpenCode',
    methodDetails: apiKeyDetails(
      'OpenCode API key',
      'Pay-per-token from your OpenCode Console credits.',
      'Free-tier models only run inside OpenCode, so they are not listed here.',
    ),
  },
  {
    value: 'openrouter',
    label: 'OpenRouter',
    description: 'Qwen3.8 Max \u00b7 multi-provider gateway',
    methods: ['apikey'],
    apiKeyLabel: 'OpenRouter',
    methodDetails: apiKeyDetails('OpenRouter API key', 'Pay-per-token from OpenRouter credits.'),
  },
  {
    value: 'huggingface',
    label: 'Hugging Face',
    description: 'Kimi K2.7 Code, DeepSeek V4.1 Flash, GPT-OSS 120B',
    methods: ['apikey'],
    apiKeyLabel: 'Hugging Face',
    methodDetails: apiKeyDetails(
      'Hugging Face token',
      'Pay-per-token from Hugging Face Inference Providers credits.',
    ),
  },
];

export const AUTH_PROVIDERS = ALL_AUTH_PROVIDERS.filter((p) => !isHiddenProvider(p.value));

// ---------------------------------------------------------------------------
// Key & provider helpers
// ---------------------------------------------------------------------------

const DUAL_AUTH_PROVIDERS = [
  {
    provider: 'openai',
    oauthKey: OPENAI_CHATGPT_KEY,
    oauthLabel: 'ChatGPT plan',
    apiKeyLabel: 'OpenAI API key',
    restoreHint: 'Sign in with ChatGPT from BuddyOS Settings → Accounts to use your ChatGPT plan again.',
  },
];

/** Map a storage key back to its canonical provider ID. */
export function storageKeyProvider(storageKey) {
  if (storageKey === OPENAI_CHATGPT_KEY) return 'openai';
  if (storageKey === KIMI_CODE_KEY) return 'moonshot';
  if (storageKey === GLM_CODING_PLAN_KEY) return 'glm';
  if (storageKey === XIAOMI_CREDITS_KEY) return 'xiaomi';
  if (storageKey === GEMINI_API_KEY) return 'gemini';
  return storageKey;
}

/** Ordered API-key storage slots for a provider. */
export function apiKeyStorageKeys(provider) {
  if (provider === 'moonshot') return [KIMI_CODE_KEY, 'moonshot'];
  if (provider === 'glm') return [GLM_CODING_PLAN_KEY, 'glm'];
  if (provider === 'xiaomi') return ['xiaomi', XIAOMI_CREDITS_KEY];
  if (provider === 'gemini') return [GEMINI_API_KEY];
  return [provider];
}

/** Return the dual-auth descriptor for a provider, if any (currently only `openai`). */
export function dualAuthProvider(provider) {
  return DUAL_AUTH_PROVIDERS.find((entry) => entry.provider === provider);
}

/** All auth-storage keys owned by a provider (OAuth first when dual-auth). */
export function providerStorageKeys(provider) {
  const dual = dualAuthProvider(provider);
  return dual ? [dual.oauthKey, dual.provider] : [provider];
}

/** Parse `local/<endpointId>/<rawId>` into its components, or `undefined` if not a valid local ID. */
export function parseLocalModelId(id) {
  if (typeof id !== 'string' || !id.startsWith(LOCAL_ID_PREFIX)) return undefined;
  const rest = id.slice(LOCAL_ID_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash === rest.length - 1) return undefined;
  return { endpointId: rest.slice(0, slash), rawId: rest.slice(slash + 1) };
}

// ---------------------------------------------------------------------------
// Static model registry (parity with @kenkaiiii/gg-core 5.109.0)
// ---------------------------------------------------------------------------

export const MODELS = [
  {
    id: 'claude-fable-5-2',
    name: 'Claude Fable 5.2',
    provider: 'anthropic',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'max',
  },
  {
    id: 'claude-fable-5-2-fast',
    name: 'Claude Fable 5.2 Fast',
    provider: 'anthropic',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'max',
    billing: {
      label: 'bills usage credits',
      detail: "Fast mode bills your Claude usage credits ($16 in / $80 out per million tokens) from the first token, never your plan's included usage.",
      paid: true,
      standardModel: 'claude-fable-5-2',
    },
  },
  {
    id: 'claude-opus-5-5',
    name: 'Claude Opus 5.5',
    provider: 'anthropic',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    defaultThinkingLevel: 'medium',
    maxThinkingLevel: 'max',
  },
  {
    id: 'claude-opus-5-5-fast',
    name: 'Claude Opus 5.5 Fast',
    provider: 'anthropic',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    defaultThinkingLevel: 'medium',
    maxThinkingLevel: 'max',
    billing: {
      label: 'bills usage credits',
      detail: "Fast mode bills your Claude usage credits ($8 in / $40 out per million tokens) from the first token, never your plan's included usage.",
      paid: true,
      standardModel: 'claude-opus-5-5',
    },
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Claude Sonnet 5.5',
    provider: 'anthropic',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    defaultThinkingLevel: 'medium',
    maxThinkingLevel: 'max',
  },
  {
    id: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    provider: 'anthropic',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    defaultThinkingLevel: 'medium',
    maxThinkingLevel: 'max',
  },
  {
    id: 'gpt-6.2-astra',
    name: 'GPT-6.2 Astra',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 272000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'ultra',
  },
  {
    id: 'gpt-6.2-astra-fast',
    name: 'GPT-6.2 Astra Fast',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 272000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'ultra',
    billing: {
      label: '2.5x plan usage',
      detail: 'Codex Fast mode uses your ChatGPT plan limits at 2.5x the standard rate (purchased credits at 2x).',
      paid: false,
    },
  },
  {
    id: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 272000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'ultra',
  },
  {
    id: 'gpt-6.2-sol-fast',
    name: 'GPT-6.2 Sol Fast',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 272000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'ultra',
    billing: {
      label: '2.5x plan usage',
      detail: 'Codex Fast mode uses your ChatGPT plan limits at 2.5x the standard rate (purchased credits at 2x).',
      paid: false,
    },
  },
  {
    id: 'gpt-6.1-terra',
    name: 'GPT-6.1 Terra',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 500000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'ultra',
  },
  {
    id: 'gpt-6.1-terra-fast',
    name: 'GPT-6.1 Terra Fast',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 500000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'low',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'ultra',
    billing: {
      label: '2.5x plan usage',
      detail: 'Codex Fast mode uses your ChatGPT plan limits at 2.5x the standard rate (purchased credits at 2x).',
      paid: false,
    },
  },
  {
    id: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 272000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'medium',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'max',
  },
  {
    id: 'gpt-6-luna-fast',
    name: 'GPT-6 Luna Fast',
    provider: 'openai',
    contextWindow: 1050000,
    codexContextWindow: 272000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    defaultThinkingLevel: 'medium',
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'max',
    billing: {
      label: '2.5x plan usage',
      detail: 'Codex Fast mode uses your ChatGPT plan limits at 2.5x the standard rate (purchased credits at 2x).',
      paid: false,
    },
  },
  {
    id: 'fugu',
    name: 'Fugu',
    provider: 'sakana',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'xhigh',
  },
  {
    id: 'fugu-max',
    name: 'Fugu Max',
    provider: 'sakana',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'xhigh',
  },
  {
    id: 'fugu-ultra',
    name: 'Fugu Ultra',
    provider: 'sakana',
    contextWindow: 1000000,
    maxOutputTokens: 128000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'max',
  },
  {
    id: 'grok-4.7',
    name: 'Grok 4.7',
    provider: 'xai',
    contextWindow: 500000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'xhigh',
  },
  {
    id: 'gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash Lite',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'low',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'medium',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-4-argon',
    name: 'Gemini 4 Argon',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'high',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'high',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-3.8-flash',
    name: 'Gemini 3.8 Flash',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'low',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-3.6-flash',
    name: 'Gemini 3.6 Flash',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'low',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-3.5-flash-lite',
    name: 'Gemini 3.5 Flash Lite',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'low',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-3-flash',
    name: 'Gemini 3.5 Flash',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'low',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'gemini-3.1-pro-preview',
    name: 'Gemini 3.1 Pro (Preview)',
    provider: 'gemini',
    contextWindow: 1048576,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'high',
    maxThinkingLevel: 'high',
    authStorageKeys: ['gemini-api'],
  },
  {
    id: 'kimi-k3',
    name: 'Kimi K3',
    provider: 'moonshot',
    contextWindow: 1048576,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 104857600,
    costTier: 'high',
    maxThinkingLevel: 'max',
    authStorageKeys: ['kimi-code', 'moonshot'],
  },
  {
    id: 'kimi-for-coding',
    name: 'Kimi K2.8 Preview',
    provider: 'moonshot',
    contextWindow: 1048576,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 104857600,
    costTier: 'medium',
    maxThinkingLevel: 'max',
    authStorageKeys: ['kimi-code'],
  },
  {
    id: 'kimi-k2.7-code',
    name: 'Kimi K2.7 Code',
    provider: 'moonshot',
    contextWindow: 262144,
    maxOutputTokens: 262144,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 104857600,
    costTier: 'medium',
    maxThinkingLevel: 'high',
    authStorageKeys: ['kimi-code', 'moonshot'],
  },
  {
    id: 'kimi-k2.7-code-highspeed',
    name: 'Kimi K2.7 Code HighSpeed',
    provider: 'moonshot',
    contextWindow: 262144,
    maxOutputTokens: 262144,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 104857600,
    costTier: 'medium',
    maxThinkingLevel: 'high',
    authStorageKeys: ['kimi-code', 'moonshot'],
  },
  {
    id: 'glm-5.4',
    name: 'GLM-5.4',
    provider: 'glm',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'max',
    authStorageKeys: ['glm-coding'],
  },
  {
    id: 'glm-5.3',
    name: 'GLM-5.3',
    provider: 'glm',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: false,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'max',
    authStorageKeys: ['glm'],
    thinkingLevels: ['low', 'high', 'max'],
  },
  {
    id: 'glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    provider: 'glm',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'max',
    authStorageKeys: ['glm-coding', 'glm'],
  },
  {
    id: 'MiniMax-M3.1-Flash',
    name: 'MiniMax M3.1 Flash',
    provider: 'minimax',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 52428800,
    costTier: 'low',
    maxThinkingLevel: 'max',
  },
  {
    id: 'MiniMax-M3',
    name: 'MiniMax M3',
    provider: 'minimax',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 52428800,
    costTier: 'medium',
    maxThinkingLevel: 'high',
  },
  {
    id: 'mimo-v2.6-pro',
    name: 'MiMo-V2.6-Pro',
    provider: 'xiaomi',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 37748736,
    costTier: 'medium',
    maxThinkingLevel: 'high',
    authStorageKeys: ['xiaomi', 'xiaomi-credits'],
  },
  {
    id: 'mimo-v2.6-flash',
    name: 'MiMo-V2.6-Flash',
    provider: 'xiaomi',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 37748736,
    costTier: 'low',
    maxThinkingLevel: 'high',
    authStorageKeys: ['xiaomi', 'xiaomi-credits'],
  },
  {
    id: 'mimo-v2.6-pro-ultraspeed',
    name: 'MiMo-V2.6-Pro-UltraSpeed',
    provider: 'xiaomi',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 37748736,
    costTier: 'high',
    maxThinkingLevel: 'high',
    authStorageKeys: ['xiaomi', 'xiaomi-credits'],
    billing: {
      label: '10x credits',
      detail: "UltraSpeed uses your Token Plan credits at 10x MiMo-V2.6-Pro's rate (Pro and Max plans only), or bills your API Credits per token at a higher rate.",
      paid: true,
      standardModel: 'mimo-v2.6-pro',
    },
  },
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    provider: 'deepseek',
    contextWindow: 1000000,
    maxOutputTokens: 384000,
    supportsThinking: true,
    supportsImages: false,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'max',
  },
  {
    id: 'deepseek-flash',
    name: 'DeepSeek V4.1 Flash',
    provider: 'deepseek',
    contextWindow: 1000000,
    maxOutputTokens: 384000,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'max',
  },
  {
    id: 'qwen/qwen3.8-max',
    name: 'Qwen3.8 Max',
    provider: 'openrouter',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: true,
    maxVideoBytes: 20971520,
    costTier: 'medium',
    maxThinkingLevel: 'high',
  },
  {
    id: 'opencode-go/kimi-k3',
    name: 'Kimi K3',
    provider: 'opencode-go',
    contextWindow: 1048576,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'max',
    thinkingLevels: ['max'],
  },
  {
    id: 'opencode-go/glm-5.3',
    name: 'GLM-5.3',
    provider: 'opencode-go',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: false,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'max',
    thinkingLevels: ['low', 'high', 'max'],
  },
  {
    id: 'opencode-go/glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    provider: 'opencode-go',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'max',
    thinkingLevels: ['low', 'high', 'max'],
  },
  {
    id: 'opencode/kimi-k3',
    name: 'Kimi K3',
    provider: 'opencode',
    contextWindow: 1048576,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'high',
    maxThinkingLevel: 'max',
    thinkingLevels: ['low', 'high', 'max'],
  },
  {
    id: 'opencode/glm-5.3',
    name: 'GLM-5.3',
    provider: 'opencode',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: false,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'max',
    thinkingLevels: ['low', 'high', 'max'],
  },
  {
    id: 'opencode/glm-5.3-flash',
    name: 'GLM-5.3-Flash',
    provider: 'opencode',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: true,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'max',
    thinkingLevels: ['low', 'high', 'max'],
  },
  {
    id: 'moonshotai/Kimi-K2.7-Code',
    name: 'Kimi K2.7 Code',
    provider: 'huggingface',
    contextWindow: 262144,
    maxOutputTokens: 131072,
    supportsThinking: false,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'medium',
    maxThinkingLevel: 'low',
  },
  {
    id: 'deepseek-ai/DeepSeek-V4.1-Flash',
    name: 'DeepSeek V4.1 Flash',
    provider: 'huggingface',
    contextWindow: 1000000,
    maxOutputTokens: 131072,
    supportsThinking: false,
    supportsImages: true,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'low',
  },
  {
    id: 'openai/gpt-oss-120b',
    name: 'GPT-OSS 120B',
    provider: 'huggingface',
    contextWindow: 131072,
    maxOutputTokens: 65536,
    supportsThinking: true,
    supportsImages: false,
    supportsVideo: false,
    costTier: 'low',
    maxThinkingLevel: 'high',
  },
];

// ---------------------------------------------------------------------------
// Runtime registry & provider catalogs
// ---------------------------------------------------------------------------

const runtimeModels = new Map();
const providerCatalogs = new Map();

/** Add (or replace) runtime-discovered models. Later registrations win by id. */
export function registerRuntimeModels(models) {
  for (const model of models) runtimeModels.set(model.id, model);
}

/** Remove runtime models matching `predicate` (or all of them when omitted). */
export function clearRuntimeModels(predicate) {
  if (!predicate) {
    runtimeModels.clear();
    return;
  }
  for (const [id, model] of runtimeModels) {
    if (predicate(model)) runtimeModels.delete(id);
  }
}

/**
 * Replace (or, with undefined, restore) a provider's listed catalog.
 * Rows whose id is already a static model of another provider are dropped.
 */
export function setProviderCatalog(provider, models) {
  if (!models) {
    providerCatalogs.delete(provider);
    return [];
  }
  const installed = new Map();
  for (const model of models) {
    if (model.provider !== provider) continue;
    if (MODELS.some((m) => m.id === model.id && m.provider !== provider)) continue;
    installed.set(model.id, model);
  }
  providerCatalogs.set(provider, installed);
  return [...installed.values()];
}

export function getProviderCatalog(provider) {
  const catalog = providerCatalogs.get(provider);
  return catalog ? [...catalog.values()] : undefined;
}

export function getAllModels() {
  const synced = [...providerCatalogs.values()].flatMap((c) => [...c.values()]);
  return [
    ...MODELS.filter((m) => !providerCatalogs.has(m.provider)),
    ...synced,
    ...runtimeModels.values(),
  ];
}

function findSynced(id) {
  for (const catalog of providerCatalogs.values()) {
    const hit = catalog.get(id);
    if (hit) return hit;
  }
  return undefined;
}

export function getModel(id) {
  const fixed = MODELS.find((m) => m.id === id);
  if (fixed && !providerCatalogs.has(fixed.provider)) return fixed;
  return findSynced(id) ?? fixed ?? runtimeModels.get(id);
}

export function getModelsForProvider(provider) {
  return getAllModels().filter((m) => m.provider === provider);
}

export function getAuthStorageKeys(provider, modelId) {
  const model = getAllModels().find((m) => m.id === modelId && m.provider === provider);
  return model?.authStorageKeys ?? [provider];
}

const DEFAULT_MODEL_IDS = {
  xiaomi: 'mimo-v2.6-pro',
  openai: 'gpt-6.2-sol',
  gemini: 'gemini-3.1-flash-lite',
  glm: 'glm-5.4',
  moonshot: 'kimi-k3',
  minimax: 'MiniMax-M3.1-Flash',
  deepseek: 'deepseek-v4-pro',
  huggingface: 'moonshotai/Kimi-K2.7-Code',
  opencode: 'opencode/kimi-k3',
  'opencode-go': 'opencode-go/kimi-k3',
  openrouter: 'qwen/qwen3.8-max',
  sakana: 'fugu',
  xai: 'grok-4.7',
};
const FALLBACK_DEFAULT_MODEL_ID = 'claude-sonnet-5-5';

const PLACEHOLDER_LOCAL_MODEL = {
  id: 'local/none/none',
  name: 'No local model discovered',
  provider: 'local',
  contextWindow: 8192,
  maxOutputTokens: 2048,
  supportsThinking: false,
  supportsImages: false,
  supportsVideo: false,
  costTier: 'low',
  maxThinkingLevel: 'high',
};

function registeredModel(id) {
  const model = MODELS.find((m) => m.id === id);
  if (!model) throw new Error(`Default model "${id}" is not in the model registry`);
  return model;
}

export function getDefaultModel(provider) {
  if (provider === 'local') {
    return getModelsForProvider('local')[0] ?? PLACEHOLDER_LOCAL_MODEL;
  }
  return registeredModel(DEFAULT_MODEL_IDS[provider] ?? FALLBACK_DEFAULT_MODEL_ID);
}

function usesOpenAICodexTransport(options) {
  return options?.provider === 'openai' && Boolean(options.accountId);
}

export function getContextWindow(modelId, options) {
  const model = getModel(modelId);
  if (!model) return 200000;
  if (usesOpenAICodexTransport(options) && model.codexContextWindow) {
    return model.codexContextWindow;
  }
  return model.contextWindow;
}

export function getMaxThinkingLevel(modelId) {
  return getModel(modelId)?.maxThinkingLevel ?? 'high';
}

// ---------------------------------------------------------------------------
// Thinking level ladders
// ---------------------------------------------------------------------------

const OPENAI_GPT_THINKING_LEVELS = ['medium', 'high', 'xhigh'];
const OPENAI_GPT_56_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const SAKANA_THINKING_LEVELS = ['high', 'xhigh', 'max'];
const DEEPSEEK_THINKING_LEVELS = ['low', 'high', 'max'];
const XAI_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh'];
const ANTHROPIC_XHIGH_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ANTHROPIC_ADAPTIVE_THINKING_LEVELS = ['low', 'medium', 'high', 'max'];
const MOONSHOT_K3_THINKING_LEVELS = ['low', 'high', 'max'];
const GLM_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MINIMAX_EFFORT_THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LOCAL_THINKING_LEVELS = ['low', 'medium', 'high', 'max'];

function isOpenAIGptModel(provider, model) {
  return provider === 'openai' && model.startsWith('gpt-');
}

function isSakanaModel(provider) {
  return provider === 'sakana';
}

function isXaiModel(provider) {
  return provider === 'xai';
}

function isMoonshotK3Model(provider, model) {
  return provider === 'moonshot' && (model === 'kimi-k3' || model === 'kimi-for-coding');
}

function isGlmModel(provider) {
  return provider === 'glm';
}

function isMiniMaxEffortModel(provider, model) {
  return provider === 'minimax' && model.startsWith('MiniMax-M3.1');
}

function isAnthropicXhighModel(provider, model) {
  return provider === 'anthropic' && /fable-5|mythos-5|opus-5|opus-4-8|opus-4-7|sonnet-5[-.]5|haiku-5[-.]5/.test(model);
}

function isAnthropicAdaptiveModel(provider, model) {
  return provider === 'anthropic' && /opus-5|opus-4-8|opus-4-7|opus-4-6|sonnet-5|haiku-5|fable-5|mythos-5/.test(model);
}

export function getSupportedThinkingLevels(provider, model) {
  if (provider === 'local') {
    const info = getModel(model);
    if (!info?.supportsThinking) return [];
    const maxIndex = LOCAL_THINKING_LEVELS.indexOf(info.maxThinkingLevel);
    return maxIndex === -1 ? LOCAL_THINKING_LEVELS.slice(0, 3) : LOCAL_THINKING_LEVELS.slice(0, maxIndex + 1);
  }
  const declared = getModel(model)?.thinkingLevels;
  if (declared && declared.length > 0) return declared;
  const maxLevel = getMaxThinkingLevel(model);
  if (isAnthropicAdaptiveModel(provider, model)) {
    const levels = isAnthropicXhighModel(provider, model)
      ? ANTHROPIC_XHIGH_THINKING_LEVELS
      : ANTHROPIC_ADAPTIVE_THINKING_LEVELS;
    const maxIndex = levels.indexOf(maxLevel);
    if (maxIndex === -1) return ['low', 'medium', 'high'];
    return levels.slice(0, maxIndex + 1);
  }
  if (isSakanaModel(provider)) {
    const maxIndex = SAKANA_THINKING_LEVELS.indexOf(maxLevel);
    return maxIndex === -1 ? SAKANA_THINKING_LEVELS : SAKANA_THINKING_LEVELS.slice(0, maxIndex + 1);
  }
  if (isXaiModel(provider)) {
    const maxIndex = XAI_THINKING_LEVELS.indexOf(maxLevel);
    return maxIndex === -1 ? XAI_THINKING_LEVELS : XAI_THINKING_LEVELS.slice(0, maxIndex + 1);
  }
  if (isMoonshotK3Model(provider, model)) return MOONSHOT_K3_THINKING_LEVELS;
  if (provider === 'deepseek') return DEEPSEEK_THINKING_LEVELS;
  if (isMiniMaxEffortModel(provider, model)) return MINIMAX_EFFORT_THINKING_LEVELS;
  if (isGlmModel(provider)) {
    const maxIndex = GLM_THINKING_LEVELS.indexOf(maxLevel);
    return maxIndex === -1 ? GLM_THINKING_LEVELS : GLM_THINKING_LEVELS.slice(0, maxIndex + 1);
  }
  if (!isOpenAIGptModel(provider, model)) return [maxLevel];
  const levels =
    model.startsWith('gpt-5.6-') || model.startsWith('gpt-6-') || model.startsWith('gpt-6.')
      ? OPENAI_GPT_56_THINKING_LEVELS
      : OPENAI_GPT_THINKING_LEVELS;
  const maxIndex = levels.indexOf(maxLevel);
  if (maxIndex === -1) return ['medium'];
  return levels.slice(0, maxIndex + 1);
}

export function getLowestThinkingLevel(provider, model) {
  if (getModel(model)?.supportsThinking === false) return undefined;
  return getSupportedThinkingLevels(provider, model)[0];
}

// ---------------------------------------------------------------------------
// Summary model selection
// ---------------------------------------------------------------------------

const SUMMARY_COST_TIER = {
  anthropic: 'medium',
  openai: 'low',
  glm: 'low',
  deepseek: 'low',
  huggingface: 'low',
};

export function getSummaryModel(provider, currentModelId) {
  const tier = SUMMARY_COST_TIER[provider];
  const tagged = tier
    ? getModelsForProvider(provider).find((m) => m.costTier === tier && m.billing === undefined)
    : undefined;
  return tagged ?? getModel(currentModelId) ?? getDefaultModel(provider);
}

// ---------------------------------------------------------------------------
// Catalog & Local Endpoint Helpers (migrated from @kenkaiiii/gg-core)
// ---------------------------------------------------------------------------

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

export const OPENCODE_CATALOG_URLS = Object.freeze({
  opencode: 'https://opencode.ai/inference/v1/models',
  'opencode-go': 'https://opencode.ai/inference/go/v1/models',
});

export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';

export const DEFAULT_LOCAL_ENDPOINTS = Object.freeze([
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    kind: 'ollama',
  },
]);

export function localAuthStorageKey(endpointId) {
  return `local:${String(endpointId ?? '').trim()}`;
}

export function parseOpenRouterCatalog(body) {
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
  const models = [];
  for (const row of rows) {
    if (!row || typeof row.id !== 'string' || !row.id.trim()) continue;
    const supported = Array.isArray(row.supported_parameters) ? row.supported_parameters : [];
    // OpenRouter models without tool calling cannot serve as agent models
    if (!supported.includes('tools')) continue;
    const inputModalities = Array.isArray(row.architecture?.input_modalities) ? row.architecture.input_modalities : [];
    const modality = String(row.architecture?.modality || '');
    const contextWindow = Number(row.context_length) || 32_768;
    const maxOutputTokens = Number(row.top_provider?.max_completion_tokens) || Math.min(8192, Math.max(1024, Math.floor(contextWindow / 4)));
    models.push({
      id: row.id.trim(),
      name: String(row.name || row.id).trim(),
      provider: 'openrouter',
      contextWindow,
      maxOutputTokens,
      supportsTools: true,
      supportsImages: inputModalities.includes('image') || modality.includes('image') || modality.includes('vision'),
      supportsThinking: Boolean(row.reasoning || supported.includes('reasoning')),
    });
  }
  return { models };
}

export function parseOpenCodeCatalog(provider, body) {
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const models = [];
  for (const row of rows) {
    const id = typeof row === 'string' ? row : row?.id;
    if (!id || typeof id !== 'string') continue;
    if (typeof row === 'object' && row?.capabilities?.tools?.supported === false) continue;
    const contextWindow = Number(row?.context_length ?? row?.contextWindow ?? row?.limit?.context) || 64_000;
    const rawId = id.trim();
    const fullId = rawId.startsWith(`${provider}/`) ? rawId : `${provider}/${rawId}`;
    models.push({
      id: fullId,
      name: String((typeof row === 'object' && row?.name) || rawId).trim(),
      provider,
      contextWindow,
      maxOutputTokens: Math.min(8192, Math.max(1024, Math.floor(contextWindow / 4))),
      supportsTools: row?.supports_tools !== false,
      supportsImages: Boolean(row?.supports_images || row?.vision || row?.capabilities?.vision?.supported),
      supportsThinking: Boolean(row?.supports_thinking || row?.reasoning || row?.capabilities?.reasoning?.supported),
    });
  }
  return { models };
}

export function toModelInfo(raw, endpoint = {}) {
  const endpointId = String(raw?.endpointId || endpoint.id || 'local');
  const rawId = String(raw?.rawId || raw?.id || raw?.name || '').trim();
  const id = rawId.startsWith('local/') ? rawId : `local/${endpointId}/${rawId}`;
  const contextWindow = Number(raw?.contextWindow) > 0 ? Number(raw.contextWindow) : 4096;
  const authKey = localAuthStorageKey(endpointId);
  return {
    id,
    name: String(raw?.name || rawId || id),
    provider: 'local',
    authStorageKeys: [authKey],
    contextWindow,
    maxOutputTokens: Number(raw?.maxOutputTokens) > 0
      ? Number(raw.maxOutputTokens)
      : Math.max(512, Math.min(4096, Math.floor(contextWindow / 4))),
    supportsImages: Boolean(raw?.supportsImages || endpoint.supportsImages),
    supportsThinking: Boolean(raw?.supportsThinking),
  };
}

export async function probeEndpoint(endpoint, { apiKey, timeoutMs = 4000, signal, fetch: doFetch = (...a) => fetch(...a) } = {}) {
  const base = String(endpoint?.baseUrl || '').replace(/\/+$/, '');
  if (!base) return { endpoint, reachable: false, models: [], reason: 'Missing endpoint URL' };
  const safeTimeout = Number.isFinite(Number(timeoutMs)) ? Math.max(100, Math.min(30_000, Number(timeoutMs))) : 4000;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) return { endpoint, reachable: false, models: [], reason: 'cancelled' };
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), safeTimeout);
  try {
    const token = apiKey ?? endpoint?.apiKey;
    const headers = token && token !== LOCAL_API_KEY_PLACEHOLDER ? { Authorization: `Bearer ${token}` } : {};
    const url = `${base}/models`;
    const res = await doFetch(url, { headers, signal: controller.signal, redirect: 'error' });
    if (!res?.ok) {
      const reason = (res?.status === 401 || res?.status === 403)
        ? `rejected the API key (HTTP ${res.status})`
        : `HTTP ${res?.status ?? 0}`;
      return { endpoint, reachable: false, models: [], reason };
    }
    const body = await res.json();
    const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    const nonChatRe = /\b(embed|embedding|rerank|whisper|tts|moderation)\b/i;
    const models = rows
      .map((r) => {
        const id = typeof r === 'string' ? r : (r?.id || r?.name);
        if (!id || typeof id !== 'string') return null;
        if (nonChatRe.test(id)) return null;
        const ctx = Number(r?.context_length ?? r?.contextWindow ?? r?.max_context_length ?? 0);
        return {
          rawId: id.trim(),
          id: id.trim(),
          endpointId: String(endpoint.id || 'local'),
          name: String((typeof r === 'object' && r?.name) || id).trim(),
          contextWindow: ctx > 0 ? ctx : undefined,
          contextWindowKnown: ctx > 0,
          supportsImages: typeof r?.supportsImages === 'boolean' ? r.supportsImages : endpoint.supportsImages === true,
          supportsTools: typeof r?.supportsTools === 'boolean' ? r.supportsTools : undefined,
          supportsThinking: typeof r?.supportsThinking === 'boolean' ? r.supportsThinking : undefined,
        };
      })
      .filter(Boolean);
    return { endpoint, reachable: true, models };
  } catch (err) {
    return { endpoint, reachable: false, models: [], reason: err?.name === 'AbortError' ? 'timeout' : String(err?.message || err) };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}
