#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
import { indexWorkspaceCodeGraph, queryCodeGraph } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { embedText, isExternalEmbedConfigured, upsertEmbedding } from '../core/embeddings.js';
import {
  buildBootBriefing,
  consolidateMemory,
  forgetMemory,
  getMemoriesByIds,
  learnObservation,
  recallHybrid,
  RecallResultItem,
  reflectMemory,
  remember,
  saveCheckpoint,
} from '../core/memory.js';
import {
  estimateTokens,
  resolveGlobalStoragePaths,
  resolveStoragePaths,
  resolveWorkspace,
} from '../core/paths.js';
import {
  ensureVaultStructure,
  MemoryStatus,
  MemoryType,
  rebuildHomeMoc,
  syncVaultToDb,
  TYPE_TO_FOLDER,
} from '../core/vault.js';

function validateMemoryType(raw: unknown, fallback: MemoryType): MemoryType {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string' || !Object.hasOwn(TYPE_TO_FOLDER, raw)) {
    throw new Error(`Invalid memory type: ${String(raw)}`);
  }
  return raw as MemoryType;
}

function validateOptionalMemoryType(raw: unknown): MemoryType | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  return validateMemoryType(raw, 'decision');
}

function validateOptionalMemoryStatus(raw: unknown): MemoryStatus | undefined {
  if (raw === 'active' || raw === 'superseded' || raw === 'resolved' || raw === 'archived') {
    return raw;
  }
  return undefined;
}

function validateOptionalBudget(raw: unknown): 'low' | 'mid' | 'high' | undefined {
  if (raw === 'low' || raw === 'mid' || raw === 'high') {
    return raw;
  }
  return undefined;
}

function validateOptionalTagsMatch(raw: unknown): 'any' | 'all' | 'any_strict' | 'all_strict' | undefined {
  if (raw === 'any' || raw === 'all' || raw === 'any_strict' || raw === 'all_strict') {
    return raw;
  }
  return undefined;
}

function filterStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  return val.filter((x): x is string => typeof x === 'string');
}

