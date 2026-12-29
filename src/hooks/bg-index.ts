import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { indexWorkspaceCodeGraph } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { resolveStoragePaths, resolveWorkspace } from '../core/paths.js';
import { ensureVaultStructure, isPidDead, rebuildHomeMoc, syncVaultToDb } from '../core/vault.js';
import { appendHookDebugLog } from './common.js';

const LOCK_TTL_MS = 10 * 60 * 1000;

function acquireAtomicLock(lockPath: string): string | null {
  const token = `${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${token}\n${new Date().toISOString()}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return token;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') return null;
      if (code !== 'EEXIST') throw err;
      try {
        const stat = fs.statSync(lockPath);
        const ageMs = Date.now() - stat.mtimeMs;
        let isStale = ageMs >= LOCK_TTL_MS;
        if (!isStale && ageMs > 100) {
          const raw = fs.readFileSync(lockPath, 'utf8');
          const m = raw.match(/^(\d+):/);
          if (m && isPidDead(Number(m[1]))) {
            isStale = true;
          }
        }
        if (!isStale) {
          return null;
        }
        const stalePath = `${lockPath}.stale-${crypto.randomBytes(3).toString('hex')}`;
        fs.renameSync(lockPath, stalePath);
        try {
          fs.unlinkSync(stalePath);
        } catch {
          // ignore
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function main(): void {
  const rawWs = process.argv[2];
  if (!rawWs) return;

  let lockPath = '';
  let lockToken: string | null = null;
  let rootDir = '';
  try {
    const workspace = resolveWorkspace(rawWs);
    const paths = resolveStoragePaths(workspace);
    rootDir = paths.rootDir;
    const { vaultDir, dbPath } = paths;
    fs.mkdirSync(rootDir, { recursive: true });
    lockPath = path.join(rootDir, 'index.lock');

    lockToken = acquireAtomicLock(lockPath);
    if (!lockToken) return;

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
    if (lockToken && lockPath) {
      try {
        if (fs.existsSync(lockPath)) {
          const firstLine = fs.readFileSync(lockPath, 'utf8').split(/\r?\n/)[0]?.trim();
          if (firstLine === lockToken) {
            fs.unlinkSync(lockPath);
          }
        }
      } catch {
        // ignore
      }
    }
  }
}

main();
