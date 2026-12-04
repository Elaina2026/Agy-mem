import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');

test('PostToolUse auto-syncs update_steps into 05-Tasks/ and resolves when all done', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v22-tasks-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v22-pd-'));
  const hookEnv = { ...process.env, PLUGIN_DATA: pd, AGYMEM_DISABLE_GLOBAL: '1' };

  const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
  const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');

  try {
    execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'conv-tasks-1' }),
      env: hookEnv,
      encoding: 'utf8',
    });

    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'conv-tasks-1',
        lastUserInput: 'Build auth module',
        toolCall: {
          name: 'update_steps',
          args: {
            steps: [
              { title: 'Step A', status: 'done' },
              { title: 'Step B', status: 'in_progress' },
            ],
          },
        },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const tasksDir = path.join(ws, '.agy-mem', 'vault', '05-Tasks');
    const files1 = fs.readdirSync(tasksDir).filter((f) => f.endsWith('.md'));
    assert.equal(files1.length, 1);
    const md1 = fs.readFileSync(path.join(tasksDir, files1[0]), 'utf8');
    assert.match(md1, /- \[x\] Step A/);
    assert.match(md1, /- \[\/\] Step B/);

    const db1 = new DatabaseSync(path.join(ws, '.agy-mem', 'index.sqlite'));
    try {
      const row1 = db1
        .prepare("SELECT status, type FROM memories WHERE type = 'task'")
        .get() as { status: string; type: string };
      assert.equal(row1.status, 'active');
    } finally {
      db1.close();
    }

    // Second update_steps with all steps done -> resolved
    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'conv-tasks-1',
        lastUserInput: 'Build auth module',
        toolCall: {
          name: 'update_steps',
          args: {
            steps: [
              { title: 'Step A', status: 'done' },
              { title: 'Step B', status: 'done' },
            ],
          },
        },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const files2 = fs.readdirSync(tasksDir).filter((f) => f.endsWith('.md'));
    assert.equal(files2.length, 1, 'Should update the same task note in place');
    const md2 = fs.readFileSync(path.join(tasksDir, files2[0]), 'utf8');
    assert.match(md2, /- \[x\] Step B/);
    assert.match(md2, /status: resolved/);

    const db2 = new DatabaseSync(path.join(ws, '.agy-mem', 'index.sqlite'));
    try {
      const row2 = db2
        .prepare("SELECT status FROM memories WHERE type = 'task'")
        .get() as { status: string };
      assert.equal(row2.status, 'resolved');
    } finally {
      db2.close();
    }

    // Distinct prompt/task in the same conversation -> creates a 2nd separate task file
    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'conv-tasks-1',
        lastUserInput: 'Build billing module',
        toolCall: {
          name: 'update_steps',
          args: { steps: [{ title: 'Step C', status: 'in_progress' }] },
        },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    const files3 = fs.readdirSync(tasksDir).filter((f) => f.endsWith('.md'));
    assert.equal(files3.length, 2, 'Distinct tasks in same conversation should create separate files');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});

test('CLI search on uninitialized workspace returns initialized=false without creating .agy-mem', () => {
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v22-empty-'));
  try {
    const cliJs = path.join(distRoot, 'src', 'bin', 'cli.js');
    const out = JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', cliJs, 'search', 'anything', emptyDir], {
        encoding: 'utf8',
      }),
    ) as { initialized: boolean; items: unknown[] };
    assert.equal(out.initialized, false);
    assert.deepEqual(out.items, []);
    assert.equal(fs.existsSync(path.join(emptyDir, '.agy-mem')), false);
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
