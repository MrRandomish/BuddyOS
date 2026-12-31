# BuddyOS Alpha — Performance Report

## Test Host Measurements
Measured directly on Windows (`win32` x64, Node `v26.5.0`) using lazy dynamic ESM imports (representative of the primary Intel i3-1215U / ~8 GB RAM laptop envelope):

| Metric | Measured Value | Target / Assessment |
|---|---|---|
| Lazy import `awakening/index.mjs` | `35.48 ms` | Fast, zero upfront cost when unused |
| Lazy import `agent-orchestrator.mjs` | `5.44 ms` | Negligible |
| Lazy import `model-discovery.mjs` + `model-router.mjs` | `2.18 ms` | Negligible |
| **Total Alpha lazy-import time** | **`43.10 ms`** | Well under 100 ms budget |
| Base Node RSS | `32.86 MB` | Lean baseline |
| Post-import Node RSS | `41.50 MB` | **`+8.64 MB` delta** |
| Heap delta | `+2.52 MB` | Minimal allocation footprint |
| 2-second WAV synthesis (16-bit mono PCM) | `23.16 ms` (`88,244 B`) | Real-time safe (86× faster than playback) |
| Pure-JS frame pair analysis (`160×120`, 100 frames) | `17.75 ms` (`0.178 ms/frame`) | Negligible CPU load even on i3-1215U |
| Model router task classification (1,000 calls) | `1.63 ms` (`0.0016 ms/call`) | Zero token/network overhead |

## Cycle 3 Performance Repairs Applied
- Streaming byte-bounded reads in `model-discovery.mjs` prevent buffering oversized chunked HTTP responses into V8 heap (protects 8 GB RAM laptops).
- Capped `playbackHistory` at 50 entries in `audio-engine.mjs` to eliminate unbounded memory growth.
- Added per-device playback timeout (4000ms) to prevent hung Bluetooth audio endpoints from wedging `_playChain`.
- Added automatic row/column striding for frames larger than `160×160` in `analyzeFramePair()` to keep CPU bounded on 720p/1080p feeds.
- Precomputed model scores once (`O(N)`) with a `Map` for `preferredProviders` in `model-router.mjs`.
- Wired all new CLI commands (`power`, `wake`, `agents`, `models`) via lazy `import()`.

## Remaining Performance Notes
- Panel canvas loop (`showcase/panel/panel.js`) still runs unthrottled `requestAnimationFrame` when focused and loads unused `people.js`; recommended for Beta polish.
- Physical i3-1215U battery drain and RTX 3060 GPU acceleration benchmarks were not physically executed in this session.
