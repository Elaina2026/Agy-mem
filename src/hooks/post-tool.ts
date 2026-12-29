import fs from 'node:fs';
import path from 'node:path';
import { indexSingleFile } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { forgetMemory, remember } from '../core/memory.js';
import { isInsideWorkspace, normalizeRelPath, rememberLastWorkspace, resolveStoragePaths } from '../core/paths.js';
import { redactSecrets } from '../core/redact.js';
import { appendSessionNote, reattributeSessionLogMarkdown, sha256, withSessionNoteLock } from '../core/vault.js';
import {
  appendHookDebugLog,
  HookBasePayload,
  readStdinSync,
  workspaceFromPayload,
} from './common.js';

interface PostToolPayload extends HookBasePayload {
  error?: string;
  toolResult?: unknown;
  output?: unknown;
  result?: unknown;
  toolCall?: {
    name?: string;
    args?: Record<string, unknown>;
  };
}

const EDIT_TOOL_RE = /(write|edit|replace|create|patch|code_action|apply_edits|delete_file|rename_file)/i;
const CMD_TOOL_RE = /(command|run_checks|check|test|exec|shell)/i;
const READ_ONLY_RE = /^(read|view|list|search|grep|command_status|send_command_input)/i;
const PATH_ARG_KEYS = ['Path', 'path', 'TargetFile', 'AbsolutePath', 'file_path', 'filePath'];
const NON_ZERO_EXIT_RE = /(?:exited with code [1-9]|exit status [1-9]|exit code:?\s*[1-9]\d*|\bFAILED\b|\bFAIL:)/i;

function extractTargetPaths(args: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const key of PATH_ARG_KEYS) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      out.add(val.trim());
    }
  }
  let editsRaw: unknown = args.edits;
  if (typeof editsRaw === 'string') {
    try {
      editsRaw = JSON.parse(editsRaw);
    } catch {
      editsRaw = null;
    }
  }
  if (Array.isArray(editsRaw)) {
    for (const item of editsRaw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      for (const k of ['path', 'Path', 'TargetFile', 'file_path', 'filePath']) {
        const v = rec[k];
        if (typeof v === 'string' && v.trim()) {
          out.add(v.trim());
          break;
        }
      }
    }
  }
  return Array.from(out);
}

function extractCheckpointId(payload: PostToolPayload): string | null {
  const rawResult = payload.toolResult ?? payload.output ?? payload.result;
  if (!rawResult) return null;
  const text = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);
  const m = text.match(/\b(cp_\d{8}_[a-f0-9]+)\b/i);
  return m ? m[1] : null;
}

function extractCommandSummary(toolName: string, args: Record<string, unknown>): string {
  if (typeof args.CommandLine === 'string' && args.CommandLine.trim()) {
    return redactSecrets(args.CommandLine.trim()).text.slice(0, 100);
  }
  if (Array.isArray(args.commands) && args.commands.length > 0) {
    const labels = (args.commands as Array<Record<string, unknown>>)
      .map((c) => (typeof c?.name === 'string' && c.name.trim() ? c.name.trim() : typeof c?.command === 'string' ? c.command.trim() : ''))
      .filter(Boolean)
      .slice(0, 3);
    if (labels.length > 0) {
      return redactSecrets(`${toolName}(${labels.join(', ')})`).text.slice(0, 100);
    }
  }
  return toolName;
}

function extractCommandErrorText(payload: PostToolPayload): string | null {
  if (payload.error && payload.error.trim()) {
    return payload.error.replace(/\s+/g, ' ').trim();
  }
  const rawResult = payload.toolResult ?? payload.output ?? payload.result;
  if (!rawResult) return null;
  const text = typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult);
  if (NON_ZERO_EXIT_RE.test(text)) {
    const m = text.match(NON_ZERO_EXIT_RE);
    return m ? m[0] : 'non-zero exit';
  }
  return null;
}

