import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { exportCodeGraphVaultNotes, indexWorkspaceCodeGraph } from '../src/core/codegraph.js';
import { openDb, pruneOldEvents } from '../src/core/db.js';
import { recall, remember } from '../src/core/memory.js';
import { resolveStoragePaths } from '../src/core/paths.js';
import { syncVaultToDb } from '../src/core/vault.js';

test('syncVaultToDb migrates legacy DB and uses mtime+size fast-path', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-scale-sync-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  // Create a legacy DB without file_mtime_ms / file_size
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE memories (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      type TEXT NOT NULL,
      body TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active',
      tags_json TEXT NOT NULL DEFAULT '[]',
      files_json TEXT NOT NULL DEFAULT '[]',
      symbols_json TEXT NOT NULL DEFAULT '[]',
      links_json TEXT NOT NULL DEFAULT '[]',
      supersedes TEXT,
      session_id TEXT,
      md_path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      access_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_accessed_at TEXT NOT NULL
    );
  `);
  legacyDb.close();

  const db = openDb(dbPath);
  try {
    const cols = db.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'file_mtime_ms'));
    assert.ok(cols.some((c) => c.name === 'file_size'));

    const rec = remember(ws, db, vaultDir, {
      title: 'Fast path check',
      type: 'decision',
      body: 'Verify mtime and size are populated and fast-path skips unchanged notes.',
    });

    const row = db
      .prepare('SELECT file_mtime_ms, file_size FROM memories WHERE id = ?')
      .get(rec.id) as { file_mtime_ms: number; file_size: number };
    assert.ok(row.file_mtime_ms > 0);
    assert.ok(row.file_size > 0);

    const syncRes = syncVaultToDb(vaultDir, db);
    assert.equal(syncRes.added, 0);
    assert.equal(syncRes.updated, 0);
    assert.equal(syncRes.unchanged, 1);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('recall pre-filters candidates and still finds FTS5 match + pinned note among 250+ memories', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-scale-recall-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const pin = remember(ws, db, vaultDir, {
      title: 'Global Pin Invariant',
      type: 'pin',
      body: 'Always validate input boundaries.',
      importance: 1,
    });
    const target = remember(ws, db, vaultDir, {
      title: 'Rare Needle Decision',
      type: 'decision',
      body: 'Use xyzzy_quantum_cache for token deduplication.',
      importance: 1,
    });

    // Insert 250 higher-importance filler rows directly into SQLite + FTS5
    const now = new Date().toISOString();
    const insMem = db.prepare(`
      INSERT INTO memories (
        id, title, type, body, importance, status,
        tags_json, files_json, symbols_json, links_json,
        supersedes, session_id, md_path, content_hash,
        file_mtime_ms, file_size, access_count, created_at, updated_at, last_accessed_at
      ) VALUES (?, ?, 'lesson', ?, 5, 'active', '[]', '[]', '[]', '[]', NULL, NULL, ?, 'h', 0, 0, 0, ?, ?, ?)
    `);
    const insFts = db.prepare(
      "INSERT INTO memories_fts (id, title, body, tags, files, symbols) VALUES (?, ?, ?, '', '', '')",
    );

    db.exec('BEGIN IMMEDIATE');
    for (let i = 0; i < 250; i++) {
      const id = `filler_${i}`;
      const title = `Filler Note ${i}`;
      const body = `Routine filler body ${i}`;
      insMem.run(id, title, body, `07-Lessons/${id}.md`, now, now, now);
      insFts.run(id, title, body);
    }
    db.exec('COMMIT');

    const resQuery = recall(ws, db, { query: 'xyzzy_quantum_cache', maxTokens: 1200, limit: 10 });
    assert.ok(resQuery.items.some((i) => i.id === target.id), 'FTS5 match should be found beyond fallback LIMIT 120');

    const resNoQuery = recall(ws, db, { maxTokens: 1200, limit: 10 });
    assert.equal(resNoQuery.items[0]?.id, pin.id, 'Pinned note should rank #1 in candidate pool without query');
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('exportCodeGraphVaultNotes prunes stale code-*.md notes while preserving custom notes', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-scale-cg-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  fs.writeFileSync(path.join(ws, 'a.ts'), 'export const a = 1;\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'b.ts'), 'export const b = 2;\nexport const bb = 3;\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'c.ts'), 'export const c = 3;\nexport const cc = 4;\nexport const ccc = 5;\n', 'utf8');

  const db = openDb(dbPath);
  try {
    indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: true, vaultDir, maxVaultNotes: 3 });
    const cgDir = path.join(vaultDir, '06-CodeGraph');
    const customNote = path.join(cgDir, 'custom-user-notes.md');
    fs.writeFileSync(customNote, '# My custom graph note\n', 'utf8');

    assert.equal(fs.readdirSync(cgDir).filter((f) => /^code-.*\.md$/.test(f)).length, 3);

    // Shrink maxNotes to 1 -> 2 stale code-*.md files should be pruned, custom note preserved
    const written = exportCodeGraphVaultNotes(vaultDir, db, 1);
    assert.equal(written, 1);
    assert.equal(fs.readdirSync(cgDir).filter((f) => /^code-.*\.md$/.test(f)).length, 1);
    assert.ok(fs.existsSync(customNote), 'Custom non-code-* note must be preserved');
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('pruneOldEvents deletes old flushed events but keeps recent flushed and all unflushed events', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-scale-events-'));
  const { dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const recentDate = new Date(Date.now() - 5 * 86_400_000).toISOString();

    const ins = db.prepare(
      'INSERT INTO events (session_id, event_type, file_path, summary, flushed, created_at) VALUES (?, ?, NULL, ?, ?, ?)',
    );
    ins.run('s1', 'file_edit', 'old-flushed', 1, oldDate);
    ins.run('s1', 'file_edit', 'old-unflushed', 0, oldDate);
    ins.run('s1', 'file_edit', 'recent-flushed', 1, recentDate);

    const deleted = pruneOldEvents(db, 30);
    assert.equal(deleted, 1);

    const remaining = db
      .prepare('SELECT summary FROM events ORDER BY id ASC')
      .all() as Array<{ summary: string }>;
    assert.deepEqual(
      remaining.map((r) => r.summary),
      ['old-unflushed', 'recent-flushed'],
    );
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
