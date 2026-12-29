import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../core/db.js';
import { buildBootBriefing } from '../core/memory.js';
import { normalizeRelPath, rememberLastWorkspace, resolveStoragePaths } from '../core/paths.js';
import { ensureVaultStructure, parseMemoryNote, sha256, syncVaultToDb, upsertMemoryInDb } from '../core/vault.js';
import {
  appendHookDebugLog,
  HookBasePayload,
  readStdinSync,
  workspaceFromPayload,
} from './common.js';

function main(): void {
  let rootDir = '';
  try {
    const raw = readStdinSync().trim();
    const payload: HookBasePayload = raw ? (JSON.parse(raw) as HookBasePayload) : {};
    const workspace = workspaceFromPayload(payload);
    if (!workspace) {
      process.stdout.write('{}');
      return;
    }

    rememberLastWorkspace(workspace);
    const paths = resolveStoragePaths(workspace);
    rootDir = paths.rootDir;
    const { vaultDir, dbPath } = paths;
    ensureVaultStructure(vaultDir);

    let briefing = '';
    const db = openDb(dbPath);
    try {
      const memCount = (db.prepare('SELECT COUNT(*) AS c FROM memories').get() as { c: number }).c;
      if (memCount <= 500) {
        syncVaultToDb(vaultDir, db);
      } else {
        // Always sync 00-Pinned/ quickly so new manual Obsidian invariants are never hidden past 500 notes
        const pinDir = path.join(vaultDir, '00-Pinned');
        if (fs.existsSync(pinDir)) {
          const pinEntries = fs.readdirSync(pinDir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md'));
          for (const entry of pinEntries.slice(0, 60)) {
            const abs = path.join(pinDir, entry.name);
            const rel = normalizeRelPath(path.join('00-Pinned', entry.name));
            try {
              const st = fs.statSync(abs);
              const mtimeMs = Math.trunc(st.mtimeMs);
              const existing = db.prepare('SELECT id, file_mtime_ms, file_size, content_hash FROM memories WHERE md_path = ?').get(rel) as
                | { id: string; file_mtime_ms: number; file_size: number; content_hash: string }
                | undefined;
              if (existing && existing.file_mtime_ms === mtimeMs && existing.file_size === st.size) continue;
              const content = fs.readFileSync(abs, 'utf8');
              const hash = sha256(content);
              if (existing && existing.content_hash === hash) continue;
              const parsed = parseMemoryNote(content, rel);
              if (parsed) {
                parsed.file_mtime_ms = mtimeMs;
                parsed.file_size = st.size;
                upsertMemoryInDb(db, parsed);
              }
            } catch {
              // Non-fatal per-pin read error
            }
          }
        }
      }
      const goal =
        typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()
          ? payload.lastUserInput.trim()
          : undefined;
      briefing = buildBootBriefing(workspace, db, vaultDir, {
        goal,
        maxTokens: 1000,
      });
    } finally {
      db.close();
    }

    // Spawn background refresh AFTER db.close() so it never contends for SQLite write locks
    try {
      const bgScript = fileURLToPath(new URL('./bg-index.js', import.meta.url));
      const child = spawn(process.execPath, ['--no-warnings', bgScript, workspace], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    } catch {
      // Non-fatal if background spawn fails
    }

    appendHookDebugLog(rootDir, {
      ts: new Date().toISOString(),
      event: 'SessionStart',
      conversationId: payload.conversationId || 'default',
    });

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: briefing,
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (rootDir) {
      appendHookDebugLog(rootDir, {
        ts: new Date().toISOString(),
        event: 'SessionStartError',
        error: err instanceof Error ? err.message : String(err),
      });
    }
    process.stdout.write('{}');
  }
}

main();
