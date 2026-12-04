import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { indexWorkspaceCodeGraph } from '../src/core/codegraph.js';
import { openDb } from '../src/core/db.js';
import { buildBootBriefing, remember, saveCheckpoint } from '../src/core/memory.js';
import { resolveStoragePaths } from '../src/core/paths.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');

test('Project map & overview appear in buildBootBriefing', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-projmap-'));
  fs.mkdirSync(path.join(ws, 'api'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'web'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'api', 'README.md'), '# API\n\nREST backend for orders.\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'api', 'server.ts'), 'export function start() { return 1; }\n', 'utf8');
  fs.writeFileSync(
    path.join(ws, 'web', 'package.json'),
    JSON.stringify({ name: 'web', description: 'React storefront' }),
    'utf8',
  );
  fs.writeFileSync(path.join(ws, 'web', 'app.tsx'), 'export const App = () => null;\n', 'utf8');

  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: false, vaultDir });
    const briefing1 = buildBootBriefing(ws, db, vaultDir);
    assert.match(briefing1, /## Project Map/);
    assert.match(briefing1, /`api\/`/);
    assert.match(briefing1, /REST backend for orders/);
    assert.match(briefing1, /React storefront/);

    remember(ws, db, vaultDir, {
      title: 'Shop Monorepo Overview',
      type: 'architecture',
      tags: ['overview'],
      importance: 5,
      body: 'Monorepo for an online shop.',
    });

    const briefing2 = buildBootBriefing(ws, db, vaultDir);
    assert.match(briefing2, /## Project Overview/);
    assert.match(briefing2, /Monorepo for an online shop\./);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('Cross-session simulation: Stop hook auto-checkpoints and next SessionStart recalls it', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-cross-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-pd-cross-'));
  fs.mkdirSync(path.join(ws, 'api'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'api', 'server.ts'), 'export function exportCsv() { return ""; }\n', 'utf8');
  const hookEnv = { ...process.env, PLUGIN_DATA: pd };

  const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
  const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');
  const stopJs = path.join(distRoot, 'src', 'hooks', 'stop.js');

  try {
    // Session A
    execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'convA' }),
      env: hookEnv,
      encoding: 'utf8',
    });
    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'convA',
        toolCall: { name: 'write_to_file', args: { TargetFile: path.join(ws, 'api', 'server.ts') } },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });
    execFileSync(process.execPath, ['--no-warnings', stopJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'convA',
        terminationReason: 'NO_TOOL_CALL',
        lastUserInput: 'Implement order export CSV',
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const db = new DatabaseSync(path.join(ws, '.agy-mem', 'index.sqlite'));
    try {
      const cps = db.prepare('SELECT goal, current_state FROM checkpoints').all() as Array<{
        goal: string;
        current_state: string;
      }>;
      assert.equal(cps.length, 1);
      assert.match(cps[0].goal, /order export CSV/);
      assert.ok(cps[0].current_state.startsWith('[auto]'));
    } finally {
      db.close();
    }

    // Session B
    const startB = execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'convB' }),
      env: hookEnv,
      encoding: 'utf8',
    });
    const parsedB = JSON.parse(startB) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    const msgB = parsedB.injectSteps?.[0]?.systemMessage?.systemMessage || '';
    assert.match(msgB, /Implement order export CSV/);
    assert.match(msgB, /\(auto\)/);
    assert.match(msgB, /api\/server\.ts/);
    assert.match(msgB, /## Project Map/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});

test('Stop hook does not create duplicate auto-checkpoint when manual checkpoint exists in turn', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-nodup-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-pd-nodup-'));
  fs.writeFileSync(path.join(ws, 'main.ts'), 'export const v = 1;\n', 'utf8');
  const hookEnv = { ...process.env, PLUGIN_DATA: pd };

  const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
  const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');
  const stopJs = path.join(distRoot, 'src', 'hooks', 'stop.js');

  try {
    execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'convC' }),
      env: hookEnv,
      encoding: 'utf8',
    });
    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'convC',
        toolCall: { name: 'write_to_file', args: { TargetFile: path.join(ws, 'main.ts') } },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      saveCheckpoint(ws, db, vaultDir, {
        session_id: 'convC',
        goal: 'Manual checkpoint in turn',
        current_state: 'Done manually',
      });
    } finally {
      db.close();
    }

    execFileSync(process.execPath, ['--no-warnings', stopJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'convC',
        terminationReason: 'NO_TOOL_CALL',
        lastUserInput: 'Should not duplicate',
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const checkDb = new DatabaseSync(dbPath);
    try {
      const count = (checkDb.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c;
      assert.equal(count, 1);
    } finally {
      checkDb.close();
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});

test('SessionStart spawns background CodeGraph indexer and exits fast', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-bgidx-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-pd-bgidx-'));
  fs.writeFileSync(path.join(ws, 'a.ts'), 'export function hello() { return "hi"; }\n', 'utf8');
  const hookEnv = { ...process.env, PLUGIN_DATA: pd };

  const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
  const dbPath = path.join(ws, '.agy-mem', 'index.sqlite');
  const lockPath = path.join(ws, '.agy-mem', 'index.lock');

  try {
    const t0 = Date.now();
    execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'convBG' }),
      env: hookEnv,
      encoding: 'utf8',
    });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 15000, `SessionStart took ${elapsed}ms (expected < 15000ms)`);

    // Poll <= 8s for code_files > 0
    let indexedCount = 0;
    const deadline1 = Date.now() + 8000;
    while (Date.now() < deadline1) {
      if (fs.existsSync(dbPath)) {
        const db = new DatabaseSync(dbPath);
        try {
          indexedCount = (db.prepare('SELECT COUNT(*) AS c FROM code_files').get() as { c: number }).c;
        } catch {
          // ignore transient busy
        } finally {
          db.close();
        }
        if (indexedCount > 0) break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(indexedCount > 0, 'Background indexer should populate code_files');

    // Poll <= 3s for index.lock removal
    const deadline2 = Date.now() + 3000;
    while (Date.now() < deadline2 && fs.existsSync(lockPath)) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(fs.existsSync(lockPath), false, 'index.lock should be removed after bg-index finishes');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});
