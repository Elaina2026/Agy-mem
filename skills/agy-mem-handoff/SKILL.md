---
name: agy-mem-handoff
description: Save compaction-proof session checkpoints and weekly handoffs into Agy-mem and Obsidian 01-Sessions/. Use when wrapping up a milestone, before context compaction, or resuming a multi-day task.
---

# Agy-mem Handoff & Checkpoint Workflow

Use this workflow to ensure a week-long coding session never loses state across turns, restarts, or context compaction.

## Saving a Checkpoint

Call `agymem_checkpoint` with `workspace` (absolute project root) and:
- `goal`: High-level objective being pursued.
- `current_state`: Exact status right now (what works, what is failing, what is half-done).
- `completed`: List of finished items.
- `next_steps`: Concrete next actions in order.
- `blockers`: Any open issues or dependencies.
- `active_files`: Repo-relative paths currently being edited.

This writes to SQLite `checkpoints`, flushes all pending `PostToolUse` events, appends a secret-redacted section to `01-Sessions/<YYYY-MM-DD>-session.md`, and updates `_Home.md`.

## Resuming After Compaction or Restart

Call `agymem_boot` with `workspace`, `goal`, and `files` (repo-relative paths for CodeGraph-boosted recall) to restore the Project Overview, Project Map, latest checkpoint — preserving the **Latest Manual Checkpoint** (`next_steps`/`blockers`) alongside any `[auto]` checkpoint from `Stop` — recent sessions, pinned invariants, and relevant decisions.

> Note: `Stop` creates `[auto]` checkpoints on `NO_TOOL_CALL`, `MAX_TURNS`, and `ERROR`, while `USER_ABORT`/`CANCELLED` flushes pending events without creating `[auto]`. If `index.sqlite` is rebuilt, `agymem_vault_sync` / `SessionStart` restores checkpoints automatically from `01-Sessions/*.md`.

## Weekly Consolidation

Periodically call `agymem_consolidate` (`workspace`, optional `days` default `7`, `archiveOlderThanDays` default `14`) — or `agy-mem consolidate [workspace] --days N` in CLI/Swarm — to merge checkpoints additively into `01-Sessions/weekly_YYYY_Www*.md` and archive stale session notes.
