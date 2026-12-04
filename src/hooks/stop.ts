import fs from 'node:fs';
import { openDb, pruneOldEvents } from '../core/db.js';
import { saveCheckpoint } from '../core/memory.js';
import { resolveStoragePaths } from '../core/paths.js';
import { appendSessionNote } from '../core/vault.js';
import {
  appendHookDebugLog,
  HookBasePayload,
  readStdinSync,
  workspaceFromPayload,
} from './common.js';

interface StopPayload extends HookBasePayload {
  terminationReason?: string;
}

function main(): void {
  let rootDir = '';
  try {
    const raw = readStdinSync().trim();
    const payload: StopPayload = raw ? (JSON.parse(raw) as StopPayload) : {};
    if (payload.terminationReason && payload.terminationReason !== 'NO_TOOL_CALL') {
      process.stdout.write('{}');
      return;
    }

    const workspace = workspaceFromPayload(payload);
    if (!workspace) {
      process.stdout.write('{}');
      return;
    }

    const paths = resolveStoragePaths(workspace);
    rootDir = paths.rootDir;
    const { vaultDir, dbPath } = paths;
    if (!fs.existsSync(dbPath)) {
      process.stdout.write('{}');
      return;
    }

    const sessionId = payload.conversationId || 'default';
    let autoCheckpoint = false;
    const db = openDb(dbPath);
    try {
      const pending = db
        .prepare('SELECT id, event_type, file_path, summary, created_at FROM events WHERE session_id = ? AND flushed = 0 ORDER BY id ASC LIMIT 25')
        .all(sessionId) as Array<{
          id: number;
          event_type: string;
          file_path: string | null;
          summary: string;
          created_at: string;
        }>;

      if (pending.length > 0) {
        const earliest = pending[0].created_at;
        const manualCp = db
          .prepare('SELECT 1 FROM checkpoints WHERE session_id = ? AND created_at >= ? LIMIT 1')
          .get(sessionId, earliest);

        if (manualCp) {
          const now = new Date().toISOString();
          const dateStr = now.slice(0, 10);
          const lines = [
            `### Auto-Captured Turn Activity (${now})`,
            ...pending.map((ev) => `- \`${ev.event_type}\` ${ev.summary}`),
          ];
          appendSessionNote(vaultDir, dateStr, lines.join('\n'));
          const mark = db.prepare('UPDATE events SET flushed = 1 WHERE id = ?');
          for (const ev of pending) mark.run(ev.id);
          pruneOldEvents(db, 30);
        } else {
          const fileEdits = pending.filter((e) => e.event_type === 'file_edit');
          const cmdErrors = pending.filter((e) => e.event_type === 'cmd_error');
          const activeFiles = Array.from(
            new Set(
              fileEdits
                .map((e) => e.file_path)
                .filter((p): p is string => typeof p === 'string' && p.length > 0),
            ),
          ).slice(0, 10);
          const rawGoal = typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '';
          const collapsedGoal = rawGoal.replace(/\s+/g, ' ').trim().slice(0, 200);

          saveCheckpoint(workspace, db, vaultDir, {
            session_id: sessionId,
            goal: collapsedGoal || 'Auto-captured turn',
            current_state: `[auto] Edited ${fileEdits.length} file(s), ${cmdErrors.length} command error(s).`,
            active_files: activeFiles,
            blockers: cmdErrors.map((e) => e.summary).slice(0, 3),
          });
          autoCheckpoint = true;
        }
      }
      appendHookDebugLog(rootDir, {
        ts: new Date().toISOString(),
        event: 'Stop',
        conversationId: sessionId,
        autoCheckpoint,
      });
    } finally {
      db.close();
    }
  } catch (err) {
    if (rootDir) {
      appendHookDebugLog(rootDir, {
        ts: new Date().toISOString(),
        event: 'StopError',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  process.stdout.write('{}');
}

main();
