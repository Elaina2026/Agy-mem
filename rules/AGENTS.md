# Agy-mem Long-Session Memory Rules

Agy-mem keeps your coding memory across week-long sessions using an Obsidian Markdown Vault (`.agy-mem/vault/`) and a CodeGraph + SQLite FTS5 index (`.agy-mem/index.sqlite`).

1. **Always Use MCP Tools First (Never `cwd` Shell/Manual Vault Edits)**: In main sessions, ALWAYS call `mcp_agy-mem_agy-mem_*` tools directly when eagerly loaded (or `call_mcp_tool` with `ServerName: "agy-mem_agy-mem"` when lazy), passing `workspace` = absolute project root and a concise `toolSummary` under eager loading. Do NOT run the `agy-mem` CLI in `cwd` or manually edit/write `.agy-mem/vault/*.md` files when MCP is mounted (CLI is strictly for Swarm workers without MCP).
2. **Boot & Compaction Recovery**: Rely on the `SessionStart` briefing when present. If starting a major task or resuming after context compaction, call `agymem_boot` with your current `goal` and active `files`.
3. **Graph + Memory Before Editing**: Before modifying core modules or unfamiliar files, call `agymem_codegraph_query` (`depth: 2` for core modules) to inspect callers (blast radius), dependencies, and linked decisions/bugs.
4. **Progressive Recall, Temporal Filters & Reflect**: Use `agymem_recall` with `budget: "low" | "mid" | "high"` or `mode: "compact"` (plus optional `since`/`until`, e.g. `"7d"`, `"2026-12-01"`, and `scope: "all"` for workspace + global), then expand selected IDs with `agymem_get`. For deep orientation on a topic or file, call `agymem_reflect` to synthesize invariants, active decisions, superseded history, bugs/lessons, recent `cmd_error` failures, potential conflicts, and blast radius in one call.
5. **Persist & Learn Over Time**: Whenever you make an architectural decision, fix a non-trivial root-cause bug, learn a user preference/constraint (`type: "pin"`, `scope: "global"` for cross-project preferences), or finish a milestone, save it with `agymem_remember` (`files`, `symbols`, `tags`). To evolve patterns/conventions/mental models from experience or user corrections, call `agymem_learn` (`outcome: "confirmed" | "contradicted"`, `mentalModel: true` for living architecture models). Check `possibleDuplicates` or pass `dedupe: "update"`.
6. **Supersede, Never Duplicate**: When a decision or architecture changes, pass `supersedes: "<old-memory-id>"` to `agymem_remember` or mark the old note via `agymem_forget`.
7. **Checkpoint & Consolidate**: After completing a multi-step feature or before ending a long session, call `agymem_checkpoint`. Periodically call `agymem_consolidate` to summarize weekly progress and archive stale session logs.
8. **Project Overview**: If the briefing has no `## Project Overview`, save one with `agymem_remember` (`type: "architecture"`, `tags: ["overview"]`, `importance: 5`) summarizing the project and main modules; supersede it when it changes.
9. **Swarm Workers (No MCP)**: Swarm workers do not mount MCP servers; brief them to use `agy-mem boot`, `agy-mem search --since ... --budget ...`, `agy-mem reflect`, `agy-mem learn`, `agy-mem query`, and `agy-mem remember`.

## Quick Schemas (`ServerName: "agy-mem_agy-mem"`)

- `agymem_boot`: `{ workspace, goal?, files?, maxTokens? }`
- `agymem_remember`: `{ workspace, title, type, body, scope?, importance?, tags?, files?, symbols?, links?, supersedes?, dedupe? }`
- `agymem_recall`: `{ workspace, query?, scope?, type?, tags?, tagsMatch?, file?, symbol?, status?, since?, until?, budget?, mode?, limit?, maxTokens? }`
- `agymem_reflect`: `{ workspace, topic?, file?, symbol?, scope?, since?, until?, maxTokens? }`
- `agymem_learn`: `{ workspace, observation, evidence, outcome?, mentalModel?, id?, scope?, files?, symbols?, tags? }`
- `agymem_get`: `{ workspace, ids, scope? }`
- `agymem_checkpoint`: `{ workspace, goal, current_state, completed?, next_steps?, blockers?, active_files?, session_id? }`
- `agymem_codegraph_query`: `{ workspace, target, depth? }`
