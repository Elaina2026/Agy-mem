---
name: agy-mem-graph
description: Index the codebase into Agy-mem CodeGraph, inspect symbol skeletons and blast radius, and fuse code structure with past decisions and bugs in Obsidian 06-CodeGraph/.
---

# Agy-mem CodeGraph Workflow

Agy-mem includes an incremental multi-language CodeGraph (TypeScript, JavaScript, Python, Go, Rust, etc.) fused directly with your memory vault.

## Indexing

Call `agymem_codegraph_index` to scan the workspace incrementally (unchanged files are skipped by `mtime` + `size`). By default it also exports the top 60 hotspot modules to `.agy-mem/vault/06-CodeGraph/code-<slug>.md` with `[[wikilinks]]` between imports, importers, and linked memory notes.

## Querying Before Edits

Call `agymem_codegraph_query` with a `target` (file path, partial path, or symbol name) to get:
1. **Symbol Skeleton**: Functions, classes, interfaces, types, and line numbers.
2. **Imports (Dependencies)** & **Importers (Blast Radius)**: Who depends on this file.
3. **Fused Memories**: Every active decision, bug fix, or pinned invariant linked to that file or symbol.
