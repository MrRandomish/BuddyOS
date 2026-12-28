# BuddyOS Model Routing Architecture

**Date:** 2026-12-28  
**Implementation:** `showcase/tauri/sidecar/model-router.mjs`  
**Tests:** `showcase/tauri/sidecar/test/model-router.test.mjs` (`MODEL_ROUTER_TESTS_OK`)

## Design Principles

- **Zero token waste on discovery:** Uses provider-reported metadata and local metadata first; never runs expensive benchmark suites automatically.
- **Explicit provenance:** Every capability entry carries one of: `provider_metadata`, `measured`, `documented`, `inferred`, or `unknown`. Unsupplied capabilities stay `unknown` — never guessed from model names.
- **Strict capability gating:** `routeTask()` refuses to select a model missing a required capability (`vision`, `tools`, `structuredOutput`, `minContext`, `local`). If none match, it returns `{ selected: null, reason }` instead of silently falling back to an unsupported or cloud model.
- **User preference hierarchy:** Manual override (`overrideKey`) → `autoRouting: false` → `localOnly` → `costSensitive` → `preferredProviders`.
- **Lightweight:** Zero dependencies, zero background polling, in-memory `ModelRegistry` with on-demand `invalidate()`.
