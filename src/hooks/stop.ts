import fs from 'node:fs';
import { openDb, pruneOldEvents } from '../core/db.js';
import { saveCheckpoint } from '../core/memory.js';
import { resolveStoragePaths } from '../core/paths.js';
import { redactSecrets } from '../core/redact.js';
import { appendSessionNote, withSessionNoteLock } from '../core/vault.js';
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
    const reason = (payload.terminationReason || 'NO_TOOL_CALL').toUpperCase();
    const isAbort = reason === 'USER_ABORT' || reason === 'CANCELLED';
    const isAutoCheckpointReason =
      reason === 'NO_TOOL_CALL' || reason === 'MAX_TURNS' || reason === 'ERROR';
    if (!isAbort && !isAutoCheckpointReason) {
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
        .prepare('SELECT id, event_type, file_path, summary, created_at FROM events WHERE session_id = ? AND flushed = 0 ORDER BY id ASC')
        .all(sessionId) as Array<{
          id: number;
          event_type: string;
          file_path: string | null;
          summary: string;
          created_at: string;
        }>;

      if (pending.length > 0) {
        const earliest = pending[0].created_at;
        const maxId = pending[pending.length - 1].id;
        const manualCp = db
          .prepare("SELECT 1 FROM checkpoints WHERE session_id = ? AND created_at >= ? AND current_state NOT LIKE '[auto%' LIMIT 1")
          .get(sessionId, earliest);

        if (manualCp || isAbort) {
          const now = new Date().toISOString();
          const dateStr = now.slice(0, 10);
          const heading = isAbort
            ? `### Aborted Turn Activity (${now}, ${reason})`
            : `### Auto-Captured Turn Activity (${now})`;
          const lines = [
            heading,
            ...pending.map((ev) => `- \`${ev.event_type}\` ${ev.summary}`),
          ];
          withSessionNoteLock(vaultDir, dateStr, () => {
            let began = false;
            try {
              db.exec('BEGIN IMMEDIATE');
              began = true;
              appendSessionNote(vaultDir, dateStr, lines.join('\n'), { alreadyLocked: true });
              db.prepare('UPDATE events SET flushed = 1 WHERE session_id = ? AND flushed = 0 AND id <= ?').run(
                sessionId,
                maxId,
              );
              pruneOldEvents(db, 30);
              db.exec('COMMIT');
              began = false;
            } catch (err) {
              if (began) {
                try {
                  db.exec('ROLLBACK');
                } catch {
                  // ignore
                }
              }
              throw err;
            }
          });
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
          const collapsedGoal = redactSecrets(rawGoal.replace(/\s+/g, ' ').trim()).text.slice(0, 200);
          const autoPrefix =
            reason === 'MAX_TURNS'
              ? '[auto] (max-turns)'
              : reason === 'ERROR'
                ? '[auto] (error)'
                : '[auto]';
          const shortFiles = activeFiles.slice(0, 4).join(', ');
          const fileSuffix = shortFiles ? ` (${shortFiles}${activeFiles.length > 4 ? ', ...' : ''})` : '';
          const errHint =
            cmdErrors.length > 0
              ? ` Last error: ${redactSecrets(cmdErrors[cmdErrors.length - 1].summary).text.slice(0, 120)}`
              : '';

          saveCheckpoint(workspace, db, vaultDir, {
            session_id: sessionId,
            goal: collapsedGoal || (shortFiles ? `Edited ${shortFiles}` : 'Auto-captured turn'),
            current_state: `${autoPrefix} Edited ${fileEdits.length} file(s)${fileSuffix}, ${cmdErrors.length} command error(s).${errHint}`,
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
