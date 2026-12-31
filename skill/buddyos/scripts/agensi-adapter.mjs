// Optional Agensi.io MCP Tool Integration Adapter (zero external deps, zero hardcoded keys).
// Agensi is strictly OPTIONAL for BuddyOS. Every paid/external tool invocation requires
// explicit user approval and surfaces cost/data-transmission disclosure upfront.

export const AGENSI_MCP_ENDPOINT = 'https://mcp.agensi.io';

export const AGENSI_TOOLS = Object.freeze([
  {
    id: 'elevenlabs-stt',
    name: 'ElevenLabs Speech to Text',
    category: 'audio',
    optional: true,
    sendsExternalData: true,
    dataSent: 'Audio clip bytes for transcription',
    requiresApproval: true,
    pricingModel: 'pay_per_use_via_agensi',
  },
  {
    id: 'elevenlabs-tts',
    name: 'ElevenLabs Text to Speech',
    category: 'audio',
    optional: true,
    sendsExternalData: true,
    dataSent: 'Response text to synthesize',
    requiresApproval: true,
    pricingModel: 'pay_per_use_via_agensi',
  },
  {
    id: 'perplexity-search',
    name: 'Perplexity Search',
    category: 'search',
    optional: true,
    sendsExternalData: true,
    dataSent: 'Search query string',
    requiresApproval: true,
    pricingModel: 'pay_per_use_via_agensi',
  },
  {
    id: 'exa-search',
    name: 'Exa Semantic Search',
    category: 'search',
    optional: true,
    sendsExternalData: true,
    dataSent: 'Semantic search query string',
    requiresApproval: true,
    pricingModel: 'pay_per_use_via_agensi',
  },
  {
    id: 'web-fetch',
    name: 'Webpage Fetch',
    category: 'web',
    optional: true,
    sendsExternalData: true,
    dataSent: 'Target public HTTPS URL',
    requiresApproval: true,
    pricingModel: 'pay_per_use_via_agensi',
  },
  {
    id: 'pdf-fetch',
    name: 'PDF Fetch & Extract',
    category: 'documents',
    optional: true,
    sendsExternalData: true,
    dataSent: 'Target public HTTPS PDF URL',
    requiresApproval: true,
    pricingModel: 'pay_per_use_via_agensi',
  },
]);

/**
 * Build a safe, approval-gated invocation plan for an optional Agensi MCP tool.
 * Never embeds API keys and refuses execution without explicit user approval.
 */
export function buildAgensiToolPlan(toolId, { approved = false, agensiConnected = false } = {}) {
  const tool = AGENSI_TOOLS.find((t) => t.id === toolId);
  if (!tool) {
    return { ok: false, error: `Unknown optional Agensi tool '${toolId}'.` };
  }
  if (!approved) {
    return {
      ok: false,
      approvalRequired: true,
      tool,
      endpoint: AGENSI_MCP_ENDPOINT,
      message: `Explicit user approval is required before sending "${tool.dataSent}" to ${tool.name} (${tool.pricingModel}).`,
    };
  }
  if (!agensiConnected) {
    return {
      ok: false,
      available: false,
      tool,
      endpoint: AGENSI_MCP_ENDPOINT,
      message: `Agensi MCP gateway (${AGENSI_MCP_ENDPOINT}) is not connected in this host agent. BuddyOS works without Agensi.`,
    };
  }
  return {
    ok: true,
    ready: true,
    tool,
    endpoint: AGENSI_MCP_ENDPOINT,
    credentialsEmbedded: false,
  };
}
