---
name: agy-mem
description: Manage long-session coding memory with Agy-mem's Obsidian Markdown Vault and SQLite FTS5 + CodeGraph hybrid recall. Use when storing decisions, pinning invariants, recalling past context, or syncing manual Obsidian edits.
---

# Agy-mem Memory Workflow

Agy-mem stores human-readable Markdown notes in `<workspace>/.agy-mem/vault/` (compatible with Obsidian Graph View, `[[wikilinks]]`, and `#tags`) and indexes them in `<workspace>/.agy-mem/index.sqlite`.

## Core Tools

- `agymem_boot`: Load Project Overview, Project Map, pinned & global invariants, latest checkpoint, open tasks, and relevant context within a strict token budget.
- `agymem_remember`: Save a `pin`, `decision`, `bug`, `architecture`, `task`, `lesson`, or `session` note (`scope: "workspace"` or `"global"`, `dedupe: "warn"` or `"update"`).
- `agymem_recall`: Hybrid TEMPR-style search using 4-channel Reciprocal Rank Fusion (BM25 with `đ`/accent folding + semantic/trigram + CodeGraph/`[[wikilink]]` spreading activation + recency). Supports `scope: "workspace" | "global" | "all"`, `mode: "compact" | "full"`, `budget: "low" | "mid" | "high"`, `tagsMatch: "any" | "all" | "any_strict" | "all_strict"`, and temporal filters `since`/`until` (`"24h"`, `"7d"`, `"2026-12-01"`).
- `agymem_reflect`: Hindsight-style topic/file synthesis in one call — pinned invariants, active decisions, superseded history, bug/lesson experiences, recent `cmd_error` failures, potential conflicts, and CodeGraph blast radius (`scope: "workspace" | "global" | "all"`).
- `agymem_learn`: Gradual learning over time — record or reinforce evidence-backed observations & living mental models (`evidence_count`, `confidence`, auto-promotion at ×3 / ×5, contradiction decay & archival when `<= 0.25`).
- `agymem_get`: Progressive Recall step 2 — fetch full memory bodies only for selected IDs from `agymem_recall` (`scope: "workspace"` or `"global"`).
- `agymem_consolidate`: Summarize recent checkpoints additively into a weekly note and archive old session logs.
- `agymem_forget`: Archive, resolve, or supersede outdated notes without losing history (`scope: "workspace"` or `"global"`).
- `agymem_vault_sync`: Sync manual edits made inside Obsidian back into SQLite (also restoring checkpoints from `01-Sessions/*.md` if `index.sqlite` was rebuilt) and rebuild `_Home.md` (`scope: "workspace"` or `"global"`).
- `agymem_status`: Check vault, memory, CodeGraph, checkpoint, and pending event counts (`scope: "workspace"` or `"global"`; returns `{ initialized: false }` without creating `.agy-mem/` if uninitialized).

## Best Practices

1. In main sessions, always call `agymem_*` MCP tools directly (with `workspace` = absolute project root) instead of running CLI commands in `cwd` or manually editing `.agy-mem/vault/*.md`.
2. Keep notes atomic and concise (1 decision or bug per note).
3. Use `type: "pin"` (`importance: 5`) for hard constraints, user preferences, and invariants that must never be forgotten.
4. Use `type: "architecture"` with `tags: ["overview"]` (`importance: 5`) to maintain a concise `## Project Overview` that loads automatically at every `SessionStart`.
5. Always pass `supersedes` when replacing an older decision so stale facts do not pollute recall (`dedupe: "update"` only overwrites high-similarity notes without conflicting numbers/polarity).
6. For Swarm workers without MCP, use the CLI directly: `agy-mem boot`, `agy-mem remember`, `agy-mem search --since ... --budget ...`, `agy-mem reflect`, `agy-mem learn`, `agy-mem sync`, `agy-mem status`.
