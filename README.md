<div align="center">

<img src="assets/logo.svg" alt="agy-mem logo" width="80" />

# agy-mem

**Zero-Amnesia Long-Session Memory, Obsidian Vault & CodeGraph Fusion Plugin for Google Antigravity**

[![Version](https://img.shields.io/badge/version-2.4.0-38BDF8?style=flat-square&labelColor=0F172A)](#development)
[![Node.js >= 24](https://img.shields.io/badge/node-%3E%3D24-22C55E?style=flat-square&logo=node.js&logoColor=white&labelColor=0F172A)](#quick-start)
[![Runtime Dependencies: 0](https://img.shields.io/badge/runtime%20deps-0-38BDF8?style=flat-square&labelColor=0F172A)](#how-it-works)
[![Storage: SQLite + Obsidian](https://img.shields.io/badge/storage-SQLite%20FTS5%20%2B%20Obsidian-A855F7?style=flat-square&labelColor=0F172A)](#obsidian-vault-layout)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-64748B?style=flat-square&labelColor=0F172A)](#quick-start)
[![MIT License](https://img.shields.io/badge/license-MIT-22C55E?style=flat-square&labelColor=0F172A)](LICENSE)

[Quick Start](#quick-start) · [How It Works](#how-it-works) · [The 11 MCP Tools](#the-11-mcp-tools) · [CLI & Swarm Workers](#cli--swarm-workers) · [Security & Reliability](#security-privacy--reliability) · [FAQ](#faq)

</div>

<br />

**`agy-mem`** is a zero-dependency, local-first [MCP](https://modelcontextprotocol.io/) memory engine for **Google Antigravity** (CLI `agy`, Desktop 2.0, and IDE). It eliminates cross-session amnesia and context-compaction loss by pairing a human-readable **Obsidian Markdown Vault** (`.agy-mem/vault/`) with a native `node:sqlite` **FTS5 + CodeGraph + Semantic Embedding** index (`.agy-mem/index.sqlite`), plus lifecycle hooks that auto-brief at `SessionStart`, track edits & failures in `PostToolUse`, inject deduplicated `PreInvocation` JIT warnings, and auto-checkpoint on `Stop`.

| Persistent Storage | Hybrid Retrieval | Compaction & Crash Safety | Runtime Footprint |
| :---: | :---: | :---: | :---: |
| **Obsidian + SQLite**<br><sub>Two-way Markdown sync · `[[wikilinks]]`</sub> | **BM25 + Graph + Decay**<br><sub>1–3 hop blast radius · Optional embeddings</sub> | **Auto + Manual Checkpoints**<br><sub>`Stop` hook fallback · Branch-aware</sub> | **0 Runtime Deps**<br><sub>Native Node.js `>=24` `node:sqlite`</sub> |

## Quick Start

**Requirements:** **Node.js >= 24** (uses built-in `node:sqlite` with zero runtime `npm` dependencies; TypeScript `devDependencies` only for building from source).

### Local Clone & Plugin Install (Recommended)

Builds `dist/`, installs runtime files to `~/.gemini/config/plugins/agy-mem`, generates `mcp_config.json` & `hooks.json`, and creates the `agy-mem.cmd` CLI shim on Windows:

```bash
git clone https://github.com/Elaina2026/Agy-mem.git
cd Agy-mem
npm install
npm run install-plugin
```

*(On Windows PowerShell, use `npm.cmd install` and `npm.cmd run install-plugin`.)*

Verify your installation at any time:

```bash
agy-mem doctor
```

> [!TIP]
> **Activating in Desktop 2.0 / IDE:** Open **Customizations → Installed** in Antigravity, confirm `agy-mem` is enabled, and start a **new session** to load the `SessionStart` briefing hook and all 11 MCP tools.

<details>
<summary>More installation options (Direct clone into Antigravity plugins, <code>agy</code> CLI, standalone MCP host, or Ask Antigravity)</summary>

#### Direct Clone into Antigravity Plugins Directory
```bash
# macOS / Linux
git clone https://github.com/Elaina2026/Agy-mem.git ~/.gemini/config/plugins/agy-mem
cd ~/.gemini/config/plugins/agy-mem && npm install && npm run install-plugin
```

```powershell
# Windows (PowerShell)
git clone https://github.com/Elaina2026/Agy-mem.git "$env:USERPROFILE\.gemini\config\plugins\agy-mem"
cd "$env:USERPROFILE\.gemini\config\plugins\agy-mem"; npm.cmd install; npm.cmd run install-plugin
```

#### Native Antigravity CLI (`agy`)
```bash
agy plugin install /path/to/Agy-mem
agy plugin enable agy-mem
```

#### Standalone Pure MCP Server (Any Standard MCP Host)
Point any MCP client to the compiled stdio server:

```json
{
  "mcpServers": {
    "agy-mem": {
      "command": "node",
      "args": ["--no-warnings", "/path/to/Agy-mem/dist/src/mcp/server.js"]
    }
  }
}
```

#### Ask Antigravity Directly
Paste this prompt into Antigravity:
```text
Clone https://github.com/Elaina2026/Agy-mem.git, run `npm install` and `npm run install-plugin`, then run `agy-mem doctor` to verify.
```

</details>

## How It Works

Long-running coding sessions lose context across restarts, context compaction, and multi-day branch work. `agy-mem` solves this at every phase of the agent lifecycle without external databases or cloud services:

| Engineering Problem | How `agy-mem` Solves It |
| :--- | :--- |
| **Cold-start & post-compaction amnesia** | `SessionStart` injects a token-budgeted briefing (Project Overview, Project Map, pinned & global invariants, latest branch checkpoint, open tasks, relevant context) and spawns a detached background CodeGraph refresh (`bg-index.js`). |
| **Unrecorded edits & lost turns** | `PostToolUse` incrementally re-indexes edited files (including batched `apply_edits`), syncs `update_steps` into `05-Tasks/`, and logs command/check failures. `Stop` auto-creates a checkpoint if the turn ended without a manual one. |
| **Editing blind without blast radius** | `agymem_codegraph_query` returns symbol skeletons (`[line_start, line_end]`, class methods, typed arrows), direct `imports`/`importers`/`callers`, `depth: 2–3` transitive blast radius, **and** fused decisions/bugs linked to that file. |
| **Repeating past mistakes** | `PreInvocation` injects deduplicated `[Agy-mem JIT Warning]` alerts whenever active `bug`/`pin`/`decision` notes (`importance >= 4`) match files in the current prompt or recent edits. |
| **Token bloat on recall** | **Progressive Recall**: `agymem_recall` defaults to `mode: "compact"` (1-line summaries), then `agymem_get` expands only the selected IDs. |

### Obsidian Vault Layout

Open `<your-workspace>/.agy-mem/vault` in **Obsidian** to browse, graph-visualize, or edit memories manually (all manual edits sync back into SQLite via `agymem_vault_sync` or `SessionStart`):

- `00-Pinned/` — Hard invariants, constraints, and preferences (`#pin`)
- `01-Sessions/` — Daily session logs, checkpoints, and weekly summaries (`#session`)
- `02-Decisions/` — Architectural and technical decisions (`#decision`)
- `03-Bugs-And-Fixes/` — Root causes and verified fixes (`#bug`)
- `04-Architecture/` — System design & Project Overview notes (`#architecture`)
- `05-Tasks/` — Active tasks & auto-synced `update_steps` checklists (`#task`)
- `06-CodeGraph/` — Exported hotspot code module graphs with `[[wikilinks]]` (`#codegraph`)
- `07-Lessons/` — Lessons learned (`#lesson`)
- `_Home.md` — Auto-updated Dashboard MOC (pins, latest checkpoint, tasks, hotspots)
- `.obsidian/graph.json` — Pre-configured color-coded Graph View

### Plugin Components

| Component | Path | Role |
| :--- | :--- | :--- |
| **Plugin Manifest** | [`plugin.json`](plugin.json) | Antigravity plugin metadata & suggested prompts |
| **Local Stdio MCP Server** | [`src/mcp/server.ts`](src/mcp/server.ts) | Persistent JSON-RPC 2.0 stdio server exposing all 11 `agymem_*` tools |
| **Lifecycle Hooks** | [`src/hooks/`](src/hooks/) | `SessionStart`, `PostToolUse`, `PreInvocation`, `Stop`, and detached `bg-index` worker |
| **Core Engine** | [`src/core/`](src/core/) | `db`, `memory`, `vault`, `codegraph`, `embeddings`, `redact`, `paths` |
| **CLI** | [`src/bin/cli.ts`](src/bin/cli.ts) | 11 subcommands for Swarm workers, diagnostics, search, indexing & Obsidian launch |
| **Agent Rules & Skills** | [`rules/AGENTS.md`](rules/AGENTS.md) · [`skills/`](skills/) | Operational guidelines + `agy-mem`, `agy-mem-graph`, `agy-mem-handoff` skills |

## The 11 MCP Tools

| Scenario | Preferred Tool | Notes |
| :--- | :--- | :--- |
| Boot or recover after compaction | **`agymem_boot`** | Token-budgeted briefing (`maxTokens` default `750`) |
| Save invariant, decision, bug, or overview | **`agymem_remember`** | Workspace or `global` scope; duplicate detection (`warn` \| `update`) |
| Search memories (step 1) | **`agymem_recall`** | Hybrid BM25 + trigram/embedding + CodeGraph + decay; `scope`: `workspace` \| `global` \| `all`; `mode`: `compact` \| `full` |
| Expand full memory bodies (step 2) | **`agymem_get`** | Fetches full records by `ids` (`workspace` or `global` scope) |
| Save turn/milestone checkpoint | **`agymem_checkpoint`** | Persists to SQLite + `01-Sessions/` (secret-redacted) + flushes events |
| Archive/resolve/supersede a note | **`agymem_forget`** | Updates status or deletes file + cleans `memory_embeddings` (`workspace` or `global`) |
| Weekly rollup & log archival | **`agymem_consolidate`** | Summarizes checkpoints into `YYYY-Www` note & archives old sessions |
| Index workspace CodeGraph | **`agymem_codegraph_index`** | Incremental scan respecting `.gitignore` + 2-level `tsconfig` aliases + `extends` |
| Inspect symbol skeleton & blast radius | **`agymem_codegraph_query`** | Returns symbols, `imports`, `importers`, `callers`, `depth: 1–3` `transitiveImporters`, and fused memories |
| Sync manual Obsidian edits | **`agymem_vault_sync`** | Two-way Markdown ↔ SQLite sync + `_Home.md` rebuild (`workspace` or `global`) |
| Check health & counts | **`agymem_status`** | Memory, CodeGraph, checkpoint, and pending event counts (`workspace` or `global`) |

<details>
<summary>Example MCP tool payloads (JSON)</summary>

**`agymem_recall` — Progressive compact search across workspace + global vaults:**
```json
{
  "workspace": "/path/to/repo",
  "scope": "all",
  "query": "sqlite busy timeout",
  "file": "src/core/db.ts",
  "mode": "compact",
  "limit": 8,
  "maxTokens": 600
}
```

**`agymem_codegraph_query` — 2-hop transitive blast radius + fused memories:**
```json
{
  "workspace": "/path/to/repo",
  "target": "src/core/db.ts",
  "depth": 2
}
```

</details>

## CLI & Swarm Workers

Antigravity does not mount MCP servers inside Swarm workers; use the `agy-mem` CLI directly from shell commands or automation scripts:

| Task | Command |
| :--- | :--- |
| **Boot briefing** | `agy-mem boot [workspace] [--goal "..."] [--file <path>] [--max-tokens N]` |
| **Remember a note** | `agy-mem remember [workspace] --title "..." --type <type> --body "..." [--importance N] [--tags a,b] [--files x,y] [--scope workspace\|global] [--dedupe warn\|update]` |
| **Hybrid search** | `agy-mem search <query> [workspace] [--global\|--all] [--mode compact\|full] [--limit N]` |
| **CodeGraph query** | `agy-mem query <target> [workspace] [--depth N]` |
| **Index CodeGraph** | `agy-mem index [workspace] [--no-vault]` |
| **Sync Obsidian vault** | `agy-mem sync [workspace] [--global]` |
| **Backfill embeddings** | `agy-mem reindex-embeddings [workspace] [--force]` |
| **Status** | `agy-mem status [workspace] [--global]` |
| **Health diagnostics** | `agy-mem doctor [workspace]` |
| **Weekly consolidation** | `agy-mem consolidate [workspace] [--days N]` |
| **Open in Obsidian** | `agy-mem open-obsidian [workspace] [--launch]` |

<details>
<summary>Environment variable overrides</summary>

| Environment Variable | Default | Purpose |
| :--- | :--- | :--- |
| `AGYMEM_WORKSPACE` | Auto-detected | Override workspace root path |
| `AGYMEM_VAULT` | `<workspace>/.agy-mem/vault` | Override workspace Obsidian vault directory |
| `AGYMEM_DB` | `<workspace>/.agy-mem/index.sqlite` | Override workspace SQLite database path |
| `AGYMEM_GLOBAL_VAULT` | `~/.agy-mem/global-vault` | Override cross-workspace global vault directory |
| `AGYMEM_DISABLE_GLOBAL` | `0` | Set to `1` to disable global memory storage |
| `AGYMEM_EMBED_PROVIDER` | *(unset)* | Optional semantic embeddings: `ollama` or `openai` |
| `AGYMEM_EMBED_MODEL` | `nomic-embed-text` / `text-embedding-3-small` | Embedding model name |
| `AGYMEM_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama API base URL |
| `AGYMEM_EMBED_API_KEY` | *(unset)* | API key for `openai`-compatible embedding endpoint |
| `AGYMEM_EMBED_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible base URL |

</details>

## Security, Privacy & Reliability

- **100% Local-First:** All Markdown notes, SQLite FTS5 indexes, CodeGraph tables, and hooks run locally on your machine (optional external embeddings only when `AGYMEM_EMBED_PROVIDER` is explicitly set).
- **Automatic Secret Redaction:** `redactSecrets()` strips private keys, API keys (`sk-`, `AIza`, `ghp_`, `AKIA`, `xox*`), Bearer tokens, database connection passwords, and `password`/`secret`/`token` assignments before writing to **both** SQLite and Obsidian Markdown (including `saveCheckpoint()` daily logs).
- **Concurrency & Crash Safety:** `openDb()` sets `PRAGMA busy_timeout = 5000` before `journal_mode = WAL`; `bg-index` uses atomic `wx` lockfiles; Markdown notes use temp-file + atomic `renameSync`; and all lifecycle hooks fail open (`{}`) while logging diagnostics to `.agy-mem/hook-debug.jsonl`.

## FAQ

### Does `agy-mem` require Ollama or an OpenAI API key?
No. Out of the box, `agy-mem` combines SQLite FTS5 BM25, accent-stripped trigram similarity (including Vietnamese), CodeGraph proximity, importance, recency decay, and reinforcement with zero external calls. If you later enable `AGYMEM_EMBED_PROVIDER`, run `agy-mem reindex-embeddings` to backfill existing notes.

### How does `agy-mem` stay fast on large repositories?
- CodeGraph skips `node_modules`, `dist`, build caches, and patterns in `.gitignore`, and skips unchanged files via `mtime` + `size`.
- `SessionStart` skips synchronous vault sync when a workspace has `>500` memories and offloads full CodeGraph refresh to a detached background worker.

### Can I edit notes directly inside Obsidian?
Yes. Edit any `.md` file in `.agy-mem/vault/` in Obsidian; `agymem_vault_sync` (or `agy-mem sync`) syncs changes back into SQLite using `mtime` + `size` + `content_hash` fast-paths and rebuilds `_Home.md`.

## Development

```bash
npm install               # Install TypeScript & @types/node (devDependencies only)
npm run build             # Compile src/ + tests/ -> dist/
npm test                  # Run full test suite (tsc + node --test)
npm run install-plugin    # Build & install to ~/.gemini/config/plugins/agy-mem
```

## License

[MIT](LICENSE)
