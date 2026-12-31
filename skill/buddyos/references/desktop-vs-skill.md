# Desktop App vs. Agent Skill Capability Matrix

| Capability | BuddyOS Agent Skill (Standalone) | BuddyOS Windows Desktop App |
|---|---|---|
| JARVIS / FRIDAY / ULTRON personalities | Yes | Yes (+ animated avatar & voice) |
| Model routing classification (0 tokens) | Yes | Yes (+ live Ollama/LM Studio probes) |
| Agent Orchestrator DAG planning & permission gates | Yes | Yes (+ direct local CLI launching) |
| Natural-language alarm parsing | Yes | Yes |
| Local note memory | Yes (`~/.buddyos-skill/memory.json`) | Yes (`~/BuddyOS/Data`) |
| Optional Agensi MCP tool plans | Yes | Yes (via MCP client) |
| Windows Task Scheduler `WakeToRun` | No (requires Desktop app) | Yes (approval-gated) |
| Offline wake-word detection | No | Yes (`voice-win` Parakeet/ONNX) |
| Speaker alarm escalation playback | No | Yes (`windows-audio.mjs`) |
| Local webcam posture verification | No | Yes (`windows-camera.mjs`) |