function formatStepLine(step: { title?: unknown; status?: unknown }): string {
  const title = typeof step.title === 'string' ? step.title.trim() : 'Untitled step';
  const status = typeof step.status === 'string' ? step.status : 'pending';
  switch (status) {
    case 'done':
      return `- [x] ${title}`;
    case 'in_progress':
      return `- [/] ${title} *(in progress)*`;
    case 'failed':
      return `- [!] ${title} *(failed)*`;
    case 'skipped':
      return `- [-] ${title} *(skipped)*`;
    default:
      return `- [ ] ${title}`;
  }
}

function main(): void {
  let rootDir = '';
  try {
    const raw = readStdinSync().trim();
    const payload: PostToolPayload = raw ? (JSON.parse(raw) as PostToolPayload) : {};
    const workspace = workspaceFromPayload(payload);
    if (!workspace || !payload.toolCall?.name) {
      process.stdout.write('{}');
      return;
    }

    let toolName = payload.toolCall.name;
    let args = payload.toolCall.args || {};
    if (toolName === 'call_mcp_tool' && typeof args.ToolName === 'string') {
      toolName = args.ToolName;
      args =
        args.Arguments && typeof args.Arguments === 'object' && !Array.isArray(args.Arguments)
          ? (args.Arguments as Record<string, unknown>)
          : {};
    }
    const isCheckpointTool =
      toolName === 'agymem_checkpoint' || toolName.endsWith('_agymem_checkpoint');
    const isUpdateSteps =
      toolName === 'update_steps' && Array.isArray(args.steps) && args.steps.length > 0;
    const isEditTool = EDIT_TOOL_RE.test(toolName) && !READ_ONLY_RE.test(toolName);
    const isVerifyEdit = isEditTool && typeof args.verify === 'string' && args.verify.trim().length > 0;
    const cmdErr =
      ((CMD_TOOL_RE.test(toolName) && !READ_ONLY_RE.test(toolName)) || isVerifyEdit)
        ? extractCommandErrorText(payload)
        : null;

    // Fast no-op exit for read_file, update_focus, searches, and clean commands
    if (!isCheckpointTool && !isUpdateSteps && !isEditTool && !cmdErr) {
      process.stdout.write('{}');
      return;
    }

    rememberLastWorkspace(workspace);
    const paths = resolveStoragePaths(workspace);
    rootDir = paths.rootDir;
    const { vaultDir, dbPath } = paths;
    if (!fs.existsSync(rootDir) || !fs.existsSync(dbPath)) {
      process.stdout.write('{}');
      return;
    }

    const sessionId = payload.conversationId || 'default';
    const now = new Date().toISOString();

    appendHookDebugLog(rootDir, {
      ts: now,
      event: 'PostToolUse',
      tool: toolName,
      argKeys: Object.keys(args),
      hasError: Boolean(payload.error || cmdErr),
    });

    const db = openDb(dbPath);
    try {
      if (isCheckpointTool && sessionId !== 'default') {
        let cpId = extractCheckpointId(payload);
        let cpCreatedAt = now;
        if (!cpId) {
          const cutoff = new Date(Date.now() - 15_000).toISOString();
          const recentDefault = db
            .prepare("SELECT id, created_at FROM checkpoints WHERE session_id = 'default' AND created_at >= ? ORDER BY created_at DESC LIMIT 1")
            .get(cutoff) as { id: string; created_at: string } | undefined;
          if (recentDefault) {
            cpId = recentDefault.id;
            cpCreatedAt = recentDefault.created_at;
          }
        } else {
          const cpRow = db
            .prepare('SELECT created_at FROM checkpoints WHERE id = ?')
            .get(cpId) as { created_at: string } | undefined;
          if (cpRow?.created_at) cpCreatedAt = cpRow.created_at;
        }

        const dateStr = now.slice(0, 10);
        const cpDateStr = cpCreatedAt.slice(0, 10);
        withSessionNoteLock(vaultDir, dateStr, () => {
          let began = false;
          try {
            db.exec('BEGIN IMMEDIATE');
            began = true;
            if (cpId) {
              db.prepare("UPDATE checkpoints SET session_id = ? WHERE id = ? AND session_id = 'default'").run(
                sessionId,
                cpId,
              );
              if (cpDateStr === dateStr) {
                reattributeSessionLogMarkdown(vaultDir, cpDateStr, cpId, sessionId, { alreadyLocked: true });
              }
            }
            const pending = db
              .prepare('SELECT id, event_type, summary FROM events WHERE session_id = ? AND flushed = 0 ORDER BY id ASC')
              .all(sessionId) as Array<{ id: number; event_type: string; summary: string }>;
            if (pending.length > 0) {
              const maxId = pending[pending.length - 1].id;
              const lines = [
                `### Turn Activity (${now})`,
                ...pending.map((ev) => `- \`${ev.event_type}\` ${ev.summary}`),
              ];
              appendSessionNote(vaultDir, dateStr, lines.join('\n'), { alreadyLocked: true });
              db.prepare('UPDATE events SET flushed = 1 WHERE session_id = ? AND flushed = 0 AND id <= ?').run(
                sessionId,
                maxId,
              );
            }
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
        if (cpId && cpDateStr !== dateStr) {
          reattributeSessionLogMarkdown(vaultDir, cpDateStr, cpId, sessionId);
        }
      } else if (isUpdateSteps) {
        const steps = args.steps as Array<{ title?: unknown; status?: unknown }>;
        const checklistMd = steps.map(formatStepLine).join('\n');
        const cleanConv = sessionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'default';
        const existingActive = db
          .prepare(
            "SELECT id, title FROM memories WHERE type = 'task' AND status = 'active' AND session_id = ? AND id LIKE ? ORDER BY updated_at DESC LIMIT 1",
          )
          .get(sessionId, `task_${cleanConv}_%`) as { id: string; title: string } | undefined;

        const rawGoal =
          typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()
            ? payload.lastUserInput.replace(/\s+/g, ' ').trim().slice(0, 70)
            : typeof steps[0]?.title === 'string'
              ? steps[0].title.trim().slice(0, 70)
              : 'Session Tasks';
        const taskHash = sha256(rawGoal).slice(0, 6);
        const taskId = existingActive?.id || `task_${cleanConv}_${taskHash}`;
        const taskTitle = existingActive?.title || `Tasks: ${rawGoal}`;

        remember(workspace, db, vaultDir, {
          id: taskId,
          title: taskTitle,
          type: 'task',
          body: checklistMd,
          importance: 4,
          tags: ['auto-task'],
          session_id: sessionId,
        });

        const allFinished = steps.every(
          (s) => s.status === 'done' || s.status === 'skipped',
        );
        if (allFinished) {
          forgetMemory(workspace, db, vaultDir, { id: taskId, status: 'resolved' });
        }
      } else {
        if (isEditTool) {
          const baseCwd =
            typeof args.cwd === 'string' && args.cwd.trim() && isInsideWorkspace(workspace, path.resolve(args.cwd.trim()))
              ? path.resolve(args.cwd.trim())
              : workspace;
          const targets = extractTargetPaths(args);
          const insEv = db.prepare(
            'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, ?, ?, 0, ?)',
          );
          for (const targetRaw of targets) {
            const absTarget = path.isAbsolute(targetRaw)
              ? targetRaw
              : path.join(baseCwd, targetRaw);
            if (isInsideWorkspace(workspace, absTarget)) {
              const relTarget = normalizeRelPath(path.relative(workspace, absTarget));
              if (!relTarget.toLowerCase().startsWith('.agy-mem/')) {
                indexSingleFile(workspace, absTarget, db, true);
                insEv.run(sessionId, 'file_edit', relTarget, `${toolName}: ${relTarget}`, now);
              }
            }
          }
        }
        if (cmdErr) {
          const cmd = extractCommandSummary(toolName, args);
          const safeErr = redactSecrets(cmdErr).text.slice(0, 120);
          const safeSummary = redactSecrets(`${cmd} -> ${safeErr}`).text;
          db.prepare(
            'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, NULL, ?, 0, ?)',
          ).run(sessionId, 'cmd_error', safeSummary, now);
        }
      }
    } finally {
      db.close();
    }
  } catch (err) {
    if (rootDir) {
      appendHookDebugLog(rootDir, {
        ts: new Date().toISOString(),
        event: 'PostToolUseError',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  process.stdout.write('{}');
}

main();
