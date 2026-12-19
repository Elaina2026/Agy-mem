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

[Quick Start](#quick-start) · [How It Works](#how-it-works) · [The 13 MCP Tools](#the-13-mcp-tools) · [CLI & Swarm Workers](#cli--swarm-workers) · [Security & Reliability](#security-privacy--reliability) · [FAQ](#faq) · [Development](#development)

</div>

<br />

**`agy-mem`** is a zero-dependency, local-first [MCP](https://modelcontextprotocol.io/) memory engine for **Google Antigravity** (CLI `agy`, Desktop 2.0, and IDE). It eliminates cross-session amnesia and context-compaction loss by pairing a human-readable **Obsidian Markdown Vault** (`.agy-mem/vault/`) with a native `node:sqlite` **FTS5 + CodeGraph + Semantic Embedding** index (`.agy-mem/index.sqlite`), plus lifecycle hooks that auto-brief at `SessionStart`, track edits & failures in `PostToolUse`, inject deduplicated `PreInvocation` JIT warnings, and flush or auto-checkpoint safely on `Stop`.

| Persistent Storage | Hybrid Retrieval | Compaction & Crash Safety | Runtime Footprint |
| :---: | :---: | :---: | :---: |
| **Obsidian + SQLite**<br><sub>Two-way Markdown sync · `[[wikilinks]]`</sub> | **BM25 + Graph + Decay**<br><sub>1–3 hop blast radius · `đ`/accent folding · Optional embeddings</sub> | **Checkpoints + Vault Recovery**<br><sub>`Stop` hook fallback · Branch-aware · Auto-restore</sub> | **0 Runtime Deps**<br><sub>Native Node.js `>=24` `node:sqlite`</sub> |

## Quick Start

**Requirements:** **Node.js >= 24** (uses built-in `node:sqlite` with zero runtime `npm` dependencies; TypeScript `devDependencies` only for building from source).

### Local Clone & Plugin Install (Recommended)

Builds `dist/`, installs runtime manifests and bundles (`plugin.json`, `package.json`, `README.md`, `assets/`, `rules/`, `skills/`, `dist/`) to `~/.gemini/config/plugins/agy-mem` (or `AGYMEM_INSTALL_DIR`), generates `mcp_config.json` (with `"eager": true` for 8 core tools so agents invoke MCP directly instead of falling back to `cwd` shell commands) & `hooks.json` with absolute entrypoints, and creates the `agy-mem.cmd` CLI shim next to `node.exe` on Windows (skipped when `AGYMEM_INSTALL_DIR` is set):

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
> **Activating in Desktop 2.0 / IDE:** Open **Customizations → Installed** in Antigravity, confirm `agy-mem` is enabled, and start a **new session** to load the `SessionStart` briefing hook and all 13 MCP tools.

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
| **Cold-start & post-compaction amnesia** | `SessionStart` syncs the workspace vault & global vault (when `<= 500` notes), injects a token-budgeted briefing (`Project Overview`, `Project Map`, up to 50 workspace + 12 global pinned invariants, branch-aware latest checkpoint *plus* latest manual checkpoint preserved across repeated `[auto]` turns, open tasks, relevant context), and spawns detached `bg-index.js` **after** releasing DB locks. |
| **Unrecorded edits & lost turns** | `PostToolUse` unwraps `call_mcp_tool`, honors `args.cwd`, incrementally re-indexes modified or deleted files (including `apply_edits` and `verify` failures), keeps active `update_steps` tasks unified per conversation in `05-Tasks/`, and re-attributes checkpoint `session_id`s across SQLite & `01-Sessions/`. `Stop` auto-checkpoints on `NO_TOOL_CALL`, `MAX_TURNS`, or `ERROR`, and on `USER_ABORT`/`CANCELLED` flushes pending events cleanly without fabricating `[auto]` checkpoints. |
| **Editing blind without blast radius** | `agymem_codegraph_query` returns symbol skeletons (`[line_start, line_end]`, class methods), direct `imports`/`importers`/`callers` (including `Class.method` calls), `depth: 1–3` transitive blast radius, **and** fused decisions/bugs linked to that file. |
| **Repeating past mistakes** | `PreInvocation` injects deduplicated `[Agy-mem JIT Warning]` alerts whenever active `bug`/`pin`/`decision` notes (`importance >= 4`) match path hints (with path-suffix matching to prevent basename collisions) or recent edits. |
| **Token bloat on recall** | **Progressive Recall**: `agymem_recall` defaults to `mode: "compact"` (1-line summaries), then `agymem_get` expands only selected IDs—ranked with FTS5 BM25 (`đ`/`Đ` + accent folding and 1-char fallback), trigram similarity, 1-hop CodeGraph boost, branch boost, decay, reinforcement, and optional embeddings. |

### Obsidian Vault Layout

Open `<your-workspace>/.agy-mem/vault` in **Obsidian** to browse, graph-visualize, or edit memories manually (all manual edits sync back into SQLite via `agymem_vault_sync` or `SessionStart`; global cross-project notes live in `~/.agy-mem/global-vault`):

- `00-Pinned/` — Hard invariants, constraints, and preferences (`#pin`)
- `01-Sessions/` — Daily session logs, checkpoints (preserved in full for automatic SQLite checkpoint recovery), and weekly summaries (`#session`)
- `02-Decisions/` — Architectural and technical decisions (`#decision`)
- `03-Bugs-And-Fixes/` — Root causes and verified fixes (`#bug`)
- `04-Architecture/` — System design & Project Overview notes (`#architecture`)
- `05-Tasks/` — Active tasks & auto-synced `update_steps` checklists (`#task`)
- `06-CodeGraph/` — Exported hotspot code module graphs with `[[wikilinks]]` and collision-safe `code-*` slugs (`#codegraph`)
- `07-Lessons/` — Lessons learned (`#lesson`)
- `_Home.md` — Auto-updated Dashboard MOC (pins, latest checkpoint, tasks, hotspots)
- `.obsidian/graph.json` — Pre-configured color-coded Graph View

### Plugin Components

| Component | Path | Role |
| :--- | :--- | :--- |
| **Plugin Manifest** | [`plugin.json`](plugin.json) | Antigravity plugin metadata & suggested prompts |
| **Local Stdio MCP Server** | [`src/mcp/server.ts`](src/mcp/server.ts) | Sequential-queue JSON-RPC 2.0 stdio server exposing all 13 `agymem_*` tools (8 eagerly loaded via [`mcp_config.json`](mcp_config.json)) |
| **Lifecycle Hooks** | [`src/hooks/`](src/hooks/) | `SessionStart`, `PostToolUse`, `PreInvocation`, `Stop`, and locked detached `bg-index` worker |
| **Core Engine** | [`src/core/`](src/core/) | `db`, `memory`, `vault`, `codegraph`, `embeddings`, `redact`, `paths` |
| **CLI** | [`src/bin/cli.ts`](src/bin/cli.ts) | 11 project-first CLI subcommands for Swarm workers, diagnostics, hybrid search, indexing & Obsidian launch |
| **Agent Rules & Skills** | [`rules/AGENTS.md`](rules/AGENTS.md) · [`skills/`](skills/) | Operational guidelines + `agy-mem`, `agy-mem-graph`, `agy-mem-handoff` skills |

## The 13 MCP Tools

| Scenario | Preferred Tool | Notes |
| :--- | :--- | :--- |
| Boot or recover after compaction | **`agymem_boot`** | Token-budgeted briefing (`maxTokens` default `750`), manual checkpoint preservation, learned observations (`×2+`), read-only access tracking |
| Save invariant, decision, bug, or overview | **`agymem_remember`** | Workspace or `global` scope; duplicate detection (`warn` \| `update` with numeric/contraction/polarity conflict guards); `Object.hasOwn` type check; auto-embedding |
| Search memories (step 1) | **`agymem_recall`** | Hybrid BM25 (`đ`/`Đ` + accent folding, 1-char token fallback) + trigram/embedding + CodeGraph + branch + decay; `since`/`until` (`24h`, `7d`, `2026-12-01`), `budget`: `low` \| `mid` \| `high`, `scope`: `workspace` \| `global` \| `all`; `mode`: `compact` \| `full` |
| Synthesize topic or file history (Hindsight-style) | **`agymem_reflect`** | One-call structured synthesis: pinned invariants, active decisions, superseded history, bug/lesson experiences, recent `cmd_error` failures, potential conflicts, and CodeGraph blast radius (`scope`: `workspace` \| `global` \| `all`) |
| Learn gradually from experience | **`agymem_learn`** | Evidence-backed observations & living mental models (`mentalModel: true`). Reinforces `evidence_count` & `confidence` (auto-promotes importance at ×3 / ×5); contradictions decay confidence and archive at `<= 0.25` |
| Expand full memory bodies (step 2) | **`agymem_get`** | Fetches full records by `ids` (`<= 25`, `workspace` or `global` scope) |
| Save turn/milestone checkpoint | **`agymem_checkpoint`** | Lock-ordered SQLite + `01-Sessions/` append (secret-redacted) + flushes all pending session events |
| Archive/resolve/supersede a note | **`agymem_forget`** | Atomic status update or vault-contained file deletion + `memory_embeddings` cleanup (`workspace` or `global`) |
| Weekly rollup & log archival | **`agymem_consolidate`** | Additively merges checkpoints (including older ones) into `weekly_YYYY_Www` note & archives old session logs |
| Index workspace CodeGraph | **`agymem_codegraph_index`** | Incremental scan with `.gitignore` globstar matching, string-aware JSONC `tsconfig` aliases + `extends`, batched DB writes, target edge refresh, safe `06-CodeGraph/` export |
| Inspect symbol skeleton & blast radius | **`agymem_codegraph_query`** | Returns symbols (orphan-safe), `imports`, `importers`, `callers`, `depth: 1–3` `transitiveImporters`, and fused memories |
| Sync manual Obsidian edits | **`agymem_vault_sync`** | Hardened YAML frontmatter sync (BOM, empty frontmatter, `#` comments, `|`/`>` blocks) ↔ SQLite + checkpoint auto-recovery + `_Home.md` rebuild |
| Check health & counts | **`agymem_status`** | Returns Vault, SQLite, CodeGraph, checkpoint, and pending event counts (returns `{ initialized: false }` without creating `.agy-mem/` when uninitialized) |

> [!NOTE]
> Read-only MCP tools (`agymem_recall`, `agymem_reflect`, `agymem_get`, `agymem_codegraph_query`, `agymem_status`) return `{ "initialized": false, ... }` cleanly when a workspace has no `.agy-mem/index.sqlite`, preventing typo paths from creating phantom `.agy-mem/` directories.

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

Antigravity does not mount MCP servers inside Swarm workers; use the `agy-mem` CLI directly from shell commands or automation scripts. CLI commands prioritize an explicit `[workspace]` argument or `AGYMEM_WORKSPACE`, then your active project `cwd` (ignoring neutral paths like `$HOME`, filesystem roots, Windows `SystemRoot`, or the plugin directory), falling back to `last-workspace.json` only when neutral (and verified on disk). Pass `--help` or `-h` globally or after any subcommand for usage.

| Task | Command |
| :--- | :--- |
| **Boot briefing** | `agy-mem boot [workspace] [--goal "..."] [--file <path>] [--max-tokens N]` |
| **Remember a note** | `agy-mem remember [workspace] --title "..." --type <type> --body "..." [--id <id>] [--importance N] [--tags a,b] [--files x,y] [--symbols s1,s2] [--links a,b] [--supersedes <id>] [--scope workspace\|global] [--dedupe warn\|update]` |
| **Hybrid search** | `agy-mem search <query> [workspace] [--global\|--all] [--mode compact\|full] [--budget low\|mid\|high] [--since 7d] [--until 2026-12-31] [--limit N]` |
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

- **100% Local-First:** All Markdown notes, SQLite FTS5 indexes, CodeGraph tables, and hooks run locally on your machine with zero runtime `npm` dependencies (optional external embeddings run only when `AGYMEM_EMBED_PROVIDER` is explicitly set).
- **Render-Time Prompt Injection Defense:** `buildBootBriefing` and `PreInvocation` apply `sanitizePromptData()` at render time to neutralize embedded control tags (`<SYSTEM_MESSAGE>`, `<instructions>`, `<system>`, `<tool_call>`) and add untrusted-data framing—keeping stored technical notes in Obsidian `.md` and SQLite untouched.
- **Broad Redact-Before-Truncate Secret Protection:** `redactSecrets()` runs **before** any log slicing in `Stop`/`PostToolUse` and across titles, bodies, tags, symbols, links, and checkpoints—stripping private key blocks, Stripe (`sk_live_`/`rk_live_`), OpenAI/Anthropic (`sk-`, `sk-proj-`, `sk-ant-`, including `_`-prefixed tokens), Google (`AIza`), GitHub (`gh*`/`github_pat_`), AWS (`AKIA`), Slack (`xox*`), standalone JWTs (`eyJ...`), Bearer tokens, URI credentials across protocols (`https://`, `amqp://`, `redis://:pw@host`), and prefixed/quoted `password`/`secret`/`token` assignments.
- **Strict Lock Ordering & Crash Recovery:** Enforces one global lock order (`withSessionNoteLock` → SQLite `BEGIN IMMEDIATE` → `COMMIT` → release lock) to prevent AB-BA deadlocks; pre-stages `.tmp` files outside SQLite transactions with bounded Windows `EPERM`/`EBUSY`/`EACCES` rename retries (`<= 150ms`) and `finally` cleanup; guards `bg-index` with `pid:nonce` ownership lockfiles and `ESRCH` dead-PID checks (`EPERM` treated as alive); sets `PRAGMA busy_timeout = 5000` with `PRAGMA user_version` schema fast-paths; and automatically restores checkpoints from `01-Sessions/*.md` if `index.sqlite` is rebuilt.
- **Path Containment, MCP Validation & Fail-Open Hooks:** Enforces cross-drive-safe Windows path containment across Vault notes, `forgetMemory` deletions, CodeGraph scans, and `PostToolUse` `args.cwd`; serializes MCP JSON-RPC requests in a sequential queue with `-32700`/`-32600` validation and `Object.hasOwn` type checking; uses PowerShell `AGY_OBSIDIAN_URI` env indirection for `open-obsidian --launch` on Windows; and keeps all lifecycle hooks fail-open (`{}`) with JSONL diagnostics in `.agy-mem/hook-debug.jsonl`.

## FAQ

### Does `agy-mem` require Ollama or an OpenAI API key?
No. Out of the box, `agy-mem` combines SQLite FTS5 BM25, Vietnamese `đ`/`Đ` and accent-stripped trigram similarity, 1-hop CodeGraph proximity, git branch boost, importance, recency decay, and reinforcement with zero external calls. If you later enable or switch `AGYMEM_EMBED_PROVIDER` / `AGYMEM_EMBED_MODEL`, run `agy-mem reindex-embeddings` to backfill or re-embed notes and inspect `{ embedded, skipped, failed, lastError, pruned }`.

### How does `agy-mem` stay fast on large repositories?
- `openDb()` uses a `PRAGMA user_version` fast-path to skip redundant DDL checks across short-lived hook processes.
- CodeGraph respects nested globstar `.gitignore` patterns, parses JSONC `tsconfig.json` (with `extends`) safely, skips unchanged files via `mtime` + `size`, performs file reads outside SQLite locks, and commits DB updates in 100-file batches.
- `SessionStart` skips synchronous vault sync when a vault exceeds `500` notes and launches `bg-index.js` only after `db.close()`.

### Can I edit notes directly inside Obsidian (and recover from SQLite deletion)?
Yes. Edit any `.md` file in `.agy-mem/vault/` in Obsidian (`agymem_vault_sync` or `agy-mem sync` handles UTF-8 BOM, CRLF, empty frontmatter, inline/list `#` comments, and `|`/`>` YAML block scalars via `mtime` + `size` + `content_hash` fast-paths and rebuilds `_Home.md`). If `.agy-mem/index.sqlite` is deleted or recreated, the next `syncVaultToDb` or `SessionStart` also restores checkpoints from `01-Sessions/*.md`.

### Why does the CLI prefer my current folder while the MCP server can fall back to `last-workspace.json`?
When working inside multiple terminals or Swarm subagent workspaces, CLI commands (`resolveCliWorkspace`) prioritize your current project directory so activity in Project B never leaks into Project A. Conversely, GUI hosts on Windows sometimes launch the resident MCP server with a neutral `cwd` (`$HOME`, drive root, or `System32`), where MCP safely uses `last-workspace.json` if a tool call omits `workspace` and the recorded directory still exists.

## Development

```bash
npm install               # Install TypeScript & @types/node (devDependencies only)
npm run build             # Compile src/ + tests/ -> dist/
npm test                  # Run full 56-test suite (tsc + node --test)
npm run install-plugin    # Build & install to ~/.gemini/config/plugins/agy-mem
```

*(On Windows PowerShell, invoke `npm.cmd` instead of `npm`.)*

The test suite verifies core storage/locking, YAML vault round-trips, CodeGraph indexing/querying, MCP JSON-RPC protocol safety, lifecycle hooks, plugin installation (`AGYMEM_INSTALL_DIR`), and `v25-memory-integrity` regressions. See [`AUDIT_PLAN_v2.4.0.md`](AUDIT_PLAN_v2.4.0.md) for the full 31-finding security and reliability audit implemented in v2.4.0.

## License

[MIT](LICENSE)
