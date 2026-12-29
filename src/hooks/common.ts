import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorkspace } from '../core/paths.js';

export interface HookBasePayload {
  workspacePaths?: string[];
  cwd?: string;
  conversationId?: string;
  lastUserInput?: string;
}

const MAX_DEBUG_LOG_BYTES = 256 * 1024;
const KEEP_DEBUG_LOG_BYTES = 128 * 1024;

export function readStdinSync(): string {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

export function workspaceFromPayload(payload: HookBasePayload): string | null {
  const rawWs = payload.workspacePaths?.[0] || payload.cwd;
  if (!rawWs || !rawWs.trim()) return null;
  const trimmed = rawWs.trim();
  const fsPath = trimmed.startsWith('file:') ? fileURLToPath(trimmed) : trimmed;
  return resolveWorkspace(fsPath);
}

export function appendHookDebugLog(
  rootDir: string,
  entry: Record<string, unknown>,
): void {
  try {
    const logPath = path.join(rootDir, 'hook-debug.jsonl');
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_DEBUG_LOG_BYTES) {
      const buf = fs.readFileSync(logPath);
      const start = Math.max(0, buf.length - KEEP_DEBUG_LOG_BYTES);
      const nl = buf.indexOf(0x0a, start);
      const tail = nl >= 0 && nl + 1 < buf.length ? buf.subarray(nl + 1) : buf.subarray(start);
      const tmpPath = `${logPath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
      try {
        fs.writeFileSync(tmpPath, tail);
        fs.renameSync(tmpPath, logPath);
      } catch {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    }
    fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Non-fatal
  }
}
