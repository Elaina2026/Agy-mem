<div align="center">

<img src="assets/logo.svg" alt="agy-mem logo" width="80" />

# agy-mem

**Zero-Amnesia Long-Session Memory, Gradual Learning, Obsidian Vault & CodeGraph Fusion Plugin for Google Antigravity**

[![Version](https://img.shields.io/badge/version-2.4.0-38BDF8?style=flat-square&labelColor=0F172A)](#development)
[![Node.js >= 24](https://img.shields.io/badge/node-%3E%3D24-22C55E?style=flat-square&logo=node.js&logoColor=white&labelColor=0F172A)](#quick-start)
[![Runtime Dependencies: 0](https://img.shields.io/badge/runtime%20deps-0-38BDF8?style=flat-square&labelColor=0F172A)](#how-it-works)
[![Storage: SQLite + Obsidian](https://img.shields.io/badge/storage-SQLite%20FTS5%20%2B%20Obsidian-A855F7?style=flat-square&labelColor=0F172A)](#obsidian-vault-layout)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-64748B?style=flat-square&labelColor=0F172A)](#quick-start)
[![MIT License](https://img.shields.io/badge/license-MIT-22C55E?style=flat-square&labelColor=0F172A)](LICENSE)

[Quick Start](#quick-start) · [How It Works](#how-it-works) · [The 13 MCP Tools](#the-13-mcp-tools) · [CLI & Swarm Workers](#cli--swarm-workers) · [Security & Reliability](#security-privacy--reliability) · [FAQ](#faq) · [Development](#development)

</div>

<br />

**`agy-mem`** is a zero-dependency, local-first [MCP](https://modelcontextprotocol.io/) memory engine for **Google Antigravity** (CLI `agy`, Desktop 2.0, and IDE). It eliminates cross-session amnesia and context-compaction loss by pairing a human-readable **Obsidian Markdown Vault** (`.agy-mem/vault/`) with a native `node:sqlite` **FTS5 + CodeGraph + Semantic Embedding** index (`.agy-mem/index.sqlite`), **Hindsight-inspired gradual learning & TEMPR retrieval** (4-channel Reciprocal Rank Fusion, `[[wikilink]]` spreading activation, `reflect`, `learn`, `since`/`until`, `budget`, `tagsMatch`), **8 eagerly loaded MCP tools**, and lifecycle hooks that auto-brief at `SessionStart`, track edits & failures in `PostToolUse`, inject deduplicated `PreInvocation` JIT warnings, and flush or auto-checkpoint safely on `Stop`.

| Persistent Storage | Hybrid TEMPR Retrieval | Gradual Learning | Runtime Footprint |
| :---: | :---: | :---: | :---: |
| **Obsidian + SQLite**<br><sub>Two-way Markdown sync · `[[wikilinks]]`</sub> | **RRF + Graph + Temporal**<br><sub>4-channel fusion · Spreading activation · `tagsMatch`</sub> | **Evidence & Confidence**<br><sub>`agymem_learn` · `×3/×5` promote · Auto-distill</sub> | **0 Runtime Deps**<br><sub>Native Node.js `>=24` `node:sqlite`</sub> |

## Quick Start

**Requirements:** **Node.js >= 24** (uses built-in `node:sqlite` with zero runtime `npm` dependencies; TypeScript `devDependencies` only for building from source).

### Local Clone & Plugin Install (Recommended)

Builds `dist/`, installs runtime manifests and bundles (`plugin.json`, `package.json`, `mcp_config.json`, `hooks.json`, `README.md`, `assets/`, `rules/`, `skills/`, `dist/`) to `~/.gemini/config/plugins/agy-mem` (or `AGYMEM_INSTALL_DIR`), generates `mcp_config.json` (with `"eager": true` for 8 core tools so agents call MCP directly instead of falling back to `cwd` shell commands) & `hooks.json` with absolute entrypoints, and creates the `agy-mem.cmd` CLI shim next to `node.exe` on Windows (skipped when `AGYMEM_INSTALL_DIR` is set):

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
agy plugin validate --strict .
```

> [!TIP]
> **Activating in Desktop 2.0 / IDE:** Open **Customizations → Installed** in Antigravity, confirm `agy-mem` is enabled, and start a **new session** to load the `SessionStart` briefing hook and all 13 MCP tools (8 eagerly loaded).

<details>
<summary>More installation options (Custom install dir, direct clone, <code>agy</code> CLI, standalone MCP host, or Ask Antigravity)</summary>

#### Custom Install Directory (No `node.exe` Shim Side Effects)
```bash
AGYMEM_INSTALL_DIR=/path/to/custom/agy-mem npm run install-plugin
```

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
| **Cold-start & post-compaction amnesia** | `SessionStart` syncs workspace & global vaults (when `<= 500` notes), injects a token-budgeted briefing (`Project Overview`, `Project Map`, up to 50 workspace + 12 global pins, **`## Learned Observations`** at `×2+`, branch-aware latest checkpoint *plus* latest manual checkpoint preserved across repeated `[auto]` turns, open tasks, relevant context), and spawns detached `bg-index.js` **after** releasing DB locks. |
| **Repeating mistakes & static memory** | **`agymem_learn`** tracks `evidence_count` & `confidence` (round-tripped via YAML frontmatter): confirmations reinforce and auto-promote importance (`×3, conf >= 0.75 → P4`, `×5, conf >= 0.87 → P5`); contradictions decay confidence and auto-archive at `<= 0.25`. `consolidateMemory()` auto-distills recurring `cmd_error` events (`>= 2`) into `#auto-learned` lessons. |
| **Flat retrieval drowning out related context** | **TEMPR-style Hybrid Retrieval** fuses 4 channels via **Reciprocal Rank Fusion (RRF, `k=60`)**: BM25 (`đ`/`Đ` + accent folding, 1-char fallback), semantic/trigram similarity, CodeGraph + **`[[wikilink]]` spreading activation**, and recency — plus `since`/`until` temporal filters, `budget: low\|mid\|high`, and `tagsMatch`. |
| **Fragmented history before a refactor** | **`agymem_reflect`** returns one structured brief: pinned invariants, active decisions, `supersededHistory`, bug/lesson experiences, recent `cmd_error` failures, `potentialConflicts` (contradictions & overlapping unsuperseded decisions), and CodeGraph `blastRadius`. |
| **Unrecorded edits & lost turns** | `PostToolUse` unwraps `call_mcp_tool`, honors `args.cwd`, incrementally re-indexes modified or deleted files (Windows case-canonicalized), keeps active `update_steps` tasks unified per conversation in `05-Tasks/`, and re-attributes checkpoint `session_id`s across SQLite & `01-Sessions/`. `Stop` auto-checkpoints on `NO_TOOL_CALL`, `MAX_TURNS`, or `ERROR`, and on `USER_ABORT`/`CANCELLED` flushes pending events without fabricating `[auto]` checkpoints. |
| **Agents falling back to `cwd` shell commands** | Ships portable root [`mcp_config.json`](mcp_config.json) (8 core tools marked `"eager": true`) & [`hooks.json`](hooks.json) passing `agy plugin validate --strict` with 0 warnings, plus MCP-first [`rules/AGENTS.md`](rules/AGENTS.md) with compact `Quick Schemas`. |

### Obsidian Vault Layout

Open `<your-workspace>/.agy-mem/vault` in **Obsidian** to browse, graph-visualize, or edit memories manually (all manual edits sync back into SQLite via `agymem_vault_sync` or `SessionStart`; global cross-project notes live in `~/.agy-mem/global-vault`):

- `00-Pinned/` — Hard invariants, constraints, and preferences (`#pin`)
- `01-Sessions/` — Daily session logs, checkpoints (preserved in full for automatic SQLite recovery), and weekly summaries (`#session`)
- `02-Decisions/` — Architectural and technical decisions (`#decision`)
- `03-Bugs-And-Fixes/` — Root causes and verified fixes (`#bug`)
- `04-Architecture/` — System design, `Project Overview`, and living `mental-model` notes (`#architecture`)
- `05-Tasks/` — Active tasks & auto-synced `update_steps` checklists (`#task`)
- `06-CodeGraph/` — Exported hotspot code module graphs with `[[wikilinks]]` and collision-safe `code-*` slugs (`#codegraph`)
- `07-Lessons/` — Evidence-backed lessons & `#auto-learned` recurring error patterns (`#lesson`)
- `_Home.md` — Auto-updated Dashboard MOC (pins, latest checkpoint, tasks, hotspots)
- `.obsidian/graph.json` — Pre-configured color-coded Graph View

### Plugin Components

| Component | Path | Role |
| :--- | :--- | :--- |
| **Plugin Manifest** | [`plugin.json`](plugin.json) | Antigravity plugin metadata & suggested prompts |
| **MCP Config (Eager)** | [`mcp_config.json`](mcp_config.json) | Portable `${PLUGIN_ROOT}` config with 8 core tools marked `"eager": true` |
| **Hooks Config** | [`hooks.json`](hooks.json) | Portable `./dist/src/hooks/*.js` hooks (`SessionStart`, `PostToolUse`, `PreInvocation`, `Stop`) |
| **Local Stdio MCP Server** | [`src/mcp/server.ts`](src/mcp/server.ts) | Sequential-queue JSON-RPC 2.0 stdio server exposing all 13 `agymem_*` tools |
| **Core Engine** | [`src/core/`](src/core/) | `db` (`SCHEMA_VERSION = 3`), `memory` (RRF, spreading activation, `reflect`, `learn`), `vault`, `codegraph`, `embeddings`, `redact`, `paths` |
| **CLI** | [`src/bin/cli.ts`](src/bin/cli.ts) | 13 project-first CLI subcommands for Swarm workers, diagnostics, search, reflect, learn & Obsidian launch |
| **Agent Rules & Skills** | [`rules/AGENTS.md`](rules/AGENTS.md) · [`skills/`](skills/) | MCP-first rules with `Quick Schemas` + `agy-mem`, `agy-mem-graph`, `agy-mem-handoff` skills |

## The 13 MCP Tools

| Scenario | Preferred Tool | Loading | Notes |
| :--- | :--- | :---: | :--- |
| Boot or recover after compaction | **`agymem_boot`** | Eager | Token-budgeted briefing (`maxTokens` default `750`), manual checkpoint preservation, `## Learned Observations` (`×2+`), read-only access tracking |
| Save invariant, decision, bug, or overview | **`agymem_remember`** | Eager | Workspace or `global` scope; duplicate detection (`warn` \| `update` with numeric/contraction/polarity conflict guards); `Object.hasOwn` type check; auto-embedding |
| Search memories (step 1) | **`agymem_recall`** | Eager | 4-channel RRF (BM25 `đ`/`Đ` + semantic/trigram + CodeGraph/`[[wikilink]]` spreading activation + recency); `since`/`until`, `budget`: `low` \| `mid` \| `high`, `tagsMatch`: `any` \| `all` \| `any_strict` \| `all_strict`, `scope`: `workspace` \| `global` \| `all`; `mode`: `compact` \| `full` |
| Synthesize topic or file history | **`agymem_reflect`** | Eager | One-call Hindsight-style brief: invariants, decisions, `supersededHistory`, bug/lesson experiences, recent `cmd_error` failures, `potentialConflicts`, and CodeGraph `blastRadius` |
| Learn gradually from experience | **`agymem_learn`** | Eager | Evidence-backed observations & living mental models (`mentalModel: true`). Reinforces `evidence_count` & `confidence` (auto-promotes importance at `×3`/`×5`); contradictions decay and archive at `<= 0.25` |
| Expand full memory bodies (step 2) | **`agymem_get`** | Eager | Fetches full records by `ids` (`<= 25`, `workspace` or `global` scope) |
| Save turn/milestone checkpoint | **`agymem_checkpoint`** | Eager | Lock-ordered SQLite + `01-Sessions/` append (secret-redacted) + flushes all pending session events; rejects blank `goal`/`current_state` |
| Inspect symbol skeleton & blast radius | **`agymem_codegraph_query`** | Eager | Returns symbols (orphan-safe), `imports`, `importers`, `callers`, `depth: 1–3` `transitiveImporters`, and fused memories |
| Archive/resolve/supersede a note | **`agymem_forget`** | Lazy | Atomic status update or vault-contained file deletion + `memory_embeddings` cleanup |
| Weekly rollup & auto-distillation | **`agymem_consolidate`** | Lazy | Additively merges checkpoints into `weekly_YYYY_Www`, archives old sessions, and auto-distills recurring `cmd_error` failures (`>= 2`) into `#auto-learned` lessons |
| Index workspace CodeGraph | **`agymem_codegraph_index`** | Lazy | Incremental scan with `.gitignore` globstar matching, string-aware JSONC `tsconfig` aliases + `extends`, batched DB writes, target edge refresh |
| Sync manual Obsidian edits | **`agymem_vault_sync`** | Lazy | Hardened YAML frontmatter sync (BOM, CRLF, empty frontmatter, decimals, `#` comments, `\|`/`>` blocks) ↔ SQLite + checkpoint auto-recovery + `_Home.md` rebuild |
| Check health & counts | **`agymem_status`** | Lazy | Vault, SQLite, CodeGraph, checkpoint, and pending event counts (returns `{ initialized: false }` without creating `.agy-mem/` when uninitialized) |

> [!NOTE]
> Read-only MCP tools (`agymem_recall`, `agymem_reflect`, `agymem_get`, `agymem_codegraph_query`, `agymem_status`) return `{ "initialized": false, ... }` cleanly when a workspace has no `.agy-mem/index.sqlite`, preventing typo paths from creating phantom `.agy-mem/` directories.

<details>
<summary>Example MCP tool payloads (JSON)</summary>

**`agymem_recall` — Temporal, budget-capped, tag-scoped RRF search across workspace + global:**
```json
{
  "workspace": "/path/to/repo",
  "scope": "all",
  "query": "sqlite lock order",
  "since": "14d",
  "budget": "low",
  "tags": ["storage", "sqlite"],
  "tagsMatch": "any_strict"
}
```

**`agymem_reflect` — Hindsight-style synthesis before modifying a core file:**
```json
{
  "workspace": "/path/to/repo",
  "topic": "auth",
  "file": "src/core/auth.ts",
  "since": "30d",
  "maxTokens": 900
}
```

**`agymem_learn` — Reinforce an observation or evolve a mental model:**
```json
{
  "workspace": "/path/to/repo",
  "observation": "Always run npm.cmd instead of npm on Windows PowerShell",
  "evidence": "npm.cmd test passed 57/57 without execution-policy errors",
  "outcome": "confirmed"
}
```

</details>

## CLI & Swarm Workers

Antigravity does not mount MCP servers inside Swarm workers; use the `agy-mem` CLI directly from shell commands or automation scripts. CLI commands prioritize `[workspace]` or `AGYMEM_WORKSPACE`, then your active project `cwd` (ignoring neutral paths like `$HOME`, filesystem roots, Windows `SystemRoot`, or the plugin directory), falling back to `last-workspace.json` only when neutral. Pass `--help` or `-h` globally or after any subcommand.

| Task | Command |
| :--- | :--- |
| **Boot briefing** | `agy-mem boot [workspace] [--goal "..."] [--file <path>] [--max-tokens N]` |
| **Remember a note** | `agy-mem remember [workspace] --title "..." --type <type> --body "..." [--id <id>] [--importance N] [--tags a,b] [--files x,y] [--symbols s1,s2] [--links a,b] [--supersedes <id>] [--scope workspace\|global] [--dedupe warn\|update]` |
| **Hybrid RRF search** | `agy-mem search <query> [workspace] [--global\|--all] [--mode compact\|full] [--budget low\|mid\|high] [--tags a,b] [--tags-match any\|all\|any_strict\|all_strict] [--since 7d] [--until 2026-12-31] [--limit N]` |
| **Reflect (synthesize)** | `agy-mem reflect [topic] [workspace] [--file <path>] [--symbol <name>] [--since 30d] [--until ...] [--global\|--all] [--max-tokens N]` |
| **Learn gradually** | `agy-mem learn [workspace] --observation "..." --evidence "..." [--id <id>] [--outcome confirmed\|contradicted] [--mental-model] [--files x,y] [--symbols s1,s2] [--tags a,b] [--global]` |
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
| `AGYMEM_GLOBAL_VAULT` | `~/.agy-mem/global-vault` | Override cross-workspace global vault directory (`global.sqlite` sits in its parent directory) |
| `AGYMEM_DISABLE_GLOBAL` | `0` | Set to `1` to disable global memory storage |
| `AGYMEM_EMBED_PROVIDER` | *(unset)* | Optional semantic embeddings: `ollama` or `openai` |
| `AGYMEM_EMBED_MODEL` | `nomic-embed-text` / `text-embedding-3-small` | Embedding model name (`reindex-embeddings` detects model changes) |
| `AGYMEM_EMBED_TIMEOUT_MS` | `2500` *(search/remember)* · `10000` *(reindex)* | Timeout in milliseconds for external embedding HTTP requests |
| `AGYMEM_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama API base URL |
| `AGYMEM_EMBED_API_KEY` | *(unset)* | API key for `openai`-compatible embedding endpoint |
| `AGYMEM_EMBED_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible base URL |
| `AGYMEM_INSTALL_DIR` | `~/.gemini/config/plugins/agy-mem` | Override plugin install directory (skips creating `agy-mem.cmd` next to `node.exe` when set) |
| `PLUGIN_DATA` | `~/.agy-mem` | Override directory storing `last-workspace.json` |

</details>

## Security, Privacy & Reliability

- **100% Local-First:** All Markdown notes, SQLite FTS5 indexes, CodeGraph tables, learning evidence logs, and hooks run locally with zero runtime `npm` dependencies (optional external embeddings only when `AGYMEM_EMBED_PROVIDER` is explicitly set).
- **Render-Time Prompt Injection Defense:** `buildBootBriefing` and `PreInvocation` apply `sanitizePromptData()` at render time to neutralize embedded control tags (`<SYSTEM_MESSAGE>`, `<instructions>`, `<system>`, `<tool_call>`) and add untrusted-data framing—keeping stored notes in Obsidian `.md` and SQLite untouched.
- **Broad Redact-Before-Truncate Secret Protection:** `redactSecrets()` runs **before** any slicing in `Stop`/`PostToolUse` and across titles, bodies, tags, symbols, links, learned observations, and checkpoints—stripping private key blocks, Stripe (`sk_live_`/`rk_live_`), OpenAI/Anthropic (`sk-`, `sk-proj-`, `sk-ant-`, including `_`-prefixed tokens), Google (`AIza`), GitHub (`gh*`/`github_pat_`), AWS (`AKIA`), Slack (`xox*`), standalone JWTs (`eyJ...`), Bearer tokens, URI credentials across protocols, and JSON-quoted or prefixed `password`/`secret`/`api_key`/`token` assignments.
- **Strict Lock Ordering & Crash Recovery:** Enforces one global lock order (`withSessionNoteLock` → SQLite `BEGIN IMMEDIATE` → `COMMIT` → release lock) to prevent AB-BA deadlocks; pre-stages `.tmp` files outside transactions with bounded Windows `EPERM`/`EBUSY`/`EACCES` rename retries (`<= 150ms`) and `finally` cleanup; guards `bg-index` with `pid:nonce` lockfiles and `ESRCH` dead-PID checks; sets `PRAGMA busy_timeout = 5000` with `PRAGMA user_version = 3` schema fast-paths; preserves manual checkpoints across `[auto] (error)`/`[auto] (max-turns)` turns; and auto-recovers checkpoints from `01-Sessions/*.md` and global pins from `global-vault/00-Pinned` when SQLite is rebuilt.
- **Path Containment, MCP Validation & Fail-Open Hooks:** Cross-drive-safe Windows containment across Vault notes, `forgetMemory` deletions, CodeGraph scans, and `PostToolUse` `args.cwd`; sequential MCP JSON-RPC queue with `-32700`/`-32600` validation, `Object.hasOwn` type checks, safe optional `type`/`status`/`tagsMatch` handling, and fail-open (`{}`) hooks with JSONL diagnostics in `.agy-mem/hook-debug.jsonl`.

## FAQ

### Does `agy-mem` require Ollama, PostgreSQL, or an OpenAI API key?
No. Unlike heavier server-based memory engines, `agy-mem` runs 100% locally on Node.js `>=24` built-in `node:sqlite` + plain Obsidian Markdown with zero external databases or API keys. Its Hindsight-inspired features (`agymem_reflect`, `agymem_learn`, 4-channel RRF, `[[wikilink]]` spreading activation, `since`/`until`, `budget`, and `tagsMatch`) all work offline out of the box.

### How does gradual learning work without bloating my vault?
Every `agymem_learn` call matches against existing observations/mental models (`>= 0.65` similarity without conflicting numbers/polarity), merges evidence lines (capped at the latest 8 dated entries), boosts `confidence` + `evidence_count`, auto-promotes importance (`×3 → P4`, `×5 → P5`), and auto-archives stale beliefs when contradictions push `confidence <= 0.25`.

### How does `agy-mem` stay fast on large repositories?
- `openDb()` uses a `PRAGMA user_version` fast-path to skip redundant DDL checks across short-lived hook processes.
- CodeGraph respects nested globstar `.gitignore` patterns, parses JSONC `tsconfig.json` (incl. trailing commas + comments & `extends`), skips unchanged files via `mtime` + `size`, performs file reads outside SQLite locks, and commits DB updates in 100-file batches.
- `SessionStart` skips synchronous vault sync when a vault exceeds `500` notes and launches `bg-index.js` only after `db.close()`.

### Can I edit notes directly inside Obsidian (and recover from SQLite deletion)?
Yes. Edit any `.md` file in `.agy-mem/vault/` in Obsidian (`agymem_vault_sync` or `agy-mem sync` handles UTF-8 BOM, CRLF, empty frontmatter, decimal floats, inline/list `#` comments, and `|`/`>` YAML block scalars, preserving `evidence_count`/`confidence`, and rebuilds `_Home.md`). If `index.sqlite` or `global.sqlite` is deleted, the next `syncVaultToDb` or `SessionStart` automatically restores checkpoints from `01-Sessions/*.md` and global pins from `global-vault/00-Pinned`.

## Development

```bash
npm install               # Install TypeScript & @types/node (devDependencies only)
npm run build             # Compile src/ + tests/ -> dist/
npm test                  # Run full 57-test suite (tsc + node --test)
npm run install-plugin    # Build & install to ~/.gemini/config/plugins/agy-mem
agy plugin validate --strict .
```

*(On Windows PowerShell, invoke `npm.cmd` instead of `npm`.)*

The test suite verifies core storage/locking, YAML vault round-trips, CodeGraph indexing/querying, TEMPR RRF + `[[wikilink]]` spreading activation + `tagsMatch`, `agymem_reflect`, `agymem_learn` gradual learning & auto-distillation, MCP JSON-RPC protocol safety, eager manifests, lifecycle hooks, plugin installation (`AGYMEM_INSTALL_DIR`), and `v25-memory-integrity` regressions. See [`AUDIT_PLAN_v2.4.0.md`](AUDIT_PLAN_v2.4.0.md) for the full 31-finding security and reliability audit implemented in v2.4.0.

## License

[MIT](LICENSE)
