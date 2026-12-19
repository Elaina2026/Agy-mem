#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { indexWorkspaceCodeGraph, queryCodeGraph } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { embedText, isExternalEmbedConfigured, reindexEmbeddings, upsertEmbedding } from '../core/embeddings.js';
import {
  buildBootBriefing,
  consolidateMemory,
  learnObservation,
  recallHybrid,
  reflectMemory,
  remember,
} from '../core/memory.js';
import {
  resolveCliWorkspace,
  resolveGlobalStoragePaths,
  resolveStoragePaths,
} from '../core/paths.js';
import {
  ensureVaultStructure,
  MemoryType,
  rebuildHomeMoc,
  syncVaultToDb,
  TYPE_TO_FOLDER,
} from '../core/vault.js';

function printHelp(): void {
  console.log(`Agy-mem CLI v2.4.0
Usage:
  agy-mem boot [workspace] [--goal "..."] [--file <path>] [--max-tokens N]
  agy-mem remember [workspace] --title "..." --type <type> --body "..." [--id <id>] [--importance N] [--tags a,b] [--files x,y] [--symbols s1,s2] [--links a,b] [--supersedes <id>] [--scope workspace|global] [--dedupe warn|update]
  agy-mem search <query> [workspace] [--global|--all] [--mode compact|full] [--budget low|mid|high] [--tags a,b] [--tags-match any|all|any_strict|all_strict] [--since 7d] [--until 2026-12-31] [--limit N]
  agy-mem reflect [topic] [workspace] [--file <path>] [--symbol <name>] [--since 30d] [--until ...] [--global|--all] [--max-tokens N]
  agy-mem learn [workspace] --observation "..." --evidence "..." [--id <id>] [--outcome confirmed|contradicted] [--mental-model] [--files x,y] [--symbols s1,s2] [--tags a,b] [--global]
  agy-mem query <target> [workspace] [--depth N]
  agy-mem index [workspace] [--no-vault]
  agy-mem sync [workspace] [--global]
  agy-mem reindex-embeddings [workspace] [--force]
  agy-mem status [workspace] [--global]
  agy-mem doctor [workspace]
  agy-mem consolidate [workspace] [--days N]
  agy-mem open-obsidian [workspace] [--launch]`);
}

