# Agy-mem

**Zero-amnesia long-session memory plugin for Antigravity**, combining:
- **Obsidian Markdown Vault** (`.agy-mem/vault/`): Human-readable notes with YAML frontmatter, `[[wikilinks]]`, `#tags`, color-coded `.obsidian/graph.json`, and an auto-generated `_Home.md` dashboard.
- **CodeGraph Engine**: Incremental multi-language symbol & import graph stored in Node 24's built-in `node:sqlite`, fused with memory notes and exported to `06-CodeGraph/`.
- **Hybrid Memory Engine**: FTS5 BM25 + 1-hop CodeGraph proximity + importance + recency/reinforcement + strict token budget + compaction-proof checkpoints (manual + automatic `Stop` hook fallback) + auto-generated **Project Map** & **Project Overview** at `SessionStart` with background CodeGraph refresh.
- **Zero Runtime Dependencies**: Runs natively on Node.js >= 24 (`node:sqlite`).

## Open Vault in Obsidian

Open `<your-workspace>/.agy-mem/vault` as a Vault in Obsidian to browse:
- `00-Pinned/` — Hard invariants & preferences
- `01-Sessions/` — Daily session logs & checkpoints
- `02-Decisions/` — Architectural & technical decisions
- `03-Bugs-And-Fixes/` — Root causes & fixes
- `04-Architecture/` — System design notes
- `05-Tasks/` — Active tasks
- `06-CodeGraph/` — Exported code module graphs & linked memories
- `07-Lessons/` — Lessons learned
- `_Home.md` — Auto-updated Dashboard MOC

## MCP Tools (9)

1. `agymem_boot` — Token-budgeted startup/compaction briefing
2. `agymem_remember` — Save/update/supersede memory in Obsidian + SQLite
3. `agymem_recall` — Hybrid BM25 + CodeGraph + decay recall
4. `agymem_checkpoint` — Save compaction-proof checkpoint
5. `agymem_forget` — Archive/resolve/supersede outdated memory
6. `agymem_consolidate` — Weekly checkpoint summary & old session archiver
7. `agymem_codegraph_index` — Incremental CodeGraph indexer (`tsconfig` aliases + `calls` edges) + Obsidian export
8. `agymem_codegraph_query` — File/symbol skeleton + blast radius (`importers` & `callers`) + fused memories
9. `agymem_vault_sync` — Two-way sync from manual Obsidian edits to SQLite
10. `agymem_status` — Health & stats

## CLI

```bash
agy-mem status [workspace]
agy-mem search <query> [workspace]
agy-mem doctor [workspace]
agy-mem consolidate [workspace] [--days 7]
agy-mem open-obsidian [workspace] [--launch]
```

## Environment Overrides

- `AGYMEM_WORKSPACE`: Override workspace root
- `AGYMEM_VAULT`: Override Obsidian vault directory
- `AGYMEM_DB`: Override SQLite database path
