---
name: memory-review
description: Audit and clean Claude's auto-memory across all projects
disable-model-invocation: true
---

Review every memory folder under `~/.claude/projects/*/memory/`.

1. Read each memory file, plus `~/.claude/CLAUDE.md` and the AGENTS.md/CLAUDE.md of the project each folder belongs to.
2. Sort each memory into: keep; duplicate (of another memory or of an instruction file); stale (finished work, past dates, names a file/flag/branch that no longer exists — verify before calling it stale); global preference (belongs in `~/.claude/CLAUDE.md`); project convention (belongs in that repo's AGENTS.md or docs).
3. Show me the list as a table with a one-line reason each, then apply it: back up the folders to `~/.claude/backups/memory-<date>/`, move rules to the right file, delete the rest, and fix each `MEMORY.md` index.

Keep live decisions and anything about production safety unless an instruction file already says it.
