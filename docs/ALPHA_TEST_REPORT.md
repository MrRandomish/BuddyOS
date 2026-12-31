# BuddyOS Alpha — Test Report

## Test Categories (Honest Distinction)

### 1. Real Host / Integration Checks Executed
- `node cli.mjs power --json` — **PASSED** (real `System32\powercfg.exe /a` and `RTCWAKE` query on Windows host: `awake`, `locked`, `sleep [S0 Modern Standby]`, `hibernate`, `restart` supported; `shutdown` honestly unsupported; `wakeTimersAllowed: { ac: "enabled", dc: "disabled" }`).
- `node cli.mjs wake parse "Wake me up at 9 AM tomorrow." --json` — **PASSED** (exact Boss confirmation + `08:50` prep / `09:00` wake).
- `node cli.mjs agents --json` — **PASSED** (real Windows detection: Claude Code `2.1.358`, Google Antigravity `44.9.1`, Codex/Aider honestly absent).
- `node cli.mjs models --json` — **PASSED** (real env-flag check: `GEMINI_API_KEY` boolean true without leaking secret; live Ollama probe returned 4 local models: `moondream:latest`, `qwen2.5:7b`, `qwen2.5:7b-instruct`, `gemma2:2b`; LM Studio honestly `unreachable`).
- `test/claude-code-skill.test.mjs` — **PASSED** (fixed brittle hardcoded `2.1.357` check to semver regex).

### 2. Automated Unit & State-Machine Suites
- `test/awakening.test.mjs` — **PASSED (`AWAKENING_TESTS_OK`)**: NLP parser, relative durations, prep/wake times, Windows `powercfg` parser, XML traversal sanitization & escaping, deduplicated weekdays, personality dialogue rotation & anti-echo hygiene, audio WAV synthesis, safe volume ramp, playback fallback recovery, camera privacy gates/indicator/posture states/pure-JS frame analyzer, negation-guarded voice classification, cognitive challenges, full lifecycle (prep → trigger → duplicate guard → snooze → restart recovery → voice ack → challenge → check-in → missed alarm).
- `test/agent-orchestrator.test.mjs` — **PASSED (`AGENT_ORCHESTRATOR_TESTS_OK`)**: metadata & `SKILL.md` parse, fail-closed permission evaluation (including unknown permission rejection), adapter discovery & capability selection, DAG wave scheduling, cycle & missing-dep detection, dry-run honest prompt-only orchestration, secret redaction, wave execution.
- `test/model-discovery-router.test.mjs` — **PASSED (`MODEL_DISCOVERY_ROUTER_TESTS_OK`)**: env secret non-leakage, mocked Ollama/LM Studio probes, SSRF non-loopback & embedded-credential blocking, raw unanalyzed model normalization inside `routeTask()`, task classification, compatible fallback substitution reporting, budget-guarded benchmarking.
- `test/model-router.test.mjs` — **PASSED (`MODEL_ROUTER_TESTS_OK`)**.
- Full sidecar regression suite (`npm test`) — see final handover for exact result of the latest run.

### 3. Simulated / Not Physically Executed (Safety Restrictions)
- Physical morning alarm playback and real speaker/microphone activation were **NOT** executed.
- Physical webcam activation was **NOT** executed (mocked frame arrays and structured posture observations were tested).
- Real Windows Scheduled Task registration (`schtasks /Create`) was **NOT** executed (dry-run XML generation and escaping only).
- System-wide Windows power settings were **NOT** modified.
