---
name: agent-orchestrator
description: Decompose complex development objectives, discover installed coding agents (Claude Code, Google Antigravity, Codex, Aider), enforce permission controls, generate context-aware prompts, and coordinate critique-and-repair waves.
---

# Agent Orchestrator

Use this skill when a user gives a multi-step engineering objective that benefits from decomposition, dependency ordering, specialist agent delegation, or independent critique-and-repair.

## Capabilities
- Discovers actually installed coding agents without spending API tokens.
- Reports honest execution capabilities (`prompt_only` vs direct execution).
- Decomposes objectives into a dependency DAG of parallel waves.
- Enforces explicit permissions for `file_write`, `terminal_exec`, `git_ops`, `network`, and `destructive` actions.
- Redacts secrets from all generated briefs and prompts.
- Never claims an agent executed work when only a prompt was generated.
