# BuddyOS Agent Architecture Migration Plan (Removing `@kenkaiiii/*`)

**Date:** 2026-12-28  
**Status:** Architecture plan — **do not remove working packages until each replacement stage passes full regression tests.**

## 1. Exact Active Dependency Inventory

| Package (`5.109.0`) | Direct Consumers | Exact APIs Used |
| --- | --- | --- |
| **`@kenkaiiii/gg-agent`** | `agentrun.mjs`, `brain.mjs`, `sidekick.mjs`, `test/agentstream.test.mjs` | `Agent`, `AgentStream` |
| **`@kenkaiiii/gg-ai`** | `brain.mjs`, `test/{errors,lean,lite,toolschema}.test.mjs` | `REDACTION_MARKER`, `environmentSecrets`, `redactText`, `ProviderError`, `resolveToolSchema` |
| **`@kenkaiiii/gg-core`** | `agentrun.mjs`, `brain.mjs`, `catalogs.mjs`, `local.mjs`, `models.mjs`, `providers.mjs`, `sidekick.mjs`, `test/{catalogs,local,pointing,providers}.test.mjs` | `AuthStorage`, `AUTH_PROVIDERS`, `OPENAI_CHATGPT_KEY`, `LOCAL_API_KEY_PLACEHOLDER`, `apiKeyStorageKeys`, `getAuthStorageKeys`, `providerStorageKeys`, `storageKeyProvider`, `getModelsForProvider`, `getModel`, `getSummaryModel`, `getLowestThinkingLevel`, `setProviderCatalog`, `registerRuntimeModels`, `pointScale` |
| **`@kenkaiiii/ggcoder`** | `mcp.mjs`, `tools.mjs`, `test/sdk-free.test.mjs` (+ `scripts/patch-ggcoder.mjs`) | `MCPClientManager` (`./mcp`), `createWebFetchTool`, `createWebSearchTool`, `runSideWebSearch` (`./web`) |

*Note:* `@kenkaiiii/ggcoder` also pulls in transitive `@kenkaiiii/agent-home-sdk@0.3.8` and `@kenkaiiii/ink@6.8.0-gg.2` (unused terminal UI).

## 2. Proposed BuddyOS-Native Architecture (Subsystems A–I)

### A. Agent Orchestration (`sidecar/runtime/agent.mjs`)
- Replace `Agent` / `AgentStream` with a lean, zero-dependency BuddyOS multi-turn tool-calling loop supporting:
  - System prompt injection (`personalities.mjs` ≤ 260 tokens)
  - Streaming text/delta events & abort signals (`AbortController`)
  - Bounded tool-call iterations + batched 16 KB tool-history pruning (`chat.mjs`)
  - Provider fallback retry (preserving `brain.mjs` behavior)

### B. Provider & Model Routing (`sidecar/runtime/providers.mjs` + `models.mjs`)
- Replace `@kenkaiiii/gg-core` model registry & auth helpers with:
  - Local `providers-registry.json` / JS map for Ollama, LM Studio, Anthropic API, OpenAI, Gemini, OpenRouter
  - Direct `fetch()` SSE adapters (no heavy SDKs!) for OpenAI-compatible (`/v1/chat/completions`), Anthropic Messages (`/v1/messages`), and Gemini (`/v1beta/models/...:streamGenerateContent`)
  - `pointScale` helper moved into a 10-line local math utility in `sidecar/runtime/coords.mjs`
  - Existing DPAPI + `~/.gg/auth.json` read-migration adapter in `AuthStorage`

### C. Secret Management & Redaction (`sidecar/runtime/redact.mjs`)
- Replace `REDACTION_MARKER`, `environmentSecrets`, `redactText` with a small local regex/env-value redactor covering API keys, bearer tokens, DPAPI blobs, and known secret env vars.

### D. MCP Client & Tool Registration (`sidecar/runtime/mcp-client.mjs`)
- Replace `@kenkaiiii/ggcoder/mcp` with the neutral official **`@modelcontextprotocol/sdk`** (MIT license) wrapped by BuddyOS's existing permission & tool-description safety guard (`McpToolGuard` equivalent in `safety.mjs`).
- Eliminates `@kenkaiiii/ggcoder`, `@kenkaiiii/ink`, and `scripts/patch-ggcoder.mjs` completely!

### E. Web Tools (`sidecar/runtime/web.mjs`)
- Replace `@kenkaiiii/ggcoder/web` with native Node.js `fetch()` + BuddyOS's already-bundled `@mozilla/readability`, `turndown`, `turndown-plugin-gfm`, `linkedom`, and `unpdf` (already listed in `bundle.sh`!).
- Preserves SSRF / `checkFetch` safety checks in `safety.mjs`.

### F. Agent Execution & Lifecycle (`sidecar/agentrun.mjs`)
- Uses the new `runtime/agent.mjs` inside existing forked worker processes (`agents.mjs`), preserving cancellation, timeouts, and memory isolation for 8 GB laptops.

### G. Streaming & Event Handling (`sidecar/runtime/events.mjs`)
- Minimal typed EventEmitter/async-generator stream emitting `text_delta`, `tool_start`, `tool_end`, `error`, and `done` events compatible with `sidekick.mjs` IPC.

### H. Error Handling & Recovery (`sidecar/runtime/errors.mjs`)
- Local `ProviderError` class (HTTP status, retryable flag, rate-limit backoff) replacing `@kenkaiiii/gg-ai`'s `ProviderError`.

### I. Tool Permissions & Execution Safety
- Keep BuddyOS's existing `safety.mjs` (`BLOCK`/`ASK`/`ALLOW`), `formfill.mjs` (never submits/fills passwords), and `hands-win/src/logic.rs` (`risky_words`, `hands_off`).
- Fix the **newly discovered stale control ID bug** after `choose` in `hands-win/src/act.rs` by invalidating/re-matching target controls by `(role, label)` instead of raw numeric `id` after dropdown expansion!

## 3. Recommended Staged Migration Order (Lowest Risk First)

1. **Stage M1 (Web + Redaction + Errors + `pointScale`):** Replace `ggcoder/web` and `gg-ai` — tiny surface area, zero risk to agent loop.
2. **Stage M2 (MCP Client):** Replace `ggcoder/mcp` with `@modelcontextprotocol/sdk` → **removes `@kenkaiiii/ggcoder` and `scripts/patch-ggcoder.mjs` completely!**
3. **Stage M3 (Model Registry & AuthStorage):** Replace `gg-core` → removes `@kenkaiiii/gg-core`.
4. **Stage M4 (Agent Loop & Streaming):** Replace `gg-agent` → removes `@kenkaiiii/gg-agent` (final GG package removed!).

**Expected side benefit:** Eliminates `@kenkaiiii/ink` (unused TUI), `@kenkaiiii/agent-home-sdk`, and `scripts/patch-ggcoder.mjs`, reducing bundle size and install complexity while keeping BuddyOS lightweight on Intel i3-1215U / 8 GB RAM laptops.