function parseFlags(args: string[]): { flags: Map<string, string | boolean>; positionals: string[] } {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx > 2) {
        flags.set(arg.slice(2, eqIdx), arg.slice(eqIdx + 1));
      } else {
        const key = arg.slice(2);
        const next = args[i + 1];
        const isBoolFlag =
          key === 'global' ||
          key === 'all' ||
          key === 'launch' ||
          key === 'no-vault' ||
          key === 'force' ||
          key === 'mental-model';
        if (!isBoolFlag && next !== undefined && !next.startsWith('--')) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, true);
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function cmdStatus(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  if (flags.get('global')) {
    const gp = resolveGlobalStoragePaths();
    if (!gp) {
      console.log(JSON.stringify({ initialized: false, scope: 'global', disabled: true }, null, 2));
      return;
    }
    if (!fs.existsSync(gp.dbPath)) {
      console.log(JSON.stringify({ initialized: false, scope: 'global', vaultDir: gp.vaultDir, dbPath: gp.dbPath }, null, 2));
      return;
    }
    const gDb = openDb(gp.dbPath);
    try {
      const memActive = (gDb.prepare("SELECT COUNT(*) AS c FROM memories WHERE status = 'active'").get() as { c: number }).c;
      console.log(
        JSON.stringify(
          {
            initialized: true,
            scope: 'global',
            vaultDir: gp.vaultDir,
            dbSizeKB: Math.round(fs.statSync(gp.dbPath).size / 1024),
            memoriesActive: memActive,
          },
          null,
          2,
        ),
      );
    } finally {
      gDb.close();
    }
    return;
  }

  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  if (!fs.existsSync(dbPath)) {
    console.log(JSON.stringify({ initialized: false, workspace: ws, vaultDir, dbPath }, null, 2));
    return;
  }
  const db = openDb(dbPath);
  try {
    const memActive = (db.prepare("SELECT COUNT(*) AS c FROM memories WHERE status = 'active'").get() as { c: number }).c;
    const codeFiles = (db.prepare('SELECT COUNT(*) AS c FROM code_files').get() as { c: number }).c;
    const codeSymbols = (db.prepare('SELECT COUNT(*) AS c FROM code_symbols').get() as { c: number }).c;
    const checkpoints = (db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c;
    console.log(
      JSON.stringify(
        {
          initialized: true,
          workspace: ws,
          vaultDir,
          dbSizeKB: Math.round(fs.statSync(dbPath).size / 1024),
          memoriesActive: memActive,
          codeFiles,
          codeSymbols,
          checkpoints,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
  }
}

async function cmdSearch(args: string[]): Promise<void> {
  const { flags, positionals } = parseFlags(args);
  const query = positionals[0];
  if (!query) {
    console.error('Usage: agy-mem search <query> [workspace] [--global|--all] [--mode compact|full] [--budget low|mid|high] [--since 7d] [--until ...] [--limit N]');
    process.exit(1);
  }
  const rawBudget = flags.get('budget');
  const budget: 'low' | 'mid' | 'high' | undefined =
    rawBudget === 'low' || rawBudget === 'mid' || rawBudget === 'high' ? rawBudget : undefined;
  const rawMode = flags.get('mode');
  const mode: 'compact' | 'full' | undefined =
    rawMode === 'compact' ? 'compact' : rawMode === 'full' ? 'full' : budget ? undefined : 'full';
  const limit = typeof flags.get('limit') === 'string' ? Number(flags.get('limit')) || undefined : budget ? undefined : 10;
  const since = typeof flags.get('since') === 'string' ? (flags.get('since') as string) : undefined;
  const until = typeof flags.get('until') === 'string' ? (flags.get('until') as string) : undefined;
  const rawTags = flags.get('tags');
  const tags =
    typeof rawTags === 'string' && rawTags.trim()
      ? rawTags.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
  const rawTagsMatch = flags.get('tags-match');
  const tagsMatch: 'any' | 'all' | 'any_strict' | 'all_strict' | undefined =
    rawTagsMatch === 'any' || rawTagsMatch === 'all' || rawTagsMatch === 'any_strict' || rawTagsMatch === 'all_strict'
      ? rawTagsMatch
      : undefined;
  const recallOpts = { query, maxTokens: budget ? undefined : 1000, limit, mode, budget, since, until, tags, tagsMatch };

  if (flags.get('global')) {
    const gp = resolveGlobalStoragePaths();
    if (!gp || !fs.existsSync(gp.dbPath)) {
      console.log(JSON.stringify({ initialized: false, scope: 'global', items: [], totalTokens: 0 }, null, 2));
      return;
    }
    const gDb = openDb(gp.dbPath);
    try {
      const res = await recallHybrid(gp.vaultDir, gDb, recallOpts);
      console.log(JSON.stringify({ scope: 'global', ...res }, null, 2));
    } finally {
      gDb.close();
    }
    return;
  }

  const ws = resolveCliWorkspace(positionals[1]);
  const { dbPath } = resolveStoragePaths(ws);
  if (!fs.existsSync(dbPath)) {
    if (flags.get('all')) {
      const gp = resolveGlobalStoragePaths();
      if (gp && fs.existsSync(gp.dbPath)) {
        const gDb = openDb(gp.dbPath);
        try {
          const gRes = await recallHybrid(gp.vaultDir, gDb, recallOpts);
          console.log(
            JSON.stringify(
              {
                scope: 'all',
                items: gRes.items.map((i) => ({ ...i, scope: 'global' as const })),
                totalTokens: gRes.totalTokens,
              },
              null,
              2,
            ),
          );
          return;
        } finally {
          gDb.close();
        }
      }
      console.log(JSON.stringify({ scope: 'all', initialized: false, items: [], totalTokens: 0 }, null, 2));
      return;
    }
    console.log(JSON.stringify({ initialized: false, workspace: ws, items: [], totalTokens: 0 }, null, 2));
    return;
  }
  const db = openDb(dbPath);
  try {
    const res = await recallHybrid(ws, db, recallOpts);
    if (flags.get('all')) {
      const gp = resolveGlobalStoragePaths();
      const merged: Array<(typeof res.items)[number] & { scope: 'workspace' | 'global' }> = res.items.map((i) => ({
        ...i,
        scope: 'workspace',
      }));
      if (gp && fs.existsSync(gp.dbPath)) {
        const gDb = openDb(gp.dbPath);
        try {
          const gRes = await recallHybrid(gp.vaultDir, gDb, recallOpts);
          for (const gi of gRes.items) merged.push({ ...gi, scope: 'global' as const });
        } finally {
          gDb.close();
        }
      }
      merged.sort((a, b) => b.score - a.score);
      const finalLimit = limit ?? (budget === 'low' ? 5 : budget === 'high' ? 15 : 10);
      console.log(JSON.stringify({ scope: 'all', items: merged.slice(0, finalLimit), totalTokens: res.totalTokens }, null, 2));
      return;
    }
    console.log(JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}

function cmdReflect(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  const topic = positionals[0];
  const file = typeof flags.get('file') === 'string' ? (flags.get('file') as string) : undefined;
  const symbol = typeof flags.get('symbol') === 'string' ? (flags.get('symbol') as string) : undefined;
  const since = typeof flags.get('since') === 'string' ? (flags.get('since') as string) : undefined;
  const until = typeof flags.get('until') === 'string' ? (flags.get('until') as string) : undefined;
  const maxTokens = typeof flags.get('max-tokens') === 'string' ? Number(flags.get('max-tokens')) || 900 : 900;
  const opts = { topic, file, symbol, since, until, maxTokens };

  if (flags.get('global')) {
    const gp = resolveGlobalStoragePaths();
    if (!gp || !fs.existsSync(gp.dbPath)) {
      console.log(JSON.stringify({ initialized: false, scope: 'global', invariants: [], decisions: [], experiences: [] }, null, 2));
      return;
    }
    const gDb = openDb(gp.dbPath);
    try {
      console.log(JSON.stringify({ scope: 'global', ...reflectMemory(gp.vaultDir, gDb, opts) }, null, 2));
    } finally {
      gDb.close();
    }
    return;
  }

  const ws = resolveCliWorkspace(positionals[1]);
  const { dbPath } = resolveStoragePaths(ws);
  if (!fs.existsSync(dbPath)) {
    if (flags.get('all')) {
      const gp = resolveGlobalStoragePaths();
      if (gp && fs.existsSync(gp.dbPath)) {
        const gDb = openDb(gp.dbPath);
        try {
          console.log(JSON.stringify({ scope: 'all', ...reflectMemory(gp.vaultDir, gDb, opts) }, null, 2));
          return;
        } finally {
          gDb.close();
        }
      }
    }
    console.log(JSON.stringify({ initialized: false, workspace: ws, invariants: [], decisions: [], experiences: [] }, null, 2));
    return;
  }
  const db = openDb(dbPath);
  try {
    const wsRes = reflectMemory(ws, db, opts);
    if (flags.get('all')) {
      const gp = resolveGlobalStoragePaths();
      if (gp && fs.existsSync(gp.dbPath)) {
        const gDb = openDb(gp.dbPath);
        try {
          const gRes = reflectMemory(gp.vaultDir, gDb, opts);
          console.log(
            JSON.stringify(
              {
                scope: 'all',
                ...wsRes,
                invariants: [...wsRes.invariants, ...gRes.invariants].slice(0, 12),
                decisions: [...wsRes.decisions, ...gRes.decisions].slice(0, 10),
                experiences: [...wsRes.experiences, ...gRes.experiences].slice(0, 10),
                supersededHistory: [...wsRes.supersededHistory, ...gRes.supersededHistory].slice(0, 6),
                totalTokens: wsRes.totalTokens + gRes.totalTokens,
              },
              null,
              2,
            ),
          );
          return;
        } finally {
          gDb.close();
        }
      }
      console.log(JSON.stringify({ scope: 'all', ...wsRes }, null, 2));
      return;
    }
    console.log(JSON.stringify(wsRes, null, 2));
  } finally {
    db.close();
  }
}

function cmdBoot(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);
  try {
    syncVaultToDb(vaultDir, db);
    const goal = typeof flags.get('goal') === 'string' ? (flags.get('goal') as string) : undefined;
    const fileArg = typeof flags.get('file') === 'string' ? (flags.get('file') as string) : undefined;
    const maxTokens = typeof flags.get('max-tokens') === 'string' ? Number(flags.get('max-tokens')) || 750 : 750;
    const briefing = buildBootBriefing(ws, db, vaultDir, {
      goal,
      files: fileArg ? [fileArg] : undefined,
      maxTokens,
    });
    console.log(briefing);
  } finally {
    db.close();
  }
}

async function cmdRemember(args: string[]): Promise<void> {
  const { flags, positionals } = parseFlags(args);
  const title = typeof flags.get('title') === 'string' ? (flags.get('title') as string) : '';
  const body = typeof flags.get('body') === 'string' ? (flags.get('body') as string) : '';
  const rawType = typeof flags.get('type') === 'string' ? (flags.get('type') as string) : 'decision';
  if (!Object.hasOwn(TYPE_TO_FOLDER, rawType)) {
    console.error(`Invalid memory type: ${rawType}`);
    process.exit(1);
  }
  const type = rawType as MemoryType;
  if (!title || !body) {
    console.error('Usage: agy-mem remember [workspace] --title "..." --type <type> --body "..."');
    process.exit(1);
  }
  const splitCsv = (v: string | boolean | undefined): string[] | undefined =>
    typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined;

  const scope = flags.get('scope') === 'global' || flags.get('global') ? 'global' : 'workspace';
  const input = {
    id: typeof flags.get('id') === 'string' ? (flags.get('id') as string) : undefined,
    title,
    type,
    body,
    importance: typeof flags.get('importance') === 'string' ? Number(flags.get('importance')) : undefined,
    tags: splitCsv(flags.get('tags')),
    files: splitCsv(flags.get('files')),
    symbols: splitCsv(flags.get('symbols')),
    links: splitCsv(flags.get('links')),
    supersedes: typeof flags.get('supersedes') === 'string' ? (flags.get('supersedes') as string) : undefined,
    dedupe: (flags.get('dedupe') === 'update' ? 'update' : 'warn') as 'warn' | 'update',
  };

  if (scope === 'global') {
    const gp = resolveGlobalStoragePaths();
    if (!gp) {
      console.error('Global memory is disabled via AGYMEM_DISABLE_GLOBAL=1');
      process.exit(1);
    }
    ensureVaultStructure(gp.vaultDir);
    const gDb = openDb(gp.dbPath);
    try {
      const rec = remember(gp.vaultDir, gDb, gp.vaultDir, input);
      if (isExternalEmbedConfigured()) {
        const emb = await embedText(`${rec.title}\n${rec.body}`);
        if (emb) upsertEmbedding(gDb, rec.id, emb.model, emb.vector, rec.content_hash);
      }
      console.log(JSON.stringify({ saved: true, scope: 'global', id: rec.id, md_path: rec.md_path }, null, 2));
    } finally {
      gDb.close();
    }
    return;
  }

  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);
  try {
    const rec = remember(ws, db, vaultDir, input);
    if (isExternalEmbedConfigured()) {
      const emb = await embedText(`${rec.title}\n${rec.body}`);
      if (emb) upsertEmbedding(db, rec.id, emb.model, emb.vector, rec.content_hash);
    }
    console.log(JSON.stringify({ saved: true, scope: 'workspace', id: rec.id, md_path: rec.md_path }, null, 2));
  } finally {
    db.close();
  }
}

function cmdLearn(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  const observation = typeof flags.get('observation') === 'string' ? (flags.get('observation') as string) : '';
  const evidence = typeof flags.get('evidence') === 'string' ? (flags.get('evidence') as string) : '';
  if (!observation || !evidence) {
    console.error('Usage: agy-mem learn [workspace] --observation "..." --evidence "..." [--outcome confirmed|contradicted] [--mental-model] [--global]');
    process.exit(1);
  }
  const splitCsv = (v: string | boolean | undefined): string[] | undefined =>
    typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const input = {
    id: typeof flags.get('id') === 'string' ? (flags.get('id') as string) : undefined,
    observation,
    evidence,
    outcome: (flags.get('outcome') === 'contradicted' ? 'contradicted' : 'confirmed') as 'confirmed' | 'contradicted',
    mentalModel: Boolean(flags.get('mental-model')),
    files: splitCsv(flags.get('files')),
    symbols: splitCsv(flags.get('symbols')),
    tags: splitCsv(flags.get('tags')),
  };

  if (flags.get('scope') === 'global' || flags.get('global')) {
    const gp = resolveGlobalStoragePaths();
    if (!gp) {
      console.error('Global memory is disabled via AGYMEM_DISABLE_GLOBAL=1');
      process.exit(1);
    }
    ensureVaultStructure(gp.vaultDir);
    const gDb = openDb(gp.dbPath);
    try {
      console.log(JSON.stringify({ scope: 'global', ...learnObservation(gp.vaultDir, gDb, gp.vaultDir, input) }, null, 2));
    } finally {
      gDb.close();
    }
    return;
  }

  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);
  try {
    console.log(JSON.stringify({ scope: 'workspace', ...learnObservation(ws, db, vaultDir, input) }, null, 2));
  } finally {
    db.close();
  }
}

function cmdQuery(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  const target = positionals[0];
  if (!target) {
    console.error('Usage: agy-mem query <target> [workspace] [--depth N]');
    process.exit(1);
  }
  const ws = resolveCliWorkspace(positionals[1]);
  const { dbPath } = resolveStoragePaths(ws);
  if (!fs.existsSync(dbPath)) {
    console.log(JSON.stringify({ initialized: false, workspace: ws, matchedFiles: [], matchedSymbols: [], fusedMemories: [] }, null, 2));
    return;
  }
  const depth = typeof flags.get('depth') === 'string' ? Number(flags.get('depth')) || 1 : 1;
  const db = openDb(dbPath);
  try {
    const res = queryCodeGraph(ws, db, target, { depth });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}

function cmdIndex(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);
  try {
    const exportVaultNotes = !flags.get('no-vault');
    const res = indexWorkspaceCodeGraph(ws, db, { exportVaultNotes, vaultDir });
    rebuildHomeMoc(vaultDir, db);
    console.log(JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}

function cmdSync(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  if (flags.get('global')) {
    const gp = resolveGlobalStoragePaths();
    if (!gp) {
      console.error('Global memory is disabled via AGYMEM_DISABLE_GLOBAL=1');
      process.exit(1);
    }
    ensureVaultStructure(gp.vaultDir);
    const gDb = openDb(gp.dbPath);
    try {
      const res = syncVaultToDb(gp.vaultDir, gDb);
      rebuildHomeMoc(gp.vaultDir, gDb);
      console.log(JSON.stringify({ scope: 'global', ...res, vaultDir: gp.vaultDir }, null, 2));
    } finally {
      gDb.close();
    }
    return;
  }

  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);
  try {
    const res = syncVaultToDb(vaultDir, db);
    rebuildHomeMoc(vaultDir, db);
    console.log(JSON.stringify({ scope: 'workspace', ...res, vaultDir }, null, 2));
  } finally {
    db.close();
  }
}

async function cmdReindexEmbeddings(args: string[]): Promise<void> {
  const { flags, positionals } = parseFlags(args);
  const ws = resolveCliWorkspace(positionals[0]);
  const { dbPath } = resolveStoragePaths(ws);
  if (!fs.existsSync(dbPath)) {
    console.log(JSON.stringify({ initialized: false, workspace: ws }, null, 2));
    return;
  }
  const db = openDb(dbPath);
  try {
    const res = await reindexEmbeddings(db, { force: Boolean(flags.get('force')) });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}

function cmdDoctor(wsArg?: string): void {
  const ws = resolveCliWorkspace(wsArg);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const pluginDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-mem');
  const nodeMajor = Number(process.versions.node.split('.')[0]);

  let sqliteOk = false;
  if (fs.existsSync(dbPath)) {
    const db = openDb(dbPath);
    try {
      const check = db.prepare('PRAGMA quick_check').get() as { quick_check?: string };
      sqliteOk = check.quick_check === 'ok';
    } finally {
      db.close();
    }
  }

  const report = {
    nodeVersion: process.versions.node,
    nodeSupported: nodeMajor >= 24,
    pluginInstalled: fs.existsSync(path.join(pluginDir, 'plugin.json')),
    mcpConfigPresent: fs.existsSync(path.join(pluginDir, 'mcp_config.json')),
    hooksPresent: fs.existsSync(path.join(pluginDir, 'hooks.json')),
    workspace: ws,
    vaultExists: fs.existsSync(vaultDir),
    dbExists: fs.existsSync(dbPath),
    sqliteQuickCheck: fs.existsSync(dbPath) ? sqliteOk : 'not_initialized',
  };
  console.log(JSON.stringify(report, null, 2));
}

function cmdConsolidate(args: string[]): void {
  const { flags, positionals } = parseFlags(args);
  const days = typeof flags.get('days') === 'string' ? Number(flags.get('days')) || 7 : 7;
  const ws = resolveCliWorkspace(positionals[0]);
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const db = openDb(dbPath);
  try {
    const res = consolidateMemory(ws, db, vaultDir, { days });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}

function cmdOpenObsidian(args: string[]): void {
  const launch = args.includes('--launch');
  const wsArg = args.find((a) => !a.startsWith('--'));
  const ws = resolveCliWorkspace(wsArg);
  const { vaultDir } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const uri = `obsidian://open?path=${encodeURIComponent(vaultDir)}`;
  console.log(JSON.stringify({ vaultDir, obsidianUri: uri }, null, 2));
  if (launch) {
    if (process.platform === 'win32') {
      spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Process -FilePath $env:AGY_OBSIDIAN_URI'], {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, AGY_OBSIDIAN_URI: uri },
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [uri], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [uri], { detached: true, stdio: 'ignore' }).unref();
    }
  }
}

async function main(): Promise<void> {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || rest.includes('--help') || rest.includes('-h')) {
    printHelp();
    return;
  }
  switch (cmd) {
    case 'boot':
      cmdBoot(rest);
      break;
    case 'remember':
      await cmdRemember(rest);
      break;
    case 'status':
      cmdStatus(rest);
      break;
    case 'search':
      await cmdSearch(rest);
      break;
    case 'reflect':
      cmdReflect(rest);
      break;
    case 'learn':
      cmdLearn(rest);
      break;
    case 'query':
      cmdQuery(rest);
      break;
    case 'index':
      cmdIndex(rest);
      break;
    case 'sync':
      cmdSync(rest);
      break;
    case 'reindex-embeddings':
      await cmdReindexEmbeddings(rest);
      break;
    case 'doctor': {
      const { positionals } = parseFlags(rest);
      cmdDoctor(positionals[0]);
      break;
    }
    case 'consolidate':
      cmdConsolidate(rest);
      break;
    case 'open-obsidian':
      cmdOpenObsidian(rest);
      break;
    default:
      printHelp();
      break;
  }
}

void main();
