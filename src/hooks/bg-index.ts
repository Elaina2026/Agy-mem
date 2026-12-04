import fs from 'node:fs';
import path from 'node:path';
import { indexWorkspaceCodeGraph } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { resolveStoragePaths, resolveWorkspace } from '../core/paths.js';
import { ensureVaultStructure, rebuildHomeMoc, syncVaultToDb } from '../core/vault.js';
import { appendHookDebugLog } from './common.js';

const LOCK_TTL_MS = 10 * 60 * 1000;

function acquireAtomicLock(lockPath: string): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${process.pid}\n${new Date().toISOString()}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        if (Date.now() - stat.mtimeMs < LOCK_TTL_MS) {
          return false;
        }
        fs.unlinkSync(lockPath);
      } catch {
        return false;
      }
    }
  }
  return false;
}

function main(): void {
  const rawWs = process.argv[2];
  if (!rawWs) return;

  let lockPath = '';
  let lockOwned = false;
  let rootDir = '';
  try {
    const workspace = resolveWorkspace(rawWs);
    const paths = resolveStoragePaths(workspace);
    rootDir = paths.rootDir;
    const { vaultDir, dbPath } = paths;
    fs.mkdirSync(rootDir, { recursive: true });
    lockPath = path.join(rootDir, 'index.lock');

    lockOwned = acquireAtomicLock(lockPath);
    if (!lockOwned) return;

    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      syncVaultToDb(vaultDir, db);
      indexWorkspaceCodeGraph(workspace, db, { exportVaultNotes: true, vaultDir });
      rebuildHomeMoc(vaultDir, db);
    } finally {
      db.close();
    }
  } catch (err) {
    if (rootDir) {
      appendHookDebugLog(rootDir, {
        ts: new Date().toISOString(),
        event: 'BgIndexError',
        error: err instanceof Error ? err.message : String(err),
      });
    }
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
