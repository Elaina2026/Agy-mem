# Agy-mem Long-Session Memory Rules

Agy-mem keeps your coding memory across week-long sessions using an Obsidian Markdown Vault (`.agy-mem/vault/`) and a CodeGraph + SQLite FTS5 index (`.agy-mem/index.sqlite`).

1. **Always Pass Workspace**: Always pass `workspace` = absolute project root to every `agymem_*` tool.
2. **Boot & Compaction Recovery**: Rely on the `SessionStart` briefing when present. If starting a major task or resuming after context compaction, call `agymem_boot` with your current `goal` and active `files`.
3. **Graph + Memory Before Editing**: Before modifying core modules or unfamiliar files, call `agymem_codegraph_query` on the target file or symbol (pass `depth: 2` for core modules) to inspect its callers (blast radius), dependencies, and linked decisions/bugs.
4. **Progressive Recall & Global Scope**: Use `agymem_recall` in `mode: "compact"` first (pass `scope: "all"` when checking both workspace and cross-project global rules), then expand only needed IDs with `agymem_get`.
5. **Persist High-Signal Knowledge**: Whenever you make an architectural decision, fix a non-trivial root-cause bug, learn a user preference/constraint (`type: "pin"` — use `scope: "global"` for cross-project user preferences), or finish a milestone, save it with `agymem_remember` (include `files`, `symbols`, and `tags`). Check `possibleDuplicates` or pass `dedupe: "update"` to avoid duplicates.
6. **Supersede, Never Duplicate**: When a decision or architecture changes, pass `supersedes: "<old-memory-id>"` to `agymem_remember` or mark the old note via `agymem_forget`.
7. **Checkpoint & Consolidate**: After completing a multi-step feature or before ending a long session, call `agymem_checkpoint`. Periodically call `agymem_consolidate` to summarize weekly progress and archive stale session logs.
8. **Project Overview**: If the briefing has no `## Project Overview`, once you understand the project save one with `agymem_remember` (`type: "architecture"`, `tags: ["overview"]`, `importance: 5`) summarizing what the project/workspace is and its main modules; supersede it when it changes.
9. **Swarm Workers (No MCP)**: Swarm workers do not mount MCP servers; use the `agy-mem` CLI (`agy-mem boot`, `agy-mem search`, `agy-mem query`, `agy-mem remember`) directly in shell commands.
