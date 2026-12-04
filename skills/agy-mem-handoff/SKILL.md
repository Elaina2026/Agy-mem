---
name: agy-mem-handoff
description: Save compaction-proof session checkpoints and weekly handoffs into Agy-mem and Obsidian 01-Sessions/. Use when wrapping up a milestone, before context compaction, or resuming a multi-day task.
---

# Agy-mem Handoff & Checkpoint Workflow

Use this workflow to ensure a week-long coding session never loses state across turns, restarts, or context compaction.

## Saving a Checkpoint

Call `agymem_checkpoint` with:
- `goal`: High-level objective being pursued.
- `current_state`: Exact status right now (what works, what is failing, what is half-done).
- `completed`: List of finished items.
- `next_steps`: Concrete next actions in order.
- `blockers`: Any open issues or dependencies.
- `active_files`: Repo-relative paths currently being edited.

This writes to SQLite `checkpoints`, flushes auto-captured `PostToolUse` events, appends a structured section to `01-Sessions/<YYYY-MM-DD>-session.md`, and updates `_Home.md`.

## Resuming After Compaction or Restart

Call `agymem_boot` with your current `goal` and `active_files` to restore the Project Overview, Project Map, latest checkpoint (manual or `[auto]` from `Stop` hook), recent sessions, pinned invariants, and relevant decisions.
