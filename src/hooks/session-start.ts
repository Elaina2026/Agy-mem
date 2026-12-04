import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../core/db.js';
import { buildBootBriefing } from '../core/memory.js';
import { rememberLastWorkspace, resolveStoragePaths } from '../core/paths.js';
import { ensureVaultStructure, syncVaultToDb } from '../core/vault.js';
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