function requireNonEmptyText(val: unknown, field: string): string {
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`${field} is required and must be a non-empty string`);
  }
  return val;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const TOOLS = [
  {
    name: 'agymem_boot',
    description:
      'Load a compact token-budgeted startup briefing (Project Overview, Project Map, pinned invariants, global rules, latest checkpoint, open tasks, relevant context, and CodeGraph summary).',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: 'Workspace root path (optional)' },
        goal: { type: 'string', description: 'Current task or goal for contextual recall' },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Active file paths for CodeGraph-boosted recall',
        },
        maxTokens: { type: 'number', description: 'Token budget (default 750)' },
      },
    },
  },
  {
    name: 'agymem_remember',
    description:
      'Persist a durable memory note into the Obsidian Markdown Vault and SQLite FTS5 + Graph index. Supports workspace or global scope and duplicate detection.',
    inputSchema: {
      type: 'object',
      required: ['title', 'type', 'body'],
      properties: {
        workspace: { type: 'string', description: 'Workspace root path (optional)' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global'],
          description: 'Store in workspace vault (default) or cross-workspace global vault',
        },
        dedupe: {
          type: 'string',
          enum: ['warn', 'update'],
          description: 'warn (default) returns possibleDuplicates; update overwrites top similar active note',
        },
        id: { type: 'string', description: 'Existing memory ID to update (optional)' },
        title: { type: 'string', description: 'Short descriptive title' },
        type: {
          type: 'string',
          enum: ['pin', 'session', 'decision', 'bug', 'architecture', 'task', 'lesson'],
          description: 'Memory category (maps to Obsidian vault folder)',
        },
        body: { type: 'string', description: 'Concise markdown content' },
        importance: { type: 'number', description: 'Priority 1-5 (default 3, pin=5)' },
        tags: { type: 'array', items: { type: 'string' } },
        files: { type: 'array', items: { type: 'string' }, description: 'Related repo-relative file paths' },
        symbols: { type: 'array', items: { type: 'string' }, description: 'Related symbol names' },
        links: { type: 'array', items: { type: 'string' }, description: 'Obsidian [[wikilink]] targets' },
        supersedes: { type: 'string', description: 'ID of outdated memory this replaces' },
        session_id: { type: 'string' },
      },
    },
  },
  {
    name: 'agymem_recall',
    description:
      'Hybrid memory retrieval combining FTS5 BM25 search, accent-stripped trigram/embedding similarity, CodeGraph 1-hop proximity, importance, recency decay, and reinforcement.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global', 'all'],
          description: 'Search workspace vault (default), global vault, or both merged',
        },
        query: { type: 'string', description: 'Search query (optional)' },
        type: {
          type: 'string',
          enum: ['pin', 'session', 'decision', 'bug', 'architecture', 'task', 'lesson'],
        },
        tags: { type: 'array', items: { type: 'string' } },
        tagsMatch: {
          type: 'string',
          enum: ['any', 'all', 'any_strict', 'all_strict'],
          description: 'How to match tags: any_strict (default), all_strict, any (incl. untagged), all (incl. untagged)',
        },
        file: { type: 'string', description: 'Boost memories linked to this file and its CodeGraph neighbors' },
        symbol: { type: 'string', description: 'Boost memories linked to this symbol' },
        status: { type: 'string', enum: ['active', 'superseded', 'resolved', 'archived'] },
        since: {
          type: 'string',
          description: 'Filter updated_at >= time (relative like "24h", "7d", "2w", "1mo", or ISO date/datetime)',
        },
        until: {
          type: 'string',
          description: 'Filter updated_at <= time (relative like "1d", or ISO date/datetime; date-only is end-of-day inclusive)',
        },
        budget: {
          type: 'string',
          enum: ['low', 'mid', 'high'],
          description: 'Preset retrieval budget: low (compact, 5, 400 tok), mid (compact, 10, 800 tok), high (full, 15, 1800 tok)',
        },
        mode: {
          type: 'string',
          enum: ['compact', 'full'],
          description: 'compact (default) returns 1-line summaries to save tokens; full returns full bodies',
        },
        branch: { type: 'string', description: 'Optional git branch override' },
        limit: { type: 'number', description: 'Max items (default 10)' },
        maxTokens: { type: 'number', description: 'Token budget (default 800)' },
      },
    },
  },
  {
    name: 'agymem_reflect',
    description:
      'Synthesize a structured brief for a topic or file (Hindsight-style): pinned invariants, active decisions, superseded history, bug/lesson experiences, recent cmd_error failures, potential conflicts, and CodeGraph blast radius.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global', 'all'],
          description: 'Reflect over workspace vault (default), global vault, or both merged',
        },
        topic: { type: 'string', description: 'Topic, keyword, or module name to synthesize' },
        file: { type: 'string', description: 'Repo-relative file path for graph + conflict analysis' },
        symbol: { type: 'string', description: 'Optional symbol name filter' },
        since: { type: 'string', description: 'Optional time window start (e.g. "7d", "30d", "2026-12-01")' },
        until: { type: 'string', description: 'Optional time window end' },
        maxTokens: { type: 'number', description: 'Token budget (default 900)' },
      },
    },
  },
  {
    name: 'agymem_learn',
    description:
      'Gradually learn from experience (Hindsight-style): record an observation or living mental model with evidence. Repeated confirmations boost evidence_count & confidence (auto-promoting importance at ×3 / ×5); contradictions lower confidence and archive stale beliefs when <= 0.25.',
    inputSchema: {
      type: 'object',
      required: ['observation', 'evidence'],
      properties: {
        workspace: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global'],
          description: 'Store learned observation in workspace (default) or global vault',
        },
        id: { type: 'string', description: 'Existing observation ID to reinforce or contradict (optional)' },
        observation: { type: 'string', description: 'Concise belief, pattern, or convention being learned' },
        evidence: { type: 'string', description: 'Concrete observation, fix outcome, or user correction supporting/contradicting it' },
        outcome: {
          type: 'string',
          enum: ['confirmed', 'contradicted'],
          description: 'confirmed (default) reinforces confidence; contradicted weakens and archives if <= 0.25',
        },
        mentalModel: {
          type: 'boolean',
          description: 'When true, stores as a living architecture mental model tagged "mental-model"',
        },
        files: { type: 'array', items: { type: 'string' } },
        symbols: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        session_id: { type: 'string' },
      },
    },
  },
  {
    name: 'agymem_get',
    description:
      'Fetch full memory bodies for specific memory IDs (second step of Progressive Recall after compact agymem_recall).',
    inputSchema: {
      type: 'object',
      required: ['ids'],
      properties: {
        workspace: { type: 'string' },
        scope: { type: 'string', enum: ['workspace', 'global'] },
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of memory IDs to expand',
        },
      },
    },
  },
  {
    name: 'agymem_checkpoint',
    description:
      'Save a compaction-proof session checkpoint (goal, current state, completed, next steps, blockers, active files) into SQLite and append to Obsidian 01-Sessions/ daily log.',
    inputSchema: {
      type: 'object',
      required: ['goal', 'current_state'],
      properties: {
        workspace: { type: 'string' },
        session_id: { type: 'string' },
        goal: { type: 'string' },
        current_state: { type: 'string' },
        completed: { type: 'array', items: { type: 'string' } },
        next_steps: { type: 'array', items: { type: 'string' } },
        blockers: { type: 'array', items: { type: 'string' } },
        active_files: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'agymem_forget',
    description:
      'Archive, resolve, or supersede an outdated memory in SQLite and Obsidian frontmatter.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: {
        workspace: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global'],
          description: 'Target workspace vault (default) or global vault',
        },
        id: { type: 'string' },
        status: { type: 'string', enum: ['archived', 'resolved', 'superseded'] },
        deleteFile: { type: 'boolean', description: 'Delete the .md file completely (default false)' },
      },
    },
  },
  {
    name: 'agymem_consolidate',
    description:
      'Consolidate recent checkpoints into a weekly summary note (01-Sessions/YYYY-Www-summary.md) and archive old session logs.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        days: { type: 'number', description: 'Number of days of checkpoints to summarize (default 7)' },
        archiveOlderThanDays: { type: 'number', description: 'Archive session notes older than N days (default 14)' },
      },
    },
  },
  {
    name: 'agymem_codegraph_index',
    description:
      'Incrementally index the workspace codebase (symbols, imports, tsconfig path aliases, callers) into SQLite and export top hotspot notes into Obsidian 06-CodeGraph/.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        exportVaultNotes: { type: 'boolean', description: 'Export 06-CodeGraph/*.md notes (default true)' },
        maxVaultNotes: { type: 'number', description: 'Max CodeGraph notes to export (default 60)' },
      },
    },
  },
  {
    name: 'agymem_codegraph_query',
    description:
      'Query CodeGraph for a file path or symbol name: returns symbol skeleton, dependencies, blast radius (importers & callers), AND fused memories/decisions/bugs linked to that code.',
    inputSchema: {
      type: 'object',
      required: ['target'],
      properties: {
        workspace: { type: 'string' },
        target: { type: 'string', description: 'File path (full or partial) or symbol name' },
        depth: { type: 'number', description: 'Blast radius hop depth 1-3 (default 1)' },
      },
    },
  },
  {
    name: 'agymem_vault_sync',
    description:
      'Two-way sync between manual edits in the Obsidian Markdown Vault and the SQLite FTS5 + Graph index, then rebuild _Home.md dashboard.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global'],
          description: 'Sync workspace vault (default) or global vault',
        },
      },
    },
  },
  {
    name: 'agymem_status',
    description:
      'Return health and statistics for the Agy-mem Obsidian Vault, SQLite index, CodeGraph, checkpoints, and pending session events.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['workspace', 'global'],
          description: 'Inspect workspace vault (default) or global vault',
        },
      },
    },
  },
];

function sendResponse(id: string | number | null | undefined, result: unknown): void {
  if (id === undefined) return;
  const payload = JSON.stringify({ jsonrpc: '2.0', id, result });
  process.stdout.write(payload + '\n');
}

function sendError(
  id: string | number | null | undefined,
  code: number,
  message: string,
): void {
  if (id === undefined) return;
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    id,
    error: { code, message },
  });
  process.stdout.write(payload + '\n');
}

async function handleGlobalOnlyCall(name: string, args: Record<string, unknown>): Promise<string | null> {
  const scope = typeof args.scope === 'string' ? args.scope : 'workspace';
  if (scope !== 'global') return null;
  if (
    name !== 'agymem_remember' &&
    name !== 'agymem_learn' &&
    name !== 'agymem_recall' &&
    name !== 'agymem_reflect' &&
    name !== 'agymem_get' &&
    name !== 'agymem_forget' &&
    name !== 'agymem_vault_sync' &&
    name !== 'agymem_status'
  ) {
    return null;
  }

  const globalPaths = resolveGlobalStoragePaths();
  if (!globalPaths) {
    throw new Error('Global memory is disabled via AGYMEM_DISABLE_GLOBAL=1');
  }

  const isReadOnlyGlobal =
    name === 'agymem_recall' ||
    name === 'agymem_reflect' ||
    name === 'agymem_get' ||
    name === 'agymem_status';
  if (isReadOnlyGlobal && !fs.existsSync(globalPaths.dbPath)) {
    if (name === 'agymem_recall') {
      return JSON.stringify({ scope: 'global', initialized: false, items: [], totalTokens: 0 }, null, 2);
    }
    if (name === 'agymem_reflect') {
      return JSON.stringify(
        {
          scope: 'global',
          initialized: false,
          topic: typeof args.topic === 'string' ? args.topic.trim() : '',
          invariants: [],
          decisions: [],
          supersededHistory: [],
          experiences: [],
          recentFailures: [],
          potentialConflicts: [],
          blastRadius: null,
          totalTokens: 0,
        },
        null,
        2,
      );
    }
    if (name === 'agymem_get') {
      return JSON.stringify({ scope: 'global', initialized: false, items: [] }, null, 2);
    }
    return JSON.stringify(
      {
        scope: 'global',
        initialized: false,
        vaultDir: globalPaths.vaultDir,
        dbPath: globalPaths.dbPath,
        memories: { active: 0, total: 0 },
      },
      null,
      2,
    );
  }

  ensureVaultStructure(globalPaths.vaultDir);
  const gDb = openDb(globalPaths.dbPath);

  try {
    switch (name) {
      case 'agymem_remember': {
        const title = requireNonEmptyText(args.title, 'title');
        const body = requireNonEmptyText(args.body, 'body');
        const type = validateMemoryType(args.type, 'pin');
        const rec = remember(globalPaths.vaultDir, gDb, globalPaths.vaultDir, {
          id: typeof args.id === 'string' ? args.id : undefined,
          title,
          type,
          body,
          importance: typeof args.importance === 'number' ? args.importance : undefined,
          tags: filterStringArray(args.tags),
          files: filterStringArray(args.files),
          symbols: filterStringArray(args.symbols),
          links: filterStringArray(args.links),
          supersedes: typeof args.supersedes === 'string' ? args.supersedes : undefined,
          session_id: typeof args.session_id === 'string' ? args.session_id : undefined,
          dedupe: args.dedupe === 'update' ? 'update' : 'warn',
        });
        if (isExternalEmbedConfigured()) {
          const emb = await embedText(`${rec.title}\n${rec.body}`);
          if (emb) {
            upsertEmbedding(gDb, rec.id, emb.model, emb.vector, rec.content_hash);
          }
        }
        return JSON.stringify(
          {
            saved: true,
            scope: 'global',
            id: rec.id,
            type: rec.type,
            importance: rec.importance,
            md_path: rec.md_path,
            vault_dir: globalPaths.vaultDir,
            ...(rec.possibleDuplicates ? { possibleDuplicates: rec.possibleDuplicates } : {}),
          },
          null,
          2,
        );
      }
      case 'agymem_recall': {
        const budget = validateOptionalBudget(args.budget);
        const mode = args.mode === 'full' ? 'full' : args.mode === 'compact' ? 'compact' : budget ? undefined : 'compact';
        const result = await recallHybrid(globalPaths.vaultDir, gDb, {
          query: typeof args.query === 'string' ? args.query : undefined,
          type: validateOptionalMemoryType(args.type),
          tags: filterStringArray(args.tags),
          tagsMatch: validateOptionalTagsMatch(args.tagsMatch),
          file: typeof args.file === 'string' ? args.file : undefined,
          symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
          status: validateOptionalMemoryStatus(args.status),
          since: typeof args.since === 'string' ? args.since : undefined,
          until: typeof args.until === 'string' ? args.until : undefined,
          budget,
          mode,
          branch: typeof args.branch === 'string' ? args.branch : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
          maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
        });
        return JSON.stringify(
          {
            scope: 'global',
            items: result.items.map((item) => ({ ...item, scope: 'global' })),
            totalTokens: result.totalTokens,
          },
          null,
          2,
        );
      }
      case 'agymem_reflect': {
        const res = reflectMemory(globalPaths.vaultDir, gDb, {
          topic: typeof args.topic === 'string' ? args.topic : undefined,
          file: typeof args.file === 'string' ? args.file : undefined,
          symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
          since: typeof args.since === 'string' ? args.since : undefined,
          until: typeof args.until === 'string' ? args.until : undefined,
          maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
        });
        return JSON.stringify({ scope: 'global', ...res }, null, 2);
      }
      case 'agymem_learn': {
        const observation = requireNonEmptyText(args.observation, 'observation');
        const evidence = requireNonEmptyText(args.evidence, 'evidence');
        const res = learnObservation(globalPaths.vaultDir, gDb, globalPaths.vaultDir, {
          id: typeof args.id === 'string' ? args.id : undefined,
          observation,
          evidence,
          outcome: args.outcome === 'contradicted' ? 'contradicted' : 'confirmed',
          mentalModel: Boolean(args.mentalModel),
          files: filterStringArray(args.files),
          symbols: filterStringArray(args.symbols),
          tags: filterStringArray(args.tags),
          session_id: typeof args.session_id === 'string' ? args.session_id : undefined,
        });
        if (isExternalEmbedConfigured() && res.action !== 'archived') {
          const emb = await embedText(`${res.title}\n${observation}`);
          if (emb) upsertEmbedding(gDb, res.id, emb.model, emb.vector, res.content_hash);
        }
        return JSON.stringify({ scope: 'global', ...res }, null, 2);
      }
      case 'agymem_get': {
        const ids = filterStringArray(args.ids) ?? [];
        return JSON.stringify({ scope: 'global', items: getMemoriesByIds(gDb, ids) }, null, 2);
      }
      case 'agymem_forget': {
        const res = forgetMemory(globalPaths.vaultDir, gDb, globalPaths.vaultDir, {
          id: String(args.id || ''),
          status:
            args.status === 'archived' || args.status === 'resolved' || args.status === 'superseded'
              ? args.status
              : undefined,
          deleteFile: Boolean(args.deleteFile),
        });
        return JSON.stringify({ scope: 'global', ...res }, null, 2);
      }
      case 'agymem_vault_sync': {
        const res = syncVaultToDb(globalPaths.vaultDir, gDb);
        rebuildHomeMoc(globalPaths.vaultDir, gDb);
        return JSON.stringify({ scope: 'global', ...res, vaultDir: globalPaths.vaultDir }, null, 2);
      }
      case 'agymem_status': {
        const memActive = (gDb.prepare("SELECT COUNT(*) AS c FROM memories WHERE status = 'active'").get() as { c: number }).c;
        const memTotal = (gDb.prepare('SELECT COUNT(*) AS c FROM memories').get() as { c: number }).c;
        return JSON.stringify(
          {
            scope: 'global',
            vaultDir: globalPaths.vaultDir,
            dbPath: globalPaths.dbPath,
            memories: { active: memActive, total: memTotal },
          },
          null,
          2,
        );
      }
      default:
        return null;
    }
  } finally {
    gDb.close();
  }
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<string> {
  const globalResult = await handleGlobalOnlyCall(name, args);
  if (globalResult !== null) {
    return globalResult;
  }

  const workspace = resolveWorkspace(typeof args.workspace === 'string' ? args.workspace : undefined);
  const { vaultDir, dbPath } = resolveStoragePaths(workspace);

  const isReadOnly =
    name === 'agymem_recall' ||
    name === 'agymem_reflect' ||
    name === 'agymem_get' ||
    name === 'agymem_codegraph_query' ||
    name === 'agymem_status';

  if (isReadOnly && !fs.existsSync(dbPath)) {
    if (name === 'agymem_reflect') {
      if (args.scope === 'all') {
        const gp = resolveGlobalStoragePaths();
        if (gp && fs.existsSync(gp.dbPath)) {
          const gDb = openDb(gp.dbPath);
          try {
            const gRes = reflectMemory(gp.vaultDir, gDb, {
              topic: typeof args.topic === 'string' ? args.topic : undefined,
              file: typeof args.file === 'string' ? args.file : undefined,
              symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
              since: typeof args.since === 'string' ? args.since : undefined,
              until: typeof args.until === 'string' ? args.until : undefined,
              maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
            });
            return JSON.stringify({ scope: 'all', ...gRes }, null, 2);
          } finally {
            gDb.close();
          }
        }
        return JSON.stringify(
          {
            scope: 'all',
            initialized: false,
            topic: typeof args.topic === 'string' ? args.topic.trim() : '',
            invariants: [],
            decisions: [],
            supersededHistory: [],
            experiences: [],
            recentFailures: [],
            potentialConflicts: [],
            blastRadius: null,
            totalTokens: 0,
          },
          null,
          2,
        );
      }
      return JSON.stringify(
        {
          initialized: false,
          workspace,
          topic: typeof args.topic === 'string' ? args.topic.trim() : '',
          invariants: [],
          decisions: [],
          supersededHistory: [],
          experiences: [],
          recentFailures: [],
          potentialConflicts: [],
          blastRadius: null,
          totalTokens: 0,
        },
        null,
        2,
      );
    }
    if (name === 'agymem_recall') {
      if (args.scope === 'all') {
        const gp = resolveGlobalStoragePaths();
        if (gp && fs.existsSync(gp.dbPath)) {
          const gDb = openDb(gp.dbPath);
          try {
            const budget = validateOptionalBudget(args.budget);
            const mode = args.mode === 'full' ? 'full' : args.mode === 'compact' ? 'compact' : budget ? undefined : 'compact';
            const gRes = await recallHybrid(gp.vaultDir, gDb, {
              query: typeof args.query === 'string' ? args.query : undefined,
              type: validateOptionalMemoryType(args.type),
              tags: filterStringArray(args.tags),
              file: typeof args.file === 'string' ? args.file : undefined,
              symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
              status: validateOptionalMemoryStatus(args.status),
              since: typeof args.since === 'string' ? args.since : undefined,
              until: typeof args.until === 'string' ? args.until : undefined,
              budget,
              mode,
              branch: typeof args.branch === 'string' ? args.branch : undefined,
              limit: typeof args.limit === 'number' ? args.limit : undefined,
              maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
            });
            return JSON.stringify(
              {
                scope: 'all',
                items: gRes.items.map((i) => ({ ...i, scope: 'global' as const })),
                totalTokens: gRes.totalTokens,
              },
              null,
              2,
            );
          } finally {
            gDb.close();
          }
        }
        return JSON.stringify({ scope: 'all', initialized: false, items: [], totalTokens: 0 }, null, 2);
      }
      return JSON.stringify({ initialized: false, workspace, items: [], totalTokens: 0 }, null, 2);
    }
    if (name === 'agymem_get') {
      return JSON.stringify({ initialized: false, workspace, items: [] }, null, 2);
    }
    if (name === 'agymem_codegraph_query') {
      return JSON.stringify(
        {
          initialized: false,
          workspace,
          target: String(args.target || ''),
          matchedFiles: [],
          matchedSymbols: [],
          fusedMemories: [],
        },
        null,
        2,
      );
    }
    return JSON.stringify(
      {
        initialized: false,
        workspace,
        vaultDir,
        dbPath,
        memories: { active: 0, total: 0 },
        codegraph: { files: 0, symbols: 0, edges: 0 },
        checkpoints: 0,
        unflushedEvents: 0,
      },
      null,
      2,
    );
  }

  if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
    throw new Error(`Workspace directory does not exist: ${workspace}`);
  }

  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);

  try {
    switch (name) {
      case 'agymem_boot': {
        syncVaultToDb(vaultDir, db);
        return buildBootBriefing(workspace, db, vaultDir, {
          goal: typeof args.goal === 'string' ? args.goal : undefined,
          files: filterStringArray(args.files),
          maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
        });
      }
      case 'agymem_remember': {
        const title = requireNonEmptyText(args.title, 'title');
        const body = requireNonEmptyText(args.body, 'body');
        const type = validateMemoryType(args.type, 'decision');
        const rec = remember(workspace, db, vaultDir, {
          id: typeof args.id === 'string' ? args.id : undefined,
          title,
          type,
          body,
          importance: typeof args.importance === 'number' ? args.importance : undefined,
          tags: filterStringArray(args.tags),
          files: filterStringArray(args.files),
          symbols: filterStringArray(args.symbols),
          links: filterStringArray(args.links),
          supersedes: typeof args.supersedes === 'string' ? args.supersedes : undefined,
          session_id: typeof args.session_id === 'string' ? args.session_id : undefined,
          dedupe: args.dedupe === 'update' ? 'update' : 'warn',
        });
        if (isExternalEmbedConfigured()) {
          const emb = await embedText(`${rec.title}\n${rec.body}`);
          if (emb) {
            upsertEmbedding(db, rec.id, emb.model, emb.vector, rec.content_hash);
          }
        }
        return JSON.stringify(
          {
            saved: true,
            scope: 'workspace',
            id: rec.id,
            type: rec.type,
            importance: rec.importance,
            md_path: rec.md_path,
            vault_dir: vaultDir,
            ...(rec.possibleDuplicates ? { possibleDuplicates: rec.possibleDuplicates } : {}),
          },
          null,
          2,
        );
      }
      case 'agymem_recall': {
        const budget = validateOptionalBudget(args.budget);
        const mode: 'compact' | 'full' | undefined =
          args.mode === 'full' ? 'full' : args.mode === 'compact' ? 'compact' : budget ? undefined : 'compact';
        const recallOpts = {
          query: typeof args.query === 'string' ? args.query : undefined,
          type: validateOptionalMemoryType(args.type),
          tags: filterStringArray(args.tags),
          tagsMatch: validateOptionalTagsMatch(args.tagsMatch),
          file: typeof args.file === 'string' ? args.file : undefined,
          symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
          status: validateOptionalMemoryStatus(args.status),
          since: typeof args.since === 'string' ? args.since : undefined,
          until: typeof args.until === 'string' ? args.until : undefined,
          budget,
          mode,
          branch: typeof args.branch === 'string' ? args.branch : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
          maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
        };
        const wsResult = await recallHybrid(workspace, db, recallOpts);
        if (args.scope === 'all') {
          const gp = resolveGlobalStoragePaths();
          const merged: Array<RecallResultItem & { scope: 'workspace' | 'global' }> = wsResult.items.map((i) => ({
            ...i,
            scope: 'workspace',
          }));
          if (gp && fs.existsSync(gp.dbPath)) {
            const gDb = openDb(gp.dbPath);
            try {
              const gResult = await recallHybrid(gp.vaultDir, gDb, recallOpts);
              for (const gi of gResult.items) {
                merged.push({ ...gi, scope: 'global' });
              }
            } finally {
              gDb.close();
            }
          }
          merged.sort((a, b) => b.score - a.score);
          const limit = Math.max(1, Math.min(50, recallOpts.limit ?? (budget === 'low' ? 5 : budget === 'high' ? 15 : 10)));
          const maxTokens = Math.max(100, recallOpts.maxTokens ?? (budget === 'low' ? 400 : budget === 'high' ? 1800 : 800));
          const finalItems: Array<RecallResultItem & { scope: 'workspace' | 'global' }> = [];
          let totalTokens = 0;
          for (const item of merged) {
            if (finalItems.length >= limit) break;
            const approx = estimateTokens(`${item.title}\n${item.body}\n${item.files.join(' ')}`);
            if (finalItems.length > 0 && totalTokens + approx > maxTokens) continue;
            totalTokens += approx;
            finalItems.push(item);
          }
          return JSON.stringify({ scope: 'all', items: finalItems, totalTokens }, null, 2);
        }
        return JSON.stringify(wsResult, null, 2);
      }
      case 'agymem_reflect': {
        const reflectOpts = {
          topic: typeof args.topic === 'string' ? args.topic : undefined,
          file: typeof args.file === 'string' ? args.file : undefined,
          symbol: typeof args.symbol === 'string' ? args.symbol : undefined,
          since: typeof args.since === 'string' ? args.since : undefined,
          until: typeof args.until === 'string' ? args.until : undefined,
          maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : undefined,
        };
        const wsRes = reflectMemory(workspace, db, reflectOpts);
        if (args.scope === 'all') {
          const gp = resolveGlobalStoragePaths();
          if (gp && fs.existsSync(gp.dbPath)) {
            const gDb = openDb(gp.dbPath);
            try {
              const gRes = reflectMemory(gp.vaultDir, gDb, reflectOpts);
              const merged = {
                scope: 'all',
                ...wsRes,
                invariants: [...wsRes.invariants, ...gRes.invariants].slice(0, 12),
                decisions: [...wsRes.decisions, ...gRes.decisions].slice(0, 10),
                experiences: [...wsRes.experiences, ...gRes.experiences].slice(0, 10),
                supersededHistory: [...wsRes.supersededHistory, ...gRes.supersededHistory].slice(0, 6),
                totalTokens: wsRes.totalTokens + gRes.totalTokens,
              };
              return JSON.stringify(merged, null, 2);
            } finally {
              gDb.close();
            }
          }
          return JSON.stringify({ scope: 'all', ...wsRes }, null, 2);
        }
        return JSON.stringify(wsRes, null, 2);
      }
      case 'agymem_learn': {
        const observation = requireNonEmptyText(args.observation, 'observation');
        const evidence = requireNonEmptyText(args.evidence, 'evidence');
        const res = learnObservation(workspace, db, vaultDir, {
          id: typeof args.id === 'string' ? args.id : undefined,
          observation,
          evidence,
          outcome: args.outcome === 'contradicted' ? 'contradicted' : 'confirmed',
          mentalModel: Boolean(args.mentalModel),
          files: filterStringArray(args.files),
          symbols: filterStringArray(args.symbols),
          tags: filterStringArray(args.tags),
          session_id: typeof args.session_id === 'string' ? args.session_id : undefined,
        });
        if (isExternalEmbedConfigured() && res.action !== 'archived') {
          const emb = await embedText(`${res.title}\n${observation}`);
          if (emb) upsertEmbedding(db, res.id, emb.model, emb.vector, res.content_hash);
        }
        return JSON.stringify({ scope: 'workspace', ...res }, null, 2);
      }
      case 'agymem_get': {
        const ids = filterStringArray(args.ids) ?? [];
        return JSON.stringify({ items: getMemoriesByIds(db, ids) }, null, 2);
      }
      case 'agymem_checkpoint': {
        const goal = requireNonEmptyText(args.goal, 'goal');
        const current_state = requireNonEmptyText(args.current_state, 'current_state');
        const res = saveCheckpoint(workspace, db, vaultDir, {
          session_id: typeof args.session_id === 'string' ? args.session_id : undefined,
          goal,
          current_state,
          completed: filterStringArray(args.completed),
          next_steps: filterStringArray(args.next_steps),
          blockers: filterStringArray(args.blockers),
          active_files: filterStringArray(args.active_files),
        });
        return JSON.stringify(res, null, 2);
      }
      case 'agymem_forget': {
        const res = forgetMemory(workspace, db, vaultDir, {
          id: String(args.id || ''),
          status:
            args.status === 'archived' || args.status === 'resolved' || args.status === 'superseded'
              ? args.status
              : undefined,
          deleteFile: Boolean(args.deleteFile),
        });
        return JSON.stringify(res, null, 2);
      }
      case 'agymem_consolidate': {
        const res = consolidateMemory(workspace, db, vaultDir, {
          days: typeof args.days === 'number' ? args.days : undefined,
          archiveOlderThanDays:
            typeof args.archiveOlderThanDays === 'number' ? args.archiveOlderThanDays : undefined,
        });
        return JSON.stringify(res, null, 2);
      }
      case 'agymem_codegraph_index': {
        const maxVaultNotes =
          typeof args.maxVaultNotes === 'number' && Number.isFinite(args.maxVaultNotes)
            ? Math.max(0, Math.round(args.maxVaultNotes))
            : undefined;
        const res = indexWorkspaceCodeGraph(workspace, db, {
          exportVaultNotes: args.exportVaultNotes !== false,
          vaultDir,
          maxVaultNotes,
        });
        rebuildHomeMoc(vaultDir, db);
        return JSON.stringify(res, null, 2);
      }
      case 'agymem_codegraph_query': {
        const depth = typeof args.depth === 'number' ? args.depth : 1;
        const res = queryCodeGraph(workspace, db, String(args.target || ''), { depth });
        return JSON.stringify(res, null, 2);
      }
      case 'agymem_vault_sync': {
        const res = syncVaultToDb(vaultDir, db);
        rebuildHomeMoc(vaultDir, db);
        return JSON.stringify({ ...res, vaultDir }, null, 2);
      }
      case 'agymem_status': {
        const memActive = (db.prepare("SELECT COUNT(*) AS c FROM memories WHERE status = 'active'").get() as { c: number }).c;
        const memTotal = (db.prepare('SELECT COUNT(*) AS c FROM memories').get() as { c: number }).c;
        const codeFiles = (db.prepare('SELECT COUNT(*) AS c FROM code_files').get() as { c: number }).c;
        const codeSymbols = (db.prepare('SELECT COUNT(*) AS c FROM code_symbols').get() as { c: number }).c;
        const codeEdges = (db.prepare('SELECT COUNT(*) AS c FROM code_edges').get() as { c: number }).c;
        const checkpoints = (db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c;
        const unflushedEvents = (db.prepare('SELECT COUNT(*) AS c FROM events WHERE flushed = 0').get() as { c: number }).c;
        return JSON.stringify(
          {
            workspace,
            vaultDir,
            dbPath,
            memories: { active: memActive, total: memTotal },
            codegraph: { files: codeFiles, symbols: codeSymbols, edges: codeEdges },
            checkpoints,
            unflushedEvents,
          },
          null,
          2,
        );
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } finally {
    db.close();
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

async function processLine(line: string): Promise<void> {
  const trimmed = line.trim();
  if (!trimmed) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    process.stderr.write(`[agy-mem] Invalid JSON-RPC line: ${String(err)}\n`);
    sendError(null, -32700, 'Parse error');
    return;
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    sendError(null, -32600, 'Invalid Request');
    return;
  }

  const req = parsed as JsonRpcRequest;
  if (typeof req.method !== 'string' || !req.method) {
    sendError(req.id ?? null, -32600, 'Invalid Request');
    return;
  }

  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return;
  }

  if (req.method === 'initialize') {
    const clientVersion =
      typeof req.params?.protocolVersion === 'string'
        ? req.params.protocolVersion
        : '2024-11-05';
    sendResponse(req.id, {
      protocolVersion: clientVersion,
      capabilities: {
        tools: {},
      },
      serverInfo: {
        name: 'agy-mem',
        version: '2.4.0',
      },
    });
    return;
  }

  if (req.method === 'ping') {
    sendResponse(req.id, {});
    return;
  }

  if (req.method === 'tools/list') {
    sendResponse(req.id, { tools: TOOLS });
    return;
  }

  if (req.method === 'tools/call') {
    const params = req.params && typeof req.params === 'object' ? req.params : {};
    const toolName = typeof params.name === 'string' ? params.name : '';
    const args =
      params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const text = await handleToolCall(toolName, args);
      sendResponse(req.id, {
        content: [{ type: 'text', text }],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendResponse(req.id, {
        isError: true,
        content: [{ type: 'text', text: `Agy-mem error: ${msg}` }],
      });
    }
    return;
  }

  sendError(req.id, -32601, `Method not found: ${req.method}`);
}

let lineQueue: Promise<void> = Promise.resolve();
rl.on('line', (line) => {
  lineQueue = lineQueue
    .then(() => processLine(line))
    .catch((err) => {
      process.stderr.write(`[agy-mem] Unhandled request error: ${String(err)}\n`);
    });
});
