# Platform Installation Instructions

## 1. Claude Code
```sh
mkdir -p ~/.claude/skills/buddyos
cp -r skill/buddyos/* ~/.claude/skills/buddyos/
```
Claude Code discovers `SKILL.md` automatically.

## 2. OpenAI Codex CLI
```sh
mkdir -p ~/.codex/skills/buddyos
cp -r skill/buddyos/* ~/.codex/skills/buddyos/
```

## 3. Cursor
Copy `SKILL.md` into `.cursor/rules/buddyos.mdc` inside your repository, and keep `scripts/` accessible if invoking the CLI.

## 4. Agensi.io Marketplace (Draft Ready — Requires Manual Approval)
Upload `skill/dist/buddyos-skill-v0.3.0.zip` at `https://agensi.io/dashboard/submit` using the listing copy in `MARKETPLACE_LISTING.md`.
