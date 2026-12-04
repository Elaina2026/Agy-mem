---
name: agy-mem-graph
description: Index the codebase into Agy-mem CodeGraph, inspect symbol skeletons and blast radius, and fuse code structure with past decisions and bugs in Obsidian 06-CodeGraph/.
---

# Agy-mem CodeGraph Workflow

Agy-mem includes an incremental multi-language CodeGraph (TypeScript, JavaScript, Python, Go, Rust, etc.) fused directly with your memory vault.

## Indexing

Call `agymem_codegraph_index` with `workspace` to scan the workspace incrementally (unchanged files are skipped by `mtime` + `size`). By default it also exports the top 60 hotspot modules to `.agy-mem/vault/06-CodeGraph/code-<slug>.md` with `[[wikilinks]]` between imports, importers, and linked memory notes.

## Querying Before Edits

Call `agymem_codegraph_query` with `workspace`, `target` (file path, partial path, or symbol name), and optional `depth` (1–3, default 1) to get:
1. **Symbol Skeleton**: Functions, classes, class methods (`Class.method`), interfaces, types, and real `[line_start, line_end]` ranges.
2. **Imports, Importers, Callers & Transitive Blast Radius** (`depth >= 2`): Direct `imports`, `importers`, symbol-level `callers` (including `Class.method` calls), and multi-hop `transitiveImporters`.
3. **Fused Memories**: Every active decision, bug fix, or pinned invariant linked to that file or symbol.

## Swarm CLI

Swarm workers without MCP can run `agy-mem index [workspace]` and `agy-mem query <target> [workspace] --depth 2`.
