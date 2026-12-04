import fs from 'node:fs';
import path from 'node:path';
import { indexWorkspaceCodeGraph } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { resolveStoragePaths, resolveWorkspace } from '../core/paths.js';
import { ensureVaultStructure, rebuildHomeMoc, syncVaultToDb } from '../core/vault.js';

const LOCK_TTL_MS = 10 * 60 * 1000;

function main(): void {
  const rawWs = process.argv[2];
  if (!rawWs) return;

  let lockPath = '';
  let lockOwned = false;
  try {
    const workspace = resolveWorkspace(rawWs);
    const { rootDir, vaultDir, dbPath } = resolveStoragePaths(workspace);
    fs.mkdirSync(rootDir, { recursive: true });
    lockPath = path.join(rootDir, 'index.lock');

    if (fs.existsSync(lockPath)) {
      const stat = fs.statSync(lockPath);
      if (Date.now() - stat.mtimeMs < LOCK_TTL_MS) {
        return;
      }
    }

    fs.writeFileSync(lockPath, `${process.pid}\n${new Date().toISOString()}\n`, 'utf8');
    lockOwned = true;

    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      syncVaultToDb(vaultDir, db);
      indexWorkspaceCodeGraph(workspace, db, { exportVaultNotes: true, vaultDir });
      rebuildHomeMoc(vaultDir, db);
    } finally {
      db.close();
    }
  } catch {
    // Background worker must never throw unhandled errors
  } finally {
    if (lockOwned && lockPath) {
      try {
        if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }
}

main();
