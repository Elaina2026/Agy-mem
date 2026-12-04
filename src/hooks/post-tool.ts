import fs from 'node:fs';
import path from 'node:path';
import { indexSingleFile } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { forgetMemory, remember } from '../core/memory.js';
import { normalizeRelPath, rememberLastWorkspace, resolveStoragePaths } from '../core/paths.js';
import { redactSecrets } from '../core/redact.js';
import { appendSessionNote, sha256 } from '../core/vault.js';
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

const EDIT_TOOL_RE = /(write|edit|replace|create|patch|code_action|apply_edits)/i;
const CMD_TOOL_RE = /(command|run_checks|check|test|exec|shell)/i;
const READ_ONLY_RE = /^(read|view|list|search|grep)/i;
const PATH_ARG_KEYS = ['Path', 'path', 'TargetFile', 'AbsolutePath', 'file_path', 'filePath'];
const NON_ZERO_EXIT_RE = /(?:exited with code [1-9]|exit status [1-9]|exit code [1-9]|\bFAILED\b|\bFAIL:)/i;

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
    return args.CommandLine.trim().slice(0, 100);
  }
  if (Array.isArray(args.commands) && args.commands.length > 0) {
    const labels = (args.commands as Array<Record<string, unknown>>)
      .map((c) => (typeof c?.name === 'string' && c.name.trim() ? c.name.trim() : typeof c?.command === 'string' ? c.command.trim() : ''))
      .filter(Boolean)
      .slice(0, 3);
    if (labels.length > 0) {
      return `${toolName}(${labels.join(', ')})`.slice(0, 100);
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

    rememberLastWorkspace(workspace);
    const paths = resolveStoragePaths(workspace);
    rootDir = paths.rootDir;
    const { vaultDir, dbPath } = paths;
    if (!fs.existsSync(rootDir) || !fs.existsSync(dbPath)) {
      process.stdout.write('{}');
      return;
    }

    const toolName = payload.toolCall.name;
    const args = payload.toolCall.args || {};
    const sessionId = payload.conversationId || 'default';
    const now = new Date().toISOString();
    const cmdErr = CMD_TOOL_RE.test(toolName) && !READ_ONLY_RE.test(toolName)
      ? extractCommandErrorText(payload)
      : null;

    appendHookDebugLog(rootDir, {
      ts: now,
      event: 'PostToolUse',
      tool: toolName,
      argKeys: Object.keys(args),
      hasError: Boolean(payload.error || cmdErr),
    });

    const db = openDb(dbPath);
    try {
      const isCheckpointTool =
        toolName === 'agymem_checkpoint' ||
        toolName.endsWith('_agymem_checkpoint') ||
        (toolName === 'call_mcp_tool' && args.ToolName === 'agymem_checkpoint');

      if (isCheckpointTool && sessionId !== 'default') {
        const cpId = extractCheckpointId(payload);
        if (cpId) {
          db.prepare("UPDATE checkpoints SET session_id = ? WHERE id = ? AND session_id = 'default'").run(
            sessionId,
            cpId,
          );
        }
        const pending = db
          .prepare('SELECT id, event_type, summary FROM events WHERE session_id = ? AND flushed = 0 ORDER BY id ASC LIMIT 30')
          .all(sessionId) as Array<{ id: number; event_type: string; summary: string }>;
        if (pending.length > 0) {
          const dateStr = now.slice(0, 10);
          const lines = [
            `### Turn Activity (${now})`,
            ...pending.map((ev) => `- \`${ev.event_type}\` ${ev.summary}`),
          ];
          appendSessionNote(vaultDir, dateStr, lines.join('\n'));
          const mark = db.prepare('UPDATE events SET flushed = 1 WHERE id = ?');
          for (const ev of pending) mark.run(ev.id);
        }
      } else if (toolName === 'update_steps' && Array.isArray(args.steps) && args.steps.length > 0) {
        const steps = args.steps as Array<{ title?: unknown; status?: unknown }>;
        const checklistMd = steps.map(formatStepLine).join('\n');
        const cleanConv = sessionId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'default';
        const rawGoal =
          typeof payload.lastUserInput === 'string' && payload.lastUserInput.trim()
            ? payload.lastUserInput.replace(/\s+/g, ' ').trim().slice(0, 70)
            : typeof steps[0]?.title === 'string'
              ? steps[0].title.trim().slice(0, 70)
              : 'Session Tasks';
        const taskHash = sha256(rawGoal).slice(0, 6);
        const taskId = `task_${cleanConv}_${taskHash}`;

        remember(workspace, db, vaultDir, {
          id: taskId,
          title: `Tasks: ${rawGoal}`,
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
      } else if (EDIT_TOOL_RE.test(toolName) && !READ_ONLY_RE.test(toolName)) {
        const targets = extractTargetPaths(args);
        const insEv = db.prepare(
          'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, ?, ?, 0, ?)',
        );
        for (const targetRaw of targets) {
          const absTarget = path.isAbsolute(targetRaw)
            ? targetRaw
            : path.join(workspace, targetRaw);
          const relTarget = normalizeRelPath(path.relative(workspace, absTarget));
          if (!relTarget.startsWith('..') && !relTarget.startsWith('.agy-mem/')) {
            indexSingleFile(workspace, absTarget, db, true);
            insEv.run(sessionId, 'file_edit', relTarget, `${toolName}: ${relTarget}`, now);
          }
        }
      } else if (cmdErr) {
        const cmd = extractCommandSummary(toolName, args);
        const safeSummary = redactSecrets(`${cmd} -> ${cmdErr.slice(0, 120)}`).text;
        db.prepare(
          'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, NULL, ?, 0, ?)',
        ).run(sessionId, 'cmd_error', safeSummary, now);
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
