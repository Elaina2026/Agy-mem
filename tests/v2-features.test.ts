import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { indexWorkspaceCodeGraph, queryCodeGraph } from '../src/core/codegraph.js';
import { openDb } from '../src/core/db.js';
import { cosineSimilarity, stripAccents, upsertEmbedding } from '../src/core/embeddings.js';
import {
  buildBootBriefing,
  consolidateMemory,
  recall,
  remember,
  saveCheckpoint,
} from '../src/core/memory.js';
import { resolveStoragePaths } from '../src/core/paths.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');

test('Vietnamese accent-stripped recall and embedding cosine similarity work', () => {
  assert.equal(stripAccents('Lỗi hết hạn đăng nhập'), 'loi het han dang nhap');
  assert.ok(cosineSimilarity([1, 0, 0], [1, 0, 0]) > 0.99);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 0]), 0);
  assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), 0);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-vn-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const rec = remember(ws, db, vaultDir, {
      title: 'Lỗi hết hạn đăng nhập OAuth',
      type: 'bug',
      body: 'Cần refresh token trước khi phiên đăng nhập hết hạn.',
    });

    const found = recall(ws, db, { query: 'het han dang nhap', maxTokens: 500 });
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].id, rec.id);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('remember() detects possibleDuplicates and dedupe="update" updates in place', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-dedupe-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const first = remember(ws, db, vaultDir, {
      title: 'Use PostgreSQL for billing ledger',
      type: 'decision',
      body: 'Initial decision.',
    });

    const dupWarn = remember(ws, db, vaultDir, {
      title: 'Use PostgreSQL for billing ledger service',
      type: 'decision',
      body: 'Second note.',
    });
    assert.ok(dupWarn.possibleDuplicates && dupWarn.possibleDuplicates.length >= 1);
    assert.equal(dupWarn.possibleDuplicates[0].id, first.id);

    const updated = remember(ws, db, vaultDir, {
      title: 'Use PostgreSQL for billing ledger',
      type: 'decision',
      body: 'Updated body in place.',
      dedupe: 'update',
    });
    assert.equal(updated.id, first.id);
    const count = (db.prepare("SELECT COUNT(*) AS c FROM memories WHERE type = 'decision'").get() as { c: number }).c;
    assert.equal(count, 2); // first (updated) + dupWarn
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('consolidateMemory() creates weekly summary and archives old session notes', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-consol-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    saveCheckpoint(ws, db, vaultDir, {
      goal: 'Weekly feature A',
      current_state: 'Completed A',
      active_files: ['src/a.ts'],
    });
    const oldSession = remember(ws, db, vaultDir, {
      title: 'Old Session Log',
      type: 'session',
      body: 'Old session content',
    });
    const oldDate = new Date(Date.now() - 25 * 86_400_000).toISOString();
    db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(oldDate, oldSession.id);

    const res = consolidateMemory(ws, db, vaultDir, { days: 7, archiveOlderThanDays: 14 });
    assert.ok(res.summaryId.startsWith('weekly_'));
    assert.equal(res.checkpointsIncluded, 1);
    assert.equal(res.archivedSessions, 1);
    assert.ok(fs.existsSync(path.join(vaultDir, res.md_path)));
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('CodeGraph resolves tsconfig @/* path aliases and extracts calls edges', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-cg-'));
  fs.mkdirSync(path.join(ws, 'src', 'utils'), { recursive: true });
  fs.writeFileSync(
    path.join(ws, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(ws, 'src', 'utils', 'math.ts'),
    'export function calcTotal(a: number, b: number) { return a + b; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(ws, 'src', 'app.ts'),
    "import { calcTotal } from '@/utils/math';\nexport function run() { return calcTotal(1, 2); }\n",
    'utf8',
  );

  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: false, vaultDir });
    const q = queryCodeGraph(ws, db, 'src/utils/math.ts');
    assert.deepEqual(q.matchedFiles[0].importers, ['src/app.ts']);
    assert.ok(q.matchedFiles[0].callers.some((c) => c.file === 'src/app.ts' && c.symbol === 'calcTotal'));
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('Global memory merges into buildBootBriefing and CLI commands work', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-global-ws-'));
  const gRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-groot-'));
  const gVault = path.join(gRoot, 'global-vault');
  const prevGlobalEnv = process.env.AGYMEM_GLOBAL_VAULT;
  process.env.AGYMEM_GLOBAL_VAULT = gVault;

  try {
    const gDbPath = path.join(gRoot, 'global.sqlite');
    const gDb = openDb(gDbPath);
    try {
      remember(gVault, gDb, gVault, {
        title: 'Global TypeScript Rule',
        type: 'pin',
        body: 'Prefer strict mode everywhere.',
      });
    } finally {
      gDb.close();
    }

    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const briefing = buildBootBriefing(ws, db, vaultDir);
      assert.match(briefing, /## Global Pinned Rules/);
      assert.match(briefing, /Global TypeScript Rule/);
    } finally {
      db.close();
    }

    const cliJs = path.join(distRoot, 'src', 'bin', 'cli.js');
    const statusOut = JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', cliJs, 'status', ws], { encoding: 'utf8' }),
    ) as { initialized: boolean };
    assert.equal(statusOut.initialized, true);

    const doctorOut = JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', cliJs, 'doctor', ws], { encoding: 'utf8' }),
    ) as { nodeSupported: boolean; sqliteQuickCheck: boolean };
    assert.equal(doctorOut.nodeSupported, true);
    assert.equal(doctorOut.sqliteQuickCheck, true);
  } finally {
    if (prevGlobalEnv === undefined) delete process.env.AGYMEM_GLOBAL_VAULT;
    else process.env.AGYMEM_GLOBAL_VAULT = prevGlobalEnv;
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(gRoot, { recursive: true, force: true });
  }
});

test('SessionStart skips synchronous sync for >500 memories and exits fast without lock wait', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-500-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v2-500-pd-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const now = new Date().toISOString();
    const ins = db.prepare(`
      INSERT INTO memories (
        id, title, type, body, importance, status,
        tags_json, files_json, symbols_json, links_json,
        supersedes, session_id, md_path, content_hash,
        file_mtime_ms, file_size, access_count, created_at, updated_at, last_accessed_at
      ) VALUES (?, ?, 'lesson', 'body', 3, 'active', '[]', '[]', '[]', '[]', NULL, NULL, ?, 'h', 0, 0, 0, ?, ?, ?)
    `);
    db.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < 510; i++) {
      ins.run(`m_${i}`, `Title ${i}`, `07-Lessons/m_${i}.md`, now, now, now);
    }
    db.exec('COMMIT');
    // Put an unsynced manual note on disk; SessionStart (>500) should NOT block syncing it synchronously
    fs.mkdirSync(path.join(vaultDir, '02-Decisions'), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, '02-Decisions', 'unsynced.md'), '# Unsynced\nHello\n', 'utf8');
  } finally {
    db.close();
  }

  try {
    const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
    const t0 = Date.now();
    const out = execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
      input: JSON.stringify({ workspacePaths: [ws], conversationId: 'conv-500' }),
      env: { ...process.env, PLUGIN_DATA: pd },
      encoding: 'utf8',
    });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 15000, `SessionStart took ${elapsed}ms`);
    const parsed = JSON.parse(out) as { injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }> };
    assert.ok(parsed.injectSteps?.[0]?.systemMessage?.systemMessage?.includes('Agy-mem Briefing'));

    const lockPath = path.join(ws, '.agy-mem', 'index.lock');
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && fs.existsSync(lockPath)) {
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});
