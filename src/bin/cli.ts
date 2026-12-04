#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../core/db.js';
import { consolidateMemory, recall } from '../core/memory.js';
import { resolveStoragePaths, resolveWorkspace } from '../core/paths.js';
import { ensureVaultStructure } from '../core/vault.js';

function printHelp(): void {
  console.log(`Agy-mem CLI v2.3.0
Usage:
  agy-mem status [workspace]
  agy-mem search <query> [workspace]
  agy-mem doctor [workspace]
  agy-mem consolidate [workspace] [--days N]
  agy-mem open-obsidian [workspace] [--launch]`);
}

function cmdStatus(wsArg?: string): void {
  const ws = resolveWorkspace(wsArg);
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

function cmdSearch(query: string, wsArg?: string): void {
  const ws = resolveWorkspace(wsArg);
  const { dbPath } = resolveStoragePaths(ws);
  if (!fs.existsSync(dbPath)) {
    console.log(JSON.stringify({ initialized: false, workspace: ws, items: [], totalTokens: 0 }, null, 2));
    return;
  }
  const db = openDb(dbPath);
  try {
    const res = recall(ws, db, { query, maxTokens: 1000, limit: 10 });
    console.log(JSON.stringify(res, null, 2));
  } finally {
    db.close();
  }
}

function cmdDoctor(wsArg?: string): void {
  const ws = resolveWorkspace(wsArg);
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
  let days = 7;
  let wsArg: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--days' && args[i + 1]) {
      days = Number(args[i + 1]) || 7;
      i++;
    } else if (!wsArg) {
      wsArg = args[i];
    }
  }
  const ws = resolveWorkspace(wsArg);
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
  const ws = resolveWorkspace(wsArg);
  const { vaultDir } = resolveStoragePaths(ws);
  ensureVaultStructure(vaultDir);
  const uri = `obsidian://open?path=${encodeURIComponent(vaultDir)}`;
  console.log(JSON.stringify({ vaultDir, obsidianUri: uri }, null, 2));
  if (launch) {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', uri], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [uri], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [uri], { detached: true, stdio: 'ignore' }).unref();
    }
  }
}

function main(): void {
  const [, , cmd, ...rest] = process.argv;
  switch (cmd) {
    case 'status':
      cmdStatus(rest[0]);
      break;
    case 'search':
      if (!rest[0]) {
        console.error('Usage: agy-mem search <query> [workspace]');
        process.exit(1);
      }
      cmdSearch(rest[0], rest[1]);
      break;
    case 'doctor':
      cmdDoctor(rest[0]);
      break;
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

main();
