# BuddyOS Agent Skill — Privacy & Security Disclosure

- **Local Execution:** All bundled scripts (`scripts/buddyos-skill.mjs`, `scripts/agensi-adapter.mjs`) run strictly locally with zero network requests and zero third-party dependencies.
- **No Hardcoded Credentials:** No API keys, OAuth tokens, or marketplace credentials are embedded in this package.
- **Optional External Tools (Agensi MCP):** External tools (`elevenlabs-stt`, `elevenlabs-tts`, `perplexity-search`, `exa-search`, `web-fetch`, `pdf-fetch`) are strictly opt-in, disabled by default, require explicit user approval, and clearly disclose what data leaves the device.
- **Local Memory:** `memory set` stores plain JSON strictly in `~/.buddyos-skill/memory.json` (mode `0600`). Do not store passwords or API keys there. Delete anytime with `memory delete <key>` or remove the file.
- **Permissions:** Only `Bash(node:*)` is requested to invoke the local Node.js CLI. No binaries, DLLs, or `node_modules` are bundled.
