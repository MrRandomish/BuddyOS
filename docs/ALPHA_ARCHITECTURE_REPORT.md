# BuddyOS Alpha — Architecture Report

## Overview
BuddyOS Alpha preserves the existing Tauri 2 desktop shell (`showcase/tauri/src-tauri`), Node sidecar (`showcase/tauri/sidecar`), companion capsule UI (`showcase/buddyos`, `showcase/panel`), three-personality engine (`JARVIS`, `FRIDAY`, `ULTRON`), privacy consent layer (`privacy.mjs`), OS-native secret store (`secrets.mjs`), and safety boundary (`safety.mjs`).

The standalone morning application in `orning/` was audited read-only and left untouched. Clean, tested Awakening functionality was re-implemented in BuddyOS's Node sidecar under `showcase/tauri/sidecar/awakening/` without duplicating FastAPI servers, SQLite databases, or Python COM layers.

## New & Upgraded Subsystems

```
showcase/tauri/sidecar/
  awakening/
    nlp-parser.mjs            # Natural-language alarm, relative duration & recurrence parser
    windows-power.mjs         # Read-only powercfg /a & RTCWAKE probe + safe dry-run Task Scheduler XML
    audio-engine.mjs          # Pure-JS 16-bit mono WAV synthesizer, safe ramp, fallback & timeout
    personality-awakening.mjs # JARVIS / FRIDAY / ULTRON dialogue libraries + anti-echo hygiene
    camera-verifier.mjs       # Local-only window-gated camera posture/motion verifier
    challenges.mjs            # Cognitive challenges + negation-guarded voice intent classifier
    service.mjs               # Persistent mutex-serialized state machine + restart/missed recovery
    index.mjs                 # Clean barrel export
  skills-builtin/
    agent-orchestrator.mjs    # Adapter registry, DAG wave scheduler, fail-closed permissions
    agent-orchestrator/SKILL.md
  model-discovery.mjs         # Safe env-flag + loopback-validated local Ollama/LM Studio discovery
  model-router.mjs            # Upgraded 17-profile router, classifier, fallback & benchmark harness
  cli.mjs                     # Added lazy-loaded: power, wake, agents, models commands
  sidekick.mjs                # Fixed P0 dispatcher drop for privacy_consent/privacy_status/analyze_models
```

## Design Invariants
1. **No AI/UI dependency for confirmed alarms:** `AwakeningService` executes deterministically from atomic JSON persistence (`writeJson(..., { backup: true })`) even when cloud APIs are offline.
2. **Local-only camera verification:** Disabled by default; requires explicit permission + clamped authorized window (1s–30m) + visible indicator (with rollback on throw). Zero cloud uploads, zero continuous recording.
3. **Fail-closed permissions:** Unrecognized permission keys in `agent-orchestrator.mjs` are denied; mandatory permissions are derived from task capabilities/kind.
4. **Honest capability reporting:** Unverified model capabilities stay `unknown`; prompt-only agent runs never claim execution; Windows power probes explicitly report that software cannot wake from complete shutdown.
