import fs from 'node:fs';
import path from 'node:path';
import { indexSingleFile } from '../core/codegraph.js';
import { openDb } from '../core/db.js';
import { forgetMemory, remember } from '../core/memory.js';
import { normalizeRelPath, rememberLastWorkspace, resolveStoragePaths } from '../core/paths.js';
import { redactSecrets } from '../core/redact.js';
import { sha256 } from '../core/vault.js';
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

const EDIT_TOOL_RE = /(write|edit|replace|create|patch|code_action)/i;
const READ_ONLY_RE = /^(read|view|list|search|grep)/i;
const PATH_ARG_KEYS = ['Path', 'path', 'TargetFile', 'AbsolutePath', 'file_path', 'filePath'];
const NON_ZERO_EXIT_RE = /exited with code [1-9]|exit status [1-9]/i;

function extractTargetPath(args: Record<string, unknown>): string {
  for (const key of PATH_ARG_KEYS) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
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
  try {
    const raw = readStdinSync().trim();
    const payload: PostToolPayload = raw ? (JSON.parse(raw) as PostToolPayload) : {};
    const workspace = workspaceFromPayload(payload);
    if (!workspace || !payload.toolCall?.name) {
      process.stdout.write('{}');
      return;
    }

    rememberLastWorkspace(workspace);
    const { rootDir, vaultDir, dbPath } = resolveStoragePaths(workspace);
    if (!fs.existsSync(rootDir) || !fs.existsSync(dbPath)) {
      process.stdout.write('{}');
      return;
    }

    const toolName = payload.toolCall.name;
    const args = payload.toolCall.args || {};
    const sessionId = payload.conversationId || 'default';
    const now = new Date().toISOString();
    const cmdErr = /command/i.test(toolName) ? extractCommandErrorText(payload) : null;

    appendHookDebugLog(rootDir, {
      ts: now,
      event: 'PostToolUse',
      tool: toolName,
      argKeys: Object.keys(args),
      hasError: Boolean(payload.error || cmdErr),
    });

    const db = openDb(dbPath);
    try {
      if (toolName === 'update_steps' && Array.isArray(args.steps) && args.steps.length > 0) {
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
        const targetRaw = extractTargetPath(args);
        if (targetRaw) {
          const absTarget = path.isAbsolute(targetRaw)
            ? targetRaw
            : path.join(workspace, targetRaw);
          const relTarget = normalizeRelPath(path.relative(workspace, absTarget));
          if (!relTarget.startsWith('..') && !relTarget.startsWith('.agy-mem/')) {
            indexSingleFile(workspace, absTarget, db, true);
            db.prepare(
              'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, ?, ?, 0, ?)',
            ).run(sessionId, 'file_edit', relTarget, `${toolName}: ${relTarget}`, now);
          }
        }
      } else if (cmdErr) {
        const cmd = typeof args.CommandLine === 'string' ? args.CommandLine.slice(0, 100) : toolName;
        const safeSummary = redactSecrets(`${cmd} -> ${cmdErr.slice(0, 120)}`).text;
        db.prepare(
          'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, NULL, ?, 0, ?)',
        ).run(sessionId, 'cmd_error', safeSummary, now);
      }
    } finally {
      db.close();
    }
  } catch {
    // Never fail or block tool loop
  }
  process.stdout.write('{}');
}

main();
